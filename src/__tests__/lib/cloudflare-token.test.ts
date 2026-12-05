import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Env, DeployKeys } from '../../types';
import { withDeployCredentialOwner } from '../helpers/deploy-credential-owner';
import { createMockKV } from '../helpers/mock-kv';
import {
  storeCloudflareConnection,
  clearCloudflareConnection,
  getCloudflareConnectionStatus,
  getValidCloudflareToken,
  applyCloudflareOAuthToken,
  getCloudflareProvider,
  fetchCloudflareAccounts,
  connectCloudflare,
  setCloudflareAccount,
  disconnectCloudflare,
} from '../../lib/cloudflare-token';
import { getValidGithubToken, storeGithubConnection } from '../../lib/github-token';
import { readDeployCredentials, type CloudflareDeployKeys } from '../../lib/deploy-credentials';
import { encryptAndStore, getAndDecrypt, getOrImportKey } from '../../lib/kv-crypto';
import { SETUP_KEYS } from '../../lib/kv-keys';
import { CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER } from '../../lib/constants';

vi.mock('../../lib/logger', () => ({
  createLogger: () => ({ info: vi.fn(), error: vi.fn(), debug: vi.fn(), warn: vi.fn() }),
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const BUCKET = 'test-bucket';
const KEY = `deploy-keys:${BUCKET}`;
const GITHUB_KEY = `deploy-github:${BUCKET}`;

let mockKV: ReturnType<typeof createMockKV>;

function env(over: Partial<Env> = {}): Env {
  return withDeployCredentialOwner(mockKV as unknown as Env['KV'], over);
}
function ok(json: unknown) {
  return { ok: true, status: 200, json: async () => json };
}
/** Register the admin Cloudflare OAuth client (id plain, secret "encrypted" JSON). */
function configureClient() {
  mockKV.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID, 'cf-cid');
  mockKV.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET, JSON.stringify({ secret: 'cf-sec' }));
}
function form(body: unknown): URLSearchParams {
  return new URLSearchParams(body as string);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockKV = createMockKV();
});
afterEach(() => {
  vi.useRealTimers();
});

// ─── Storage & status ───────────────────────────────────────────────────────

