import type { Env } from '../types';

const accountId = /^[a-f0-9]{32}$/;
const maxListBytes = 4096;

export function normalizeCloudflareAccountIds(value: string): string {
  const ids = value.split(/\r?\n/).map(line => line.trim().toLowerCase()).filter(Boolean);
  if (value.length > maxListBytes || !ids.length || ids.some(id => !accountId.test(id))) {
    throw new Error('Enter one 32-character Cloudflare account ID per line.');
  }
  return [...new Set(ids)].join('\n');
}

/** A direct query through the D1 binding (no replica session or isolate cache). */
export async function readCloudflareOAuthAccountIds(db: Env['USAGE_DB']): Promise<string | null> {
  const row = await db.prepare('SELECT ids FROM cloudflare_oauth_account_policy WHERE id = 1').first<{ ids: string }>();
  if (!row) return null;
  if (typeof row.ids !== 'string' || normalizeCloudflareAccountIds(row.ids) !== row.ids) throw new Error('Invalid Cloudflare account policy');
  return row.ids;
}

export async function readCloudflareOAuthAccountAllowlist(db: Env['USAGE_DB']): Promise<Set<string> | null> {
  const value = await readCloudflareOAuthAccountIds(db);
  return value === null ? null : new Set(value.split('\n'));
}

export async function saveCloudflareOAuthAccountIds(db: Env['USAGE_DB'], value: string | null): Promise<void> {
  if (value === null) await db.prepare('DELETE FROM cloudflare_oauth_account_policy WHERE id = 1').run();
  else await db.prepare('INSERT INTO cloudflare_oauth_account_policy (id, ids) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET ids = excluded.ids')
    .bind(normalizeCloudflareAccountIds(value)).run();
}

type Target = { kind: 'allow' | 'deny' | 'list-accounts' } | { kind: 'zone'; id: string };

/** Identify the account in provider-owned routing namespaces, never from a caller hint. */
export function classifyCloudflareOAuthTarget(url: URL, method: string, policy: ReadonlySet<string>): Target {
  const [, root, version, resource, id] = url.pathname.split('/');
  const denied: Target = { kind: 'deny' };
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return denied;
  if (url.hostname === 'gateway.ai.cloudflare.com') {
    return root === 'v1' && accountId.test(version ?? '') && policy.has(version) && resource ? { kind: 'allow' } : denied;
  }
  if (url.hostname !== 'api.cloudflare.com' || root !== 'client' || version !== 'v4') return denied;
  if (resource === 'accounts') {
    if (method === 'GET' && url.pathname === '/client/v4/accounts') return { kind: 'list-accounts' };
    return id && accountId.test(id) && policy.has(id) ? { kind: 'allow' } : denied;
  }
  if (resource === 'zones') {
    if (id && accountId.test(id)) return { kind: 'zone', id };
    const accounts = url.searchParams.getAll('account.id');
    if (method === 'GET' && url.pathname === '/client/v4/zones' && accounts.length === 1 && policy.has(accounts[0])
      && [...url.searchParams.keys()].every(key => ['account.id', 'page', 'per_page', 'name'].includes(key))) return { kind: 'allow' };
  }
  return denied;
}