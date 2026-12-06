import type { DeployKeys, Env } from '../types';
import { getDeployKeysKey, getGithubDeployKeysKey } from './kv-keys';
import { decryptFromKV, encryptAndStore, encryptForKV, getOrImportKey, readCredentialValue } from './kv-crypto';
import { AppError } from './error-types';

export type CloudflareDeployKeys = Pick<DeployKeys, 'cloudflareApiToken' | 'cloudflareAccountId'
  | 'cloudflareTokenSource' | 'cloudflareRefreshToken' | 'cloudflareTokenExpiresAt'>;
export type CloudflareCredentialRevision = { id: string; connected: boolean };
type CloudflareCredentialSnapshot = { revision: CloudflareCredentialRevision | null; pending: boolean };
type CloudflareCredentialState = {
  revision: CloudflareCredentialRevision | null;
  renewal?: { from: string | null; value: string };
  work?: { next: CloudflareCredentialRevision; value: string; renewedFrom?: string | null } | { retire: CloudflareCredentialRevision | null };
};
const CLOUDFLARE_STATE = 'cloudflareCredentialState';
const revisionKey = (bucketName: string, id: string) => `${getDeployKeysKey(bucketName)}:cloudflare:${id}`;

export type GithubDeployKeys = Pick<DeployKeys, 'githubToken' | 'githubTokenSource'
  | 'githubRefreshToken' | 'githubTokenExpiresAt' | 'githubLogin'> & { grantRevision?: string };

export async function readGithubDeployKeys(env: Env, bucketName: string, cryptoKey: CryptoKey | null, strict = false): Promise<GithubDeployKeys | null> {
  // Legacy GitHub fields are intentionally not used. Reconnect creates the new grant.
  return readCredentialValue<GithubDeployKeys>(env.KV, getGithubDeployKeysKey(bucketName), cryptoKey, strict);
}

function cloudflareFields(keys: CloudflareDeployKeys): CloudflareDeployKeys {
  const { cloudflareApiToken, cloudflareAccountId, cloudflareTokenSource, cloudflareRefreshToken, cloudflareTokenExpiresAt } = keys;
  return { cloudflareApiToken, cloudflareAccountId, cloudflareTokenSource, cloudflareRefreshToken, cloudflareTokenExpiresAt };
}

async function readCloudflareKeys(env: Env, bucketName: string, revision: CloudflareCredentialRevision | null,
  cryptoKey: CryptoKey | null, strict = false): Promise<CloudflareDeployKeys | null> {
  if (revision && !revision.connected) return null;
  const key = revision ? revisionKey(bucketName, revision.id) : getDeployKeysKey(bucketName);
  const stored = await readCredentialValue<DeployKeys>(env.KV, key, cryptoKey, strict);
  return stored?.cloudflareApiToken ? cloudflareFields(stored) : null;
}

/** Cleanup reads the committed revision inside the verified owner, without self-RPC. */
export async function readCloudflareKeysForCleanup(env: Env, bucketName: string, revision: CloudflareCredentialRevision | null): Promise<CloudflareDeployKeys | null> {
  const keys = await readCloudflareKeys(env, bucketName, revision, await getOrImportKey(env), true);
  if (revision?.connected && !keys) throw new CloudflareCredentialWriteRefused();
  return keys;
}

export async function readCloudflareCredential(env: Env, bucketName: string, cryptoKey?: CryptoKey | null) {
  const owner = cloudflareCredentialOwner(env, bucketName);
  const { revision, pending } = await owner.readOwnedCloudflareRevision(bucketName);
  const key = cryptoKey === undefined ? await getOrImportKey(env) : cryptoKey;
  const keys = await readCloudflareKeys(env, bucketName, revision, key);
  const id = revision?.id ?? null;
  if (keys && ((await owner.readOwnedCloudflareRevision(bucketName)).revision?.id ?? null) !== id) {
    return { keys: null, revision: id, pending, awaitingVisibility: true };
  }
  return { keys, revision: id, pending, awaitingVisibility: !keys && (pending || revision?.connected === true) };
}

