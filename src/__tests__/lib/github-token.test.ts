import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Env, DeployKeys } from '../../types';
import { createMockKV } from '../helpers/mock-kv';
import {
  storeGithubConnection,
  clearGithubConnection,
  getValidGithubToken,
  getGithubConnectionStatus,
  getGithubProvider,
  connectGithub,
  disconnectGithub,
} from '../../lib/github-token';
import { SETUP_KEYS } from '../../lib/kv-keys';
import { encryptForKV, getAndDecrypt, importEncryptionKey } from '../../lib/kv-crypto';

vi.mock('../../lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }),
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const BUCKET = 'test-bucket';
const KEY = `deploy-github:${BUCKET}`;
const LEGACY_KEY = `deploy-keys:${BUCKET}`;
const APP_ENV = { GITHUB_APP_CLIENT_ID: 'app-cid', GITHUB_APP_CLIENT_SECRET: 'app-sec' };
const OAUTH_ENV = { OAUTH_CLIENT_ID: 'oauth-cid', OAUTH_CLIENT_SECRET: 'oauth-sec' };

let mockKV: ReturnType<typeof createMockKV>;

function env(over: Partial<Env> = {}): Env {
  return { KV: mockKV, ...over } as Env;
}
function ok(json: unknown) {
  return { ok: true, status: 200, json: async () => json };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockKV = createMockKV();
});
afterEach(() => {
  vi.useRealTimers();
});

// ─── Storage & status (REQ-GITHUB-001) ─────────────────────────────────────

