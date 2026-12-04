import type { DeployKeys, Env } from '../types';
import { getDeployKeysKey } from './kv-keys';
import { encryptAndStore, getOrImportKey, readCredentialValue } from './kv-crypto';

type CloudflareDeployKeys = Pick<DeployKeys, 'cloudflareApiToken' | 'cloudflareAccountId'
  | 'cloudflareTokenSource' | 'cloudflareRefreshToken' | 'cloudflareTokenExpiresAt'>;

function cloudflareKey(bucketName: string): string {
  return `deploy-cloudflare:${bucketName}`;
}

export async function readLegacyDeployKeys(env: Env, bucketName: string, cryptoKey: CryptoKey | null): Promise<DeployKeys | null> {
  return await readCredentialValue<DeployKeys>(env.KV, getDeployKeysKey(bucketName), cryptoKey) ?? null;
}

export async function readCloudflareDeployKeys(env: Env, bucketName: string): Promise<CloudflareDeployKeys | null> {
  const cryptoKey = await getOrImportKey(env);
  const current = await readCredentialValue<CloudflareDeployKeys>(env.KV, cloudflareKey(bucketName), cryptoKey);
  // Only absence permits legacy reads. Null represents a clear or an unreadable value.
  return current === undefined ? readLegacyDeployKeys(env, bucketName, cryptoKey) : current;
}

export async function readDeployCredentials(env: Env, bucketName: string, cryptoKey: CryptoKey | null): Promise<DeployKeys | null> {
  const [legacy, current] = await Promise.all([
    readLegacyDeployKeys(env, bucketName, cryptoKey),
    readCredentialValue<CloudflareDeployKeys>(env.KV, cloudflareKey(bucketName), cryptoKey),
  ]);
  if (current === undefined) return legacy;
  if (!legacy && !current) return null;
  // Never mix individual fields from two grants, including on clear or decrypt failure.
  return {
    ...legacy,
    cloudflareApiToken: current?.cloudflareApiToken,
    cloudflareAccountId: current?.cloudflareAccountId,
    cloudflareTokenSource: current?.cloudflareTokenSource,
    cloudflareRefreshToken: current?.cloudflareRefreshToken,
    cloudflareTokenExpiresAt: current?.cloudflareTokenExpiresAt,
  };
}

export async function writeCloudflareDeployKeys(env: Env, bucketName: string, keys: CloudflareDeployKeys): Promise<void> {
  const value = keys.cloudflareApiToken ? {
    cloudflareApiToken: keys.cloudflareApiToken,
    cloudflareAccountId: keys.cloudflareAccountId,
    cloudflareTokenSource: keys.cloudflareTokenSource,
    cloudflareRefreshToken: keys.cloudflareRefreshToken,
    cloudflareTokenExpiresAt: keys.cloudflareTokenExpiresAt,
  } : null;
  await encryptAndStore(env.KV, cloudflareKey(bucketName), value, await getOrImportKey(env));
}

// Account cleanup (with the owner excluded) erases both records. Ordinary disconnects
// retain the null provider record to keep legacy fields from being used again.
export async function deleteOwnerDeployCredentials(env: Env, bucketName: string): Promise<void> {
  await env.KV.delete(getDeployKeysKey(bucketName));
  await env.KV.delete(cloudflareKey(bucketName));
}
