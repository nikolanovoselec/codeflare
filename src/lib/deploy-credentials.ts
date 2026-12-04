import type { DeployKeys, Env } from '../types';
import { getDeployKeysKey, getGithubDeployKeysKey } from './kv-keys';
import { encryptAndStore, getOrImportKey, readCredentialValue } from './kv-crypto';

type CloudflareDeployKeys = Pick<DeployKeys, 'cloudflareApiToken' | 'cloudflareAccountId'
  | 'cloudflareTokenSource' | 'cloudflareRefreshToken' | 'cloudflareTokenExpiresAt'>;
export type GithubDeployKeys = Pick<DeployKeys, 'githubToken' | 'githubTokenSource'
  | 'githubRefreshToken' | 'githubTokenExpiresAt' | 'githubLogin'>;

export async function readGithubDeployKeys(env: Env, bucketName: string, cryptoKey: CryptoKey | null): Promise<GithubDeployKeys | null> {
  // Legacy GitHub fields are intentionally not used. Reconnect creates the new grant.
  return readCredentialValue<GithubDeployKeys>(env.KV, getGithubDeployKeysKey(bucketName), cryptoKey);
}

export async function readCloudflareDeployKeys(env: Env, bucketName: string, cryptoKey?: CryptoKey | null): Promise<CloudflareDeployKeys | null> {
  const key = cryptoKey === undefined ? await getOrImportKey(env) : cryptoKey;
  const stored = await readCredentialValue<CloudflareDeployKeys>(env.KV, getDeployKeysKey(bucketName), key);
  if (!stored) return null;
  const { cloudflareApiToken, cloudflareAccountId, cloudflareTokenSource, cloudflareRefreshToken, cloudflareTokenExpiresAt } = stored;
  return { cloudflareApiToken, cloudflareAccountId, cloudflareTokenSource, cloudflareRefreshToken, cloudflareTokenExpiresAt };
}

export async function readDeployCredentials(env: Env, bucketName: string, cryptoKey: CryptoKey | null): Promise<DeployKeys | null> {
  const [github, cloudflare] = await Promise.all([
    readGithubDeployKeys(env, bucketName, cryptoKey),
    readCloudflareDeployKeys(env, bucketName, cryptoKey),
  ]);
  return github || cloudflare ? { ...github, ...cloudflare } : null;
}

export async function writeCloudflareDeployKeys(env: Env, bucketName: string, keys: CloudflareDeployKeys): Promise<void> {
  const kvKey = getDeployKeysKey(bucketName);
  if (!keys.cloudflareApiToken) return env.KV.delete(kvKey);
  const { cloudflareApiToken, cloudflareAccountId, cloudflareTokenSource, cloudflareRefreshToken, cloudflareTokenExpiresAt } = keys;
  await encryptAndStore(env.KV, kvKey, {
    cloudflareApiToken, cloudflareAccountId, cloudflareTokenSource, cloudflareRefreshToken, cloudflareTokenExpiresAt,
  }, await getOrImportKey(env));
}

export async function deleteOwnerDeployCredentials(env: Env, bucketName: string): Promise<void> {
  await env.KV.delete(getDeployKeysKey(bucketName));
  await env.KV.delete(getGithubDeployKeysKey(bucketName));
}