describe('cloudflare-token storage & status', () => {
  it('persists an oauth connection and reads it back via status + a fresh token (no network)', async () => {
    await storeCloudflareConnection(env(), BUCKET, {
      accessToken: 'cf_a',
      source: 'oauth',
      refreshToken: 'cfr_a',
      expiresAt: Date.now() + 3_600_000,
      accountId: 'acct-1',
    });

    expect(await getCloudflareConnectionStatus(env(), BUCKET)).toEqual({
      connected: true,
      accountId: 'acct-1',
      source: 'oauth',
    });
    expect(await getValidCloudflareToken(env(), BUCKET)).toBe('cf_a');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('preserves the GitHub deploy fields when storing a cloudflare connection', async () => {
    mockKV._set(GITHUB_KEY, { githubToken: 'gho', githubTokenSource: 'oauth' } satisfies DeployKeys);

    await storeCloudflareConnection(env(), BUCKET, { accessToken: 'cf_b', source: 'oauth' });

    const raw = (await readDeployCredentials(env(), BUCKET, null))!;
    expect(raw.cloudflareApiToken).toBe('cf_b');
    expect(raw.cloudflareTokenSource).toBe('oauth');
    expect(raw.githubToken).toBe('gho');
    expect(raw.githubTokenSource).toBe('oauth');
  });

  it('preserves a newly saved encrypted GitHub grant during a concurrent Cloudflare credential save', async () => {
    const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))));
    const owner = env({ ENCRYPTION_KEY: key });
    await storeGithubConnection(owner, BUCKET, { accessToken: 'github-old', source: 'oauth' });

    let markWriteReady!: () => void;
    let allowWrite!: () => void;
    const writeReady = new Promise<void>(resolve => { markWriteReady = resolve; });
    const writeAllowed = new Promise<void>(resolve => { allowWrite = resolve; });
    const put = mockKV.put.getMockImplementation()!;
    mockKV.put.mockImplementationOnce(async (...args) => {
      markWriteReady();
      await writeAllowed;
      await put(...args);
    });
    const cloudflareSave = storeCloudflareConnection(owner, BUCKET, { accessToken: 'cloudflare-new', source: 'oauth' });
    try {
      await writeReady;
      await storeGithubConnection(owner, BUCKET, { accessToken: 'github-new', source: 'oauth' });
      expect(await getValidGithubToken(owner, BUCKET)).toBe('github-new');
    } finally {
      allowWrite();
      await cloudflareSave;
    }
    expect(await getValidCloudflareToken(owner, BUCKET)).toBe('cloudflare-new');
    expect(await getValidGithubToken(owner, BUCKET)).toBe('github-new');
  });

  it('a legacy plaintext read cannot overwrite a newer encrypted deploy credential', async () => {
    const owner = env({ ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') });
    const legacy = { cloudflareApiToken: 'cloudflare-old' };
    mockKV._set(KEY, legacy);
    const key = await getOrImportKey(owner);
    let allowLegacyEncryption!: () => void;
    let legacyWriteFinished!: () => void;
    const encryptionAllowed = new Promise<void>(resolve => { allowLegacyEncryption = resolve; });
    const legacyWritten = new Promise<void>(resolve => { legacyWriteFinished = resolve; });
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    let legacyEncryptionStarted = false;
    const spy = vi.spyOn(crypto.subtle, 'encrypt').mockImplementationOnce(async (...args) => {
      legacyEncryptionStarted = true;
      await encryptionAllowed;
      return encrypt(...args);
    });
    try {
      expect(await readDeployCredentials(owner, BUCKET, key)).toEqual(legacy);
    } finally {
      spy.mockRestore();
    }
    try {
      await storeCloudflareConnection(owner, BUCKET, { accessToken: 'cloudflare-new', source: 'oauth' });
    } finally {
      if (legacyEncryptionStarted) {
        const put = mockKV.put.getMockImplementation()!;
        mockKV.put.mockImplementationOnce(async (...args) => {
          try { await put(...args); } finally { legacyWriteFinished(); }
        });
      }
      allowLegacyEncryption();
      if (legacyEncryptionStarted) await legacyWritten;
    }
    expect(await getValidCloudflareToken(owner, BUCKET)).toBe('cloudflare-new');
  });

  it('clearing removes the cloudflare fields but keeps the GitHub fields', async () => {
    mockKV._set(GITHUB_KEY, { githubToken: 'gho' });
    mockKV._set(KEY, {
      cloudflareApiToken: 'cf',
      cloudflareTokenSource: 'oauth',
      cloudflareRefreshToken: 'r',
      cloudflareAccountId: 'acct',
    } satisfies DeployKeys);

    await clearCloudflareConnection(env(), BUCKET);

    const raw = (await readDeployCredentials(env(), BUCKET, null))!;
    expect(raw.cloudflareApiToken).toBeUndefined();
    expect(raw.cloudflareTokenSource).toBeUndefined();
    expect(raw.cloudflareRefreshToken).toBeUndefined();
    expect(raw.cloudflareAccountId).toBeUndefined();
    expect(raw.githubToken).toBe('gho');
  });

  it.each(['save', 'clear'] as const)('a Cloudflare %s leaves an unreadable shared record intact', async action => {
    const ciphertext = 'v1:unreadable-fixture';
    mockKV._store.set(KEY, ciphertext);
    const mutation = action === 'clear' ? clearCloudflareConnection(env(), BUCKET)
      : storeCloudflareConnection(env(), BUCKET, { accessToken: 'replacement-pat', source: 'pat' });
    await expect(mutation).rejects.toThrow();
    expect(await mockKV.get(KEY)).toBe(ciphertext);
  });

  it('clears a Cloudflare-only legacy connection', async () => {
    mockKV._set(KEY, { cloudflareApiToken: 'cf', cloudflareTokenSource: 'oauth' } satisfies DeployKeys);
    await clearCloudflareConnection(env(), BUCKET);
    expect(await getValidCloudflareToken(env(), BUCKET)).toBeNull();
  });
});

// ─── getValidCloudflareToken: expiry / refresh / fail-closed ─────────────────

