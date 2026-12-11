import { mockCloudflareOAuthAccountPolicy } from './mock-cloudflare-oauth-account-policy';
import type { Env } from '../../types';
import { refreshCloudflareDeployKeys, revokeCloudflareConnection } from '../../lib/cloudflare-token';
import { CloudflareCredentialStore, CloudflareCredentialWriteRefused, readCloudflareKeysForCleanup, type CloudflareDeployKeys } from '../../lib/deploy-credentials';

const statesByKv = new WeakMap<Env['KV'], Map<string, unknown>>();

const writesByKv = new WeakMap<Env['KV'], Map<string, Promise<unknown>>>();
function queueWrite<T>(kv: Env['KV'], owner: string, operation: () => Promise<T>): Promise<T> {
  const writes = writesByKv.get(kv) ?? new Map<string, Promise<unknown>>();
  writesByKv.set(kv, writes);
  const next = Promise.resolve(writes.get(owner)).catch(() => {}).then(operation);
  writes.set(owner, next);
  return next;
}

/** Transport stub for credential tests; cleanup tests use the real bucket owner. */
export function withDeployCredentialOwner(kv: Env['KV'], overrides: Partial<Env> = {}, onWrite?: () => void): Env {
  const states = statesByKv.get(kv) ?? new Map<string, unknown>();
  statesByKv.set(kv, states);
  const env = { KV: kv, USAGE_DB: mockCloudflareOAuthAccountPolicy().db, ...overrides } as Env;
  const storeFor = (owner: string) => new CloudflareCredentialStore(env, owner, {
    get: async (key: string) => states.get(`${owner}:${key}`),
    put: async (key: string, value: unknown) => { states.set(`${owner}:${key}`, value); },
  } as Pick<DurableObjectStorage, 'get' | 'put'>);
  env.CONTAINER = {
    getByName: () => ({
      readOwnedCloudflareEpoch: async () => 'test-epoch',
      readOwnedCloudflareRevision: (owner: string) => storeFor(owner).snapshot(),
      writeOwnedCloudflareDeployKeys(owner: string, keys: CloudflareDeployKeys, _expectedEpoch?: string, expectedRevision?: string | null) {
        onWrite?.();
        return queueWrite(kv, owner, async () => {
          const store = storeFor(owner);
          const revision = await store.settle();
          if (expectedRevision !== undefined && expectedRevision !== (revision?.id ?? null)) return false;
          await store.commit(keys);
          return true;
        });
      },
      settleOwnedCloudflareDeployKeys(owner: string) {
        return queueWrite(kv, owner, async () => {
          try { await storeFor(owner).settle(); return true; }
          catch { return false; }
        });
      },
      refreshOwnedCloudflareDeployKeys(owner: string, expectedRevision: string | null) {
        return queueWrite(kv, owner, async () => {
          const store = storeFor(owner);
          const revision = await store.settle();
          if (expectedRevision !== (revision?.id ?? null)) return store.reuseRenewal(expectedRevision);
          const keys = await readCloudflareKeysForCleanup(env, owner, revision);
          const next = keys && await refreshCloudflareDeployKeys(env, keys);
          if (!next?.cloudflareApiToken) return null;
          await store.commit(next, expectedRevision);
          return next.cloudflareApiToken;
        });
      },
      disconnectOwnedCloudflareDeployKeys(owner: string) {
        return queueWrite(kv, owner, async () => {
          try {
            const store = storeFor(owner);
            const keys = await readCloudflareKeysForCleanup(env, owner, await store.settle());
            if (keys) { await revokeCloudflareConnection(env, keys); await store.commit({}); }
            return true;
          } catch (error) {
            if (error instanceof CloudflareCredentialWriteRefused) return false;
            throw error;
          }
        });
      },
    }),
  } as unknown as Env['CONTAINER'];
  return env;
}