describe('github-token storage & status / REQ-GITHUB-001', () => {
  it('persists an app connection and reads it back via status + a fresh token (no network)', async () => {
    await storeGithubConnection(env(), BUCKET, {
      accessToken: 'gho_a',
      source: 'app',
      refreshToken: 'ghr_a',
      expiresAt: Date.now() + 3_600_000,
      login: 'octo',
    });

    expect(await getGithubConnectionStatus(env(), BUCKET)).toEqual({
      connected: true,
      login: 'octo',
      source: 'app',
    });
    expect(await getValidGithubToken(env(), BUCKET)).toBe('gho_a');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('does not reuse legacy GitHub credentials before reconnect or after disconnect', async () => {
    const cloudflare = { cloudflareApiToken: 'cf', cloudflareAccountId: 'acct' };
    mockKV._set(LEGACY_KEY, { ...cloudflare, githubToken: 'legacy-gh', githubTokenSource: 'oauth' });
    expect(await getGithubConnectionStatus(env(), BUCKET)).toEqual({ connected: false });
    expect(await getValidGithubToken(env(), BUCKET)).toBeNull();

    await storeGithubConnection(env(), BUCKET, { accessToken: 'current-gh', source: 'oauth' });
    expect(await getValidGithubToken(env(), BUCKET)).toBe('current-gh');
    await clearGithubConnection(env(), BUCKET);
    expect(await getValidGithubToken(env(), BUCKET)).toBeNull();
    expect(await mockKV.get(LEGACY_KEY, 'json')).toMatchObject(cloudflare);
  });

  it('clearing deletes the entry entirely when nothing else remains', async () => {
    mockKV._set(KEY, { githubToken: 'x', githubTokenSource: 'pat' } satisfies DeployKeys);

    await clearGithubConnection(env(), BUCKET);

    expect(mockKV.delete).toHaveBeenCalledWith(KEY);
    expect(await mockKV.get(KEY)).toBeNull();
  });

  it('encrypts the token at rest when ENCRYPTION_KEY is set, and round-trips on read', async () => {
    const rawKey = crypto.getRandomValues(new Uint8Array(32));
    const ENCRYPTION_KEY = btoa(String.fromCharCode(...rawKey));

    await storeGithubConnection(env({ ENCRYPTION_KEY }), BUCKET, {
      accessToken: 'gho_secret_xyz',
      source: 'oauth',
    });

    const blob = mockKV._store.get(KEY)!;
    expect(blob.startsWith('v1:')).toBe(true);
    expect(blob).not.toContain('gho_secret_xyz');
    expect(await getValidGithubToken(env({ ENCRYPTION_KEY }), BUCKET)).toBe('gho_secret_xyz');
  });
});

// ─── getValidGithubToken: expiry / refresh / fail-closed (REQ-GITHUB-001) ───

describe('getValidGithubToken', () => {
  it('returns a manually-pasted PAT verbatim, no network', async () => {
    mockKV._set(KEY, { githubToken: 'ghp_pat', githubTokenSource: 'pat' } satisfies DeployKeys);
    expect(await getValidGithubToken(env(), BUCKET)).toBe('ghp_pat');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns a long-lived OAuth token without refreshing', async () => {
    mockKV._set(KEY, { githubToken: 'gho_oauth', githubTokenSource: 'oauth' } satisfies DeployKeys);
    expect(await getValidGithubToken(env(OAUTH_ENV), BUCKET)).toBe('gho_oauth');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns a fresh App token without refreshing', async () => {
    mockKV._set(KEY, {
      githubToken: 'gho_fresh',
      githubTokenSource: 'app',
      githubTokenExpiresAt: Date.now() + 3_600_000,
    } satisfies DeployKeys);
    expect(await getValidGithubToken(env(APP_ENV), BUCKET)).toBe('gho_fresh');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('refreshes a near-expiry App token, persists the rotated token+expiry, preserves login', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
    const now = Date.now();
    mockKV._set(KEY, {
      githubToken: 'gho_old',
      githubTokenSource: 'app',
      githubRefreshToken: 'ghr_old',
      githubTokenExpiresAt: now + 60_000, // inside the 5-min refresh skew
      githubLogin: 'octo',
    } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'gho_new', refresh_token: 'ghr_new', expires_in: 28_800 }));

    const tok = await getValidGithubToken(env(APP_ENV), BUCKET);

    expect(tok).toBe('gho_new');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, opts] = mockFetch.mock.calls[0];
    expect(String(url)).toContain('/login/oauth/access_token');
    expect(JSON.parse((opts as RequestInit).body as string)).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'ghr_old',
    });
    const raw = (await mockKV.get(KEY, 'json')) as DeployKeys;
    expect(raw.githubToken).toBe('gho_new');
    expect(raw.githubRefreshToken).toBe('ghr_new');
    expect(raw.githubTokenExpiresAt).toBe(now + 28_800 * 1000);
    expect(raw.githubLogin).toBe('octo');
  });

  it('rotates a near-expiry OAuth App grant and reads back the new token and expiry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
    await storeGithubConnection(env(), BUCKET, { source: 'oauth', accessToken: 'old', refreshToken: 'old-refresh',
      expiresAt: Date.now() + 60_000, login: 'octo' });
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 28_800 }));

    expect(await getValidGithubToken(env(OAUTH_ENV), BUCKET)).toBe('fresh');
    const [url, init] = mockFetch.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe('/login/oauth/access_token');
    expect(JSON.parse(String(init.body))).toMatchObject({ client_id: 'oauth-cid', grant_type: 'refresh_token', refresh_token: 'old-refresh' });
    expect(await mockKV.get(KEY, 'json')).toMatchObject({ githubToken: 'fresh', githubTokenSource: 'oauth',
      githubRefreshToken: 'rotated', githubTokenExpiresAt: Date.now() + 28_800_000, githubLogin: 'octo' });
    await expect(getValidGithubToken(env(OAUTH_ENV), BUCKET)).resolves.toBe('fresh');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no refresh token', null, OAUTH_ENV],
    ['a different configured provider type', 'old-refresh', { ...OAUTH_ENV, ...APP_ENV }],
  ] as const)('does not forward an expired OAuth App grant with %s', async (_label, refreshToken, config) => {
    const stored = { githubToken: 'old', githubTokenSource: 'oauth', githubRefreshToken: refreshToken,
      githubTokenExpiresAt: Date.now() - 1000 } satisfies DeployKeys;
    mockKV._set(KEY, stored);
    expect(await getValidGithubToken(env(config), BUCKET)).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(await mockKV.get(KEY, 'json')).toEqual(stored);
  });

  it('fails closed (null) when an expired App token has no refresh token', async () => {
    mockKV._set(KEY, {
      githubToken: 'gho_dead',
      githubTokenSource: 'app',
      githubTokenExpiresAt: Date.now() - 1000,
    } satisfies DeployKeys);
    expect(await getValidGithubToken(env(APP_ENV), BUCKET)).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('fails closed (null) when the refresh call fails — never returns the stale token', async () => {
    mockKV._set(KEY, {
      githubToken: 'gho_old',
      githubTokenSource: 'app',
      githubRefreshToken: 'ghr',
      githubTokenExpiresAt: Date.now() - 1000,
    } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({ error: 'bad_refresh' }) });
    expect(await getValidGithubToken(env(APP_ENV), BUCKET)).toBeNull();
  });

  it.each<[string, Partial<DeployKeys> | null, string | null, boolean?]>([
    ['provider rejected the stale refresh', {}, 'gho_winner'],
    ['provider also returned a token', {}, 'gho_winner', true],
    ['same login with different casing', { githubLogin: 'Octo' }, 'gho_winner'],
    ['different account', { githubLogin: 'different-account' }, null],
    ['reconnected during a successful exchange', { githubLogin: 'different-account' }, null, true],
    ['disconnected', null, null],
    ['different provider', { githubTokenSource: 'oauth' }, null],
    ['unchanged access token', { githubToken: 'gho_stale' }, null],
    ['unchanged refresh token', { githubRefreshToken: 'ghr_stale' }, null],
    ['no recorded expiry', { githubTokenExpiresAt: null }, null],
    ['competing grant already due for renewal', { githubTokenExpiresAt: Date.now() + 60_000 }, null, true],
  ])('REQ-GITHUB-001: reconciles a lost App renewal (%s)', async (_scenario, grant, expected, providerAlsoReturnedToken) => {
    mockKV._set(KEY, {
      githubToken: 'gho_stale', githubTokenSource: 'app', githubRefreshToken: 'ghr_stale',
      githubTokenExpiresAt: Date.now() - 1000, githubLogin: 'octo',
    } satisfies DeployKeys);
    const stored = grant === null ? null : {
      githubToken: 'gho_winner', githubTokenSource: 'app', githubRefreshToken: 'ghr_winner',
      githubTokenExpiresAt: Date.now() + 3_600_000, githubLogin: 'octo', ...grant,
    } satisfies DeployKeys;
    mockFetch.mockImplementationOnce(async () => {
      if (stored) mockKV._set(KEY, stored);
      else await mockKV.delete(KEY);
      return providerAlsoReturnedToken
        ? ok({ access_token: 'gho_loser', refresh_token: 'ghr_loser', expires_in: 28_800 })
        : { ok: false, status: 401, json: async () => ({ error: 'bad_refresh' }) };
    });
    expect(await getValidGithubToken(env(APP_ENV), BUCKET)).toBe(expected);
    expect(await mockKV.get(KEY, 'json')).toEqual(stored);
  });

  it.each(['oauth', 'app'] as const)('REQ-GITHUB-001: a losing OAuth renewal only reuses a fresh same-provider grant (%s)', async source => {
    mockKV._set(KEY, { githubToken: 'stale', githubTokenSource: 'oauth', githubRefreshToken: 'stale-refresh',
      githubTokenExpiresAt: Date.now() - 1000, githubLogin: 'octo' });
    const winner = { githubToken: 'winner', githubTokenSource: source, githubRefreshToken: 'winner-refresh',
      githubTokenExpiresAt: Date.now() + 3_600_000, githubLogin: 'octo' };
    mockFetch.mockImplementationOnce(async () => {
      mockKV._set(KEY, winner);
      return ok({ error: 'bad_refresh_token' });
    });
    expect(await getValidGithubToken(env(OAUTH_ENV), BUCKET)).toBe(source === 'oauth' ? 'winner' : null);
    expect(await mockKV.get(KEY, 'json')).toEqual(winner);
  });

  it('returns null when not connected', async () => {
    expect(await getValidGithubToken(env(), BUCKET)).toBeNull();
  });
});

