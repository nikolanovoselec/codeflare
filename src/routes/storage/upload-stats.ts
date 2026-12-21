export async function invalidateUploadStats(kv: Pick<KVNamespace, 'delete'>, bucketName: string): Promise<void> {
  const key = `storage-stats:${bucketName}`;
  try {
    await kv.delete(key);
  } catch (error) {
    // R2 already committed. Wait out KV's per-key write window and retry only the delete.
    if (!(error instanceof Error && /^KV DELETE failed: 429\b/.test(error.message))) throw error;
    await new Promise(resolve => setTimeout(resolve, 1000));
    await kv.delete(key);
  }
}
