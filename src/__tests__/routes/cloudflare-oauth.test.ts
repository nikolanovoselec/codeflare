import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import type { Env, DeployKeys } from '../../types';
import { withDeployCredentialOwner } from '../helpers/deploy-credential-owner';
import { mockCloudflareOAuthAccountPolicy } from '../helpers/mock-cloudflare-oauth-account-policy';
import { createMockKV } from '../helpers/mock-kv';
import { AppError } from '../../lib/error-types';
import { readCloudflareDeployKeys } from '../../lib/deploy-credentials';

const { logError } = vi.hoisted(() => ({ logError: vi.fn() }));
vi.mock('../../lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), error: logError, debug: vi.fn(), warn: vi.fn() }),
}));

// authMiddleware (api routes) + the callback both re-derive identity via this.
vi.mock('../../lib/access', () => ({
  authenticateRequest: vi.fn(async () => ({
    user: { email: 'u@example.com', authenticated: true, role: 'user' },
    bucketName: 'test-bucket',
  })),
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

import cloudflareRoutes from '../../routes/cloudflare';
import cloudflareAuthRoutes from '../../routes/cloudflare-auth';
import { authenticateRequest } from '../../lib/access';
import { signOauthState } from '../../lib/oauth-state';
import { SETUP_KEYS } from '../../lib/kv-keys';

const KEY = 'deploy-keys:test-bucket';
const STATE_SECRET = 'state-secret';
/** Plain non-enterprise, non-advanced env (the decoupled-gate case). */
const DEFAULT_ENV: Partial<Env> = { OAUTH_JWT_SECRET: STATE_SECRET };

let mockKV: ReturnType<typeof createMockKV>;
const readGrant = () => readCloudflareDeployKeys(withDeployCredentialOwner(mockKV as unknown as Env['KV']), 'test-bucket');

function createTestApp(env: Partial<Env>, onWrite?: () => void) {
  const app = new Hono<{ Bindings: Env }>();
  app.onError((err, c) => {
    if (err instanceof AppError) return c.json(err.toJSON(), err.statusCode as never);
    return c.json({ error: 'Unexpected error' }, 500);
  });
  app.use('*', async (c, next) => {
    c.env = withDeployCredentialOwner(mockKV as unknown as Env['KV'], env, onWrite);
    return next();
  });
  app.route('/api/cloudflare', cloudflareRoutes);
  app.route('/auth/cloudflare', cloudflareAuthRoutes);
  return app;
}
function ok(json: unknown) {
  return { ok: true, status: 200, json: async () => json };
}
function configureClient() {
  mockKV.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID, 'cf-cid');
  mockKV.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET, JSON.stringify({ secret: 'cf-sec' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockKV = createMockKV();
  vi.mocked(authenticateRequest).mockResolvedValue({
    user: { email: 'u@example.com', authenticated: true, role: 'user' },
    bucketName: 'test-bucket',
  });
});

describe.each([
  ['default', {}], ['enterprise', { ENTERPRISE_MODE: 'active' }],
] as const)('REQ-AGENT-064: %s owner OAuth lifecycle', (_mode, overrides) => {
  const BASE_ENV: Partial<Env> = { ...DEFAULT_ENV, ...overrides };

// ─── GET /connect (NOT tier-gated — the decoupling invariant) ────────────────

// REQ-AGENT-064: Connect to Cloudflare via OAuth
describe('GET /api/cloudflare/connect', () => {
  it('redirects to the Cloudflare consent endpoint with a state param for a plain authed user', async () => {
    configureClient();
    const res = await createTestApp(BASE_ENV).request('/api/cloudflare/connect');
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!);
    expect(`${loc.origin}${loc.pathname}`).toBe('https://dash.cloudflare.com/oauth2/auth');
    expect(loc.searchParams.get('state')).toBeTruthy();
    expect(loc.searchParams.get('client_id')).toBe('cf-cid');
    expect(loc.searchParams.get('scope')).toContain('offline_access');
  });

  it('503s when no OAuth client is configured', async () => {
    const res = await createTestApp(BASE_ENV).request('/api/cloudflare/connect');
    expect(res.status).toBe(503);
    expect((await res.json() as Record<string, unknown>).code).toBe('CLOUDFLARE_NOT_CONFIGURED');
  });

  it('REQ-SETUP-030: uses only the saved Cloudflare scopes for Connect and reports custom mode', async () => {
    configureClient();
    await mockKV.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CUSTOM_SCOPES, 'workers-scripts.edit\nzone.read');
    const app = createTestApp(BASE_ENV);
    const response = await app.request('/api/cloudflare/connect?tier=advanced&scope=workers-scripts.admin');
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get('location')!).searchParams.get('scope')).toBe('workers-scripts.edit zone.read');
    const status = await (await app.request('/api/cloudflare/status')).json();
    expect(status).toMatchObject({ customScopesEnabled: true });
    expect(JSON.stringify(status)).not.toContain('workers-scripts.edit');
  });

  it('REQ-AGENT-064 AC5: requests Workers Admin, Analytics read and offline access in every Cloudflare tier', async () => {
    configureClient();
    const locations = await Promise.all(
      ['minimal', 'recommended', 'advanced'].map(async (tier) => new URL(
        (await createTestApp(BASE_ENV).request(`/api/cloudflare/connect?tier=${tier}`)).headers.get('location')!,
      )),
    );

    for (const location of locations) {
      const scopes = location.searchParams.get('scope')!.split(' ');
      expect(scopes).toContain('workers-scripts.admin');
      expect(scopes).not.toContain('workers-scripts.write');
      expect(scopes).toContain('analytics.read');
      expect(scopes).toContain('offline_access');
    }
    expect(locations[2].searchParams.get('scope')).toContain('ai.write');
    expect(locations[0].searchParams.get('scope')).not.toContain('ai.write');
  });
});

// ─── GET /status ─────────────────────────────────────────────────────────────

describe('GET /api/cloudflare/status', () => {
  it('reports configured=false + not connected when unconfigured', async () => {
    const body = await (await createTestApp(BASE_ENV).request('/api/cloudflare/status')).json() as Record<string, unknown>;
    expect(body.configured).toBe(false);
    expect(body.connected).toBe(false);
  });

  it('reports configured but not connected until this owner grants access', async () => {
    configureClient();
    mockKV._set('deploy-keys:foreign-bucket', { cloudflareApiToken: 'foreign-token', cloudflareAccountId: 'foreign-account' });
    const response = await createTestApp(BASE_ENV).request('/api/cloudflare/status');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ configured: true, connected: false });
  });

  it('reports connected + accountId + source when a token with an account exists', async () => {
    configureClient();
    mockKV._set(KEY, { cloudflareApiToken: 'cf', cloudflareTokenSource: 'oauth', cloudflareAccountId: 'a1' } satisfies DeployKeys);
    const body = await (await createTestApp(BASE_ENV).request('/api/cloudflare/status')).json() as Record<string, unknown>;
    expect(body.configured).toBe(true);
    expect(body.connected).toBe(true);
    expect(body.accountId).toBe('a1');
    expect(body.source).toBe('oauth');
  });

  it('surfaces the accessible accounts when connected without a selected account', async () => {
    configureClient();
    mockKV._set(KEY, { cloudflareApiToken: 'cf', cloudflareTokenSource: 'oauth' } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce(ok({ success: true, result: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }));
    const body = await (await createTestApp(BASE_ENV).request('/api/cloudflare/status')).json() as Record<string, unknown>;
    expect(body.connected).toBe(true);
    expect(body.accountId ?? null).toBeNull();
    expect(body.accounts).toHaveLength(2);
  });
});