describe('getValidCloudflareToken', () => {
  it('returns a manually-pasted PAT verbatim, no network', async () => {
    mockKV._set(KEY, { cloudflareApiToken: 'cf_pat', cloudflareTokenSource: 'pat' } satisfies DeployKeys);
    expect(await getValidCloudflareToken(env(), BUCKET)).toBe('cf_pat');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns an oauth token without an expiry verbatim, no network', async () => {
    mockKV._set(KEY, { cloudflareApiToken: 'cf_o', cloudflareTokenSource: 'oauth' } satisfies DeployKeys);
    expect(await getValidCloudflareToken(env(), BUCKET)).toBe('cf_o');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('returns a fresh oauth token without refreshing', async () => {
    mockKV._set(KEY, {
      cloudflareApiToken: 'cf_fresh',
      cloudflareTokenSource: 'oauth',
      cloudflareRefreshToken: 'r',
      cloudflareTokenExpiresAt: Date.now() + 3_600_000,
    } satisfies DeployKeys);
    expect(await getValidCloudflareToken(env(), BUCKET)).toBe('cf_fresh');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('refreshes a near-expiry oauth token, persists the rotated token+expiry, preserves accountId', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
    const now = Date.now();
    configureClient();
    mockKV._set(KEY, {
      cloudflareApiToken: 'cf_old',
      cloudflareTokenSource: 'oauth',
      cloudflareRefreshToken: 'cfr_old',
      cloudflareTokenExpiresAt: now + 60_000, // inside the 5-min refresh skew
      cloudflareAccountId: 'acct-keep',
    } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'cf_new', refresh_token: 'cfr_new', expires_in: 3_600 }));

    const tok = await getValidCloudflareToken(env(), BUCKET);

    expect(tok).toBe('cf_new');
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, opts] = mockFetch.mock.calls[0];
    expect(String(url)).toBe('https://dash.cloudflare.com/oauth2/token');
    const body = form((opts as RequestInit).body);
    expect(body.get('grant_type')).toBe('refresh_token');
    expect(body.get('refresh_token')).toBe('cfr_old');
    expect(body.get('client_secret')).toBe('cf-sec');

    const raw = (await readDeployCredentials(env(), BUCKET, null))!;
    expect(raw.cloudflareApiToken).toBe('cf_new');
    expect(raw.cloudflareRefreshToken).toBe('cfr_new');
    expect(raw.cloudflareTokenExpiresAt).toBe(now + 3_600 * 1000);
    expect(raw.cloudflareAccountId).toBe('acct-keep');
  });

  it('REQ-AGENT-018: an in-flight refresh cannot restore a disconnected Cloudflare grant', async () => {
    configureClient();
    const owner = env();
    await storeCloudflareConnection(owner, BUCKET, { accessToken: 'cf-old', source: 'oauth',
      refreshToken: 'old-refresh', expiresAt: Date.now() - 1000 });
    let started!: () => void;
    let release!: () => void;
    const refreshStarted = new Promise<void>(resolve => { started = resolve; });
    const refreshReleased = new Promise<void>(resolve => { release = resolve; });
    mockFetch.mockImplementationOnce(async () => {
      started();
      await refreshReleased;
      return ok({ access_token: 'cf-late', refresh_token: 'late-refresh', expires_in: 3600 });
    }).mockResolvedValueOnce(ok({}));
    const pending = getValidCloudflareToken(owner, BUCKET);
    await refreshStarted;
    const disconnect = disconnectCloudflare(owner, BUCKET);
    release();
    expect(await pending).toBe('cf-late');
    await disconnect;
    const revoke = mockFetch.mock.calls.find(([url]) => String(url).endsWith('/oauth2/revoke'))!;
    expect(form((revoke[1] as RequestInit).body).get('token')).toBe('late-refresh');
    expect(await getCloudflareConnectionStatus(owner, BUCKET)).toEqual({ connected: false });
  });

  it('fails closed (null) when an expired oauth token has no refresh token', async () => {
    mockKV._set(KEY, {
      cloudflareApiToken: 'cf_dead',
      cloudflareTokenSource: 'oauth',
      cloudflareTokenExpiresAt: Date.now() - 1000,
    } satisfies DeployKeys);
    expect(await getValidCloudflareToken(env(), BUCKET)).toBeNull();
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('fails closed (null) when the refresh call fails — never returns the stale token', async () => {
    configureClient();
    mockKV._set(KEY, {
      cloudflareApiToken: 'cf_old',
      cloudflareTokenSource: 'oauth',
      cloudflareRefreshToken: 'r',
      cloudflareTokenExpiresAt: Date.now() - 1000,
    } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({ error: 'bad' }) });
    expect(await getValidCloudflareToken(env(), BUCKET)).toBeNull();
  });

  it('returns null when not connected', async () => {
    expect(await getValidCloudflareToken(env(), BUCKET)).toBeNull();
  });
});

// ─── applyCloudflareOAuthToken: container-injection refresh wiring ────────────

describe('applyCloudflareOAuthToken (REQ-AGENT-078: injects the placeholder, real token never in the container)', () => {
  it('passes a PAT source through untouched (no refresh, no network)', async () => {
    const dk: DeployKeys = { cloudflareApiToken: 'cf_pat', cloudflareTokenSource: 'pat', githubToken: 'gh' };
    const out = await applyCloudflareOAuthToken(env(), dk, BUCKET);
    expect(out).toBe(dk); // same reference: not rewritten
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('passes through when there is no cloudflare token source (e.g. enterprise browser token)', async () => {
    const dk: DeployKeys = { cloudflareApiToken: 'cf_admin', githubToken: 'gh' };
    const out = await applyCloudflareOAuthToken(env(), dk, BUCKET);
    expect(out).toBe(dk);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('injects the placeholder for a still-valid oauth token (real token never in the container), preserving other fields', async () => {
    const dk: DeployKeys = {
      cloudflareApiToken: 'cf_fresh',
      cloudflareTokenSource: 'oauth',
      cloudflareRefreshToken: 'r',
      cloudflareTokenExpiresAt: Date.now() + 3_600_000,
      githubToken: 'gh',
    };
    mockKV._set(KEY, dk);
    const out = await applyCloudflareOAuthToken(env(), dk, BUCKET);
    // The real access token is refreshed/validated at the boundary, never baked in.
    expect(out?.cloudflareApiToken).toBe(CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER);
    expect(out?.cloudflareApiToken).not.toBe('cf_fresh');
    expect(out?.githubToken).toBe('gh');
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('refreshes a near-expiry oauth token, then injects the placeholder (never the refreshed real token)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
    configureClient();
    const dk: DeployKeys = {
      cloudflareApiToken: 'cf_old',
      cloudflareTokenSource: 'oauth',
      cloudflareRefreshToken: 'cfr_old',
      cloudflareTokenExpiresAt: Date.now() + 60_000, // inside the refresh skew
      githubToken: 'gh',
    };
    mockKV._set(KEY, dk);
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'cf_new', refresh_token: 'cfr_new', expires_in: 3_600 }));
    const out = await applyCloudflareOAuthToken(env(), dk, BUCKET);
    // The refresh still runs (proving the boundary can mint a valid token), but the
    // container only ever receives the placeholder — never the refreshed real token.
    expect(mockFetch).toHaveBeenCalled();
    expect(out?.cloudflareApiToken).toBe(CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER);
    expect(out?.cloudflareApiToken).not.toBe('cf_new');
    expect(out?.githubToken).toBe('gh');
  });

  it('fails closed (null token) when an expiring oauth token cannot be refreshed — never injects a stale token', async () => {
    const dk: DeployKeys = {
      cloudflareApiToken: 'cf_stale',
      cloudflareTokenSource: 'oauth',
      cloudflareTokenExpiresAt: Date.now() - 1000, // expired, no refresh token
      githubToken: 'gh',
    };
    mockKV._set(KEY, dk);
    const out = await applyCloudflareOAuthToken(env(), dk, BUCKET);
    expect(out?.cloudflareApiToken).toBeNull();
    expect(out?.githubToken).toBe('gh');
  });
});

// ─── Provider selection (Setup→KV, all modes) ──────────────────────

describe('getCloudflareProvider', () => {
  it('returns null when unconfigured', async () => {
    expect(await getCloudflareProvider(env())).toBeNull();
  });

  it('resolves the OAuth client from KV (id plain, secret encrypted)', async () => {
    configureClient();
    const p = await getCloudflareProvider(env());
    expect(p?.source).toBe('oauth');
    const url = new URL(p!.authorizeUrl({ state: 's', redirectUri: 'https://x/cb', scope: 'offline_access' }));
    expect(url.searchParams.get('client_id')).toBe('cf-cid');
  });

  it('fails closed (null) when the client id is set but the secret is missing', async () => {
    mockKV.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID, 'cf-cid');
    expect(await getCloudflareProvider(env())).toBeNull();
  });

  it.each([
    {}, { ONBOARDING_LANDING_PAGE: 'active' }, { SAAS_MODE: 'active' }, { ENTERPRISE_MODE: 'active' },
  ])('resolves the configured OAuth client in every deployment mode: %j', async overrides => {
    configureClient();
    const provider = await getCloudflareProvider(env(overrides));
    expect(provider?.source).toBe('oauth');
    const url = new URL(provider!.authorizeUrl({ state: 'owner-state', redirectUri: 'https://app/cb', scope: 'offline_access' }));
    expect(url.searchParams.get('client_id')).toBe('cf-cid');
    expect(url.searchParams.get('state')).toBe('owner-state');
  });

  it('does not treat an Enterprise admin Browser Run token as an OAuth client', async () => {
    mockKV._set(SETUP_KEYS.BROWSER_RENDER_TOKEN, { token: 'admin-browser-token' });
    expect(await getCloudflareProvider(env({ ENTERPRISE_MODE: 'active' }))).toBeNull();
  });
});

// ─── authorizeUrl / exchangeCode / refresh / revoke ──────────────────────────

// REQ-AGENT-064: Connect to Cloudflare via OAuth
describe('CloudflareOAuthProvider', () => {
  it('builds an authorize URL to the Cloudflare consent endpoint with the standard params', async () => {
    configureClient();
    const p = await getCloudflareProvider(env());
    const url = new URL(p!.authorizeUrl({ state: 'st8', redirectUri: 'https://app/cb', scope: 'offline_access' }));
    expect(`${url.origin}${url.pathname}`).toBe('https://dash.cloudflare.com/oauth2/auth');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('cf-cid');
    expect(url.searchParams.get('redirect_uri')).toBe('https://app/cb');
    expect(url.searchParams.get('state')).toBe('st8');
    expect(url.searchParams.get('scope')).toContain('offline_access');
  });

  it('exchanges a code at the token endpoint and returns token+refresh+expiry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
    const now = Date.now();
    configureClient();
    const p = await getCloudflareProvider(env());
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'cf_x', refresh_token: 'cfr_x', expires_in: 3_600 }));

    const conn = await p!.exchangeCode('the-code', 'https://app/cb');

    const [url, opts] = mockFetch.mock.calls[0];
    expect(String(url)).toBe('https://dash.cloudflare.com/oauth2/token');
    const body = form((opts as RequestInit).body);
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('code')).toBe('the-code');
    expect(body.get('redirect_uri')).toBe('https://app/cb');
    expect(body.get('client_secret')).toBe('cf-sec');
    expect(conn).toMatchObject({ accessToken: 'cf_x', source: 'oauth', refreshToken: 'cfr_x', expiresAt: now + 3_600 * 1000 });
  });

  it('throws when the token endpoint returns an OAuth error', async () => {
    configureClient();
    const p = await getCloudflareProvider(env());
    mockFetch.mockResolvedValueOnce(ok({ error: 'invalid_grant' }));
    await expect(p!.exchangeCode('bad', 'https://app/cb')).rejects.toThrow();
  });

  it('reports a safe invalid_client diagnostic without exposing the provider description', async () => {
    configureClient();
    const p = await getCloudflareProvider(env());
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({
        error: 'invalid_client',
        error_description: 'synthetic-private-provider-text',
      }),
    });
    const failure = await p!.exchangeCode('code', 'https://app/cb').catch((error: unknown) => error);
    expect(failure).toMatchObject({ providerCode: 'invalid_client', providerStatus: 401 });
    expect((failure as Error).message).toContain('client_secret_post');
    expect((failure as Error).message).not.toContain('synthetic-private-provider-text');
  });
});

