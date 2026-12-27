/**
 * Centralized user data cleanup logic.
 *
 * Owned by explicit user-removal paths. Deployment configuration must not
 * invoke this destructive workflow or infer offboarding from a settings payload.
 */
import { deleteTourProgress } from './guided-tour-storage';
import { deleteAppearance } from './branding-storage';
import type { Env } from '../types';
import { getBucketOwnerStub, resolveBucketName } from './access';
import { getPushSubPrefix, listAllKvKeys, getDashboardTipsKey, getGuidedSetupKey, getPreferencesKey, getTimekeeperKey, getRegimeStateKey, SETUP_KEYS } from './kv-keys';
import { D1SessionRepository } from './session-repository';
import { getContainerId } from './container-helpers';
import { getContainer } from '@cloudflare/containers';
import { createR2Client, emptyR2Bucket } from './r2-client';
import { getR2Config } from './r2-config';
import { deleteScopedR2Token } from './r2-admin';
import { CF_API_BASE } from './constants';
import { createLogger } from './logger';
import { AppError, toError } from './error-types';
import { tombstoneUsageUser } from './admin-usage';
import { getAndDecrypt, getOrImportKey } from './kv-crypto';
import { disconnectGithub } from './github-token';
import { revokeCloudflareConnection } from './cloudflare-token';
import { deleteOwnerDeployCredentials, readCloudflareKeysForCleanup, type CloudflareCredentialRevision } from './deploy-credentials';

const logger = createLogger('user-cleanup');

export interface CleanupResult {
  deletedSessions: number;
  bucketDeleted: boolean;
  tokenDeleted: boolean;
}

/** Normalize defensively — callers should already normalize, but KV keys must match. */
function normalizeCleanupEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Resolve verified ownership before any destructive user cleanup. */
async function resolveCleanupBucket(normalizedEmail: string, env: Env): Promise<string> {
  return resolveBucketName(env, normalizedEmail);
}

/**
 * Block A: destroy every D1-owned session container and delete its row.
 */
async function deleteSessionsAndContainers(bucketName: string, env: Env): Promise<number> {
  const repository = new D1SessionRepository(env.USAGE_DB);
  const sessions = await repository.listSessions(bucketName);
  for (const session of sessions) {
    try {
      await getContainer(env.CONTAINER, getContainerId(bucketName, session.sessionId)).destroy();
    } catch {
      throw new AppError('user_cleanup_incomplete', 503, 'Container cleanup could not be confirmed');
    }
  }
  return repository.deleteOwnerSessions(bucketName);
}

/** Blocks B + B2: delete the user record and all bucket-keyed KV entries. */
async function deleteUserKvEntries(normalizedEmail: string, bucketName: string, env: Env): Promise<void> {
  // --- Block B2: Bucket-keyed KV cleanup ---
  const pushSubscriptionKeys = await listAllKvKeys(env.KV, getPushSubPrefix(bucketName));
  const deletions = await Promise.allSettled([
    env.KV.delete(`storage-stats:${bucketName}`),
    // Legacy erasure: the removed bookmark/presets feature wrote presets:<bucket>;
    // purge any lingering entry so account deletion leaves nothing behind.
    env.KV.delete(`presets:${bucketName}`),
    env.KV.delete(getPreferencesKey(bucketName)),
    env.KV.delete(getDashboardTipsKey(bucketName)),
    env.KV.delete(getGuidedSetupKey(normalizedEmail)),
    deleteAppearance(env.USAGE_DB, bucketName),
    deleteTourProgress(env.USAGE_DB, bucketName),
    env.KV.delete(`llm-keys:${bucketName}`), // Legacy account erasure only.
    deleteOwnerDeployCredentials(env, bucketName),
    env.KV.delete(getTimekeeperKey(bucketName)),
    env.KV.delete(getRegimeStateKey(bucketName)),
    ...pushSubscriptionKeys.map(({ name }) => env.KV.delete(name)),
  ]);
  // Keep the owner's cleanup exclusion until every started deletion settles.
  for (const result of deletions) if (result.status === 'rejected') throw result.reason;
  const legacyMcpKeys = await listAllKvKeys(env.KV, `mcp-portal:owner:${encodeURIComponent(bucketName)}:portal:`);
  for (const { name } of legacyMcpKeys) await env.KV.delete(name);
  // The live user record is last, including all removed portal names.
  await env.KV.delete(`user:${normalizedEmail}`);
}

