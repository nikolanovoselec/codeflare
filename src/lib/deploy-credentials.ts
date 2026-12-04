import type { DeployKeys, Env } from '../types';
import { getDeployKeysKey, getGithubDeployKeysKey } from './kv-keys';
import { encryptAndStore, getOrImportKey, readCredentialValue } from './kv-crypto';
import { AppError } from './error-types';

export type CloudflareDeployKeys = Pick<DeployKeys, 'cloudflareApiToken' | 'cloudflareAccountId'
  | 'cloudflareTokenSource' | 'cloudflareRefreshToken' | 'cloudflareTokenExpiresAt'>;
export type CloudflareCredentialRevision = { id: string; connected: boolean };
type CloudflareCredentialRecord = DeployKeys & { cloudflareRevision?: string };

export type GithubDeployKeys = Pick<DeployKeys, 'githubToken' | 'githubTokenSource'
  | 'githubRefreshToken' | 'githubTokenExpiresAt' | 'githubLogin'>;

export async function readGithubDeployKeys(env: Env, bucketName: string, cryptoKey: CryptoKey | null): Promise<GithubDeployKeys | null> {
  // Legacy GitHub fields are intentionally not used. Reconnect creates the new grant.
  return readCredentialValue<GithubDeployKeys>(env.KV, getGithubDeployKeysKey(bucketName), cryptoKey);
}

function cloudflareFields(keys: CloudflareDeployKeys): CloudflareDeployKeys {
  const { cloudflareApiToken, cloudflareAccountId, cloudflareTokenSource, cloudflareRefreshToken, cloudflareTokenExpiresAt } = keys;
  return { cloudflareApiToken, cloudflareAccountId, cloudflareTokenSource, cloudflareRefreshToken, cloudflareTokenExpiresAt };
}

async function readStoredCloudflareDeployKeys(env: Env, bucketName: string, cryptoKey?: CryptoKey | null) {
  const key = cryptoKey === undefined ? await getOrImportKey(env) : cryptoKey;
  return readCredentialValue<CloudflareCredentialRecord>(env.KV, getDeployKeysKey(bucketName), key);
}

function currentCloudflareKeys(stored: CloudflareCredentialRecord | null, current: CloudflareCredentialRevision | null): CloudflareDeployKeys | null {
  if (!stored?.cloudflareApiToken) return null;
  const matches = current ? current.connected && stored.cloudflareRevision === current.id : stored.cloudflareRevision === undefined;
  return matches ? cloudflareFields(stored) : null;
}

/** Cleanup runs inside the verified owner after admission closes; use its durable revision directly. */
export async function readCloudflareKeysForCleanup(env: Env, bucketName: string, revision: CloudflareCredentialRevision | null): Promise<CloudflareDeployKeys | null> {
  const key = await getOrImportKey(env);
  const stored = await readCredentialValue<CloudflareCredentialRecord>(env.KV, getDeployKeysKey(bucketName), key, true);
  const keys = currentCloudflareKeys(stored, revision);
  if ((revision?.connected || (revision === null && stored?.cloudflareRevision !== undefined)) && !keys) {
    throw new CloudflareCredentialWriteRefused();
  }
  return keys;
}

export async function readCloudflareCredential(env: Env, bucketName: string, cryptoKey?: CryptoKey | null) {
  const stored = await readStoredCloudflareDeployKeys(env, bucketName, cryptoKey);
  const current = await cloudflareCredentialOwner(env, bucketName).readOwnedCloudflareRevision(bucketName);
  const keys = currentCloudflareKeys(stored, current);
  const awaitingVisibility = !keys && (current?.connected === true
    || (current === null && stored?.cloudflareRevision !== undefined));
  return { keys, revision: current?.id ?? null, awaitingVisibility };
}

export async function readCloudflareDeployKeys(env: Env, bucketName: string, cryptoKey?: CryptoKey | null): Promise<CloudflareDeployKeys | null> {
  // Owners without a KV credential need no extra read for ordinary status/token use.
  const stored = await readStoredCloudflareDeployKeys(env, bucketName, cryptoKey);
  if (!stored?.cloudflareApiToken) return null;
  const current = await cloudflareCredentialOwner(env, bucketName).readOwnedCloudflareRevision(bucketName);
  return currentCloudflareKeys(stored, current);
}

