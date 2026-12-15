import { Buffer } from 'node:buffer';
import { zlibSync } from 'fflate';
import { expect, test } from 'vitest';
import { validateBrandIcon } from '../../lib/brand-icon';

const prefix = 'data:image/png;base64,';
const signature = Buffer.from('89504e470d0a1a0a', 'hex');
const url = (png: Buffer) => prefix + png.toString('base64');

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

function chunk(name: string, data: Uint8Array = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(name, 4);
  bytes.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of bytes.subarray(4, -4)) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  bytes.writeUInt32BE(~crc >>> 0, bytes.length - 4);
  return bytes;
}

function header(width = 96, height = 96, color = 6, interlace = 0) {
  const bytes = Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 8, color, 0, 0, interlace]);
  bytes.writeUInt32BE(width);
  bytes.writeUInt32BE(height, 4);
  return chunk('IHDR', bytes);
}

const pixels = Buffer.alloc(96 * (1 + 96 * 4));
const compressed = zlibSync(pixels);
const idat = chunk('IDAT', compressed);
const end = chunk('IEND');
const png = (...chunks: Buffer[]) => Buffer.concat([signature, ...chunks]);
const valid = png(header(), idat, end);

test('accepts clean 96x96 canvas PNGs and returns the original validated bytes', async () => {
  const rgbRows = Buffer.alloc(96 * (1 + 96 * 3));
  rgbRows[0] = 4;
  const rgb = zlibSync(rgbRows, { level: 0 });
  const split = png(header(96, 96, 2), chunk('IDAT', rgb.subarray(0, 4)), chunk('IDAT', rgb.subarray(4)), end);
  for (const bytes of [valid, split]) {
    expect(Buffer.from(await validateBrandIcon(url(bytes)))).toEqual(bytes);
  }
});

test('rejects noncanonical PNG data URLs, malformed base64 and oversized binaries', async () => {
  const data = url(valid);
  for (const invalid of [data.replace('png', 'jpeg'), data.slice(prefix.length), data + '\n', data + '!',
    prefix + 'not a PNG', url(Buffer.alloc(65537)), url(Buffer.alloc(70000))]) {
    await expect(validateBrandIcon(invalid)).rejects.toThrow();
  }
});

test('rejects bad signatures, checksums, dimensions and non-canvas PNG structure', async () => {
  const corrupt = Buffer.from(valid);
  corrupt[corrupt.length - 13] ^= 1;
  for (const bytes of [valid.subarray(1), corrupt, valid.subarray(0, -1), png(header(), end),
    png(idat, header(), end), png(header(), header(), idat, end), png(header(), idat),
    png(header(95), idat, end), png(header(96, 97), idat, end), png(header(96, 96, 3), idat, end),
    png(header(96, 96, 6, 1), idat, end), png(header(), idat, chunk('IEND', Buffer.of(1)))]) {
    await expect(validateBrandIcon(url(bytes))).rejects.toThrow();
  }
});

test('rejects metadata, animation and trailing bytes, including inside the IDAT stream', async () => {
  for (const name of ['tEXt', 'iTXt', 'iCCP', 'eXIf', 'acTL', 'fcTL', 'fdAT', 'junk']) {
    await expect(validateBrandIcon(url(png(header(), chunk(name, Buffer.alloc(8)), idat, end)))).rejects.toThrow();
  }
  await expect(validateBrandIcon(url(png(header(), idat, end, Buffer.of(0))))).rejects.toThrow();
  await expect(validateBrandIcon(url(png(header(), idat, idat, end)))).rejects.toThrow();
  const extra = Buffer.concat([compressed, Buffer.of(0)]);
  await expect(validateBrandIcon(url(png(header(), chunk('IDAT', extra), end)))).rejects.toThrow();
});

test('requires one bounded zlib stream with exactly 96 valid filtered rows', async () => {
  const badFilter = Buffer.from(pixels);
  badFilter[95 * 385] = 5;
  const corrupt = Buffer.from(compressed);
  corrupt[corrupt.length - 1] ^= 1;
  for (const payload of [Buffer.of(1), corrupt, compressed.subarray(0, -1), zlibSync(badFilter),
    zlibSync(pixels.subarray(1)), zlibSync(Buffer.alloc(1024 * 1024))]) {
    await expect(validateBrandIcon(url(png(header(), chunk('IDAT', payload), end)))).rejects.toThrow();
  }
});
