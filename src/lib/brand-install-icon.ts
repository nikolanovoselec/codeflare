import { pngChecksum } from './brand-icon';
import { Buffer } from 'node:buffer';
import { unzlibSync, zlibSync } from 'fflate';

const SOURCE = 96;

function paeth(left: number, up: number, corner: number): number {
  const dl = Math.abs(up - corner);
  const du = Math.abs(left - corner);
  const dc = Math.abs(left + up - 2 * corner);
  return dl <= du && dl <= dc ? left : du <= dc ? up : corner;
}

function decode(png: Buffer, channels: number) {
  // validateBrandIcon permits only IHDR, one or more IDATs and IEND.
  const parts: Buffer[] = [];
  for (let pos = 33; pos < png.length - 12;) {
    const end = pos + 8 + png.readUInt32BE(pos);
    parts.push(png.subarray(pos + 8, end));
    pos = end + 4;
  }
  const stride = 1 + SOURCE * channels;
  const expected = SOURCE * stride;
  // One extra byte distinguishes an oversized stream from an exact fit.
  const rows = unzlibSync(Buffer.concat(parts), { out: new Uint8Array(expected + 1) });
  if (rows.length !== expected) throw new Error('Invalid brand icon rows');
  for (let row = 0; row < rows.length; row += stride) {
    const filter = rows[row];
    if (!filter) continue;
    for (let i = row + 1; i < row + stride; i++) {
      const left = i > row + channels ? rows[i - channels] : 0;
      const up = row ? rows[i - stride] : 0;
      const corner = row && i > row + channels ? rows[i - stride - channels] : 0;
      if (filter === 1) rows[i] += left;
      else if (filter === 2) rows[i] += up;
      else if (filter === 3) rows[i] += (left + up) >>> 1;
      else rows[i] += paeth(left, up, corner);
    }
  }
  return rows;
}

function chunk(name: string, data: Uint8Array) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length);
  bytes.write(name, 4);
  bytes.set(data, 8);
  bytes.writeUInt32BE(pngChecksum(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

/** Resize a trusted validateBrandIcon PNG on install requests only. */
export async function installIcon(png: Uint8Array, size: 192 | 512): Promise<Uint8Array> {
  if (png.length > 64 * 1024 || (size !== 192 && size !== 512)) throw new Error('Invalid icon size');
  const header = Buffer.from(png.subarray(16, 29));
  const channels = header[9] === 6 ? 4 : 3;
  const source = decode(Buffer.from(png.buffer, png.byteOffset, png.byteLength), channels);
  const stride = 1 + size * channels;
  const rows = Buffer.alloc(size * stride); // Filter 0 on every output row.
  // Sample pixel centers without blending colors or transparent padding. Expand each source row just once.
  const sample = (n: number) => Math.floor((n + 0.5) * SOURCE / size);
  for (let y = 0; y < size; y++) {
    const row = y * stride;
    const sy = sample(y);
    if (y && sy === sample(y - 1)) {
      rows.copyWithin(row, row - stride, row);
      continue;
    }
    const start = sy * (1 + SOURCE * channels) + 1;
    let dest = row + 1;
    for (let x = 0; x < size; x++) {
      const pixel = start + sample(x) * channels;
      for (let c = 0; c < channels; c++) rows[dest++] = source[pixel + c];
    }
  }
  header.writeUInt32BE(size);
  header.writeUInt32BE(size, 4);
  return Buffer.concat([png.subarray(0, 8), chunk('IHDR', header),
    chunk('IDAT', zlibSync(rows, { level: 1 })), png.subarray(-12)]);
}