// ─── POST /account ───────────────────────────────────────────────────────────

describe('POST /api/cloudflare/account', () => {
  it('persists a valid account selection', async () => {
    mockKV._set(KEY, { cloudflareApiToken: 'cf', cloudflareTokenSource: 'oauth' } satisfies DeployKeys);
    mockFetch.mockResolvedValue(ok({ success: true, result: [{ id: 'a', name: 'A' }] }));
    const res = await createTestApp(BASE_ENV).request('/api/cloudflare/account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'a' }),
    });
    expect(res.status).toBe(200);
    expect((await readGrant())?.cloudflareAccountId).toBe('a');
  });

  it('400s for an account the token cannot access', async () => {
    mockKV._set(KEY, { cloudflareApiToken: 'cf', cloudflareTokenSource: 'oauth' } satisfies DeployKeys);
    mockFetch.mockResolvedValue(ok({ success: true, result: [{ id: 'a', name: 'A' }] }));
    const res = await createTestApp(BASE_ENV).request('/api/cloudflare/account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: 'nope' }),
    });
    expect(res.status).toBe(400);
  });
});

// ─── POST /disconnect ────────────────────────────────────────────────────────

describe('POST /api/cloudflare/disconnect', () => {
  it('clears the stored cloudflare fields', async () => {
    configureClient();
    mockKV._set(KEY, { cloudflareApiToken: 'cf', cloudflareTokenSource: 'oauth' } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce(ok({}));
    const res = await createTestApp(BASE_ENV).request('/api/cloudflare/disconnect', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await readGrant()).toBeNull();
  });

  it('REQ-AGENT-018: failed revocation does not disconnect the saved grant', async () => {
    configureClient();
    mockKV._set(KEY, { cloudflareApiToken: 'cf-old', cloudflareTokenSource: 'oauth' } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce({ ok: false, status: 503 });
    const app = createTestApp(BASE_ENV);
    const disconnect = await app.request('/api/cloudflare/disconnect', { method: 'POST' });
    expect(disconnect.ok).toBe(false);
    expect(await (await app.request('/api/cloudflare/status')).json()).toMatchObject({ connected: true });
    expect(await readGrant()).toMatchObject({ cloudflareApiToken: 'cf-old' });
  });

  it('REQ-AGENT-018: a late Disconnect leaves a newer authorization connected', async () => {
    configureClient();
    mockKV._set(KEY, { cloudflareApiToken: 'cf-old', cloudflareTokenSource: 'oauth' } satisfies DeployKeys);
    let release!: () => void;
    let started!: () => void;
    const revokeStarted = new Promise<void>(resolve => { started = resolve; });
    const revokeReleased = new Promise<void>(resolve => { release = resolve; });
    mockFetch.mockImplementationOnce(async () => { started(); await revokeReleased; return ok({}); });
    let reachedWrite!: () => void;
    const write = new Promise<void>(resolve => { reachedWrite = resolve; });
    const app = createTestApp(BASE_ENV, reachedWrite);
    const disconnect = app.request('/api/cloudflare/disconnect', { method: 'POST' });
    await revokeStarted;
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'cf-replacement', expires_in: 3600 }))
      .mockResolvedValueOnce(ok({ success: true, result: [{ id: 'new-account', name: 'New' }] }));
    const state = await signOauthState(STATE_SECRET, 'test-bucket');
    const callback = app.request(`/auth/cloudflare/connect/callback?code=replacement&state=${encodeURIComponent(state)}`);
    try { expect(await Promise.race([write.then(() => 'write'), Promise.resolve(callback).then(() => 'response')])).toBe('write'); }
    finally { release(); }
    expect((await disconnect).ok).toBe(true);
    expect((await callback).headers.get('location')).toContain('cloudflare=connected');
    expect(await (await app.request('/api/cloudflare/status')).json()).toMatchObject({ connected: true, accountId: 'new-account' });
    expect(await readGrant()).toMatchObject({ cloudflareApiToken: 'cf-replacement' });
  });

  it('REQ-AGENT-018: status does not claim disconnected before the new authorization is visible in KV', async () => {
    configureClient();
    const state = await signOauthState(STATE_SECRET, 'test-bucket');
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'cf-new', expires_in: 3600 }))
      .mockResolvedValueOnce(ok({ success: true, result: [{ id: 'new-account', name: 'New' }] }));
    const app = createTestApp(BASE_ENV);
    const callback = await app.request(`/auth/cloudflare/connect/callback?code=new&state=${encodeURIComponent(state)}`);
    expect(callback.headers.get('location')).toContain('cloudflare=connected');
    const read = mockKV.get.getMockImplementation()!;
    mockKV.get.mockImplementation((key, type) => key.startsWith(`${KEY}:cloudflare:`) ? Promise.resolve(null) : read(key, type));
    expect((await app.request('/api/cloudflare/status')).status).toBe(503);
    mockKV.get.mockImplementation(read);
    expect(await (await app.request('/api/cloudflare/status')).json()).toMatchObject({ connected: true, accountId: 'new-account' });
  });

  it('REQ-AGENT-018: confirmed Disconnect stays disconnected when KV serves the previous grant', async () => {
    configureClient();
    const previous = { cloudflareApiToken: 'cf-old', cloudflareTokenSource: 'oauth', cloudflareAccountId: 'old-account' } satisfies DeployKeys;
    mockKV._set(KEY, previous);
    mockFetch.mockResolvedValueOnce(ok({}));
    const app = createTestApp(BASE_ENV);
    const disconnect = await app.request('/api/cloudflare/disconnect', { method: 'POST' });
    expect(disconnect.status).toBe(200);
    expect(await disconnect.json()).toEqual({ success: true });
    expect(await readGrant()).toBeNull();

    const read = mockKV.get.getMockImplementation()!;
    mockKV.get.mockImplementation((key, type) => key === KEY
      ? Promise.resolve(type === 'json' ? previous : JSON.stringify(previous))
      : read(key, type));
    const status = await app.request('/api/cloudflare/status');
    expect(status.status).toBe(200);
    expect(await status.json()).toMatchObject({ connected: false });
  });
});