// ─── accounts + connect orchestration ────────────────────────────────────────

describe('fetchCloudflareAccounts', () => {
  it('returns the account list on success', async () => {
    mockFetch.mockResolvedValueOnce(ok({ success: true, result: [{ id: 'a1', name: 'One' }] }));
    expect(await fetchCloudflareAccounts('tok')).toEqual([{ id: 'a1', name: 'One' }]);
    const [url, opts] = mockFetch.mock.calls[0];
    expect(String(url)).toBe('https://api.cloudflare.com/client/v4/accounts');
    expect((opts as RequestInit).headers).toMatchObject({ Authorization: 'Bearer tok' });
  });
  it('throws on an API error', async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({}) });
    await expect(fetchCloudflareAccounts('tok')).rejects.toThrow();
  });
});

describe('connectCloudflare', () => {
  it('auto-selects the single account, persists token+refresh+expiry+accountId', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
    const now = Date.now();
    configureClient();
    mockFetch
      .mockResolvedValueOnce(ok({ access_token: 'cf_t', refresh_token: 'cf_r', expires_in: 3_600 }))
      .mockResolvedValueOnce(ok({ success: true, result: [{ id: 'only-acct', name: 'Only' }] }));

    const res = await connectCloudflare(env(), BUCKET, 'code', 'https://app/cb');

    expect(res.accountId).toBe('only-acct');
    const raw = (await readDeployCredentials(env(), BUCKET, null))!;
    expect(raw.cloudflareApiToken).toBe('cf_t');
    expect(raw.cloudflareRefreshToken).toBe('cf_r');
    expect(raw.cloudflareTokenExpiresAt).toBe(now + 3_600 * 1000);
    expect(raw.cloudflareTokenSource).toBe('oauth');
    expect(raw.cloudflareAccountId).toBe('only-acct');
  });

  it('leaves accountId unset (for user selection) when several accounts exist', async () => {
    configureClient();
    mockFetch
      .mockResolvedValueOnce(ok({ access_token: 'cf_t', refresh_token: 'cf_r', expires_in: 3_600 }))
      .mockResolvedValueOnce(ok({ success: true, result: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] }));

    const res = await connectCloudflare(env(), BUCKET, 'code', 'https://app/cb');

    expect(res.accountId).toBeUndefined();
    expect(res.accounts).toHaveLength(2);
    const raw = (await readDeployCredentials(env(), BUCKET, null))!;
    expect(raw.cloudflareApiToken).toBe('cf_t');
    expect(raw.cloudflareAccountId ?? null).toBeNull();
  });

  it('does not revoke the exchanged grant when the write result is uncertain', async () => {
    configureClient();
    const owner = env();
    const getByName = owner.CONTAINER.getByName.bind(owner.CONTAINER);
    owner.CONTAINER = { getByName: (name: string) => {
      const stub = getByName(name) as unknown as Pick<import('../../container/index').container,
        'readOwnedCloudflareEpoch' | 'readOwnedCloudflareRevision' | 'writeOwnedCloudflareDeployKeys'>;
      return { ...stub, async writeOwnedCloudflareDeployKeys(bucket: string, keys: CloudflareDeployKeys) {
        await stub.writeOwnedCloudflareDeployKeys(bucket, keys);
        throw new Error('Write result unavailable');
      } };
    } } as unknown as Env['CONTAINER'];
    const calls: string[] = [];
    mockFetch.mockImplementation(async (input: string) => {
      const path = new URL(input).pathname;
      calls.push(path);
      return path === '/oauth2/token'
        ? ok({ access_token: 'cf_t', refresh_token: 'cf_r', expires_in: 3600 })
        : ok({ success: true, result: [{ id: 'only-acct', name: 'Only' }] });
    });
    await expect(connectCloudflare(owner, BUCKET, 'code', 'https://app/cb')).rejects.toThrow('Write result unavailable');
    expect(calls).toEqual(['/oauth2/token', '/client/v4/accounts']);
    expect(await getValidCloudflareToken(owner, BUCKET)).toBe('cf_t');
  });

  it('throws when no provider is configured', async () => {
    await expect(connectCloudflare(env(), BUCKET, 'code', 'https://app/cb')).rejects.toThrow();
  });
});

