import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import type { Env, DeployKeys } from '../../types';
import { createMockKV } from '../helpers/mock-kv';
import { createMockSessionD1 } from '../helpers/mock-session-d1';
import { AppError, AuthError } from '../../lib/error-types';
import { authenticateRequest } from '../../lib/access';
import { SETUP_KEYS } from '../../lib/kv-keys';
import { getValidGithubToken, storeGithubConnection } from '../../lib/github-token';
import type { GithubDeployKeys } from '../../lib/deploy-credentials';

const logs = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }));
vi.mock('../../lib/logger', () => ({ createLogger: () => logs }));

// authMiddleware authenticates via this; pin a stable identity + bucket.
vi.mock('../../lib/access', () => ({
  authenticateRequest: vi.fn(async () => ({
    user: { email: 'u@example.com', authenticated: true, role: 'user' },
    bucketName: 'test-bucket',
  })),
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

// Container DO fetch is the forward target for POST /api/github/clone. The mock
// returns whatever containerFetch resolves to so each test controls the
// upstream status/body the route must relay.
const containerFetch = vi.fn();
vi.mock('@cloudflare/containers', () => ({
  getContainer: vi.fn(() => ({ fetch: containerFetch })),
}));

import githubRoutes from '../../routes/github';
import githubAuthRoutes from '../../routes/github-auth';
import { buildCloneTargets } from '../../lib/clone-targets';
import { configureContainerDO } from '../../routes/container/lifecycle-init';
import type { Logger } from '../../lib/logger';
import { getContainer } from '@cloudflare/containers';

const KEY = 'deploy-github:test-bucket';
const ENT: Partial<Env> = {
  ENTERPRISE_MODE: 'active',
  GITHUB_APP_CLIENT_ID: 'app-cid',
  GITHUB_APP_CLIENT_SECRET: 'app-sec',
  OAUTH_JWT_SECRET: 'state-secret',
};
const OAUTH = { ENTERPRISE_MODE: 'active', OAUTH_CLIENT_ID: 'oauth-id', OAUTH_CLIENT_SECRET: 'oauth-secret' } as const;

let mockKV: ReturnType<typeof createMockKV>;
let mockD1: D1Database;

function createTestApp(env: Partial<Env>, onUnhandled?: (error: Error) => void) {
  const app = new Hono<{ Bindings: Env; Variables: { requestId: string } }>();
  app.onError((err, c) => {
    if (err instanceof AppError) return c.json(err.toJSON(), err.statusCode as never);
    onUnhandled?.(err);
    return c.json({ error: 'Unexpected error' }, 500);
  });
  app.use('*', async (c, next) => {
    (c.env as unknown) = { KV: mockKV, USAGE_DB: mockD1, ...env };
    c.set('requestId', 'fixture-request');
    return next();
  });
  app.route('/api/github', githubRoutes);
  app.route('/auth/github', githubAuthRoutes);
  return app;
}
function ok(json: unknown) {
  return { ok: true, status: 200, json: async () => json };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFetch.mockReset();
  mockKV = createMockKV();
  mockD1 = createMockSessionD1(mockKV);
  mockKV._set('session:test-bucket:sid12345678', {
    id: 'sid12345678', name: 'Test', userId: 'test-bucket', status: 'running',
    createdAt: '2024-01-15T09:00:00.000Z', lastAccessedAt: '2024-01-15T09:30:00.000Z',
  });
});

it('REQ-GITHUB-007: unauthenticated GitHub requests preserve credentials and never reach provider or container I/O', async () => {
  mockKV._set(KEY, { githubToken: 'saved-owner-token', githubTokenSource: 'app', githubLogin: 'owner' } satisfies DeployKeys);
  const stored = [...mockKV._store];
  const app = createTestApp(ENT);
  for (const [path, method] of [
    ['status', 'GET'], ['repos', 'GET'], ['owned-repo-counts', 'GET'], ['connect', 'GET'], ['disconnect', 'POST'], ['clone', 'POST'],
  ] as const) {
    vi.mocked(authenticateRequest).mockRejectedValueOnce(new AuthError('Authentication required'));
    const response = await app.request(`/api/github/${path}`, {
      method,
      ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ repo: 'octo/repo', sessionId: 'sid12345678' }) } : {}),
    });
    expect(response.status).toBe(401);
    expect([...mockKV._store]).toEqual(stored);
  }
  expect(mockFetch).not.toHaveBeenCalled();
  expect(getContainer).not.toHaveBeenCalled();
  expect(containerFetch).not.toHaveBeenCalled();
});

// ─── GET /status (REQ-GITHUB-002 AC1) ───────────────────────────────────────

describe('REQ-GITHUB-002 / REQ-GITHUB-007: GET /api/github/status', () => {
  it('REQ-GITHUB-007: reports enabled outside enterprise too (panel available in every mode)', async () => {
    const res = await createTestApp({}).request('/api/github/status');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.enabled).toBe(true);
    expect(body.connected).toBe(false);
  });

  it('REQ-GITHUB-002: reports enabled + not connected in enterprise with no token', async () => {
    const res = await createTestApp(ENT).request('/api/github/status');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.enabled).toBe(true);
    expect(body.configured).toBe(true);
    expect(body.connected).toBe(false);
  });

  it('publishes only a safe configured corporate GitHub sign-in URL', async () => {
    const app = createTestApp(ENT);
    const url = 'https://github.com/example-org';
    await mockKV.put('setup:github_sign_in_url', url);
    expect(await (await app.request('/api/github/status')).json()).toMatchObject({ signInUrl: url });
    for (const invalid of ['https://evil.example/example-org', `${url}?`, `${url}#`]) {
      await mockKV.put('setup:github_sign_in_url', invalid);
      expect(await (await app.request('/api/github/status')).json()).not.toHaveProperty('signInUrl');
    }
  });

  it('REQ-GITHUB-002: reports connected with login + source when a token exists', async () => {
    mockKV._set(KEY, { githubToken: 'gho_status_private_canary', githubRefreshToken: 'ghr_status_private_canary', githubTokenSource: 'app', githubLogin: 'octo' } satisfies DeployKeys);
    const res = await createTestApp(ENT).request('/api/github/status');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.connected).toBe(true);
    expect(body.login).toBe('octo');
    expect(body.source).toBe('app');
    // Public status is a deliberately closed, non-secret wire schema.
    expect(body).toEqual({ enabled: true, configured: true, connected: true, login: 'octo', source: 'app' });
    for (const secret of ['gho_status_private_canary', 'ghr_status_private_canary']) {
      expect(JSON.stringify([...res.headers])).not.toContain(secret);
      expect(JSON.stringify(body)).not.toContain(secret);
    }
  });
});