// ─── GET /auth/cloudflare/connect/callback ───────────────────────────────────

describe('GET /auth/cloudflare/connect/callback', () => {
  async function validState() {
    return signOauthState(STATE_SECRET, 'test-bucket');
  }

  it('REQ-SETUP-031: filters mixed grants, preserves a prior grant on rejection and enforces a changed account policy', async () => {
    configureClient();
    const allowed = { id: 'a'.repeat(32), name: 'Approved' };
    const personal = { id: 'b'.repeat(32), name: 'Personal' };
    const replacement = { id: 'c'.repeat(32), name: 'Replacement' };
    const policy = mockCloudflareOAuthAccountPolicy(allowed.id);
    const app = createTestApp({ ...BASE_ENV, USAGE_DB: policy.db });
    const connect = async () => app.request(`/auth/cloudflare/connect/callback?code=received&state=${encodeURIComponent(await validState())}`);
    const select = (accountId: string) => app.request('/api/cloudflare/account', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId }) });
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'approved-grant', expires_in: 3600 }))
      .mockResolvedValueOnce(ok({ success: true, result: [allowed, personal] }));
    expect((await connect()).headers.get('location')).toContain('cloudflare=connected');
    expect(await readGrant()).toMatchObject({ cloudflareApiToken: 'approved-grant', cloudflareAccountId: allowed.id });
    expect((await select(personal.id)).status).toBe(400);
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'personal-grant', expires_in: 3600 }))
      .mockResolvedValueOnce(ok({ success: true, result: [personal] }))
      .mockResolvedValueOnce(ok({}));
    expect(new URL((await connect()).headers.get('location')!).search).toBe('?cloudflare=account-not-allowed');
    expect(await readGrant()).toMatchObject({ cloudflareApiToken: 'approved-grant', cloudflareAccountId: allowed.id });
    policy.set(replacement.id);
    mockFetch.mockResolvedValueOnce(ok({ success: true, result: [allowed, personal, replacement] }));
    const status = await (await app.request('/api/cloudflare/status')).json();
    expect(status).toMatchObject({ connected: true, accounts: [replacement] });
    expect(status).not.toHaveProperty('accountId');
  });

  it('REQ-AGENT-018: an unconfirmed first grant does not report connected or disconnected', async () => {
    configureClient();
    const state = await validState();
    const put = mockKV.put.getMockImplementation()!;
    mockKV.put.mockImplementation(async (key, value, options) => {
      if (key.startsWith(`${KEY}:cloudflare:`)) throw new Error('KV write unavailable');
      await put(key, value, options);
    });
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'cf-unconfirmed', expires_in: 3600 }))
      .mockResolvedValueOnce(ok({ success: true, result: [{ id: 'new-account', name: 'New' }] }));
    const app = createTestApp(BASE_ENV);
    const callback = await app.request(`/auth/cloudflare/connect/callback?code=new&state=${encodeURIComponent(state)}`);
    expect(callback.headers.get('location')).toContain('cloudflare=error');
    expect((await app.request('/api/cloudflare/status')).status).toBe(503);
    expect(await readGrant()).toBeNull();
    mockKV.put.mockImplementation(put);
    expect(await (await app.request('/api/cloudflare/status')).json()).toMatchObject({ connected: true, accountId: 'new-account' });
    expect(mockFetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/oauth2/token', '/client/v4/accounts']);
  });

  it('OAuth callback diagnostics exclude provider text, the code, and state', async () => {
    configureClient();
    const state = await validState();
    const code = 'synthetic-private-code';
    mockFetch.mockResolvedValueOnce({ ok: false, status: 400,
      json: async () => ({ error: 'invalid_grant', error_description: `Rejected ${code} ${state}` }) });
    const response = await createTestApp(BASE_ENV).request(
      `/auth/cloudflare/connect/callback?code=${code}&state=${encodeURIComponent(state)}`,
    );
    expect(response.headers.get('location')).toContain('cloudflare=error');
    expect(logError.mock.calls.flat()).toContainEqual({ outcome: 'token_exchange_failed', providerCode: 'invalid_grant', providerStatus: 400 });
    const logs = JSON.stringify(logError.mock.calls, (_key, value) => value instanceof Error ? value.message : value);
    expect(logs).not.toContain(code);
    expect(logs).not.toContain(state);
  });

  it('exchanges the code, stores an oauth token + auto-selected account, redirects connected', async () => {
    configureClient();
    const state = await validState();
    mockKV._set('deploy-keys:foreign-bucket', { cloudflareApiToken: 'foreign-existing' });
    const foreign = await mockKV.get('deploy-keys:foreign-bucket');
    mockFetch
      .mockResolvedValueOnce(ok({ access_token: 'cf_t', refresh_token: 'cf_r', expires_in: 3_600 }))
      .mockResolvedValueOnce(ok({ success: true, result: [{ id: 'only', name: 'Only' }] }));

    const res = await createTestApp(BASE_ENV).request(
      `/auth/cloudflare/connect/callback?code=abc&state=${encodeURIComponent(state)}`,
    );

    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('cloudflare=connected');
    const raw = (await readGrant())!;
    expect(raw.cloudflareApiToken).toBe('cf_t');
    expect(raw.cloudflareTokenSource).toBe('oauth');
    expect(raw.cloudflareAccountId).toBe('only');
    expect(raw.cloudflareRefreshToken).toBe('cf_r');
    expect(await mockKV.get('deploy-keys:foreign-bucket')).toBe(foreign);
  });

  it.each(['connected', 'select-account', 'denied'])('REQ-AUTH-015: Cloudflare returns to Guided Setup for %s', async outcome => {
    configureClient();
    const app = createTestApp(BASE_ENV);
    const start = await app.request('/api/cloudflare/connect?from=onboarding&tier=recommended');
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const query = new URLSearchParams({ state });
    if (outcome === 'denied') query.set('error', 'access_denied');
    else {
      query.set('code', 'new');
      const accounts = [{ id: 'a', name: 'A' }];
      if (outcome === 'select-account') accounts.push({ id: 'b', name: 'B' });
      mockFetch.mockResolvedValueOnce(ok({ access_token: 'cf_t', refresh_token: 'cf_r', expires_in: 3600 }))
        .mockResolvedValueOnce(ok({ success: true, result: accounts }));
    }
    const result = await app.request(`/auth/cloudflare/connect/callback?${query}`);
    const location = new URL(result.headers.get('location')!);
    expect(location.pathname).toBe('/app/onboarding');
    expect(location.search).toBe(`?cloudflare=${outcome}`);
  });

  it('redirects to account selection when several accounts are accessible', async () => {
    configureClient();
    const state = await validState();
    mockFetch
      .mockResolvedValueOnce(ok({ access_token: 'cf_t', refresh_token: 'cf_r', expires_in: 3_600 }))
      .mockResolvedValueOnce(ok({ success: true, result: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }));

    const res = await createTestApp(BASE_ENV).request(
      `/auth/cloudflare/connect/callback?code=abc&state=${encodeURIComponent(state)}`,
    );

    expect(res.headers.get('location')).toContain('cloudflare=select-account');
  });

  it.each([
    ['b', 'connected', 'b'],
    ['inaccessible', 'select-account', undefined],
  ] as const)('REQ-AGENT-064 AC3: reauthorization routes and reports the account for a prior selection of %s', async (previous, outcome, selected) => {
    configureClient();
    const state = await validState();
    const accounts = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
    const replacementAccounts = (url: string, init: RequestInit) => {
      if (new Headers(init.headers).get('Authorization') !== 'Bearer replacement') return { ok: false, status: 403 };
      const page = Number(new URL(url).searchParams.get('page') ?? '1');
      return ok({ success: true, result: [accounts[page - 1]],
        result_info: { page, per_page: 1, count: 1, total_count: accounts.length } });
    };
    mockKV._set(KEY, { cloudflareApiToken: 'old-token', cloudflareTokenSource: 'oauth', cloudflareAccountId: previous } satisfies DeployKeys);
    mockFetch
      .mockResolvedValueOnce(ok({ access_token: 'replacement', refresh_token: 'new-refresh', expires_in: 3_600 }))
      .mockImplementationOnce(replacementAccounts).mockImplementationOnce(replacementAccounts);
    const app = createTestApp(BASE_ENV);
    const callback = await app.request(`/auth/cloudflare/connect/callback?code=abc&state=${encodeURIComponent(state)}`);
    expect(callback.status).toBe(302);
    expect(callback.headers.get('location')).toContain(`cloudflare=${outcome}`);

    if (!selected) mockFetch.mockImplementationOnce(replacementAccounts).mockImplementationOnce(replacementAccounts);
    const status = await app.request('/api/cloudflare/status');
    expect(status.status).toBe(200);
    const connected = { configured: true, connected: true, source: 'oauth' };
    expect(await status.json()).toEqual(selected ? { ...connected, accountId: selected } : { ...connected, accounts });

    mockFetch.mockImplementationOnce(replacementAccounts).mockImplementationOnce(replacementAccounts);
    const accountId = selected ?? 'b';
    const pick = await app.request('/api/cloudflare/account', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accountId }) });
    expect(pick.status).toBe(200);
    expect(await (await app.request('/api/cloudflare/status')).json()).toEqual({ ...connected, accountId });
  });

  it.each([
    ['an unavailable lookup', 'error', [{ ok: false, status: 503 }]],
    ['an incomplete account list', 'error', [
      ok({ success: true, result: [{ id: 'a', name: 'A' }], result_info: { page: 1, per_page: 1, total_count: 2 } }),
      ok({ success: true, result: [], result_info: { page: 2, per_page: 1, total_count: 2 } }),
    ]],
    ['pagination without a completion bound', 'error', [
      ok({ success: true, result: [{ id: 'a', name: 'A' }], result_info: { page: 1, count: 1 } }),
    ]],
    ['page lengths that add up but do not match the page size', 'error', [
      ok({ success: true, result: [{ id: 'a', name: 'A' }], result_info: { page: 1, per_page: 2, total_count: 3 } }),
      ok({ success: true, result: [{ id: 'b', name: 'B' }, { id: 'c', name: 'C' }], result_info: { page: 2, per_page: 2, total_count: 3 } }),
    ]],
    ['no accessible accounts', 'no-accounts', [ok({ success: true, result: [] })]],
  ] as const)('REQ-AGENT-239 AC2/3: %s leaves the existing grant usable', async (_scenario, outcome, pages) => {
    configureClient();
    mockKV._set(KEY, { cloudflareApiToken: 'old-token', cloudflareTokenSource: 'oauth', cloudflareAccountId: 'old-account' } satisfies DeployKeys);
    const pendingPages = [...pages];
    const revoked: string[] = [];
    mockFetch.mockImplementation(async (input: string, init?: RequestInit) => {
      const path = new URL(input).pathname;
      if (path === '/oauth2/token') return ok({ access_token: 'replacement', refresh_token: 'new-refresh', expires_in: 3_600 });
      if (path === '/client/v4/accounts') return pendingPages.shift();
      if (path === '/oauth2/revoke') {
        revoked.push(new URLSearchParams(String(init?.body)).get('token')!);
        return { ok: false, status: 503 }; // Cleanup failure must not change the callback result.
      }
      throw new Error('Unexpected provider request');
    });
    const app = createTestApp(BASE_ENV);
    const state = await validState();
    const callback = await app.request(`/auth/cloudflare/connect/callback?code=abc&state=${encodeURIComponent(state)}`);
    expect(revoked).toEqual(['new-refresh']);
    mockFetch.mockReset();
    expect(callback.status).toBe(302);
    expect(new URL(callback.headers.get('location')!).searchParams.get('cloudflare')).toBe(outcome);
    expect(await (await app.request('/api/cloudflare/status')).json()).toEqual({
      configured: true, connected: true, source: 'oauth', accountId: 'old-account',
    });

    mockFetch.mockImplementationOnce((_url: string, init: RequestInit) =>
      new Headers(init.headers).get('Authorization') === 'Bearer old-token'
        ? ok({ success: true, result: [{ id: 'old-account', name: 'Old account' }] })
        : { ok: false, status: 403 });
    const pick = await app.request('/api/cloudflare/account', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accountId: 'old-account' }) });
    expect(pick.status).toBe(200);
  });

  it('redirects expired on an invalid state and never exchanges a code', async () => {
    configureClient();
    const res = await createTestApp(BASE_ENV).request(
      '/auth/cloudflare/connect/callback?code=abc&state=forged.0.bad',
    );
    expect(res.headers.get('location')).toContain('cloudflare=expired');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('REQ-AGENT-239: scope rejection returns only the safe outcome and leaves the saved grant intact', async () => {
    configureClient();
    const saved = { cloudflareApiToken: 'existing-token', cloudflareTokenSource: 'oauth', cloudflareAccountId: 'saved' } satisfies DeployKeys;
    mockKV._set(KEY, saved);
    const state = await validState();
    const code = 'synthetic-private-code';
    const detail = 'synthetic-untrusted-provider-description';
    const query = new URLSearchParams({ error: 'invalid_scope', error_description: detail, code, state });
    const response = await createTestApp(BASE_ENV).request(`/auth/cloudflare/connect/callback?${query}`);
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get('location')!).search).toBe('?cloudflare=invalid-scope');
    expect(await readGrant()).toMatchObject(saved);
    expect(mockFetch).not.toHaveBeenCalled();
    const logs = JSON.stringify(logError.mock.calls);
    for (const privateValue of [state, code, detail, saved.cloudflareApiToken]) expect(logs).not.toContain(privateValue);
  });

  it('REQ-AGENT-239: token exchange scope rejection preserves the grant and returns only safe detail', async () => {
    configureClient();
    const saved = { cloudflareApiToken: 'existing-token', cloudflareTokenSource: 'oauth', cloudflareAccountId: 'saved' } satisfies DeployKeys;
    mockKV._set(KEY, saved);
    const state = await validState(), code = 'synthetic-exchange-code', detail = 'synthetic-provider-description';
    mockFetch.mockResolvedValueOnce(Response.json({ error: 'invalid_scope', error_description: detail }, { status: 400 }));
    const r = await createTestApp(BASE_ENV).request(`/auth/cloudflare/connect/callback?${new URLSearchParams({ code, state })}`);
    expect(new URL(r.headers.get('location')!).search).toBe('?cloudflare=invalid-scope');
    expect(await readGrant()).toMatchObject(saved);
    expect(logError.mock.calls.flat()).toContainEqual(expect.objectContaining({ providerCode: 'invalid_scope' }));
    for (const value of [state, code, detail, saved.cloudflareApiToken]) expect(JSON.stringify(logError.mock.calls)).not.toContain(value);
  });

  it('redirects denied when the user declines at Cloudflare', async () => {
    configureClient();
    const res = await createTestApp(BASE_ENV).request('/auth/cloudflare/connect/callback?error=access_denied');
    expect(res.headers.get('location')).toContain('cloudflare=denied');
  });

  it.each([
    ['temporarily_unavailable', 'provider-unavailable'],
    ['server_error', 'error'],
  ])('returns only the safe outcome for provider error %s before exchange', async (error, outcome) => {
    configureClient();
    const query = new URLSearchParams({ error, error_description: 'private-provider-details' });
    const res = await createTestApp(BASE_ENV).request(`/auth/cloudflare/connect/callback?${query}`);
    expect(new URL(res.headers.get('location')!).search).toBe(`?cloudflare=${outcome}`);
  });

  it('returns the provider outage outcome after a failed exchange without replacing the saved grant', async () => {
    configureClient();
    const saved = { cloudflareApiToken: 'existing-token', cloudflareTokenSource: 'oauth', cloudflareAccountId: 'saved' } satisfies DeployKeys;
    mockKV._set(KEY, saved);
    const query = new URLSearchParams({ code: 'private-code', state: await validState() });
    mockFetch.mockResolvedValueOnce(Response.json({ error: 'temporarily_unavailable', error_description: 'private-provider-details' }, { status: 503 }));
    const res = await createTestApp(BASE_ENV).request(`/auth/cloudflare/connect/callback?${query}`);
    expect(new URL(res.headers.get('location')!).search).toBe('?cloudflare=provider-unavailable');
    expect(await readGrant()).toMatchObject(saved);
  });

  it('redirects unavailable when no OAuth client is configured', async () => {
    const state = await validState();
    const res = await createTestApp(BASE_ENV).request(
      `/auth/cloudflare/connect/callback?code=abc&state=${encodeURIComponent(state)}`,
    );
    expect(res.headers.get('location')).toContain('cloudflare=unavailable');
  });

  it.each(['foreign-owner', 'unbound', 'expired', 'missing-session'] as const)(
    'rejects %s callback without exchanging or changing either owner grant', async rejection => {
      configureClient();
      mockKV._set(KEY, { cloudflareApiToken: 'owner-existing', cloudflareAccountId: 'owner-account' });
      mockKV._set('deploy-keys:foreign-bucket', { cloudflareApiToken: 'foreign-existing' });
      let state: string;
      if (rejection === 'expired') {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 1_801_000);
        try { state = await validState(); } finally { clock.mockRestore(); }
      } else {
        state = await signOauthState(STATE_SECRET, rejection === 'unbound' ? undefined
          : rejection === 'foreign-owner' ? 'foreign-bucket' : 'test-bucket');
      }
      if (rejection === 'missing-session') vi.mocked(authenticateRequest).mockRejectedValueOnce(new Error('session expired'));
      const before = [await mockKV.get(KEY), await mockKV.get('deploy-keys:foreign-bucket')];
      const res = await createTestApp(BASE_ENV).request(
        `/auth/cloudflare/connect/callback?code=abc&state=${encodeURIComponent(state)}`,
      );
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toContain(rejection === 'missing-session' ? 'error=session-expired' : 'cloudflare=expired');
      expect(mockFetch).not.toHaveBeenCalled();
      expect([await mockKV.get(KEY), await mockKV.get('deploy-keys:foreign-bucket')]).toEqual(before);
    },
  );

  it('rejects a replayed state (single-use nonce) on the second redemption', async () => {
    configureClient();
    const state = await validState();
    mockFetch
      .mockResolvedValueOnce(ok({ access_token: 'cf_t', expires_in: 3_600 }))
      .mockResolvedValueOnce(ok({ success: true, result: [{ id: 'only', name: 'Only' }] }));

    const app = createTestApp(BASE_ENV);
    const first = await app.request(`/auth/cloudflare/connect/callback?code=abc&state=${encodeURIComponent(state)}`);
    expect(first.headers.get('location')).toContain('cloudflare=connected');

    const grant = await readGrant();
    mockFetch.mockClear();
    const second = await app.request(`/auth/cloudflare/connect/callback?code=abc&state=${encodeURIComponent(state)}`);
    expect(second.headers.get('location')).toContain('cloudflare=expired');
    expect(mockFetch).not.toHaveBeenCalled();
    expect(await readGrant()).toEqual(grant);
  });
});

  it('keeps status, account selection and disconnect confined to the authenticated owner', async () => {
    configureClient();
    mockKV._set(KEY, { cloudflareApiToken: 'owner-token', cloudflareTokenSource: 'oauth', cloudflareRefreshToken: 'owner-refresh' });
    mockKV._set('deploy-keys:foreign-bucket', { cloudflareApiToken: 'foreign-token', cloudflareAccountId: 'foreign-account' });
    mockKV._set(SETUP_KEYS.BROWSER_RENDER_TOKEN, { token: 'admin-browser-secret' });
    const foreign = await mockKV.get('deploy-keys:foreign-bucket');
    const browser = await mockKV.get(SETUP_KEYS.BROWSER_RENDER_TOKEN);
    const app = createTestApp(BASE_ENV);
    mockFetch.mockResolvedValue(ok({ success: true, result: [{ id: 'owner-account', name: 'Owner' }] }));
    const status = await app.request('/api/cloudflare/status');
    expect(status.status).toBe(200);
    const statusText = await status.text();
    expect(JSON.parse(statusText)).toMatchObject({ configured: true, connected: true, accounts: [{ id: 'owner-account', name: 'Owner' }] });
    for (const secret of ['owner-token', 'owner-refresh', 'foreign-token', 'admin-browser-secret', 'cf-sec']) expect(statusText).not.toContain(secret);
    const select = (accountId: string) => app.request('/api/cloudflare/account', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accountId }) });
    expect((await select('foreign-account')).status).toBe(400);
    expect((await readGrant())?.cloudflareAccountId).toBeUndefined();
    expect((await select('owner-account')).status).toBe(200);
    expect((await readGrant())?.cloudflareAccountId).toBe('owner-account');
    expect((mockFetch.mock.calls[0][1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer owner-token' });
    mockFetch.mockResolvedValueOnce(ok({}));
    expect((await app.request('/api/cloudflare/disconnect', { method: 'POST' })).status).toBe(200);
    const revoke = mockFetch.mock.calls.find(([url]) => String(url).endsWith('/oauth2/revoke'))!;
    expect(new URLSearchParams((revoke[1] as RequestInit).body as string).get('token')).toBe('owner-refresh');
    expect(await readGrant()).toBeNull();
    expect(await mockKV.get('deploy-keys:foreign-bucket')).toBe(foreign);
    expect(await mockKV.get(SETUP_KEYS.BROWSER_RENDER_TOKEN)).toBe(browser);
  });

});
