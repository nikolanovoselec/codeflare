import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildBrowserRunAttach } from '../../scripts/browser-run-attach.mjs';

const env = { CLOUDFLARE_ACCOUNT_ID: 'abc123', CLOUDFLARE_API_TOKEN: 'managed-placeholder' };
const id = 'browser-test-01';

test('uses the named Browser Run session and never the generic acquire endpoint', () => {
  const [endpoint, headers] = buildBrowserRunAttach([id], env);
  assert.equal(endpoint, '--wsEndpoint=wss://api.cloudflare.com/client/v4/accounts/abc123/browser-rendering/devtools/browser/browser-test-01');
  assert.deepEqual(JSON.parse(headers.slice('--wsHeaders='.length)), { Authorization: 'Bearer managed-placeholder' });
});

test('rejects missing or ambiguous browser IDs and endpoint overrides before launch', () => {
  for (const args of [[], [''], ['../browser'], ['browser?keep_alive=1'], ['%2F'], [id, '--wsEndpoint=wss://other.example/']]) {
    assert.throws(() => buildBrowserRunAttach(args, env), /exactly one Browser Run session ID/);
  }
});

test('requires the configured browser account and credential', () => {
  assert.throws(() => buildBrowserRunAttach([id], { ...env, CLOUDFLARE_ACCOUNT_ID: 'abc/path' }), /account and credential/);
  assert.throws(() => buildBrowserRunAttach([id], { ...env, CLOUDFLARE_API_TOKEN: '' }), /account and credential/);
});