describe('GitHub Details owned repository counts', () => {
  it.each(['app', 'oauth'] as const)('REQ-GITHUB-324: counts do not renew an expiring grant; repositories can renew it (%s)', async source => {
    mockKV._set(KEY, { githubToken: 'expired', githubTokenSource: source, githubLogin: 'octocat',
      githubRefreshToken: 'one-use', githubTokenExpiresAt: Date.now() - 1000 } satisfies DeployKeys);
    const upstream: string[] = [];
    mockFetch.mockImplementation(async (input: string, init: RequestInit) => {
      const path = new URL(input).pathname;
      upstream.push(path);
      if (path === '/login/oauth/access_token') return ok({ access_token: 'fresh', refresh_token: 'next', expires_in: 3600 });
      if (new Headers(init.headers).get('Authorization') !== 'Bearer fresh') return new Response(null, { status: 401 });
      if (path === '/user') return ok({ login: 'octocat', public_repos: 3, owned_private_repos: 2 });
      if (path === '/user/repos') return ok([]);
      throw new Error(`Unexpected fixture path ${path}`);
    });
    const app = createTestApp(source === 'app' ? ENT : OAUTH);
    expect(await (await app.request('/api/github/owned-repo-counts')).json()).toEqual({ counts: null });
    expect(upstream).toEqual([]);
    expect((await app.request('/api/github/repos')).status).toBe(200);
    expect(await (await app.request('/api/github/owned-repo-counts')).json()).toEqual({
      login: 'octocat', counts: { public: 3, private: 2, total: 5 },
    });
    expect(upstream).toEqual(['/login/oauth/access_token', '/user/repos', '/user']);
  });
  it.each([
    ['/owned-repo-counts', 401, 409, { code: 'GITHUB_CREDENTIAL_REJECTED' }],
    ['/owned-repo-counts', 503, 200, { counts: null }],
    ['/repos', 401, 502, { code: 'GITHUB_CREDENTIAL_REJECTED' }],
    ['/repos', 503, 502, { code: 'UPSTREAM_ERROR' }],
  ] as const)('distinguishes credential rejection from transient failure for %s (%s)', async (path, upstream, status, expected) => {
    mockKV._set(KEY, { githubToken: 'test-token', githubTokenSource: 'oauth', githubLogin: 'octocat' } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce(new Response(null, { status: upstream }));
    const app = createTestApp({});
    const response = await app.request(`/api/github${path}`);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject(expected);
    expect(await (await app.request('/api/github/status')).json()).toMatchObject({ connected: true, login: 'octocat' });
  });

  it('returns only account-owned totals from the authenticated profile', async () => {
    mockKV._set(KEY, { githubToken: 'test-token', githubTokenSource: 'oauth', githubLogin: 'octocat' } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce(ok({ login: 'Octocat', public_repos: 3, owned_private_repos: 2, total_private_repos: 90 }));
    const response = await createTestApp({}).request('/api/github/owned-repo-counts');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ login: 'Octocat', counts: { public: 3, private: 2, total: 5 } });
  });

  it.each([
    { login: 'octocat', total_private_repos: 90 },
    { login: 'another-account', public_repos: 3, owned_private_repos: 2 },
    { login: 'octocat', public_repos: 3, owned_private_repos: -1 },
  ])('leaves owned counts unavailable for an incomplete or mismatched profile', async profile => {
    mockKV._set(KEY, { githubToken: 'test-token', githubTokenSource: 'oauth', githubLogin: 'octocat' } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce(ok(profile));
    const response = await createTestApp({}).request('/api/github/owned-repo-counts');
    expect(await response.json()).toEqual({ counts: null });
  });

  it.each([
    [{ login: 'octocat', public_repos: 3, owned_private_repos: 2 }, { login: 'octocat', counts: { public: 3, private: 2, total: 5 } }],
    [{ login: 'octocat', public_repos: 3, total_private_repos: 90 }, { login: 'octocat', counts: { public: 3, private: null, total: null } }],
  ])('returns public counts without inventing private totals for GitHub App profiles', async (profile, expected) => {
    mockKV._set(KEY, { githubToken: 'test-token', githubTokenSource: 'app', githubLogin: 'octocat' } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce(ok(profile));
    const response = await createTestApp(ENT).request('/api/github/owned-repo-counts');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(expected);
  });
});

// These assertions cover the diagnostic payload contract, not logger internals.
describe('REQ-GITHUB-002: safe GitHub card diagnostics', () => {
  const secret = 'private-token-canary';
  const privateData = `https://private.example/owner/repo?code=${secret}`;
  const legacyApp = { grantSource: 'app', grantRevisionPresent: false, hasRefreshToken: true, hasExpiry: true };
  const warning = (outcome: string, operation = 'repos', fields = {}) => {
    const matching = logs.warn.mock.calls.filter(([message, data]) => message === 'GitHub panel outcome'
      && data?.requestId === 'fixture-request' && data.operation === operation && data.outcome === outcome);
    expect(matching).toEqual([['GitHub panel outcome', { requestId: 'fixture-request', operation, outcome, ...fields }]]);
    const emitted = JSON.stringify([logs.info.mock.calls, logs.warn.mock.calls, logs.error.mock.calls]);
    expect(emitted).not.toContain(secret);
    expect(emitted).not.toContain('private.example');
    expect(emitted).not.toContain('private-github-login');
  };

  it('records when no usable grant is found', async () => {
    const app = createTestApp(ENT);
    expect(await (await app.request('/api/github/status')).json()).toMatchObject({ connected: false });
    expect(logs.info.mock.calls).toContainEqual(['GitHub panel outcome', {
      requestId: 'fixture-request', operation: 'status', outcome: 'grant_unavailable',
    }]);
    const response = await app.request('/api/github/repos');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'NOT_CONNECTED' });
    warning('grant_unavailable');
  });

  it.each([[401, 'credential_rejected', 'GITHUB_CREDENTIAL_REJECTED'], [502, 'upstream_http_error', 'UPSTREAM_ERROR']] as const)(
    'records only the safe repository failure category and upstream %s', async (upstreamStatus, outcome, code) => {
      mockKV._set(KEY, { githubToken: secret, githubTokenSource: 'oauth', githubLogin: 'private-github-login' });
      mockFetch.mockResolvedValueOnce(new Response(privateData, { status: upstreamStatus }));
      const response = await createTestApp(ENT).request('/api/github/repos');
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ code });
      const oauthGrant = { grantSource: 'oauth', grantRevisionPresent: false, hasRefreshToken: false, hasExpiry: false };
      warning(outcome, 'repos', upstreamStatus === 401 ? { upstreamStatus, ...oauthGrant, alreadyRenewed: false } : { upstreamStatus });
      if (upstreamStatus === 401) warning('refresh_skipped_no_expiry', 'repos', { ...oauthGrant, refreshTrigger: 'rejection' });
    },
  );

  it.each([
    ['refresh_skipped_no_expiry', {}],
    ['refresh_token_missing', { githubTokenExpiresAt: 4_102_444_800_000 }],
  ] as const)('explains why a rejected unversioned App grant was not renewed (%s)', async (outcome, metadata) => {
    const stored = { githubToken: secret, githubTokenSource: 'app', githubLogin: 'private-github-login', ...metadata };
    mockKV._set(KEY, stored);
    const paths: string[] = [];
    mockFetch.mockImplementation(async (url: string) => {
      paths.push(new URL(url).pathname);
      return new Response(privateData, { status: 401 });
    });
    const result = await createTestApp(ENT).request('/api/github/repos');
    expect(result.status).toBe(502);
    expect(await result.json()).toEqual({ error: 'GitHub repo list failed', code: 'GITHUB_CREDENTIAL_REJECTED' });
    expect(paths).toEqual(['/user/repos']);
    expect(await mockKV.get(KEY, 'json')).toEqual(stored);
    const fields = { ...legacyApp, hasRefreshToken: false, hasExpiry: 'githubTokenExpiresAt' in metadata };
    warning('credential_rejected', 'repos', { ...fields, upstreamStatus: 401, alreadyRenewed: false });
    warning(outcome, 'repos', { ...fields, refreshTrigger: 'rejection' });
  });

  it('distinguishes a grant changing on reread from a provider rejecting the current grant', async () => {
    const first = { githubToken: secret, githubTokenSource: 'app', githubRefreshToken: 'private-refresh-canary',
      githubTokenExpiresAt: Date.now() + 3_600_000, grantRevision: '0eb8042e-90d9-4bfc-a197-35aef6b9b0f1' };
    const replacement = { ...first, githubToken: 'replacement-token-canary', grantRevision: '0eb8042e-90d9-4bfc-a197-35aef6b9b0f2' };
    mockKV._set(KEY, first);
    const sent: string[] = [];
    mockFetch.mockImplementation(async (_url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers).get('Authorization') ?? '');
      mockKV._set(KEY, replacement);
      return new Response(privateData, { status: 401 });
    });
    const result = await createTestApp(ENT).request('/api/github/repos');
    expect(result.status).toBe(502);
    expect(sent).toEqual([`Bearer ${secret}`]);
    expect(await mockKV.get(KEY, 'json')).toEqual(replacement);
    warning('credential_rejected', 'repos', { ...legacyApp, grantRevisionPresent: true, grantRevision: first.grantRevision,
      upstreamStatus: 401, alreadyRenewed: false });
    warning('grant_changed', 'repos', { ...legacyApp, grantRevisionPresent: true, grantRevision: replacement.grantRevision,
      refreshTrigger: 'rejection' });
    expect(JSON.stringify(logs.warn.mock.calls)).not.toMatch(/replacement-token-canary|private-refresh-canary/);
  });

  it.each([
    ['before', 'revision'], ['after', 'revision'], ['before', 'legacy refresh token'], ['after', 'legacy refresh token'],
  ] as const)('refuses a same-bearer replacement %s exchange (%s)', async (checkpoint, changed) => {
    const versioned = changed === 'revision';
    const stored = { githubToken: secret, githubTokenSource: 'app', githubRefreshToken: 'private-refresh-canary',
      githubTokenExpiresAt: Date.now() + 3_600_000,
      ...(versioned && { grantRevision: '0eb8042e-90d9-4bfc-a197-35aef6b9b0f1' }) };
    const replacement = { ...stored, ...(versioned ? { grantRevision: '0eb8042e-90d9-4bfc-a197-35aef6b9b0f2' }
      : { githubRefreshToken: 'replacement-refresh-canary' }) };
    mockKV._set(KEY, stored);
    const paths: string[] = [];
    mockFetch.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === '/login/oauth/access_token') {
        if (checkpoint === 'after') mockKV._set(KEY, replacement);
        return ok({ access_token: 'unexpected-replay-token' });
      }
      if (checkpoint === 'before') mockKV._set(KEY, replacement);
      return new Response(privateData, { status: 401 });
    });
    const result = await createTestApp(ENT).request('/api/github/repos');
    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({ code: 'GITHUB_CREDENTIAL_REJECTED' });
    expect(paths).toEqual(checkpoint === 'before' ? ['/user/repos'] : ['/user/repos', '/login/oauth/access_token']);
    expect(await mockKV.get(KEY, 'json')).toEqual(replacement);
    warning('grant_changed', 'repos', { ...legacyApp, grantRevisionPresent: versioned,
      ...(versioned && { grantRevision: replacement.grantRevision }), refreshTrigger: 'rejection' });
    expect(JSON.stringify(logs.warn.mock.calls)).not.toContain('replacement-refresh-canary');
  });

  it.each([true, false])('compares revisions learned after an unversioned rejection (changed=%s)', async changed => {
    const stored = { githubToken: secret, githubTokenSource: 'app', githubRefreshToken: 'private-refresh-canary',
      githubTokenExpiresAt: Date.now() + 3_600_000 };
    const beforeExchange = { ...stored, grantRevision: '0eb8042e-90d9-4bfc-a197-35aef6b9b0f1' };
    const afterExchange = changed ? { ...stored, grantRevision: '0eb8042e-90d9-4bfc-a197-35aef6b9b0f2' } : stored;
    mockKV._set(KEY, stored);
    const paths: string[] = [];
    mockFetch.mockImplementation(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === '/login/oauth/access_token') {
        mockKV._set(KEY, afterExchange);
        return ok({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600 });
      }
      if (new Headers(init.headers).get('Authorization') === 'Bearer fresh') return ok([]);
      mockKV._set(KEY, beforeExchange);
      return new Response(privateData, { status: 401 });
    });
    const result = await createTestApp(ENT).request('/api/github/repos');
    expect(result.status).toBe(changed ? 502 : 200);
    if (changed) {
      expect(await result.json()).toMatchObject({ code: 'GITHUB_CREDENTIAL_REJECTED' });
      expect(paths).toEqual(['/user/repos', '/login/oauth/access_token']);
      expect(await mockKV.get(KEY, 'json')).toEqual(afterExchange);
      warning('grant_changed', 'repos', { ...legacyApp, grantRevisionPresent: true,
        grantRevision: '0eb8042e-90d9-4bfc-a197-35aef6b9b0f2', refreshTrigger: 'rejection' });
    } else {
      expect(await result.json()).toMatchObject({ repos: [] });
      expect(paths).toEqual(['/user/repos', '/login/oauth/access_token', '/user/repos']);
      expect(await mockKV.get(KEY, 'json')).toMatchObject({ githubToken: 'fresh', githubRefreshToken: 'rotated' });
    }
  });

  it.each([
    ['before', 'missing'], ['before', 'unreadable'], ['before', 'unusable'],
    ['after', 'missing'], ['after', 'unreadable'], ['after', 'unusable'],
  ] as const)('reports a %s-exchange %s grant without replaying or restoring it', async (checkpoint, condition) => {
    mockKV._set(KEY, { githubToken: secret, githubTokenSource: 'app', githubRefreshToken: 'private-refresh-canary',
      githubTokenExpiresAt: Date.now() + 3_600_000 });
    const observed = condition === 'missing' ? null : condition === 'unreadable' ? privateData
      : JSON.stringify({ githubToken: 123, githubTokenSource: 'app' });
    const change = () => observed === null ? mockKV._store.delete(KEY) : mockKV._store.set(KEY, observed);
    const paths: string[] = [];
    mockFetch.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === '/login/oauth/access_token') {
        if (checkpoint === 'after') change();
        return ok({ access_token: 'unexpected-replay-token' });
      }
      if (checkpoint === 'before') change();
      return new Response(privateData, { status: 401 });
    });
    const result = await createTestApp(ENT).request('/api/github/repos');
    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({ code: 'GITHUB_CREDENTIAL_REJECTED' });
    expect(paths).toEqual(checkpoint === 'before' ? ['/user/repos'] : ['/user/repos', '/login/oauth/access_token']);
    expect(await mockKV.get(KEY, 'text')).toBe(observed);
    warning(condition === 'unreadable' ? 'refresh_storage_read_error' : 'refresh_grant_unavailable', 'repos', {
      refreshTrigger: 'rejection',
    });
  });

  it.each(['before', 'after'] as const)('reports a rejected %s-exchange credential read without replay or write', async checkpoint => {
    const stored = { githubToken: secret, githubTokenSource: 'app', githubRefreshToken: 'private-refresh-canary',
      githubTokenExpiresAt: Date.now() + 3_600_000, githubLogin: 'private-github-login' } satisfies GithubDeployKeys;
    mockKV._set(KEY, stored);
    let rejectRead = false;
    const get = mockKV.get.getMockImplementation()!;
    mockKV.get.mockImplementation((key, type) => key === KEY && rejectRead
      ? Promise.reject(new Error(privateData)) : get(key, type));
    const paths: string[] = [];
    mockFetch.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === '/login/oauth/access_token') {
        rejectRead = checkpoint === 'after';
        return ok({ access_token: 'replacement', refresh_token: 'rotated', expires_in: 3600 });
      }
      rejectRead = checkpoint === 'before';
      return new Response(null, { status: 401 });
    });

    const result = await createTestApp(ENT).request('/api/github/repos');
    expect(result.status).toBe(502);
    const body = await result.text();
    expect(JSON.parse(body)).toMatchObject({ code: 'UPSTREAM_ERROR' });
    expect(body).not.toContain(privateData);
    expect(paths).toEqual(checkpoint === 'before' ? ['/user/repos'] : ['/user/repos', '/login/oauth/access_token']);
    expect(mockKV._store.get(KEY)).toBe(JSON.stringify(stored));
    warning('refresh_storage_read_error', 'repos', { refreshTrigger: 'rejection' });
  });

  it.each(['oauth', 'app'] as const)('correlates repository rejections to the encrypted grant actually sent (%s)', async source => {
    const config = { ...ENT, ENCRYPTION_KEY: Buffer.alloc(32, 41).toString('base64') };
    const env = { ...config, KV: mockKV as unknown as KVNamespace } as Env;
    const replacement = 'replacement-token-canary';
    await storeGithubConnection(env, 'test-bucket', {
      accessToken: secret, source,
      ...(source === 'app' && { refreshToken: 'refresh-canary', expiresAt: Date.now() + 3_600_000 }),
    });
    expect(await mockKV.get(KEY, 'text')).not.toContain(secret);
    const sent: string[] = [];
    mockFetch.mockImplementation(async (url: string, init: RequestInit) => {
      if (new URL(url).pathname === '/login/oauth/access_token') {
        return Response.json({ access_token: replacement, refresh_token: 'next', expires_in: 3600 });
      }
      sent.push(new Headers(init.headers).get('Authorization') ?? '');
      return new Response(privateData, { status: 401 });
    });
    const response = await createTestApp(config).request('/api/github/repos');
    expect(response.status).toBe(502);
    expect(sent).toEqual(source === 'oauth' ? [`Bearer ${secret}`] : [`Bearer ${secret}`, `Bearer ${replacement}`]);
    const persisted = logs.info.mock.calls.filter(([message]) => message === 'GitHub grant persisted')
      .map(([, data]) => data?.grantRevision);
    const rejected = logs.warn.mock.calls.filter(([message, data]) => message === 'GitHub panel outcome'
        && data?.requestId === 'fixture-request' && data.outcome === 'credential_rejected')
      .map(([, data]) => data?.grantRevision);
    expect(persisted).toEqual(source === 'oauth' ? [expect.any(String)] : [expect.any(String), expect.any(String)]);
    expect(new Set(persisted).size).toBe(persisted.length);
    expect(rejected).toEqual(persisted);
    if (source === 'app') {
      expect(logs.info.mock.calls).toContainEqual(['GitHub panel outcome', {
        requestId: 'fixture-request', operation: 'repos', outcome: 'refresh_persisted', refreshTrigger: 'rejection',
        ...legacyApp, grantRevisionPresent: true, grantRevision: persisted[1],
      }]);
      expect(logs.warn.mock.calls).toContainEqual(['GitHub panel outcome', {
        requestId: 'fixture-request', operation: 'repos', outcome: 'credential_rejected', upstreamStatus: 401,
        ...legacyApp, grantRevisionPresent: true, grantRevision: persisted[1], alreadyRenewed: true,
      }]);
    }
    expect(JSON.stringify([logs.info.mock.calls, logs.warn.mock.calls])).not.toMatch(/private-token-canary|replacement-token-canary|refresh-canary/);
    expect(await response.text()).not.toContain(persisted[0]);
  });

  it('distinguishes a successful exchange from a failed replacement write without replaying', async () => {
    const stored = { githubToken: secret, githubTokenSource: 'app', githubRefreshToken: 'private-refresh-canary',
      githubTokenExpiresAt: Date.now() + 3_600_000 };
    const checked = { ...stored, grantRevision: '0eb8042e-90d9-4bfc-a197-35aef6b9b0f1' };
    mockKV._set(KEY, stored);
    const put = mockKV.put.getMockImplementation()!;
    mockKV.put.mockImplementation((key, value, options) => key === KEY
      ? Promise.reject(new Error(privateData)) : put(key, value, options));
    const paths: string[] = [];
    mockFetch.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === '/login/oauth/access_token') {
        mockKV._set(KEY, checked);
        return Response.json({ access_token: 'replacement-token-canary', refresh_token: 'new-refresh-canary', expires_in: 3600 });
      }
      return new Response(privateData, { status: 401 });
    });
    const result = await createTestApp(ENT).request('/api/github/repos');
    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({ code: 'GITHUB_CREDENTIAL_REJECTED' });
    expect(paths).toEqual(['/user/repos', '/login/oauth/access_token']);
    expect(await mockKV.get(KEY, 'json')).toEqual(checked);
    warning('refresh_storage_error', 'repos', { ...legacyApp, grantRevisionPresent: true, grantRevision: checked.grantRevision,
      refreshTrigger: 'rejection' });
    expect(JSON.stringify([logs.info.mock.calls, logs.warn.mock.calls])).not.toMatch(/GitHub grant persisted|refresh_persisted|replacement-token-canary|new-refresh-canary/);
  });

  it('does not report a grant persisted when KV rejects the write', async () => {
    mockKV.put.mockRejectedValueOnce(new Error('KV write failed'));
    await expect(storeGithubConnection({ KV: mockKV as unknown as KVNamespace } as Env, 'test-bucket', {
      accessToken: secret, source: 'oauth',
    })).rejects.toThrow('KV write failed');
    expect(logs.info.mock.calls.filter(([message]) => message === 'GitHub grant persisted')).toEqual([]);
  });

  it('records a counts credential rejection without renewing or exposing the response body', async () => {
    mockKV._set(KEY, { githubToken: secret, githubTokenSource: 'app', githubLogin: 'private-github-login',
      githubRefreshToken: 'private-refresh-canary', githubTokenExpiresAt: Date.now() + 3_600_000 });
    const paths: string[] = [];
    mockFetch.mockImplementation(async (url: string) => {
      paths.push(new URL(url).pathname);
      return new Response(privateData, { status: 401 });
    });
    const response = await createTestApp(ENT).request('/api/github/owned-repo-counts');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'GITHUB_CREDENTIAL_REJECTED' });
    warning('credential_rejected', 'owned-repo-counts', { upstreamStatus: 401 });
    expect(paths).toEqual(['/user']);
  });

  it('distinguishes a counts grant fallback from a provider profile fallback', async () => {
    const app = createTestApp(ENT);
    expect(await (await app.request('/api/github/owned-repo-counts')).json()).toEqual({ counts: null });
    expect(logs.info.mock.calls).toContainEqual(['GitHub panel outcome', {
      requestId: 'fixture-request', operation: 'owned-repo-counts', outcome: 'grant_unavailable',
    }]);
    mockKV._set(KEY, { githubToken: secret, githubTokenSource: 'app', githubLogin: 'private-github-login' });
    mockFetch.mockResolvedValueOnce(Response.json({ login: privateData, public_repos: 2 }));
    expect(await (await app.request('/api/github/owned-repo-counts')).json()).toEqual({ counts: null });
    warning('upstream_response_error', 'owned-repo-counts', { upstreamStatus: 200 });
  });

  it('sanitizes an OAuth custom-scope lookup error before it reaches the global handler', async () => {
    const get = mockKV.get.getMockImplementation()!;
    mockKV.get.mockImplementation((key, type) => key === SETUP_KEYS.GITHUB_OAUTH_CUSTOM_SCOPES
      ? Promise.reject(new Error(privateData)) : get(key, type));
    const unhandled: Error[] = [];
    const app = createTestApp({ OAUTH_CLIENT_ID: 'oauth-id', OAUTH_CLIENT_SECRET: 'oauth-secret' }, error => unhandled.push(error));
    expect((await app.request('/api/github/status')).status).toBe(500);
    warning('status_lookup_failed', 'status');
    expect(unhandled.map(error => error.message)).toEqual(['GitHub connection status lookup failed']);
  });

  it.each([undefined, 503])('preserves the original 401 and the reactive renewal status (%s)', async (renewalStatus) => {
    mockKV._set(KEY, { githubToken: secret, githubTokenSource: 'app', githubLogin: 'private-github-login',
      githubRefreshToken: 'private-refresh-canary', githubTokenExpiresAt: Date.now() + 3_600_000 });
    mockFetch.mockResolvedValueOnce(new Response(privateData, { status: 401 }));
    if (renewalStatus === undefined) mockFetch.mockRejectedValueOnce(new Error(privateData));
    else mockFetch.mockResolvedValueOnce(new Response(privateData, { status: renewalStatus }));
    const response = await createTestApp(ENT).request('/api/github/repos');
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'GITHUB_REFRESH_UNAVAILABLE' });
    warning('credential_rejected', 'repos', { upstreamStatus: 401, ...legacyApp, alreadyRenewed: false });
    warning('refresh_unavailable', 'repos', { ...legacyApp, refreshTrigger: 'rejection',
      ...(renewalStatus === undefined ? {} : { upstreamStatus: renewalStatus }) });
  });

  it('records a failed grant lookup separately from no usable grant', async () => {
    const get = mockKV.get.getMockImplementation()!;
    mockKV.get.mockImplementation((key, type) => key === KEY ? Promise.reject(new Error(privateData)) : get(key, type));
    expect((await createTestApp(ENT).request('/api/github/repos')).status).toBe(500);
    warning('grant_lookup_failed');
  });

  it('records an upstream transport failure without the raw exception', async () => {
    mockKV._set(KEY, { githubToken: secret, githubTokenSource: 'oauth', githubLogin: 'private-github-login' });
    mockFetch.mockRejectedValueOnce(new Error(privateData));
    const response = await createTestApp(ENT).request('/api/github/repos');
    expect(response.status).toBe(502);
    expect(await response.json()).toMatchObject({ code: 'UPSTREAM_ERROR' });
    warning('upstream_transport_error');
  });

  it('records an unreadable provider reply separately from a transport failure', async () => {
    mockKV._set(KEY, { githubToken: secret, githubTokenSource: 'oauth' });
    mockFetch.mockResolvedValueOnce(new Response(privateData, { status: 200 }));
    expect((await createTestApp(ENT).request('/api/github/repos')).status).toBe(500);
    warning('upstream_response_error', 'repos', { upstreamStatus: 200 });
  });

  it('records request-correlated refresh failures without provider text or credentials', async () => {
    mockKV._set(KEY, { githubToken: secret, githubTokenSource: 'app', githubLogin: 'private-github-login',
      githubRefreshToken: 'private-refresh-canary', githubTokenExpiresAt: Date.now() - 1000 });
    mockFetch.mockResolvedValueOnce(Response.json({ error: privateData, error_description: 'private-refresh-canary' }));
    const response = await createTestApp(ENT).request('/api/github/repos');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'NOT_CONNECTED' });
    warning('refresh_rejected', 'repos', { upstreamStatus: 200, ...legacyApp, refreshTrigger: 'proactive' });
    expect(JSON.stringify([logs.info.mock.calls, logs.warn.mock.calls, logs.error.mock.calls])).not.toContain('private-refresh-canary');
  });
});

