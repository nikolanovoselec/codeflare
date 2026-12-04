import type { Env } from '../../types';
import { persistCloudflareDeployKeys, type CloudflareDeployKeys } from '../../lib/deploy-credentials';

/** Transport stub for credential tests; cleanup tests use the real bucket owner. */
export function withDeployCredentialOwner(kv: Env['KV'], overrides: Partial<Env> = {}): Env {
  const env = { KV: kv, ...overrides } as Env;
  env.CONTAINER = {
    getByName: () => ({
      readOwnedCloudflareEpoch: async () => 'test-epoch',
      async writeOwnedCloudflareDeployKeys(owner: string, keys: CloudflareDeployKeys) {
        await persistCloudflareDeployKeys(env, owner, keys);
        return true;
      },
    }),
  } as unknown as Env['CONTAINER'];
  return env;
}
