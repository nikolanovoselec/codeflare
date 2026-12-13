// Shared by the stats route (including KV hits) and the browser wire decoder.
export type FolderTotals = Record<string, { count: number; sizeBytes: number }>;
export const MAX_FOLDER_TOTALS = 1024;
export const MAX_FOLDER_TOTAL_BYTES = 64 * 1024;
const encoder = new TextEncoder();

interface BucketTotals {
  totalFiles: number;
  totalFolders: number;
  totalSizeBytes: number;
}

function within(value: unknown, limit: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= limit;
}

/** A missing or corrupt optional field must never invalidate the bucket summary. */
export function validFolderTotals(value: unknown, bucket: BucketTotals): FolderTotals | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || !within(bucket.totalFolders, MAX_FOLDER_TOTALS) || Object.keys(value).length !== bucket.totalFolders) return;

  const result: FolderTotals = {};
  let bytes = 1; // Start brace; each pair includes a comma or the closing brace.
  for (const [prefix, entry] of Object.entries(value)) {
    if (!prefix.endsWith('/') || prefix.startsWith('/') || prefix.includes('//') || prefix.includes('\0')
      || prefix.length > 1024 || encoder.encode(prefix).length > 1024
      || !entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 2) return;
    const { count, sizeBytes } = entry;
    if (!within(count, bucket.totalFiles) || !within(sizeBytes, bucket.totalSizeBytes) || (!count && sizeBytes)) return;
    const parent = prefix.slice(0, prefix.lastIndexOf('/', prefix.length - 2) + 1);
    if (parent && !Object.prototype.hasOwnProperty.call(value, parent)) return;
    const pair = JSON.stringify({ [prefix]: { count, sizeBytes } });
    bytes += encoder.encode(pair).length - 1;
    if (bytes > MAX_FOLDER_TOTAL_BYTES) return;
    result[prefix] = { count, sizeBytes };
  }
  return result;
}