// ─── GET /repos (REQ-GITHUB-002 AC2) ────────────────────────────────────────

describe('REQ-GITHUB-002 / REQ-GITHUB-007: GET /api/github/repos', () => {
  it('REQ-GITHUB-002: reports a GitHub connection conflict without calling GitHub when disconnected', async () => {
    const res = await createTestApp(ENT).request('/api/github/repos');
    expect(res.status).toBe(409);
    expect((await res.json() as Record<string, unknown>).code).toBe('NOT_CONNECTED');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([['app', false], ['app', true], ['oauth', false], ['oauth', true]] as const)(
    'REQ-GITHUB-002: retries a rejected repository read only once (%s, second rejection=%s)', async (source, rejectReplacement) => {
      mockKV._set(KEY, { githubToken: 'rejected', githubTokenSource: source, githubLogin: 'octocat',
        githubRefreshToken: 'original', githubTokenExpiresAt: Date.now() + 3_600_000 } satisfies DeployKeys);
      const operations: string[] = [];
      mockFetch.mockImplementation(async (input: string, init: RequestInit) => {
        const path = new URL(input).pathname;
        if (path === '/login/oauth/access_token') {
          expect(JSON.parse(String(init.body))).toMatchObject({ client_id: source === 'app' ? 'app-cid' : 'oauth-id',
            grant_type: 'refresh_token', refresh_token: 'original' });
          operations.push('exchange');
          return ok({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600 });
        }
        expect(path).toBe('/user/repos');
        const authorization = new Headers(init.headers).get('Authorization');
        operations.push(authorization === 'Bearer fresh' ? 'fresh' : 'rejected');
        return authorization === 'Bearer fresh' && !rejectReplacement
          ? ok([]) : new Response(null, { status: 401 });
      });

      const result = await createTestApp(source === 'app' ? ENT : OAUTH).request('/api/github/repos');
      expect(result.status).toBe(rejectReplacement ? 502 : 200);
      expect(await result.json()).toMatchObject(rejectReplacement ? { code: 'GITHUB_CREDENTIAL_REJECTED' } : { repos: [] });
      expect(operations).toEqual(['rejected', 'exchange', 'fresh']);
      expect(await mockKV.get(KEY, 'json')).toMatchObject({ githubToken: 'fresh', githubTokenSource: source, githubRefreshToken: 'rotated' });
    });

  it('REQ-GITHUB-002: does not renew twice when GitHub rejects a proactively renewed grant', async () => {
    mockKV._set(KEY, { githubToken: 'expired', githubTokenSource: 'app', githubLogin: 'octocat',
      githubRefreshToken: 'original', githubTokenExpiresAt: Date.now() - 1000 } satisfies DeployKeys);
    const operations: string[] = [];
    mockFetch.mockImplementation(async (input: string) => {
      const path = new URL(input).pathname;
      operations.push(path);
      if (path === '/login/oauth/access_token') {
        return ok({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600 });
      }
      return new Response(null, { status: 401 });
    });
    const result = await createTestApp(ENT).request('/api/github/repos');
    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({ code: 'GITHUB_CREDENTIAL_REJECTED' });
    expect(operations).toEqual(['/login/oauth/access_token', '/user/repos']);
    expect(await mockKV.get(KEY, 'json')).toMatchObject({ githubToken: 'fresh', githubRefreshToken: 'rotated' });
  });

  it('REQ-GITHUB-002: does not retry repository access after the connection was replaced', async () => {
    const original = { githubToken: 'rejected', githubTokenSource: 'app', githubLogin: 'octocat',
      githubRefreshToken: 'original', githubTokenExpiresAt: Date.now() + 3_600_000 } satisfies DeployKeys;
    const replacement = { ...original, githubToken: 'other-token', githubRefreshToken: 'other-refresh', githubLogin: 'other' };
    mockKV._set(KEY, original);
    mockFetch.mockImplementationOnce(async () => {
      mockKV._set(KEY, replacement);
      return new Response(null, { status: 401 });
    });

    const result = await createTestApp(ENT).request('/api/github/repos');
    expect(result.status).toBe(502);
    expect(await result.json()).toMatchObject({ code: 'GITHUB_CREDENTIAL_REJECTED' });
    expect(await mockKV.get(KEY, 'json')).toEqual(replacement);
  });

  it.each([['app', true], ['app', false], ['oauth', true], ['oauth', false]] as const)(
    'REQ-GITHUB-002: does not replay after a same-account reconnect during recovery (%s, exchange success=%s)', async (source, exchangeSucceeded) => {
      const original = { githubToken: 'rejected', githubTokenSource: source, githubLogin: 'octocat',
        githubRefreshToken: 'original', githubTokenExpiresAt: Date.now() + 3_600_000 } satisfies DeployKeys;
      const replacement = { ...original, githubToken: 'reconnected', githubRefreshToken: 'new-grant' };
      mockKV._set(KEY, original);
      const repoCredentials: (string | null)[] = [];
      mockFetch.mockImplementation(async (input: string, init: RequestInit) => {
        const path = new URL(input).pathname;
        if (path === '/login/oauth/access_token') {
          mockKV._set(KEY, replacement);
          return exchangeSucceeded
            ? ok({ access_token: 'rotated', refresh_token: 'next', expires_in: 3600 })
            : new Response(null, { status: 401 });
        }
        expect(path).toBe('/user/repos');
        const credential = new Headers(init.headers).get('Authorization');
        repoCredentials.push(credential);
        return credential === 'Bearer rejected' ? new Response(null, { status: 401 }) : ok([]);
      });

      const result = await createTestApp(source === 'app' ? ENT : OAUTH).request('/api/github/repos');
      expect(result.status).toBe(502);
      expect(await result.json()).toMatchObject({ code: 'GITHUB_CREDENTIAL_REJECTED' });
      expect(repoCredentials).toEqual(['Bearer rejected']);
      expect(await mockKV.get(KEY, 'json')).toEqual(replacement);
    });

  it.each(['503 response', 'interrupted response body', '503 response and failed grant reread'] as const)(
    'REQ-GITHUB-002: retries repositories after a transient App token refresh failure (%s)', async failure => {
      mockKV._set(KEY, { githubToken: 'expired', githubTokenSource: 'app', githubLogin: 'octocat',
        githubRefreshToken: 'old-refresh', githubTokenExpiresAt: Date.now() - 1000 } satisfies DeployKeys);
      const app = createTestApp(ENT);
      let refreshAvailable = false;
      const forwardedAuthorization: (string | null)[] = [];
      mockFetch.mockImplementation(async (input: string, init: RequestInit) => {
        const path = new URL(input).pathname;
        if (path === '/login/oauth/access_token') {
          if (refreshAvailable) return ok({ access_token: 'fresh', refresh_token: 'next', expires_in: 3600 });
          if (failure === '503 response and failed grant reread') {
            mockKV.get.mockRejectedValueOnce(new Error('Grant storage unavailable'));
          }
          return failure === 'interrupted response body' ? new Response(new ReadableStream({
            pull(controller) { controller.error(new TypeError('Connection dropped after headers')); },
          }), { headers: { 'Content-Type': 'application/json' } }) : new Response(null, { status: 503 });
        }
        if (path !== '/user/repos') throw new Error(`Unexpected fixture path ${path}`);
        const authorization = new Headers(init.headers).get('Authorization');
        forwardedAuthorization.push(authorization);
        return authorization === 'Bearer fresh' ? ok([]) : new Response(null, { status: 401 });
      });
      const unavailable = await app.request('/api/github/repos');
      expect(unavailable.status).toBe(503);
      expect(await unavailable.json()).toMatchObject({ code: 'GITHUB_REFRESH_UNAVAILABLE' });
      expect(forwardedAuthorization).toEqual([]);

      refreshAvailable = true;
      const recovered = await app.request('/api/github/repos');
      expect(recovered.status).toBe(200);
      expect(await recovered.json()).toMatchObject({ repos: [], page: 1, hasMore: false });
      expect(forwardedAuthorization).toEqual(['Bearer fresh']);
    },
  );

  it.each([
    ['provider unavailable', 503, {}],
    ['missing expiry', 200, { refresh_token: 'rotated' }],
    ['missing refresh token', 200, { expires_in: 28_800 }],
    ['malformed access token', 200, { access_token: 'bad-access\n', refresh_token: 'rotated', expires_in: 28_800 }],
    ['malformed refresh token', 200, { refresh_token: 'bad\u007frefresh', expires_in: 28_800 }],
  ] as const)('does not forward an expired OAuth App grant when renewal fails (%s)', async (_label, status, metadata) => {
    const stored = { githubToken: 'expired', githubTokenSource: 'oauth', githubRefreshToken: 'old-refresh',
      githubTokenExpiresAt: Date.now() - 1000 } satisfies DeployKeys;
    mockKV._set(KEY, stored);
    mockFetch.mockResolvedValueOnce(Response.json({ access_token: 'incomplete-replacement', ...metadata }, { status }));
    const result = await createTestApp(OAUTH).request('/api/github/repos');
    expect(result.status).toBe(status === 503 ? 503 : 409);
    expect(await result.json()).toMatchObject({ code: status === 503 ? 'GITHUB_REFRESH_UNAVAILABLE' : 'NOT_CONNECTED' });
    expect(mockFetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/login/oauth/access_token']);
    expect(await mockKV.get(KEY, 'json')).toEqual(stored);
  });

  it.each(['revision', 'expiry'] as const)('does not overwrite an observed %s change during proactive OAuth App renewal', async changed => {
    const stored = { githubToken: 'expired', githubTokenSource: 'oauth', githubRefreshToken: 'old-refresh',
      githubTokenExpiresAt: Date.now() - 1000, githubLogin: 'octocat', grantRevision: crypto.randomUUID() } satisfies GithubDeployKeys;
    const newer = { ...stored, ...(changed === 'revision' ? { grantRevision: crypto.randomUUID() }
      : { githubTokenExpiresAt: Date.now() + 3_600_000 }) };
    mockKV._set(KEY, stored);
    mockFetch.mockImplementationOnce(async () => {
      mockKV._set(KEY, newer);
      return ok({ access_token: 'replacement', refresh_token: 'rotated', expires_in: 28_800 });
    });

    const result = await createTestApp(OAUTH).request('/api/github/repos');
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: 'NOT_CONNECTED' });
    expect(mockFetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/login/oauth/access_token']);
    expect(await mockKV.get(KEY, 'json')).toEqual(newer);
  });

  it.each(['proactive', 'rejection'] as const)('keeps the rotated OAuth pair without forwarding a token expired at write completion (%s)', async trigger => {
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      mockKV._set(KEY, { githubToken: 'stored-access', githubTokenSource: 'oauth', githubRefreshToken: 'old-refresh',
        githubTokenExpiresAt: now + (trigger === 'proactive' ? -1_000 : 3_600_000) } satisfies DeployKeys);
      const put = mockKV.put.getMockImplementation()!;
      mockKV.put.mockImplementation(async (...args) => {
        await put(...args);
        if (args[0] === KEY) now += 1_000;
      });
      const paths: string[] = [];
      mockFetch.mockImplementation(async (url: string, init: RequestInit) => {
        const path = new URL(url).pathname;
        paths.push(path);
        if (path === '/login/oauth/access_token') return ok({ access_token: 'short-lived', refresh_token: 'rotated', expires_in: 1 });
        expect(new Headers(init.headers).get('Authorization')).toBe('Bearer stored-access');
        return new Response(null, { status: 401 });
      });

      const result = await createTestApp(OAUTH).request('/api/github/repos');
      expect(result.status).toBe(trigger === 'proactive' ? 409 : 502);
      expect(await result.json()).toMatchObject({ code: trigger === 'proactive' ? 'NOT_CONNECTED' : 'GITHUB_CREDENTIAL_REJECTED' });
      expect(paths).toEqual(trigger === 'proactive' ? ['/login/oauth/access_token'] : ['/user/repos', '/login/oauth/access_token']);
      expect(await mockKV.get(KEY, 'json')).toMatchObject({ githubToken: 'short-lived', githubRefreshToken: 'rotated', githubTokenExpiresAt: now });
    } finally { clock.mockRestore(); }
  });

  it('REQ-GITHUB-002: rejects malformed App refresh JSON without forwarding a repository request', async () => {
    mockKV._set(KEY, { githubToken: 'expired', githubTokenSource: 'app', githubLogin: 'octocat',
      githubRefreshToken: 'old-refresh', githubTokenExpiresAt: Date.now() - 1000 } satisfies DeployKeys);
    const outboundPaths: string[] = [];
    mockFetch.mockImplementation(async (input: string) => {
      const path = new URL(input).pathname;
      outboundPaths.push(path);
      if (path === '/login/oauth/access_token') {
        return new Response('{invalid JSON}', { headers: { 'Content-Type': 'application/json' } });
      }
      return ok([]);
    });
    const response = await createTestApp(ENT).request('/api/github/repos');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'NOT_CONNECTED' });
    expect(outboundPaths).toEqual(['/login/oauth/access_token']);
  });

  it('REQ-GITHUB-002: reports a connection conflict for an expired App connection after switching to OAuth', async () => {
    const saved = { githubToken: 'expired', githubTokenSource: 'app', githubLogin: 'octocat',
      githubRefreshToken: 'old-refresh', githubTokenExpiresAt: Date.now() - 1000 } satisfies DeployKeys;
    mockKV._set(KEY, saved);
    const app = createTestApp({ ENTERPRISE_MODE: 'active', OAUTH_CLIENT_ID: 'oauth-id', OAUTH_CLIENT_SECRET: 'oauth-secret' });
    const status = await app.request('/api/github/status');
    expect(await status.json()).toMatchObject({ connected: true, source: 'app' });
    const repos = await app.request('/api/github/repos');
    expect(repos.status).toBe(409);
    expect(await repos.json()).toMatchObject({ code: 'NOT_CONNECTED' });
    expect(mockKV._store.get(KEY)).toBe(JSON.stringify(saved));
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('REQ-GITHUB-007: reports the same connection conflict in non-enterprise', async () => {
    const res = await createTestApp({}).request('/api/github/repos');
    expect(res.status).toBe(409);
    expect((await res.json() as Record<string, unknown>).code).toBe('NOT_CONNECTED');
  });

  it('REQ-GITHUB-002: passes through only valid GitHub size in KB from the authenticated list page', async () => {
    mockKV._set(KEY, { githubToken: 'owner-canary', githubTokenSource: 'oauth' } satisfies DeployKeys);
    mockKV._set('deploy-github:another-bucket', { githubToken: 'other-canary', githubTokenSource: 'oauth' } satisfies DeployKeys);
    const sizes = [1537, 0, undefined, null, -1, '12', false, 1.5, Number.MAX_SAFE_INTEGER + 1];
    const summaries = sizes.map((_, i) => ({
      name: `project-${i}`, full_name: `team/project-${i}`, owner: 'team', private: true, visibility: 'private',
      default_branch: 'trunk', updated_at: '2026-01-01T00:00:00Z', pushed_at: '2026-01-02T00:00:00Z',
    }));
    mockFetch.mockResolvedValueOnce(ok(summaries.map((repo, i) => ({
      ...repo, owner: { login: repo.owner }, ...(sizes[i] !== undefined && { size: sizes[i] }),
      permissions: { admin: true }, description: 'private provider metadata',
    }))));

    const response = await createTestApp(ENT).request('/api/github/repos?page=2');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      page: 2, hasMore: false,
      repos: [{ ...summaries[0], size: 1537 }, { ...summaries[1], size: 0 }, ...summaries.slice(2)],
    });
    // The full provider request sequence excludes tree, detail and per-repository reads.
    expect(mockFetch.mock.calls.map(([url, init]) => {
      const target = new URL(url);
      return [target.origin + target.pathname, target.searchParams.get('page'), new Headers(init.headers).get('authorization')];
    })).toEqual([['https://api.github.com/user/repos', '2', 'Bearer owner-canary']]);
  });

  it('REQ-GITHUB-002: proxies the user repos with the stored token and never returns the token', async () => {
    mockKV._set(KEY, { githubToken: 'gho_secret_tok', githubTokenSource: 'app' } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce(
      ok([
        { full_name: 'octo/repo', name: 'repo', owner: { login: 'octo' }, private: true, default_branch: 'main', updated_at: '2026-01-01T00:00:00Z', pushed_at: '2026-01-02T00:00:00Z' },
      ]),
    );

    const res = await createTestApp(ENT).request('/api/github/repos');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { repos: Array<Record<string, unknown>>; page: number; hasMore: boolean };
    expect(body.page).toBe(1);
    expect(body.hasMore).toBe(false);
    expect(body.repos).toHaveLength(1);
    expect(body.repos[0]).toMatchObject({ full_name: 'octo/repo', owner: 'octo', private: true, visibility: 'private', default_branch: 'main', pushed_at: '2026-01-02T00:00:00Z' });

    // upstream call carried the token + API version; response never leaks it
    const [, opts] = mockFetch.mock.calls[0];
    expect((opts as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer gho_secret_tok',
      'X-GitHub-Api-Version': '2022-11-28',
    });
    expect(JSON.stringify(body)).not.toContain('gho_secret_tok');
  });
});

