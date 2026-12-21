export async function invalidateUploadStats(kv: Pick<KVNamespace, 'delete'>, bucketName: string): Promise<void> {
  const key = `storage-stats:${bucketName}`;
  // A burst can throttle the same key for longer than a second. R2 already committed.
  for (const delay of [1000, 2000, 4000, 8000]) {
    try {
      await kv.delete(key);
      return;
    } catch (error) {
      if (!(error instanceof Error && /^KV DELETE failed: 429\b/.test(error.message))) throw error;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  await kv.delete(key);
}
