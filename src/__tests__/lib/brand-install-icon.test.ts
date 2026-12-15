import { Buffer } from 'node:buffer';
import { unzlibSync, zlibSync } from 'fflate';
import { expect, test } from 'vitest';
import { installIcon } from '../../lib/brand-install-icon';

const signature = Buffer.from('89504e470d0a1a0a', 'hex');

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

function chunk(name: string, data: Uint8Array = Buffer.alloc(0)) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(name, 4);
  bytes.set(data, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

// A non-symmetric gradient with transparent padding and partially opaque pixels.
function raster(size: number, channels: number, filterForRow: (y: number) => number) {
  const stride = 1 + size * channels;
  const bytes = Buffer.alloc(size * stride);
  let above = Buffer.alloc(stride - 1);
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(stride - 1);
    const sy = Math.floor((y + 0.5) * 96 / size);
    if (sy >= 12 && sy < 84) {
      for (let x = 0; x < size; x++) {
        const sx = Math.floor((x + 0.5) * 96 / size);
        const i = x * channels;
        row[i] = sx * 7;
        row[i + 1] = sy * 5;
        row[i + 2] = sx ^ sy;
        if (channels === 4) row[i + 3] = 255 - sx - sy;
      }
    }
    const filter = filterForRow(y);
    expect(filter).toBeLessThanOrEqual(4);
    bytes[y * stride] = filter;
    if (filter === 0) bytes.set(row, y * stride + 1);
    else for (let i = 0; i < row.length; i++) {
      const a = row[i - channels] ?? 0;
      const b = above[i];
      const c = above[i - channels] ?? 0;
      const p = a + b - c;
      const paeth = [a, b, c].reduce((best, v) => Math.abs(p - v) < Math.abs(p - best) ? v : best);
      bytes[y * stride + 1 + i] = row[i] - [0, a, b, Math.floor((a + b) / 2), paeth][filter];
    }
    above = row;
  }
  return bytes;
}

test.each([192, 512] as const)('REQ-SETUP-033: scales RGB and RGBA with all PNG filters to %i square', async size => {
  for (const channels of [3, 4]) {
    const header = Buffer.from([0, 0, 0, 96, 0, 0, 0, 96, 8, channels === 4 ? 6 : 2, 0, 0, 0]);
    const data = zlibSync(raster(96, channels, y => y % 5));
    const source = Buffer.concat([signature, chunk('IHDR', header), chunk('IDAT', data.subarray(0, 3)),
      chunk('IDAT', data.subarray(3)), chunk('IEND')]);
    const png = Buffer.from(await installIcon(source, size));

    header.writeUInt32BE(size);
    header.writeUInt32BE(size, 4);
    expect(png.subarray(0, 33)).toEqual(Buffer.concat([signature, chunk('IHDR', header)]));
    expect(png.subarray(-12)).toEqual(chunk('IEND'));
    const parts: Buffer[] = [];
    for (let pos = 33; pos < png.length - 12;) {
      const end = pos + 8 + png.readUInt32BE(pos);
      expect(png.toString('ascii', pos + 4, pos + 8)).toBe('IDAT');
      expect(png.readUInt32BE(end)).toBe(crc32(png.subarray(pos + 4, end)));
      parts.push(png.subarray(pos + 8, end));
      pos = end + 4;
    }
    const rows = Buffer.from(unzlibSync(Buffer.concat(parts)));
    const expected = raster(size, channels, y => rows[y * (size * channels + 1)]);
    expect(rows.equals(expected)).toBe(true);
  }
});