// ─── GET /connect (REQ-GITHUB-001 / 002) ────────────────────────────────────

describe('GET /api/github/connect', () => {
  it.each([
    ['onboarding', '/app/onboarding'],
    ['https://outside.example', '/app/'],
  ])('REQ-AUTH-015: GitHub returns only to the signed connect surface for %s', async (from, path) => {
    const app = createTestApp({ OAUTH_CLIENT_ID: 'oauth-cid', OAUTH_CLIENT_SECRET: 'oauth-sec', OAUTH_JWT_SECRET: 'state-secret' });
    const start = await app.request(`/api/github/connect?from=${encodeURIComponent(from)}&tier=minimal`);
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'gho_added_grant' })).mockResolvedValueOnce(ok({ login: 'octo' }));
    const result = await app.request(`/auth/github/connect/callback?code=code&state=${encodeURIComponent(state)}&from=onboarding`);
    const location = new URL(result.headers.get('location')!);
    expect(location.pathname).toBe(path);
    expect(location.search).toBe('?github=connected');
  });

  it('redirects to the provider authorize URL with a signed state + connect callback', async () => {
    const res = await createTestApp(ENT).request('/api/github/connect');
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!);
    expect(loc.host).toBe('github.com');
    expect(loc.pathname).toBe('/login/oauth/authorize');
    expect(loc.searchParams.get('client_id')).toBe('app-cid');
    expect(loc.searchParams.get('state')).toBeTruthy();
    expect(loc.searchParams.get('redirect_uri')).toMatch(/\/auth\/github\/connect\/callback$/);
  });

  it('503s when no provider is configured', async () => {
    const res = await createTestApp({ ENTERPRISE_MODE: 'active' }).request('/api/github/connect');
    expect(res.status).toBe(503);
    expect((await res.json() as Record<string, unknown>).code).toBe('GITHUB_NOT_CONFIGURED');
  });

  it('is reachable for a non-advanced authed user in non-enterprise (connect is not panel-gated)', async () => {
    const res = await createTestApp({ OAUTH_CLIENT_ID: 'oauth-cid', OAUTH_CLIENT_SECRET: 'oauth-sec', OAUTH_JWT_SECRET: 'state-secret' })
      .request('/api/github/connect');
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location')!);
    expect(loc.host).toBe('github.com');
    expect(loc.searchParams.get('state')).toBeTruthy();
  });

  it('feeds the scope tier into the OAuth-App authorize scope param', async () => {
    const env = { OAUTH_CLIENT_ID: 'oauth-cid', OAUTH_CLIENT_SECRET: 'oauth-sec', OAUTH_JWT_SECRET: 'state-secret' };
    const advanced = new URL(
      (await createTestApp(env).request('/api/github/connect?tier=advanced')).headers.get('location')!,
    );
    expect(advanced.searchParams.get('scope')).toContain('admin:repo_hook');
    const minimal = new URL(
      (await createTestApp(env).request('/api/github/connect?tier=minimal')).headers.get('location')!,
    );
    expect(minimal.searchParams.get('scope')).not.toContain('admin:repo_hook');
  });

  it('REQ-SETUP-030: uses only saved scopes for GitHub OAuth Apps and never for GitHub Apps', async () => {
    await mockKV.put(SETUP_KEYS.GITHUB_OAUTH_CUSTOM_SCOPES, 'public_repo\nuser:email');
    const oauthEnv = { OAUTH_CLIENT_ID: 'oauth-cid', OAUTH_CLIENT_SECRET: 'oauth-sec', OAUTH_JWT_SECRET: 'state-secret' };
    for (const [env, expected] of [
      [oauthEnv, 'public_repo user:email'],
      [{ ...oauthEnv, GITHUB_APP_CLIENT_ID: 'app-id', GITHUB_APP_CLIENT_SECRET: 'app-secret' }, null],
    ] as const) {
      const app = createTestApp(env);
      const response = await app.request('/api/github/connect?tier=advanced&scope=repo');
      expect(response.status).toBe(302);
      expect(new URL(response.headers.get('location')!).searchParams.get('scope')).toBe(expected);
      const status = await (await app.request('/api/github/status')).json() as { customScopesEnabled?: boolean };
      expect(status.customScopesEnabled).toBe(expected ? true : undefined);
      expect(JSON.stringify(status)).not.toMatch(/public_repo|user:email/);
    }
  });

  it.each(['minimal', 'recommended', 'advanced', 'default'])('REQ-GITHUB-317 AC5: requests read:user for the %s OAuth-App connection', async tier => {
    const env = { OAUTH_CLIENT_ID: 'oauth-cid', OAUTH_CLIENT_SECRET: 'oauth-sec', OAUTH_JWT_SECRET: 'state-secret' };
    const response = await createTestApp(env).request(`/api/github/connect${tier === 'default' ? '' : `?tier=${tier}`}`);
    expect(response.status).toBe(302);
    const redirect = new URL(response.headers.get('location')!);
    expect(redirect.searchParams.get('scope')?.split(' ')).toContain('read:user');
  });

  it('REQ-GITHUB-013: requests gist access for every OAuth-App connection tier', async () => {
    const env = { OAUTH_CLIENT_ID: 'oauth-cid', OAUTH_CLIENT_SECRET: 'oauth-sec', OAUTH_JWT_SECRET: 'state-secret' };

    for (const tier of ['minimal', 'recommended', 'advanced']) {
      const location = new URL(
        (await createTestApp(env).request(`/api/github/connect?tier=${tier}`)).headers.get('location')!,
      );
      expect(location.searchParams.get('scope')?.split(' ')).toContain('gist');
    }
  });
});

