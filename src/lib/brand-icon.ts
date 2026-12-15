import { Buffer } from 'node:buffer';
import { readBoundedStream } from './bounded-stream';

const PREFIX = 'data:image/png;base64,';
const MAX_BYTES = 64 * 1024;
const SIZE = 96;
const SIGNATURE = Buffer.from('89504e470d0a1a0a', 'hex');

function check(valid: boolean): void {
  if (!valid) throw new Error('Invalid brand icon');
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

export function pngChecksum(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return ~crc >>> 0;
}

async function checkPixels(compressed: Uint8Array, stride: number): Promise<void> {
  // Limit each inflate step too: a single highly compressed write can expand before cancellation.
  let offset = 0;
  const input = new ReadableStream<Uint8Array>({
    pull(controller) {
      const part = compressed.subarray(offset, offset + 512);
      offset += part.length;
      if (part.length) controller.enqueue(part);
      else controller.close();
    },
  });
  const expected = SIZE * stride;
  const stream = input.pipeThrough(new DecompressionStream('deflate'));
  const rows = await readBoundedStream(stream, expected, 'Brand icon');
  check(rows.length === expected);
  for (let row = 0; row < expected; row += stride) check(rows[row] <= 4);
}

/** Only the non-interlaced, 8-bit RGB(A) subset emitted by the icon canvas. */
export async function validateBrandIcon(dataUrl: string): Promise<Uint8Array> {
  check(dataUrl.length <= PREFIX.length + 4 * Math.ceil(MAX_BYTES / 3) && dataUrl.startsWith(PREFIX));
  const encoded = dataUrl.slice(PREFIX.length);
  const png = Buffer.from(encoded, 'base64');
  check(png.length <= MAX_BYTES && png.toString('base64') === encoded);
  check(png.subarray(0, 8).equals(SIGNATURE));

  const data: Buffer[] = [];
  let stride = 0;
  let offset = 8;
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('latin1', offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    check(end + 4 <= png.length && pngChecksum(png.subarray(offset + 4, end)) === png.readUInt32BE(end));
    if (offset === 8) {
      check(type === 'IHDR' && length === 13);
      check(png.readUInt32BE(start) === SIZE && png.readUInt32BE(start + 4) === SIZE);
      const color = png[start + 9];
      check(png[start + 8] === 8 && (color === 2 || color === 6));
      check(png[start + 10] === 0 && png[start + 11] === 0 && png[start + 12] === 0);
      stride = 1 + SIZE * (color === 6 ? 4 : 3);
    } else if (type === 'IDAT') {
      data.push(png.subarray(start, end));
    } else {
      check(type === 'IEND' && length === 0 && end + 4 === png.length && data.length > 0);
      await checkPixels(Buffer.concat(data), stride);
      return png;
    }
    offset = end + 4;
  }
  throw new Error('Invalid brand icon');
}
