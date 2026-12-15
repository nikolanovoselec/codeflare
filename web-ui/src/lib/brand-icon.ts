const SIZE = 96;
const PREFIX = 'data:image/png;base64,';

function invalid(): never {
  throw new Error('Choose a static PNG, JPEG or WebP image.');
}

function checkSize(width: number, height: number): void {
  if (!width || !height) invalid();
  if (width > 2048 || height > 2048) throw new Error('Image dimensions must not exceed 2048 × 2048 pixels.');
}

function tag(view: DataView, offset: number): string {
  return String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
}

// Walk actual chunks: animation markers inside compressed pixels or text are not controls.
function inspectPng(view: DataView, keep?: (start: number, end: number) => void): void {
  if (view.byteLength < 33 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a
    || view.getUint32(8) !== 13 || tag(view, 12) !== 'IHDR') invalid();
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  checkSize(width, height);
  if (keep && (width !== SIZE || height !== SIZE)) invalid();
  keep?.(0, 33);
  let hasPixels = false;
  for (let offset = 33; offset + 12 <= view.byteLength;) {
    const end = offset + 12 + view.getUint32(offset);
    const type = tag(view, offset + 4);
    if (end > view.byteLength || ['IHDR', 'acTL', 'fcTL', 'fdAT'].includes(type)) invalid();
    if (type === 'IDAT') {
      hasPixels = true;
      keep?.(offset, end);
    }
    if (type === 'IEND') {
      if (!hasPixels || end !== view.byteLength || end !== offset + 12) invalid();
      keep?.(offset, end);
      return;
    }
    offset = end;
  }
  invalid();
}

function inspectJpeg(view: DataView): void {
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) invalid();
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset++) !== 0xff) invalid();
    while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset++;
    if (offset + 3 > view.byteLength) invalid();
    const marker = view.getUint8(offset++);
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > view.byteLength || marker === 0xda || marker === 0xd9) invalid();
    // Baseline, extended sequential and progressive start-of-frame segments.
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (length < 8) invalid();
      checkSize(view.getUint16(offset + 5), view.getUint16(offset + 3));
      return;
    }
    offset += length;
  }
  invalid();
}

function inspectWebp(view: DataView): void {
  if (view.byteLength < 20 || tag(view, 0) !== 'RIFF' || tag(view, 8) !== 'WEBP'
    || view.getUint32(4, true) !== view.byteLength - 8) invalid();
  let hasPixels = false;
  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const type = tag(view, offset);
    const length = view.getUint32(offset + 4, true);
    const start = offset + 8;
    offset = start + length + (length % 2);
    if (offset > view.byteLength || type === 'ANIM' || type === 'ANMF') invalid();
    if (type === 'VP8X') {
      if (length !== 10 || (view.getUint8(start) & 2)) invalid();
      // Extended canvas dimensions are little-endian 24-bit values minus one.
      checkSize(1 + (view.getUint32(start + 3, true) >>> 8), 1 + (view.getUint32(start + 6, true) >>> 8));
    } else if (type === 'VP8L') {
      if (hasPixels || length < 5 || view.getUint8(start) !== 0x2f) invalid();
      const bits = view.getUint32(start + 1, true);
      checkSize(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
      hasPixels = true;
    } else if (type === 'VP8 ') {
      if (hasPixels || length < 10 || (view.getUint32(start + 2) & 0xffffff) !== 0x9d012a) invalid();
      checkSize(view.getUint16(start + 6, true) & 0x3fff, view.getUint16(start + 8, true) & 0x3fff);
      hasPixels = true;
    }
  }
  if (!hasPixels || offset !== view.byteLength) invalid();
}

function cleanCanvasPng(url: string): string {
  if (!url.startsWith(PREFIX)) invalid();
  const binary = atob(url.slice(PREFIX.length));
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  // Canvas encoders can add resolution and color profile chunks. Copy only critical chunks.
  const chunks: string[] = [];
  inspectPng(new DataView(bytes.buffer), (start, end) => chunks.push(binary.slice(start, end)));
  const clean = chunks.join('');
  if (clean.length > 64 * 1024) throw new Error('The converted icon exceeds 64 KiB.');
  return PREFIX + btoa(clean);
}

export async function normalizeBrandIcon(file: File): Promise<string> {
  if (file.size > 2 * 1024 * 1024) throw new Error('Choose an image no larger than 2 MiB.');
  const view = new DataView(await file.arrayBuffer());
  switch (file.type) {
    case 'image/png': inspectPng(view); break;
    case 'image/jpeg': inspectJpeg(view); break;
    case 'image/webp': inspectWebp(view); break;
    default: invalid();
  }

  const bitmap = await createImageBitmap(file);
  try {
    checkSize(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIZE;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Unable to prepare the icon canvas.');
    const scale = SIZE / Math.max(bitmap.width, bitmap.height);
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    context.drawImage(bitmap, (SIZE - width) / 2, (SIZE - height) / 2, width, height);
    return cleanCanvasPng(canvas.toDataURL('image/png'));
  } finally {
    bitmap.close();
  }
}