describe('setCloudflareAccount', () => {
  it('persists a valid account id and rejects an inaccessible one', async () => {
    mockKV._set(KEY, { cloudflareApiToken: 'cf', cloudflareTokenSource: 'oauth' } satisfies DeployKeys);
    mockFetch.mockResolvedValue(ok({ success: true, result: [{ id: 'a', name: 'A' }] }));

    expect(await setCloudflareAccount(env(), BUCKET, 'a')).toBe(true);
    expect(await getCloudflareConnectionStatus(env(), BUCKET)).toMatchObject({ accountId: 'a' });

    expect(await setCloudflareAccount(env(), BUCKET, 'nope')).toBe(false);
  });

  it('refreshes an expiring token before listing accounts and preserves the rotated token', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T00:00:00Z'));
    configureClient();
    mockKV._set(KEY, {
      cloudflareApiToken: 'cf_old',
      cloudflareTokenSource: 'oauth',
      cloudflareRefreshToken: 'cfr_old',
      cloudflareTokenExpiresAt: Date.now() - 1000, // expired -> must refresh before the accounts call
    } satisfies DeployKeys);
    mockFetch
      .mockResolvedValueOnce(ok({ access_token: 'cf_new', refresh_token: 'cfr_new', expires_in: 3_600 })) // refresh
      .mockResolvedValueOnce(ok({ success: true, result: [{ id: 'a', name: 'A' }] })); // accounts

    expect(await setCloudflareAccount(env(), BUCKET, 'a')).toBe(true);

    // accounts fetched with the refreshed token, not the stale one (the bug this fixes)
    expect((mockFetch.mock.calls[1][1] as RequestInit).headers).toMatchObject({ Authorization: 'Bearer cf_new' });
    const raw = (await readDeployCredentials(env(), BUCKET, null))!;
    expect(raw.cloudflareAccountId).toBe('a');
    expect(raw.cloudflareApiToken).toBe('cf_new'); // rotated token not clobbered by the account write
  });
});