/**
 * Block C: confirm scoped R2 token revocation; retain its KV identity until cleanup completes.
 * Returns true when a scoped token was revoked.
 */
async function deleteR2Token(
  accountId: string | null,
  r2TokenData: { tokenId?: string; accessKeyId?: string; secretAccessKey?: string } | null,
  env: Env,
): Promise<boolean> {
  if (r2TokenData && !r2TokenData.tokenId) {
    throw new AppError('user_cleanup_incomplete', 503, 'Scoped token identity is unavailable for revocation');
  }
  if (r2TokenData?.tokenId) {
    if (!accountId || !env.CLOUDFLARE_API_TOKEN) {
      throw new AppError('user_cleanup_incomplete', 503, 'Scoped token revocation authority is unavailable');
    }
    try {
      await deleteScopedR2Token(accountId, env.CLOUDFLARE_API_TOKEN, r2TokenData.tokenId);
    } catch {
      throw new AppError('user_cleanup_incomplete', 503, 'Scoped token revocation could not be confirmed');
    }
  }
  // Keep the cached identity until bucket cleanup also succeeds: it is retry evidence,
  // even after revocation. Remote token DELETE is idempotent (404 confirms absence).
  return Boolean(r2TokenData?.tokenId);
}

/**
 * Block D: empty the user's R2 bucket then delete it via CF API.
 * Returns true when the bucket was deleted.
 */
async function deleteR2Bucket(
  bucketName: string,
  accountId: string | null,
  email: string,
  env: Env,
): Promise<boolean> {
  let bucketDeleted = false;
  try {
    if (accountId && env.CLOUDFLARE_API_TOKEN) {
      // Try to empty bucket via S3 API using worker-level R2 credentials
      let objectsDeleted = 0;
      try {
        if (env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY) {
          const r2Client = createR2Client(env);
          const { endpoint } = await getR2Config(env);
          objectsDeleted = await emptyR2Bucket(r2Client, endpoint, bucketName);
          if (objectsDeleted > 0) {
            logger.info('Emptied R2 bucket before deletion', { bucketName, deletedCount: objectsDeleted });
          }
        }
      } catch (err) {
        logger.debug('R2 bucket empty attempt failed (non-fatal)', { email, error: String(err) });
      }

      // Delete the empty bucket via CF API (retry with delay for R2 eventual consistency)
      const maxAttempts = objectsDeleted > 0 ? 3 : 1;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        // Wait for R2 to propagate empty state (skip on first attempt or if bucket was already empty)
        if (attempt > 1) {
          await new Promise((r) => setTimeout(r, 1000 * attempt));
        }

        const res = await fetch(`${CF_API_BASE}/accounts/${accountId}/r2/buckets/${bucketName}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` },
        });

        if (res.ok || res.status === 404) {
          bucketDeleted = true;
          logger.info('Deleted R2 bucket', { bucketName, attempt });
          break;
        }

        const body = await res.text().catch(() => '');
        const notEmpty = body.includes('not empty') || body.includes('BucketNotEmpty');

        if (notEmpty && attempt < maxAttempts) {
          logger.debug('R2 bucket not yet empty, retrying', { bucketName, attempt, maxAttempts });
          continue;
        }

        if (notEmpty) {
          logger.warn('R2 bucket still not empty after retries', { bucketName, email, attempts: maxAttempts });
        } else {
          logger.error('Failed to delete R2 bucket', new Error(`HTTP ${res.status}: ${body}`), { bucketName });
        }
      }
    }
  } catch (err) {
    logger.error('Failed to delete R2 bucket', toError(err));
  }
  return bucketDeleted;
}

