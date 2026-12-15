import { Buffer } from 'node:buffer';
import { crc32, deflateSync } from 'node:zlib';
import { afterEach, expect, test, vi } from 'vitest';
import { normalizeBrandIcon } from '../../lib/brand-icon';

const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const url = (bytes: Buffer) => 'data:image/png;base64,' + bytes.toString('base64');
function file(bytes: Buffer, type = 'image/png') {
  const data = new Uint8Array(bytes);
  return Object.assign(new File([data], 'icon', { type }), { arrayBuffer: async () => data.buffer });
}

function chunk(name: string, data: Buffer = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(name, 4);
  data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

function png(width: number, height: number, extra: Buffer = Buffer.alloc(0)) {
  const header = Buffer.from('00000000000000000806000000', 'hex');
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  return Buffer.concat([signature, chunk('IHDR', header), extra,
    chunk('IDAT', deflateSync(Buffer.alloc(height * (width * 4 + 1)))), chunk('IEND')]);
}

// Only the platform codec is stubbed: the JPEG and WebP fixtures cover their frame headers.
const jpeg = Buffer.from('ffd8ffe000040000ffc2000b080080004001011100ffda0008010100003f0000ffd9', 'hex');
function webp(name: string, data: number[]) {
  const bytes = Buffer.alloc(20 + data.length + data.length % 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WEBP' + name, 8);
  bytes.writeUInt32LE(data.length, 16);
  bytes.set(data, 20);
  return bytes;
}
const lossless = webp('VP8L', [0x2f, 63, 0xc0, 15, 0]);
const lossy = webp('VP8 ', [0x10, 0, 0, 0x9d, 1, 0x2a, 64, 0, 64, 0]);
function extendedWebp(flags: number, frame = lossless) {
  const header = webp('VP8X', [flags, 0, 0, 0, 63, 0, 0, 63, 0, 0]);
  const bytes = Buffer.concat([header, frame.subarray(12)]);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  return bytes;
}
const clean = png(96, 96);

function browser(width: number, height: number, encoded = url(clean)) {
  const state = { decoded: false, closed: false, draw: [] as number[] };
  const bitmap = { width, height, close() { state.closed = true; } };
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage(_image: unknown, ...rect: number[]) { state.draw = rect; } }),
    toDataURL: () => encoded,
  };
  vi.stubGlobal('createImageBitmap', async () => { state.decoded = true; return bitmap; });
  vi.stubGlobal('document', { createElement: () => canvas });
  return { state, canvas };
}

afterEach(() => { vi.unstubAllGlobals(); });

test('fits static PNG, JPEG and WebP proportionally on a transparent 96x96 canvas and returns only clean PNG data', async () => {
  const source = png(2048, 1024, chunk('tEXt', Buffer.from('private')));
  const canvasPng = png(96, 96, chunk('pHYs', Buffer.alloc(9)));
  for (const [image, width, height, rect] of [
    [file(source), 2048, 1024, [0, 24, 96, 48]],
    [file(jpeg, 'image/jpeg'), 64, 128, [24, 0, 48, 96]],
    [file(lossless, 'image/webp'), 64, 64, [0, 0, 96, 96]],
    [file(lossy, 'image/webp'), 64, 64, [0, 0, 96, 96]],
    [file(extendedWebp(0), 'image/webp'), 64, 64, [0, 0, 96, 96]],
  ] as const) {
    const { state, canvas } = browser(width, height, url(canvasPng));
    expect(await normalizeBrandIcon(image)).toBe(url(clean));
    expect([canvas.width, canvas.height]).toEqual([96, 96]);
    expect(state.draw).toEqual(rect);
    expect(state.closed).toBe(true);
  }
});

test('accepts 2 MiB but rejects one extra byte before decode', async () => {
  const padding = 2 * 1024 * 1024 - clean.length - 12;
  const padded = (size: number) => file(png(96, 96, chunk('tEXt', Buffer.alloc(size, 65))));
  browser(96, 96);
  expect(await normalizeBrandIcon(padded(padding))).toBe(url(clean));
  const { state } = browser(96, 96);
  await expect(normalizeBrandIcon(padded(padding + 1))).rejects.toThrow();
  expect(state.decoded).toBe(false);
});

test('rejects oversized frame headers, spoofed types and animation before decoding', async () => {
  const bigJpeg = Buffer.from(jpeg);
  bigJpeg.writeUInt16BE(2049, 13);
  for (const image of [
    file(png(2049, 1)), file(png(1, 2049)), file(bigJpeg, 'image/jpeg'),
    file(webp('VP8L', [0x2f, 0, 8, 0, 0]), 'image/webp'),
    file(Buffer.from('<svg/>')), file(clean, 'image/svg+xml'), file(clean, 'image/jpeg'),
    file(jpeg), file(clean, 'image/webp'), file(clean.subarray(0, 20)),
    file(png(96, 96, chunk('acTL', Buffer.alloc(8)))), file(png(96, 96, chunk('fcTL', Buffer.alloc(26)))),
    file(extendedWebp(2), 'image/webp'), file(extendedWebp(0, webp('ANIM', [0, 0])), 'image/webp'),
    file(extendedWebp(0, webp('ANMF', [0, 0])), 'image/webp')]) {
    const { state } = browser(96, 96);
    await expect(normalizeBrandIcon(image)).rejects.toThrow();
    expect(state.decoded).toBe(false);
  }
});

test('rejects an undecodable image even with a valid frame header', async () => {
  vi.stubGlobal('createImageBitmap', async () => { throw new Error('Decode failed'); });
  await expect(normalizeBrandIcon(file(jpeg, 'image/jpeg'))).rejects.toThrow();
});

test('rejects oversized decoded dimensions and invalid or oversized canvas output, releasing the bitmap', async () => {
  const huge = Buffer.concat([clean.subarray(0, 33), chunk('IDAT', Buffer.alloc(65536)), chunk('IEND')]);
  for (const [width, height, result] of [[2049, 1, url(clean)], [1, 2049, url(clean)],
    [96, 96, 'data:,'], [96, 96, url(png(95, 96))], [96, 96, url(huge)]] as const) {
    const { state } = browser(width, height, result);
    await expect(normalizeBrandIcon(file(clean))).rejects.toThrow();
    expect(state.closed).toBe(true);
  }
});