// ─── Provider selection (REQ-GITHUB-001) ───────────────────────────────────

describe('getGithubProvider', () => {
  it('selects the GitHub App provider when app env config is present', async () => {
    expect((await getGithubProvider(env(APP_ENV)))?.source).toBe('app');
  });
  it('selects the OAuth App provider when only oauth env config is present', async () => {
    expect((await getGithubProvider(env(OAUTH_ENV)))?.source).toBe('oauth');
  });
  it('prefers the GitHub App when both env configs are present', async () => {
    expect((await getGithubProvider(env({ ...APP_ENV, ...OAUTH_ENV })))?.source).toBe('app');
  });
  it('returns null when neither is configured (non-enterprise)', async () => {
    expect(await getGithubProvider(env())).toBeNull();
  });

  // REQ-GITHUB-008: enterprise resolves the provider + credentials from Setup→KV.
  it('enterprise resolves the GitHub App provider + credentials from KV by type', async () => {
    mockKV.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, 'app');
    mockKV.put(SETUP_KEYS.GITHUB_APP_CLIENT_ID, 'kv-app-cid');
    mockKV.put(SETUP_KEYS.GITHUB_APP_CLIENT_SECRET, JSON.stringify({ secret: 'kv-app-sec' }));
    const p = await getGithubProvider(env({ ENTERPRISE_MODE: 'active' }));
    expect(p?.source).toBe('app');
    // The KV client id is the one actually used (it rides the authorize URL).
    const url = new URL(p!.authorizeUrl({ state: 's', redirectUri: 'r' }));
    expect(url.searchParams.get('client_id')).toBe('kv-app-cid');
  });
  it('enterprise resolves the OAuth App provider from KV when type is oauth', async () => {
    mockKV.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, 'oauth');
    mockKV.put(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID, 'kv-oauth-cid');
    mockKV.put(SETUP_KEYS.GITHUB_OAUTH_CLIENT_SECRET, JSON.stringify({ secret: 'kv-oauth-sec' }));
    expect((await getGithubProvider(env({ ENTERPRISE_MODE: 'active' })))?.source).toBe('oauth');
  });
  it('REQ-GITHUB-318 AC1: encrypted Setup credentials take precedence over deployment credentials', async () => {
    const ENCRYPTION_KEY = Buffer.alloc(32, 11).toString('base64');
    const key = await importEncryptionKey(ENCRYPTION_KEY);
    const secretKey = SETUP_KEYS.GITHUB_OAUTH_CLIENT_SECRET;
    const setupSecret = 'synthetic-setup-secret';
    const ciphertext = await encryptForKV(JSON.stringify({ secret: setupSecret }), key, secretKey);
    await mockKV.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, 'oauth');
    await mockKV.put(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID, 'kv-oauth-cid');
    await mockKV.put(secretKey, ciphertext);
    const provider = await getGithubProvider(env({ ENTERPRISE_MODE: 'active', ...APP_ENV, ENCRYPTION_KEY }));
    expect(provider?.source).toBe('oauth');
    const redirectUri = 'https://example.test/callback';
    const url = new URL(provider!.authorizeUrl({ state: 'synthetic-state', redirectUri }));
    expect(url.searchParams.get('client_id')).toBe('kv-oauth-cid');
    mockFetch.mockImplementationOnce(async (endpoint: string, request: RequestInit) => {
      const submitted = JSON.parse(String(request.body));
      return endpoint === 'https://github.com/login/oauth/access_token'
        && submitted.client_id === 'kv-oauth-cid' && submitted.client_secret === setupSecret
        ? ok({ access_token: 'synthetic-access-token' })
        : ok({ error: 'incorrect_client_credentials' });
    });
    await expect(provider!.exchangeCode('synthetic-code', redirectUri)).resolves.toMatchObject({ accessToken: 'synthetic-access-token' });
    expect(await mockKV.get(secretKey)).toBe(ciphertext);
  });
  it('enterprise falls back to env when the KV config is incomplete (missing secret)', async () => {
    mockKV.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, 'app');
    mockKV.put(SETUP_KEYS.GITHUB_APP_CLIENT_ID, 'kv-app-cid');
    // No secret stored ⇒ KV resolution fails closed ⇒ env fallback.
    expect((await getGithubProvider(env({ ENTERPRISE_MODE: 'active', ...OAUTH_ENV })))?.source).toBe('oauth');
  });
  it('REQ-GITHUB-001 AC5: a non-string Setup secret uses the configured deployment fallback', async () => {
    await mockKV.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, 'app');
    await mockKV.put(SETUP_KEYS.GITHUB_APP_CLIENT_ID, 'synthetic-setup-app-id');
    await mockKV.put(SETUP_KEYS.GITHUB_APP_CLIENT_SECRET, JSON.stringify({ secret: 42 }));
    const provider = await getGithubProvider(env(OAUTH_ENV));
    expect(provider?.source).toBe('oauth');
    const url = new URL(provider!.authorizeUrl({ state: 'synthetic-state', redirectUri: 'https://example.test/callback' }));
    expect(url.searchParams.get('client_id')).toBe(OAUTH_ENV.OAUTH_CLIENT_ID);
  });
  it.each([false, true])('REQ-GITHUB-008 AC4: unreadable Setup ciphertext uses only an available environment provider (fallback=%s)', async (withFallback) => {
    const ENCRYPTION_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(11)));
    const cryptoKey = await importEncryptionKey(ENCRYPTION_KEY);
    const secretKey = SETUP_KEYS.GITHUB_APP_CLIENT_SECRET;
    const encrypted = await encryptForKV(JSON.stringify({ secret: 'synthetic-setup-app-secret' }), cryptoKey, secretKey);
    // Alter a synthetic authentication tag, never the immutable deployment key.
    const bytes = Uint8Array.from(atob(encrypted.slice(3)), char => char.charCodeAt(0));
    bytes[bytes.length - 1] ^= 1;
    const unreadable = `v1:${btoa(String.fromCharCode(...bytes))}`;
    await mockKV.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, 'app');
    await mockKV.put(SETUP_KEYS.GITHUB_APP_CLIENT_ID, 'synthetic-setup-app-id');
    await mockKV.put(secretKey, unreadable);
    const deployment = env({ ENTERPRISE_MODE: 'active', ENCRYPTION_KEY, ...(withFallback ? OAUTH_ENV : {}) });
    expect(await getAndDecrypt(mockKV as unknown as KVNamespace, secretKey, cryptoKey)).toBeNull();
    const provider = await getGithubProvider(deployment);
    if (withFallback) {
      expect(provider?.source).toBe('oauth');
      const url = new URL(provider!.authorizeUrl({ state: 'synthetic-state', redirectUri: 'https://example.test/callback' }));
      expect(url.searchParams.get('client_id')).toBe(OAUTH_ENV.OAUTH_CLIENT_ID);
    } else expect(provider).toBeNull();
    expect(await mockKV.get(secretKey)).toBe(unreadable);
  });

  it('REQ-GITHUB-008 AC4: encrypted Setup secret without a configured key propagates the KV JSON rejection without mutation', async () => {
    const key = await importEncryptionKey(btoa(String.fromCharCode(...new Uint8Array(32).fill(11))));
    const secretKey = SETUP_KEYS.GITHUB_APP_CLIENT_SECRET;
    const encrypted = await encryptForKV(JSON.stringify({ secret: 'synthetic-saved-secret' }), key, secretKey);
    await mockKV.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, 'app');
    await mockKV.put(SETUP_KEYS.GITHUB_APP_CLIENT_ID, 'synthetic-setup-id');
    await mockKV.put(secretKey, encrypted);
    const read = mockKV.get.getMockImplementation()!;
    mockKV.get.mockImplementation(async (name, type) => {
      // Real KV's JSON read rejects non-JSON ciphertext; the shared fake
      // otherwise returns a raw string on JSON parse failure.
      if (name === secretKey && type === 'json') return JSON.parse(encrypted);
      return read(name, type);
    });
    await expect(getGithubProvider(env({ ENTERPRISE_MODE: 'active', ...OAUTH_ENV }))).rejects.toBeInstanceOf(SyntaxError);
    expect(await mockKV.get(secretKey)).toBe(encrypted);
    expect(await mockKV.get(SETUP_KEYS.GITHUB_APP_CLIENT_ID)).toBe('synthetic-setup-id');
    expect(mockFetch).not.toHaveBeenCalled();
    // Current rejection is NOT evidence of successful environment fallback.
  });

  it('enterprise returns null when neither KV nor env is configured', async () => {
    expect(await getGithubProvider(env({ ENTERPRISE_MODE: 'active' }))).toBeNull();
  });

  // The admin Setup wizard is admin-gated in every mode, so a KV-configured
  // provider must also resolve in non-enterprise deployments (REQ-GITHUB-008).
  it('non-enterprise resolves the provider from the admin Setup KV', async () => {
    mockKV.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, 'oauth');
    mockKV.put(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID, 'kv-oauth-cid');
    mockKV.put(SETUP_KEYS.GITHUB_OAUTH_CLIENT_SECRET, JSON.stringify({ secret: 'kv-oauth-sec' }));
    const p = await getGithubProvider(env()); // no ENTERPRISE_MODE
    expect(p?.source).toBe('oauth');
    const url = new URL(p!.authorizeUrl({ state: 's', redirectUri: 'r' }));
    expect(url.searchParams.get('client_id')).toBe('kv-oauth-cid');
  });
  it('non-enterprise Setup KV config wins over the login OAuth env vars', async () => {
    mockKV.put(SETUP_KEYS.GITHUB_PROVIDER_TYPE, 'app');
    mockKV.put(SETUP_KEYS.GITHUB_APP_CLIENT_ID, 'kv-app-cid');
    mockKV.put(SETUP_KEYS.GITHUB_APP_CLIENT_SECRET, JSON.stringify({ secret: 'kv-app-sec' }));
    expect((await getGithubProvider(env(OAUTH_ENV)))?.source).toBe('app');
  });
});

