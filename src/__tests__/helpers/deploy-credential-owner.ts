import type { Env } from '../../types';
import { persistCloudflareDeployKeys, type CloudflareCredentialRevision, type CloudflareDeployKeys } from '../../lib/deploy-credentials';

const revisionsByKv = new WeakMap<Env['KV'], Map<string, CloudflareCredentialRevision>>();

/** Transport stub for credential tests; cleanup tests use the real bucket owner. */
export function withDeployCredentialOwner(kv: Env['KV'], overrides: Partial<Env> = {}): Env {
  const revisions = revisionsByKv.get(kv) ?? new Map<string, CloudflareCredentialRevision>();
  revisionsByKv.set(kv, revisions);
  const env = { KV: kv, ...overrides } as Env;
  env.CONTAINER = {
    getByName: () => ({
      readOwnedCloudflareEpoch: async () => 'test-epoch',
      readOwnedCloudflareRevision: async (owner: string) => revisions.get(owner) ?? null,
      async writeOwnedCloudflareDeployKeys(owner: string, keys: CloudflareDeployKeys, _expectedEpoch?: string, expectedRevision?: string | null) {
        if (expectedRevision !== undefined && expectedRevision !== (revisions.get(owner)?.id ?? null)) return false;
        const id = crypto.randomUUID();
        await persistCloudflareDeployKeys(env, owner, keys, id);
        revisions.set(owner, { id, connected: !!keys.cloudflareApiToken });
        return true;
      },
    }),
  } as unknown as Env['CONTAINER'];
  return env;
}
