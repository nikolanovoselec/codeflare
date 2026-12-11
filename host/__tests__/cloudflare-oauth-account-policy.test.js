import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { normalizeCloudflareAccountIds, readCloudflareOAuthAccountAllowlist, saveCloudflareOAuthAccountIds } from '../../src/lib/cloudflare-oauth-account-policy.ts';

const allowed = 'a'.repeat(32);
const denied = 'b'.repeat(32);

test('Cloudflare account policy normalizes IDs without accepting an enabled empty or malformed list', () => {
  assert.equal(normalizeCloudflareAccountIds(` ${allowed.toUpperCase()}\r\n${denied}\n${allowed} `), `${allowed}\n${denied}`);
  for (const invalid of ['', 'not-a-cloudflare-id', `${allowed} ${denied}`]) {
    assert.throws(() => normalizeCloudflareAccountIds(invalid));
  }
});

test('policy writes are immediately visible through the live D1 query and disabling removes the restriction', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec(readFileSync(new URL('../../migrations/usage/0008_cloudflare_oauth_account_policy.sql', import.meta.url), 'utf8'));
  const binding = { prepare(query) {
    const sql = sqlite.prepare(query);
    return { async first() { return sql.get() ?? null; }, async run() { return sql.run(); },
      bind(value) { return { async run() { return sql.run(value); } }; } };
  } };
  assert.equal(await readCloudflareOAuthAccountAllowlist(binding), null);
  await saveCloudflareOAuthAccountIds(binding, `${allowed}\n${denied}`);
  assert.deepEqual(await readCloudflareOAuthAccountAllowlist(binding), new Set([allowed, denied]));
  await saveCloudflareOAuthAccountIds(binding, allowed);
  await assert.rejects(saveCloudflareOAuthAccountIds(binding, 'invalid'));
  assert.deepEqual(await readCloudflareOAuthAccountAllowlist(binding), new Set([allowed]));
  await saveCloudflareOAuthAccountIds(binding, null);
  assert.equal(await readCloudflareOAuthAccountAllowlist(binding), null);
});