// ─── Authorize URL (REQ-GITHUB-001) ────────────────────────────────────────

describe('authorizeUrl', () => {
  it('App URL carries client_id/state/redirect_uri and no scope param', async () => {
    const url = new URL(
      (await getGithubProvider(env(APP_ENV)))!.authorizeUrl({ state: 's1', redirectUri: 'https://cf/cb' }),
    );
    expect(url.host).toBe('github.com');
    expect(url.pathname).toBe('/login/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe('app-cid');
    expect(url.searchParams.get('state')).toBe('s1');
    expect(url.searchParams.get('redirect_uri')).toBe('https://cf/cb');
    expect(url.searchParams.get('scope')).toBeNull();
  });

  it('OAuth URL requests the default connection scope including gist', async () => {
    const url = new URL(
      (await getGithubProvider(env(OAUTH_ENV)))!.authorizeUrl({ state: 's', redirectUri: 'https://cf/cb' }),
    );
    expect(url.searchParams.get('scope')).toBe('repo gist read:org workflow read:user');
  });

  it('honours the GITHUB_HOST override for data-residency tenants', async () => {
    const url = new URL(
      (await getGithubProvider(env({ ...APP_ENV, GITHUB_HOST: 'ghe.example.com' })))!.authorizeUrl({
        state: 's',
        redirectUri: 'r',
      }),
    );
    expect(url.host).toBe('ghe.example.com');
  });
});

// ─── Code exchange (REQ-GITHUB-001) ────────────────────────────────────────

describe('connectGithub (code exchange)', () => {
  it('App exchange stores token + refresh + expiry + login', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
    mockFetch
      .mockResolvedValueOnce(ok({ access_token: 'gho_app', refresh_token: 'ghr_app', expires_in: 28_800 }))
      .mockResolvedValueOnce(ok({ login: 'octo' }));

    const conn = await connectGithub(env(APP_ENV), BUCKET, 'code123', 'https://cf/cb');

    expect(conn).toMatchObject({
      source: 'app',
      accessToken: 'gho_app',
      refreshToken: 'ghr_app',
      expiresAt: Date.now() + 28_800 * 1000,
      login: 'octo',
    });
    const raw = (await mockKV.get(KEY, 'json')) as DeployKeys;
    expect(raw.githubToken).toBe('gho_app');
    expect(raw.githubTokenSource).toBe('app');
    expect(JSON.parse((mockFetch.mock.calls[0][1] as RequestInit).body as string)).toMatchObject({
      code: 'code123',
      redirect_uri: 'https://cf/cb',
      client_id: 'app-cid',
    });
  });

  it('OAuth exchange stores expiring grant metadata at rest and renews using the saved refresh token', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
    const config = env({ ...OAUTH_ENV, ENCRYPTION_KEY: Buffer.alloc(32, 41).toString('base64') });
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'first-oauth', refresh_token: 'first-refresh', expires_in: 28_800 }))
      .mockResolvedValueOnce(ok({ login: 'octo' }))
      .mockResolvedValueOnce(ok({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 28_800 }));
    await connectGithub(config, BUCKET, 'c', 'https://cf/cb');
    const stored = await mockKV.get(KEY, 'text');
    expect(stored).toEqual(expect.stringMatching(/^v1:/));
    expect(stored).not.toContain('first-refresh');
    expect(await getValidGithubToken(config, BUCKET)).toBe('first-oauth');
    vi.setSystemTime(Date.now() + 28_800_000);
    expect(await getValidGithubToken(config, BUCKET)).toBe('fresh');
    expect(JSON.parse(String(mockFetch.mock.calls[2]![1].body))).toMatchObject({
      client_id: 'oauth-cid', grant_type: 'refresh_token', refresh_token: 'first-refresh',
    });
  });

  it.each([
    { expires_in: 28_800 },
    { refresh_token: 'incomplete-refresh' },
    { access_token: 'bad\naccess', refresh_token: 'rotated', expires_in: 28_800 },
    { refresh_token: 'bad refresh', expires_in: 28_800 },
  ])('an invalid expiring OAuth exchange leaves the stored grant untouched (%j)', async metadata => {
    const existing = { githubToken: 'existing', githubTokenSource: 'oauth' } satisfies DeployKeys;
    mockKV._set(KEY, existing);
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'replacement', ...metadata }));
    await expect(connectGithub(env(OAUTH_ENV), BUCKET, 'c', 'https://cf/cb')).rejects.toThrow();
    expect(mockFetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/login/oauth/access_token']);
    expect(await mockKV.get(KEY, 'json')).toEqual(existing);
  });

  it('OAuth exchange stores a long-lived token with no refresh/expiry', async () => {
    mockFetch
      .mockResolvedValueOnce(ok({ access_token: 'gho_oauth_x' }))
      .mockResolvedValueOnce(ok({ login: 'octo' }));

    const conn = await connectGithub(env(OAUTH_ENV), BUCKET, 'c', 'https://cf/cb');

    expect(conn.source).toBe('oauth');
    expect(conn.refreshToken).toBeUndefined();
    expect(conn.expiresAt).toBeUndefined();
    const raw = (await mockKV.get(KEY, 'json')) as DeployKeys;
    expect(raw.githubToken).toBe('gho_oauth_x');
    expect(raw.githubRefreshToken).toBeNull();
  });

  it('throws when the code exchange returns an error', async () => {
    mockFetch.mockResolvedValueOnce(ok({ error: 'bad_verification_code' }));
    await expect(connectGithub(env(APP_ENV), BUCKET, 'bad', 'r')).rejects.toThrow();
  });
});