// ─── POST /disconnect (REQ-GITHUB-005) ──────────────────────────────────────

describe('POST /api/github/disconnect', () => {
  it('revokes + clears the token and returns success', async () => {
    mockKV._set(KEY, { githubToken: 'gho_x', githubTokenSource: 'app' } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce({ ok: true, status: 204, json: async () => ({}) });

    const res = await createTestApp(ENT).request('/api/github/disconnect', { method: 'POST' });
    expect(res.status).toBe(200);
    expect((await res.json() as Record<string, unknown>).success).toBe(true);
    expect(await mockKV.get(KEY)).toBeNull();
  });
});

// ─── POST /clone (REQ-GITHUB-004 running-session path) ───────────────────────

function containerJson(status: number, json: unknown) {
  return { status, json: async () => json };
}

describe('POST /api/github/clone', () => {
  const SID = 'sid12345678';

  it('is reachable in non-enterprise (panel no longer enterprise-gated) and forwards to the container', async () => {
    containerFetch.mockResolvedValueOnce(containerJson(200, { status: 'cloned', path: '/home/user/workspace/repo' }));
    const res = await createTestApp({}).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo', sessionId: SID }),
    });
    expect(res.status).toBe(200);
    expect(containerFetch).toHaveBeenCalled();
  });

  it('forwards to the container /internal/git-clone and relays a 200', async () => {
    containerFetch.mockResolvedValueOnce(containerJson(200, { status: 'cloned', path: '/home/user/workspace/repo' }));

    const res = await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo', ref: 'develop', sessionId: SID }),
    });

    expect(res.status).toBe(200);
    expect((await res.json() as Record<string, unknown>).status).toBe('cloned');

    // The forwarded request hit the internal clone path and carried repo+ref.
    expect(containerFetch).toHaveBeenCalledTimes(1);
    const forwarded = containerFetch.mock.calls[0][0] as Request;
    expect(new URL(forwarded.url).pathname).toBe('/internal/git-clone');
    expect(forwarded.method).toBe('POST');
    const sentBody = await forwarded.json() as Record<string, unknown>;
    expect(sentBody).toEqual({ repo: 'octo/repo', ref: 'develop' });
    // Container is addressed by the bucket+session-derived id.
    expect(vi.mocked(getContainer).mock.calls[0][1]).toBe('test-bucket-sid12345678');
  });

  it('REQ-GITHUB-015 AC3: tracks the repository on the session as soon as the clone succeeds', async () => {
    const key = 'session:test-bucket:sid12345678';
    mockKV._set(key, {
      id: SID, name: 'Test', userId: 'test-bucket', status: 'running',
      createdAt: '2024-01-15T09:00:00.000Z', lastAccessedAt: '2024-01-15T09:30:00.000Z',
    });
    containerFetch.mockResolvedValueOnce(containerJson(200, { status: 'cloned', path: '/home/user/workspace/repo' }));

    const res = await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo', ref: 'develop', sessionId: SID }),
    });

    expect(res.status).toBe(200);
    const persisted = await mockKV.get(key, 'json') as { clones?: Array<{ repo: string; ref?: string }> };
    expect(persisted.clones).toEqual([{ repo: 'octo/repo', ref: 'develop' }]);
    expect(buildCloneTargets(persisted.clones, undefined)).toBe('octo/repo#develop');
  });

  it('REQ-GITHUB-015 AC6: merges clone tracking into the latest session record', async () => {
    const key = 'session:test-bucket:sid12345678';
    containerFetch.mockImplementationOnce(async () => {
      mockKV._set(key, {
        id: SID, name: 'Renamed during clone', userId: 'test-bucket', status: 'running',
        createdAt: '2024-01-15T09:00:00.000Z', lastAccessedAt: '2024-01-15T09:30:00.000Z',
      });
      return containerJson(200, { status: 'cloned', path: '/home/user/workspace/repo' });
    });

    const res = await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo', sessionId: SID }),
    });

    expect(res.status).toBe(200);
    const persisted = await mockKV.get(key, 'json') as { name: string; clones: unknown };
    expect(persisted.name).toBe('Renamed during clone');
    expect(persisted.clones).toEqual([{ repo: 'octo/repo' }]);
  });

  it('REQ-GITHUB-015 AC6: rejects a clone request for a missing session before forwarding', async () => {
    mockKV._clear();

    const res = await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo', sessionId: SID }),
    });

    expect(res.status).toBe(404);
    expect((await res.json() as Record<string, unknown>).code).toBe('SESSION_NOT_FOUND');
    expect(containerFetch).not.toHaveBeenCalled();
  });

  it('REQ-GITHUB-319: an existing checkout is reported separately when tracking retries exhaust', async () => {
    let checkout: string | undefined;
    containerFetch.mockImplementationOnce(async () => {
      checkout = '/home/user/workspace/repo';
      return containerJson(200, { status: 'cloned', path: checkout });
    });
    // Model a persistently contended inventory at the D1 boundary, after the host completed.
    const prepare = mockD1.prepare.bind(mockD1);
    mockD1.prepare = (sql: string) => sql.includes('SET clones_json=')
      ? { bind: () => ({ run: async () => ({ success: true, meta: { changes: 0 } }) }) } as unknown as D1PreparedStatement
      : prepare(sql);
    const result = await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo', sessionId: SID }),
    });
    expect(checkout).toBe('/home/user/workspace/repo');
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: 'CLONE_TRACKING_UNCONFIRMED' });
    expect(await mockKV.get(`session:test-bucket:${SID}`, 'json')).not.toHaveProperty('clones');
  });

  it('REQ-GITHUB-015 AC6: does not return clone success when session persistence fails', async () => {
    containerFetch.mockResolvedValueOnce(containerJson(200, { status: 'cloned', path: '/home/user/workspace/repo' }));
    mockKV.put.mockRejectedValue(new Error('KV unavailable'));

    const res = await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo', sessionId: SID }),
    });

    expect(res.status).toBe(500);
  });

  it('REQ-GITHUB-015 AC3: does not track a repository when the clone did not succeed', async () => {
    const key = 'session:test-bucket:sid12345678';
    mockKV._set(key, {
      id: SID, name: 'Test', userId: 'test-bucket', status: 'running',
      createdAt: '2024-01-15T09:00:00.000Z', lastAccessedAt: '2024-01-15T09:30:00.000Z',
    });
    containerFetch.mockResolvedValueOnce(containerJson(502, { error: 'failed', code: 'CLONE_FAILED' }));

    await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo', sessionId: SID }),
    });

    expect((await mockKV.get(key, 'json') as { clones?: unknown }).clones).toBeUndefined();
  });

  it('relays a 409 collision verbatim', async () => {
    containerFetch.mockResolvedValueOnce(containerJson(409, { error: 'exists', code: 'CLONE_TARGET_EXISTS' }));

    const res = await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo', sessionId: SID }),
    });
    expect(res.status).toBe(409);
    expect((await res.json() as Record<string, unknown>).code).toBe('CLONE_TARGET_EXISTS');
  });

  it('relays a 502 clone failure verbatim', async () => {
    containerFetch.mockResolvedValueOnce(containerJson(502, { error: 'failed', code: 'CLONE_FAILED' }));

    const res = await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo', sessionId: SID }),
    });
    expect(res.status).toBe(502);
    expect((await res.json() as Record<string, unknown>).code).toBe('CLONE_FAILED');
  });

  it('omits ref from the forwarded body when not supplied', async () => {
    containerFetch.mockResolvedValueOnce(containerJson(200, { status: 'cloned', path: '/x' }));

    await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo', sessionId: SID }),
    });
    const forwarded = containerFetch.mock.calls[0][0] as Request;
    expect(await forwarded.json() as Record<string, unknown>).toEqual({ repo: 'octo/repo' });
  });

  it('rejects a malformed repo with 400 and never forwards', async () => {
    const res = await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'not-valid', sessionId: SID }),
    });
    expect(res.status).toBe(400);
    expect(containerFetch).not.toHaveBeenCalled();
  });

  it('rejects a missing sessionId with 400 and never forwards', async () => {
    const res = await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo' }),
    });
    expect(res.status).toBe(400);
    expect(containerFetch).not.toHaveBeenCalled();
  });

  it('returns 503 when the container body is not JSON (asleep DO)', async () => {
    containerFetch.mockResolvedValueOnce({ status: 503, json: async () => { throw new Error('not json'); } });

    const res = await createTestApp(ENT).request('/api/github/clone', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo: 'octo/repo', sessionId: SID }),
    });
    expect(res.status).toBe(503);
    expect((await res.json() as Record<string, unknown>).code).toBe('NOT_RUNNING');
  });
});