export async function readDeployCredentials(env: Env, bucketName: string, cryptoKey: CryptoKey | null): Promise<DeployKeys | null> {
  const [github, cloudflare] = await Promise.all([
    readGithubDeployKeys(env, bucketName, cryptoKey),
    readCloudflareDeployKeys(env, bucketName, cryptoKey),
  ]);
  return github || cloudflare ? { ...github, ...cloudflare } : null;
}

export class CloudflareCredentialWriteRefused extends AppError {
  constructor() {
    super('user_cleanup_incomplete', 503, 'Cloudflare credential changed or is not ready; reload and try again');
  }
}

function cloudflareCredentialOwner(env: Env, bucketName: string) {
  return env.CONTAINER.getByName(`bucket-owner:${bucketName}`) as unknown as Pick<import('../container/index').container,
    'readOwnedCloudflareEpoch' | 'readOwnedCloudflareRevision' | 'writeOwnedCloudflareDeployKeys'>;
}

export async function beginCloudflareCredentialWrite(env: Env, bucketName: string): Promise<string> {
  const epoch = await cloudflareCredentialOwner(env, bucketName).readOwnedCloudflareEpoch(bucketName);
  if (!epoch) throw new CloudflareCredentialWriteRefused();
  return epoch;
}

export async function writeCloudflareDeployKeys(env: Env, bucketName: string, keys: CloudflareDeployKeys, expectedEpoch?: string, expectedRevision?: string | null): Promise<void> {
  const owner = cloudflareCredentialOwner(env, bucketName);
  if (!await owner.writeOwnedCloudflareDeployKeys(bucketName, cloudflareFields(keys), expectedEpoch, expectedRevision)) {
    throw new CloudflareCredentialWriteRefused();
  }
}

/** Shared-record write, called only by the bucket owner (including its cleanup). */
export async function persistCloudflareDeployKeys(env: Env, bucketName: string, keys: CloudflareDeployKeys, revision?: string): Promise<void> {
  const kvKey = getDeployKeysKey(bucketName);
  const key = await getOrImportKey(env);
  const legacy = await readCredentialValue<DeployKeys>(env.KV, kvKey, key, true);
  // Keep retired grants only as offboarding retry data, never as GitHub authentication.
  const retainGithub = legacy?.githubToken && (legacy.githubTokenSource === 'app' || legacy.githubTokenSource === 'oauth');
  if (!keys.cloudflareApiToken && !retainGithub) return env.KV.delete(kvKey);
  await encryptAndStore(env.KV, kvKey, {
    ...(retainGithub && {
      githubToken: legacy.githubToken, githubTokenSource: legacy.githubTokenSource,
      githubRefreshToken: legacy.githubRefreshToken, githubTokenExpiresAt: legacy.githubTokenExpiresAt, githubLogin: legacy.githubLogin,
    }),
    ...(keys.cloudflareApiToken && { ...cloudflareFields(keys), cloudflareRevision: revision }),
  }, key);
}

/** Remove the confirmed revoked grant but leave the latest Cloudflare fields intact. */
export async function clearRevokedLegacyGithubGrant(env: Env, bucketName: string, key: CryptoKey | null, token: string): Promise<void> {
  const kvKey = getDeployKeysKey(bucketName);
  const current = await readCredentialValue<CloudflareCredentialRecord>(env.KV, kvKey, key, true);
  if (current?.githubToken !== token) return;
  if (!current.cloudflareApiToken) return env.KV.delete(kvKey);
  await encryptAndStore(env.KV, kvKey, { ...cloudflareFields(current), cloudflareRevision: current.cloudflareRevision }, key);
}

export async function deleteOwnerDeployCredentials(env: Env, bucketName: string): Promise<void> {
  await env.KV.delete(getDeployKeysKey(bucketName));
  await env.KV.delete(getGithubDeployKeysKey(bucketName));
}