/**
 * Remove all data associated with a user: sessions, containers, KV entries,
 * scoped R2 token, and R2 bucket.
 *
 * Does NOT handle auth checks, rate limiting, or Access policy sync —
 * callers are responsible for those concerns.
 */
export async function cleanupUserData(email: string, env: Env): Promise<CleanupResult> {
  const normalizedEmail = normalizeCleanupEmail(email);
  const bucketName = await resolveCleanupBucket(normalizedEmail, env);
  try {
    return await getBucketOwnerStub(env, bucketName).cleanupOwnedUser(bucketName, normalizedEmail);
  } catch (error) {
    // Durable Object RPC drops custom exception properties. Restore only the
    // two established cleanup errors, never arbitrary remote status or fields.
    if (error instanceof Error && error.message.startsWith('MCP_USER_CLEANUP:')) {
      let detail: unknown;
      try { detail = JSON.parse(error.message.slice('MCP_USER_CLEANUP:'.length)); } catch { /* Not our wire error. */ }
      if (detail && typeof detail === 'object' && 'code' in detail && 'statusCode' in detail && 'message' in detail
        && (detail.code === 'history_delete_unavailable' || detail.code === 'user_cleanup_incomplete')
        && detail.statusCode === 503 && typeof detail.message === 'string') {
        throw new AppError(detail.code, 503, detail.message,
          'userMessage' in detail && typeof detail.userMessage === 'string' ? detail.userMessage : undefined);
      }
    }
    throw error;
  }
}

/** Internal runner: the verified owner closes admission after preflight, before destruction. */
export async function runOwnedUserCleanup(normalizedEmail: string, bucketName: string, env: Env,
  beginOffboarding: () => Promise<CloudflareCredentialRevision | null>,
  markCloudflareCleared: () => Promise<void>): Promise<CleanupResult> {
  try {
    await tombstoneUsageUser(env.USAGE_DB, normalizedEmail, new Date().toISOString());
  } catch {
    throw new AppError(
      'history_delete_unavailable',
      503,
      'Historical usage could not be retained before live account deletion',
      'Account deletion is temporarily unavailable. No live data was removed.',
    );
  }

  // Resolve cleanup authority before erasing any live ownership/retry records.
  const accountId = await env.KV.get(SETUP_KEYS.ACCOUNT_ID);
  if (!accountId || !env.CLOUDFLARE_API_TOKEN) {
    throw new AppError('user_cleanup_incomplete', 503, 'Bucket deletion authority is unavailable');
  }
  const cryptoKey = await getOrImportKey(env);
  const r2TokenData = await getAndDecrypt<{ tokenId?: string; accessKeyId?: string; secretAccessKey?: string }>(env.KV, `r2token:${normalizedEmail}`, cryptoKey);

  const cloudflareKeys = await beginOffboarding().then(revision => readCloudflareKeysForCleanup(env, bucketName, revision)).catch(() => {
    throw new AppError('user_cleanup_incomplete', 503, 'Cloudflare credential could not be verified for cleanup');
  });
  const deletedSessions = await deleteSessionsAndContainers(bucketName, env);
  // Confirm provider revocation before destroying storage or its scoped access.
  // A provider failure must retain credentials and data for an authorized retry.
  await disconnectGithub(env, bucketName, { strictOffboarding: true });
  await revokeCloudflareConnection(env, cloudflareKeys);
  await markCloudflareCleared();
  const tokenDeleted = await deleteR2Token(accountId, r2TokenData, env);
  const bucketDeleted = await deleteR2Bucket(bucketName, accountId, normalizedEmail, env);
  if (!bucketDeleted) {
    throw new AppError('user_cleanup_incomplete', 503, 'Bucket deletion could not be confirmed');
  }

  await env.KV.delete(`r2token:${normalizedEmail}`);
  await deleteUserKvEntries(normalizedEmail, bucketName, env);

  return { deletedSessions, bucketDeleted, tokenDeleted };
}