it('REQ-GITHUB-002 AC2: lists accessible organization repositories across provider pages', async () => {
  mockKV._set(KEY, { githubToken: 'gho_org_canary', githubTokenSource: 'oauth' } satisfies DeployKeys);
  const first = Array.from({ length: 50 }, (_, i) => ({ full_name: `team/repo${i}`, name: `repo${i}`,
    owner: { login: 'team' }, private: true, default_branch: 'trunk', updated_at: '2026-01-01T00:00:00Z' }));
  const last = { ...first[0], full_name: 'another-team/final', name: 'final', owner: { login: 'another-team' } };
  mockFetch.mockResolvedValueOnce(ok(first)).mockResolvedValueOnce(ok([last]));
  const app = createTestApp(ENT);
  for (const [page, upstream, hasMore] of [[1, first, true], [2, [last], false]] as const) {
    const response = await app.request(`/api/github/repos?page=${page}`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({ page, hasMore, repos: upstream.map(repo => ({ ...repo, owner: repo.owner.login, visibility: 'private' })) });
    expect(JSON.stringify(body)).not.toContain('gho_org_canary');
    const [url, init] = mockFetch.mock.calls[page - 1];
    const target = new URL(url);
    expect(target.origin + target.pathname).toBe('https://api.github.com/user/repos');
    expect(Object.fromEntries(target.searchParams)).toEqual({ sort: 'updated', per_page: '50', page: String(page),
      affiliation: 'owner,collaborator,organization_member' });
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer gho_org_canary');
  }
});

it('REQ-GITHUB-319 AC1+AC2: successful overflow clones persist only twenty candidates for the next restore', async () => {
  const key = 'session:test-bucket:sid12345678';
  const initial = await mockKV.get(key, 'json') as Record<string, unknown>;
  const retained = Array.from({ length: 20 }, (_, i) => ({ repo: `team/r${String(i).padStart(2, '0')}` }));
  mockKV._set(key, { ...initial, clones: retained });
  const app = createTestApp(ENT);
  // One sorts beyond the cap; the other displaces the previous last entry.
  for (const repo of ['team/z-omitted', 'team/a-retained']) {
    containerFetch.mockResolvedValueOnce(containerJson(200, { status: 'cloned', path: `/workspace/${repo.split('/')[1]}` }));
    const response = await app.request('/api/github/clone', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repo, sessionId: 'sid12345678' }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'cloned', path: `/workspace/${repo.split('/')[1]}` });
  }
  const saved = await mockKV.get(key, 'json') as { clones: Array<{ repo: string }> };
  const expected = [{ repo: 'team/a-retained' }, ...retained.slice(0, 19)];
  expect(saved.clones).toEqual(expected);
  expect(buildCloneTargets(saved.clones, undefined).split(' ')).toEqual(expected.map(item => item.repo));
  expect(buildCloneTargets(saved.clones, undefined)).not.toContain('team/z-omitted');
  expect(buildCloneTargets(saved.clones, undefined)).not.toContain('team/r19');
  let resume: Request | undefined;
  const container = { fetch: async (request: Request) => {
    if (new URL(request.url).pathname === '/_internal/getBucketName') return Response.json({ bucketName: 'test-bucket' });
    resume = request;
    return new Response(null, { status: 409 });
  } };
  await configureContainerDO({ generation: 0, container, bucketName: 'test-bucket', sessionId: 'sid12345678',
    userEmail: 'u@example.com', containerId: 'test-bucket-sid12345678', scopedCreds: { accessKeyId: 'ak', secretAccessKey: 'sk' },
    r2Config: { accountId: 'account', endpoint: 'https://r2.example.test' },
    tabConfig: [], terminalMode: 'classic', workspaceSyncEnabled: false, fastStartEnabled: false,
    sessionMode: 'default', sessionWorkspace: 'terminal', sleepAfter: '30m', managedResourcePolicy: 'mutable',
    gitCloneTargets: buildCloneTargets(saved.clones, undefined),
    logger: { info() {}, warn() {}, error() {}, debug() {} } as unknown as Logger });
  expect(resume?.method).toBe('POST');
  expect(new URL(resume!.url).pathname).toBe('/_internal/setBucketName');
  expect((await resume!.json() as { gitCloneTargets: string }).gitCloneTargets.split(' ')).toEqual(expected.map(item => item.repo));
});

