import type { Env } from '../../types';

export function mockCloudflareOAuthAccountPolicy(initial: string | null = null) {
  let ids = initial;
  const db = {
    prepare(statement: string) {
      if (!statement.includes('cloudflare_oauth_account_policy')) throw new Error('Unexpected D1 operation');
      const op = statement.split(' ', 1)[0];
      return {
        async first() { return ids === null ? null : { ids }; },
        async run() { if (op === 'DELETE') ids = null; return { success: true }; },
        bind(value: string) {
          return { async run() { if (op === 'INSERT') ids = value; return { success: true }; } };
        },
      };
    },
  } as unknown as Env['USAGE_DB'];
  return { db, set(value: string | null) { ids = value; } };
}
