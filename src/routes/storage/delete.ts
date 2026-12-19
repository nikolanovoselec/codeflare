import { Hono } from 'hono';
import { z } from 'zod';
import type { Env } from '../../types';
import type { AuthVariables } from '../../middleware/auth';
import { createR2Client, getR2Url, emptyR2Bucket, parseDeleteObjectsXml } from '../../lib/r2-client';
import { getR2Config } from '../../lib/r2-config';
import { createRateLimiter } from '../../middleware/rate-limit';
import { createLogger } from '../../lib/logger';
import { escapeXml } from '../../lib/xml-utils';
import { MAX_KEY_LENGTH, validateKey } from './validation';
import { parseJsonBody } from '../../lib/request-helpers';
import { isBucketMigrating } from '../../lib/r2-migration';
import { BucketMigratingError } from '../../lib/error-types';
import { guardManagedStorageMutation } from '../../lib/managed-storage-guard';

const logger = createLogger('storage-delete');

const storageDeleteRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 20,
  keyPrefix: 'storage-delete',
});

const MAX_DELETE_KEYS = 1000;
const MAX_DELETE_PREFIXES = 50;

// A literal percent takes three characters on the wire (%25). Limit the name after decoding.
const DeleteTarget = z.string().max(MAX_KEY_LENGTH * 3);

const DeleteBodySchema = z.object({
  keys: z.array(DeleteTarget).max(MAX_DELETE_KEYS).optional(),
  prefixes: z.array(DeleteTarget).max(MAX_DELETE_PREFIXES).optional(),
}).refine(
  (data) => (data.keys && data.keys.length > 0) || (data.prefixes && data.prefixes.length > 0),
  { message: 'At least one of keys or prefixes must be a non-empty array' }
);

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
app.use('*', storageDeleteRateLimiter);

app.post('/', async (c) => {
  const { keys = [], prefixes = [] } = await parseJsonBody(c, DeleteBodySchema);

  // Validate and decode all keys/prefixes
  const validatedKeys = keys.map(key => validateKey(key, 'key', 'escaped-percent'));
  const validatedPrefixes = prefixes.map(prefix => validateKey(prefix, 'prefix', 'escaped-percent'));

  const bucketName = c.get('bucketName');
  // REQ-ENTERPRISE-020: block deletes while the bucket's encryption regime is migrating so a delete
  // can't race a re-encrypt chunk (404 the copy-source) and so writers stay uniformly gated.
  if (await isBucketMigrating(c.env, bucketName)) throw new BucketMigratingError();
  await guardManagedStorageMutation({
    env: c.env,
    bucketName,
    user: c.get('user'),
    keys: validatedKeys,
    prefixes: validatedPrefixes,
  });
  const r2Client = createR2Client(c.env);
  const { endpoint } = await getR2Config(c.env);

  const deleted: string[] = [];
  const deletedPrefixes: { prefix: string; count: number }[] = [];
  const errors: { key: string; error: string }[] = [];

  // Handle key-based deletes
  if (validatedKeys.length === 1) {
    // Single delete
    const key = validatedKeys[0];
    const url = getR2Url(endpoint, bucketName, key);
    try {
      const response = await r2Client.fetch(url, { method: 'DELETE' });
      if (response.ok || response.status === 204) {
        deleted.push(key);
      } else {
        errors.push({ key, error: `Delete failed: ${response.status}` });
      }
    } catch (err) {
      errors.push({ key, error: err instanceof Error ? err.message : 'Unknown error' });
    }
  } else if (validatedKeys.length > 1) {
    // Batch delete via POST /{bucket}?delete
    const objectsXml = validatedKeys
      .map(key => `<Object><Key>${escapeXml(key)}</Key></Object>`)
      .join('');
    const xmlBody = `<?xml version="1.0" encoding="UTF-8"?><Delete><Quiet>false</Quiet>${objectsXml}</Delete>`;

    const url = `${getR2Url(endpoint, bucketName)}?delete`;

    try {
      const response = await r2Client.fetch(url, {
        method: 'POST',
        body: xmlBody,
        headers: { 'Content-Type': 'application/xml' },
      });

      if (response.ok) {
        const outcomes = parseDeleteObjectsXml(await response.text());
        const requested = new Set(validatedKeys);
        if (outcomes.deleted.some(key => !requested.has(key))
          || outcomes.errors.some(({ key }) => !requested.has(key))) {
          throw new Error('Unexpected DeleteObjects result');
        }
        const acknowledged = new Set(outcomes.deleted);
        const failed = new Map(outcomes.errors.map(({ key, error }) => [key, error]));
        for (const key of requested) {
          if (acknowledged.has(key)) deleted.push(key);
          else errors.push({ key, error: failed.get(key) ?? 'Deletion was not confirmed' });
        }
      } else {
        // Batch failed, try individual deletes
        for (const key of validatedKeys) {
          try {
            const singleUrl = getR2Url(endpoint, bucketName, key);
            const singleResponse = await r2Client.fetch(singleUrl, { method: 'DELETE' });
            if (singleResponse.ok || singleResponse.status === 204) {
              deleted.push(key);
            } else {
              errors.push({ key, error: `Delete failed: ${singleResponse.status}` });
            }
          } catch (err) {
            errors.push({ key, error: err instanceof Error ? err.message : 'Unknown error' });
          }
        }
      }
    } catch {
      // Batch request failed entirely
      for (const key of validatedKeys) {
        errors.push({ key, error: 'Batch delete failed' });
      }
    }
  }

  // A later page or a per-object failure can conceal deletions already dispatched.
  let prefixDeleteDispatched = false;
  for (const prefix of validatedPrefixes) {
    try {
      const count = await emptyR2Bucket(r2Client, endpoint, bucketName, prefix, undefined, () => {
        prefixDeleteDispatched = true;
      });
      deletedPrefixes.push({ prefix, count });
    } catch (err) {
      errors.push({ key: prefix, error: err instanceof Error ? err.message : 'Unknown error' });
    }
  }

  logger.info('Delete operation completed', {
    deleted: deleted.length,
    deletedPrefixes: deletedPrefixes.length,
    errors: errors.length,
  });

  // Invalidate storage-stats cache so next poll/fetch gets fresh data
  const totalDeleted = deleted.length + deletedPrefixes.reduce((sum, p) => sum + p.count, 0);
  if (totalDeleted > 0 || prefixDeleteDispatched) {
    await c.env.KV.delete(`storage-stats:${bucketName}`);
  }

  return c.json({ deleted, deletedPrefixes, errors });
});

export default app;