it.each([['default', {}], ['saas', { SAAS_MODE: 'active' }], ['enterprise', ENT]] as const)(
  'REQ-GITHUB-317 AC1+AC3: %s nonadvanced connection is additive and authentication guards every connection action', async (_mode, mode) => {
    // A missing tier is pending in SaaS; exercise an active, nonadvanced user.
    vi.mocked(authenticateRequest).mockResolvedValue({
      user: { email: 'u@example.com', authenticated: true, role: 'user', subscriptionTier: 'free' },
      bucketName: 'test-bucket',
    });
    const env = { ...mode, OAUTH_CLIENT_ID: 'oauth-cid', OAUTH_CLIENT_SECRET: 'oauth-sec', OAUTH_JWT_SECRET: 'state-secret' };
    const app = createTestApp(env);
    mockKV._set('deploy-keys:test-bucket', { cloudflareApiToken: 'prior-cloudflare-grant', cloudflareAccountId: 'account' } satisfies DeployKeys);
    const before = await mockKV.get(KEY);
    const connect = await app.request('/api/github/connect');
    expect(connect.status).toBe(302);
    expect(await mockKV.get(KEY)).toBe(before);
    const authorize = new URL(connect.headers.get('location')!);
    const state = authorize.searchParams.get('state')!;
    const callback = `/auth/github/connect/callback?code=code&state=${encodeURIComponent(state)}`;
    for (const [path, method] of [['/api/github/connect', 'GET'], [callback, 'GET'], ['/api/github/disconnect', 'POST']]) {
      vi.mocked(authenticateRequest).mockRejectedValueOnce(new AuthError('Authentication required'));
      const denied = await app.request(path, { method });
      expect(denied.status).toBe(path === callback ? 302 : 401);
      if (path === callback) expect(denied.headers.get('location')).toContain('error=session-expired');
      expect(await mockKV.get(KEY)).toBe(before);
      expect(mockFetch).not.toHaveBeenCalled();
    }
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'gho_added_grant' })).mockResolvedValueOnce(ok({ login: 'octo' }));
    const connected = await app.request(callback);
    expect(connected.status).toBe(302);
    expect(connected.headers.get('location')).toContain('github=connected');
    expect(connected.headers.get('set-cookie')).toBeNull();
    expect(await getValidGithubToken({ KV: mockKV, ...env } as Env, 'test-bucket')).toBe('gho_added_grant');
    expect(await mockKV.get(KEY, 'json')).toMatchObject({ githubToken: 'gho_added_grant', githubLogin: 'octo' });
    expect(await mockKV.get('deploy-keys:test-bucket', 'json')).toEqual({ cloudflareApiToken: 'prior-cloudflare-grant', cloudflareAccountId: 'account' });
    mockFetch.mockResolvedValueOnce(ok({}));
    const disconnected = await app.request('/api/github/disconnect', { method: 'POST' });
    expect(disconnected.status).toBe(200);
    expect(await disconnected.json()).toEqual({ success: true });
    expect(await getValidGithubToken({ KV: mockKV, ...env } as Env, 'test-bucket')).toBeNull();
    expect(await mockKV.get('deploy-keys:test-bucket', 'json')).toEqual({ cloudflareApiToken: 'prior-cloudflare-grant', cloudflareAccountId: 'account' });
  });