describe('disconnectCloudflare', () => {
  it('revokes an oauth token at Cloudflare and clears the stored fields', async () => {
    configureClient();
    mockKV._set(KEY, { cloudflareApiToken: 'cf', cloudflareTokenSource: 'oauth' } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce(ok({}));

    await disconnectCloudflare(env(), BUCKET);

    const [url] = mockFetch.mock.calls[0];
    expect(String(url)).toBe('https://dash.cloudflare.com/oauth2/revoke');
    expect(await getValidCloudflareToken(env(), BUCKET)).toBeNull();
  });

  it('revokes the refresh token (whole grant family) when one is stored', async () => {
    configureClient();
    mockKV._set(KEY, {
      cloudflareApiToken: 'cf_a',
      cloudflareTokenSource: 'oauth',
      cloudflareRefreshToken: 'cfr_a',
    } satisfies DeployKeys);
    mockFetch.mockResolvedValueOnce(ok({}));

    await disconnectCloudflare(env(), BUCKET);

    const body = form((mockFetch.mock.calls[0][1] as RequestInit).body);
    expect(body.get('token')).toBe('cfr_a'); // the refresh token, not the access token
    expect(await getValidCloudflareToken(env(), BUCKET)).toBeNull();
  });
});

// REQ-AGENT-064/235: the existing encrypted owner store remains the grant boundary.
describe('Enterprise encrypted Cloudflare owner grants', () => {
  it('connects, refreshes, selects and revokes only the owner grant without touching Browser Run or legacy credentials', async () => {
    const enterprise = env({ ENTERPRISE_MODE: 'active', ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64') });
    const key = await getOrImportKey(enterprise);
    await mockKV.put(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID, 'cf-cid');
    await encryptAndStore(enterprise.KV, SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_SECRET, { secret: 'enterprise-client-secret' }, key);
    await encryptAndStore(enterprise.KV, SETUP_KEYS.BROWSER_RENDER_TOKEN, { token: 'admin-browser-token' }, key);
    await encryptAndStore(enterprise.KV, GITHUB_KEY, { githubToken: 'retained-github' }, key);
    await encryptAndStore(enterprise.KV, 'deploy-keys:foreign', { cloudflareApiToken: 'foreign-pat', cloudflareTokenSource: 'pat' }, key);
    const foreign = await mockKV.get('deploy-keys:foreign');
    const browser = await mockKV.get(SETUP_KEYS.BROWSER_RENDER_TOKEN);
    mockFetch
      .mockResolvedValueOnce(ok({ access_token: 'owner-access', refresh_token: 'owner-refresh', expires_in: 60 }))
      .mockResolvedValueOnce(ok({ success: true, result: [{ id: 'owner-account', name: 'Owner' }] }));
    expect(await connectCloudflare(enterprise, BUCKET, 'owner-code', 'https://app/cb')).toEqual({
      accountId: 'owner-account', accounts: [{ id: 'owner-account', name: 'Owner' }],
    });
    const exchange = form((mockFetch.mock.calls[0][1] as RequestInit).body);
    expect(exchange.get('client_secret')).toBe('enterprise-client-secret');
    expect(exchange.get('grant_type')).toBe('authorization_code');
    expect(exchange.get('code')).toBe('owner-code');
    const { keys: records } = await mockKV.list({ prefix: `${KEY}:cloudflare:` });
    expect(records).toHaveLength(1);
    const ciphertext = await mockKV.get(records[0]!.name) as string;
    expect(ciphertext.startsWith('v1:')).toBe(true);
    expect(ciphertext).not.toContain('owner-access');
    expect(ciphertext).not.toContain('owner-refresh');
    expect(await getCloudflareConnectionStatus(enterprise, BUCKET)).toEqual({ connected: true, source: 'oauth', accountId: 'owner-account' });
    mockFetch.mockResolvedValueOnce(ok({ access_token: 'rotated-access', refresh_token: 'rotated-refresh', expires_in: 3600 }));
    expect(await getValidCloudflareToken(enterprise, BUCKET)).toBe('rotated-access');
    const refresh = form((mockFetch.mock.calls[2][1] as RequestInit).body);
    expect(refresh.get('grant_type')).toBe('refresh_token');
    expect(refresh.get('refresh_token')).toBe('owner-refresh');
    expect(refresh.get('client_secret')).toBe('enterprise-client-secret');
    mockFetch.mockResolvedValue(ok({ success: true, result: [{ id: 'owner-account', name: 'Owner' }] }));
    expect(await setCloudflareAccount(enterprise, BUCKET, 'foreign-account')).toBe(false);
    expect(await setCloudflareAccount(enterprise, BUCKET, 'owner-account')).toBe(true);
    expect(await readDeployCredentials(enterprise, BUCKET, key)).toMatchObject({
      cloudflareApiToken: 'rotated-access', cloudflareRefreshToken: 'rotated-refresh',
      cloudflareAccountId: 'owner-account', githubToken: 'retained-github',
    });
    mockFetch.mockResolvedValueOnce(ok({}));
    await disconnectCloudflare(enterprise, BUCKET);
    const revoke = mockFetch.mock.calls.find(([url]) => String(url).endsWith('/oauth2/revoke'))!;
    expect(form((revoke[1] as RequestInit).body).get('token')).toBe('rotated-refresh');
    expect(await getAndDecrypt<DeployKeys>(enterprise.KV, GITHUB_KEY, key)).toEqual({ githubToken: 'retained-github' });
    expect(await getCloudflareConnectionStatus(enterprise, BUCKET)).toEqual({ connected: false });
    expect(await mockKV.get('deploy-keys:foreign')).toBe(foreign);
    expect(await mockKV.get(SETUP_KEYS.BROWSER_RENDER_TOKEN)).toBe(browser);
    expect(await getValidCloudflareToken(enterprise, 'foreign')).toBe('foreign-pat');
  });

  it('fails closed on refresh failure and retains the owner grant when revocation fails', async () => {
    configureClient();
    const enterprise = env({ ENTERPRISE_MODE: 'active' });
    mockKV._set(KEY, { cloudflareApiToken: 'expired-owner', cloudflareTokenSource: 'oauth',
      cloudflareRefreshToken: 'owner-refresh', cloudflareTokenExpiresAt: Date.now() - 1000 });
    const before = await mockKV.get(KEY);
    mockFetch.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({ error: 'invalid_grant' }) });
    expect(await getValidCloudflareToken(enterprise, BUCKET)).toBeNull();
    expect(await mockKV.get(KEY)).toBe(before);
    mockFetch.mockResolvedValueOnce({ ok: false, status: 503 });
    await expect(disconnectCloudflare(enterprise, BUCKET)).rejects.toThrow();
    expect(await mockKV.get(KEY)).toBe(before);
    const [url, options] = mockFetch.mock.calls.at(-1)!;
    expect(String(url)).toBe('https://dash.cloudflare.com/oauth2/revoke');
    expect(form((options as RequestInit).body).get('token')).toBe('owner-refresh');
  });
});