export async function readCloudflareDeployKeys(env: Env, bucketName: string, cryptoKey?: CryptoKey | null): Promise<CloudflareDeployKeys | null> {
  return (await readCloudflareCredential(env, bucketName, cryptoKey)).keys;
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

export function cloudflareCredentialOwner(env: Env, bucketName: string) {
  return env.CONTAINER.getByName(`bucket-owner:${bucketName}`) as unknown as Pick<import('../container/index').container,
    'readOwnedCloudflareEpoch' | 'readOwnedCloudflareRevision' | 'writeOwnedCloudflareDeployKeys'
    | 'settleOwnedCloudflareDeployKeys' | 'refreshOwnedCloudflareDeployKeys' | 'disconnectOwnedCloudflareDeployKeys'>;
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

/** Legacy compatibility record: keep retired GitHub grants only for offboarding. */
async function clearLegacyCloudflareKeys(env: Env, bucketName: string): Promise<void> {
  const kvKey = getDeployKeysKey(bucketName);
  const key = await getOrImportKey(env);
  const legacy = await readCredentialValue<DeployKeys>(env.KV, kvKey, key, true);
  // Preserve marked grants for strict offboarding, even when the bearer is unusable.
  if (legacy?.githubTokenSource !== 'app' && legacy?.githubTokenSource !== 'oauth') {
    await env.KV.delete(kvKey);
    return;
  }
  if (!legacy.cloudflareApiToken) return;
  await encryptAndStore(env.KV, kvKey, {
    githubToken: legacy.githubToken, githubTokenSource: legacy.githubTokenSource,
    githubRefreshToken: legacy.githubRefreshToken, githubTokenExpiresAt: legacy.githubTokenExpiresAt, githubLogin: legacy.githubLogin,
  }, key);
}

/** Write calls run only in the bucket owner's credential queue. Reads do not wait for provider I/O. */
export class CloudflareCredentialStore {
  constructor(private readonly env: Env, private readonly owner: string,
    private readonly storage: Pick<DurableObjectStorage, 'get' | 'put'>) {}

  private async state(): Promise<CloudflareCredentialState> {
    return await this.storage.get<CloudflareCredentialState>(CLOUDFLARE_STATE) ?? { revision: null };
  }

  async snapshot(): Promise<CloudflareCredentialSnapshot> {
    const { revision, work } = await this.state();
    return { revision, pending: !!work && 'next' in work };
  }

  async settle(): Promise<CloudflareCredentialRevision | null> {
    let { revision, work, renewal } = await this.state();
    if (!work) return revision;
    if ('next' in work) {
      const key = revisionKey(this.owner, work.next.id);
      // Retry the same bytes and key, not the OAuth exchange. The committed grant remains readable until this succeeds.
      if (await this.env.KV.get(key, 'text') !== work.value) await this.env.KV.put(key, work.value);
      const retire = revision;
      revision = work.next;
      renewal = work.renewedFrom === undefined ? undefined : { from: work.renewedFrom, value: work.value };
      work = { retire };
      await this.storage.put<CloudflareCredentialState>(CLOUDFLARE_STATE, { revision, renewal, work });
    }
    if (work.retire?.connected) {
      await this.env.KV.delete(revisionKey(this.owner, work.retire.id));
    } else if (work.retire === null) {
      await clearLegacyCloudflareKeys(this.env, this.owner);
    }
    await this.storage.put<CloudflareCredentialState>(CLOUDFLARE_STATE, { revision, renewal });
    return revision;
  }

  // Only waiters for the immediately preceding revision may reuse this committed renewal.
  async reuseRenewal(expectedRevision: string | null): Promise<string | null> {
    const { revision, renewal } = await this.state();
    if (!revision?.connected || !renewal || renewal.from !== expectedRevision) return null;
    const key = await getOrImportKey(this.env);
    const json = key ? await decryptFromKV(renewal.value.slice(3), key, revisionKey(this.owner, revision.id)) : renewal.value;
    const keys = JSON.parse(json) as CloudflareDeployKeys;
    const expires = keys.cloudflareTokenExpiresAt;
    return expires == null || expires > Date.now() ? keys.cloudflareApiToken ?? null : null;
  }

  async commit(keys: CloudflareDeployKeys, renewedFrom?: string | null): Promise<void> {
    const { revision } = await this.state();
    const key = await getOrImportKey(this.env);
    // Do not discard an unreadable legacy record that may contain revocation retry data.
    if (revision === null) await readCloudflareKeys(this.env, this.owner, null, key, true);
    const next = { id: crypto.randomUUID(), connected: !!keys.cloudflareApiToken };
    if (next.connected) {
      const json = JSON.stringify(cloudflareFields(keys));
      const value = key ? await encryptForKV(json, key, revisionKey(this.owner, next.id)) : json;
      await this.storage.put<CloudflareCredentialState>(CLOUDFLARE_STATE, { revision, work: { next, value, renewedFrom } });
    } else {
      // A revoked grant is no longer usable even if deleting its old KV key is interrupted.
      await this.storage.put<CloudflareCredentialState>(CLOUDFLARE_STATE, { revision: next, work: { retire: revision } });
    }
    await this.settle();
  }
}

/** Remove the confirmed revoked grant but leave the latest Cloudflare fields intact. */
export async function clearRevokedLegacyGithubGrant(env: Env, bucketName: string, key: CryptoKey | null, token: string): Promise<void> {
  const kvKey = getDeployKeysKey(bucketName);
  const current = await readCredentialValue<DeployKeys>(env.KV, kvKey, key, true);
  if (current?.githubToken !== token) return;
  if (!current.cloudflareApiToken) return env.KV.delete(kvKey);
  await encryptAndStore(env.KV, kvKey, cloudflareFields(current), key);
}

export async function deleteOwnerDeployCredentials(env: Env, bucketName: string): Promise<void> {
  await env.KV.delete(getDeployKeysKey(bucketName));
  await env.KV.delete(getGithubDeployKeysKey(bucketName));
}