// ─── Disconnect / revoke (REQ-GITHUB-005) ──────────────────────────────────

describe('disconnectGithub', () => {
  it('revokes at GitHub and clears the field for an app/oauth token', async () => {
    mockKV._set(KEY, { githubToken: 'gho_x', githubTokenSource: 'app' } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce({ ok: true, status: 204, json: async () => ({}) });

    await disconnectGithub(env(APP_ENV), BUCKET);

    const [url, opts] = mockFetch.mock.calls[0];
    expect(String(url)).toContain('/applications/app-cid/token');
    expect((opts as RequestInit).method).toBe('DELETE');
    expect(await mockKV.get(KEY)).toBeNull();
  });

  it('REQ-GITHUB-005 AC2: provider failure clears GitHub fields while preserving unrelated deploy keys', async () => {
    mockKV._set(KEY, {
      githubToken: 'gho_x',
      githubTokenSource: 'oauth',
      githubLogin: 'octo',
    } satisfies DeployKeys);
    mockKV._set(LEGACY_KEY, { cloudflareApiToken: 'cf_token' });

    await disconnectGithub(env(), BUCKET);

    expect(await getValidGithubToken(env(), BUCKET)).toBeNull();
    expect(await mockKV.get(LEGACY_KEY, 'json')).toEqual({ cloudflareApiToken: 'cf_token' });
  });

  it('ordinary disconnect neither revokes nor removes a retired OAuth grant', async () => {
    const legacy = { githubToken: 'retired-oauth', githubTokenSource: 'oauth' } satisfies DeployKeys;
    mockKV._set(LEGACY_KEY, legacy);
    mockFetch.mockImplementation(async () => { throw new Error('Unexpected GitHub request'); });
    await disconnectGithub(env(OAUTH_ENV), BUCKET);
    expect(await mockKV.get(LEGACY_KEY, 'json')).toEqual(legacy);
    expect(await getValidGithubToken(env(OAUTH_ENV), BUCKET)).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('fails open and clears an OAuth token when provider configuration is unavailable', async () => {
    mockKV._set(KEY, { githubToken: 'gho_x', githubTokenSource: 'oauth' } satisfies DeployKeys);

    await disconnectGithub(env(), BUCKET);

    expect(await mockKV.get(KEY)).toBeNull();
  });

  it('fails open and clears an OAuth token when provider revocation returns non-success', async () => {
    mockKV._set(KEY, { githubToken: 'gho_x', githubTokenSource: 'oauth' } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });

    await disconnectGithub(env(OAUTH_ENV), BUCKET);

    expect(await mockKV.get(KEY)).toBeNull();
  });

  it('fails open and clears an OAuth token when provider revocation rejects', async () => {
    mockKV._set(KEY, { githubToken: 'gho_x', githubTokenSource: 'oauth' } satisfies DeployKeys);
    mockFetch.mockRejectedValueOnce(new Error('network unavailable'));

    await disconnectGithub(env(OAUTH_ENV), BUCKET);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(await mockKV.get(KEY)).toBeNull();
  });

  it.each(['unconfigured', 'HTTP503', 'transport'] as const)(
    'REQ-AUTH-018 AC3: strict offboarding retains credentials after %s and retry converges', async failure => {
      const original = { githubToken: 'gho_retry', githubTokenSource: 'oauth' } satisfies DeployKeys;
      mockKV._set(KEY, original);
      mockKV._set(LEGACY_KEY, { cloudflareApiToken: 'unrelated' });
      if (failure === 'HTTP503') mockFetch.mockResolvedValueOnce({ ok: false, status: 503 });
      if (failure === 'transport') mockFetch.mockRejectedValueOnce(new Error('uncertain revoke'));
      await expect(disconnectGithub(env(failure === 'unconfigured' ? {} : OAUTH_ENV), BUCKET, { strictOffboarding: true })).rejects.toThrow();
      expect(await mockKV.get(KEY, 'json')).toEqual(original);
      mockFetch.mockResolvedValueOnce({ ok: true, status: 204 });
      await disconnectGithub(env(OAUTH_ENV), BUCKET, { strictOffboarding: true });
      expect(await mockKV.get(KEY)).toBeNull();
      expect(await mockKV.get(LEGACY_KEY, 'json')).toEqual({ cloudflareApiToken: 'unrelated' });
    });

  it.each([404, 503] as const)('only a definitive client mismatch (%s) permits trying the other OAuth client', async status => {
    mockKV._set(LEGACY_KEY, { githubToken: 'env-issued', githubTokenSource: 'oauth', cloudflareApiToken: 'cf-keep' });
    mockKV._store.set(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID, 'other-oauth-client');
    mockKV._set(SETUP_KEYS.GITHUB_OAUTH_CLIENT_SECRET, { secret: 'other-oauth-secret' });
    const clients: string[] = [];
    mockFetch.mockImplementation(async (input: string) => {
      const path = new URL(input).pathname;
      clients.push(path);
      return new Response(null, { status: path === '/applications/oauth-cid/token' ? 204 : status });
    });
    const revoke = disconnectGithub(env(OAUTH_ENV), BUCKET, { strictOffboarding: true });
    if (status === 404) {
      await revoke;
      expect(clients).toEqual(['/applications/other-oauth-client/token', '/applications/oauth-cid/token']);
      expect(await mockKV.get(LEGACY_KEY, 'json')).toEqual({ cloudflareApiToken: 'cf-keep' });
    } else {
      await expect(revoke).rejects.toThrow();
      expect(clients).toEqual(['/applications/other-oauth-client/token']);
      expect(await mockKV.get(LEGACY_KEY, 'json')).toMatchObject({ githubToken: 'env-issued' });
    }
  });

  it('does NOT call GitHub revoke for a manually-pasted PAT but still clears it', async () => {
    mockKV._set(KEY, { githubToken: 'ghp_pat', githubTokenSource: 'pat' } satisfies DeployKeys);

    await disconnectGithub(env(APP_ENV), BUCKET);

    expect(mockFetch).not.toHaveBeenCalled();
    expect(await mockKV.get(KEY)).toBeNull();
  });
});
