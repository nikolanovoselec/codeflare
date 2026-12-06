import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../../types';
import { createMockKV } from '../helpers/mock-kv';

vi.mock('../../lib/session-jwt', () => ({
  signSessionJWT: vi.fn(async () => 'mock-jwt-token'),
  SESSION_JWT_AUD: 'codeflare-session',
  cookieDomainAttr: vi.fn(() => ''),
}));

vi.mock('../../lib/logger', () => ({
  createLogger: vi.fn(() => ({
    info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(),
  })),
}));

// github-token + access are mocked so the /connect/callback tests exercise the
// REAL oauth-state HMAC verification (the security contract under test) while
// stubbing the provider, token store, and identity derivation.
vi.mock('../../lib/github-token', () => ({
  connectGithub: vi.fn(async () => {}),
  connectStateSecret: vi.fn(() => 'test-jwt-secret'),
  getGithubProvider: vi.fn(() => ({ authorizeUrl: vi.fn(() => 'https://github.com/login/oauth/authorize') })),
  CONNECT_CALLBACK_PATH: '/auth/github/connect/callback',
}));

vi.mock('../../lib/access', () => ({
  authenticateRequest: vi.fn(async () => ({ bucketName: 'bucket-victim' })),
}));

// Import mocked functions after vi.mock so overrides work per-test
import { signSessionJWT } from '../../lib/session-jwt';
import githubAuthRoutes from '../../routes/github-auth';
import { signOauthState, verifyOauthState } from '../../lib/oauth-state';
import { connectGithub } from '../../lib/github-token';
import { authenticateRequest } from '../../lib/access';

const TEST_SECRET = 'test-jwt-secret';

let mockKV: ReturnType<typeof createMockKV>;
let originalFetch: typeof globalThis.fetch;

function createApp(envOverrides: Partial<Env> = {}) {
  const app = new Hono<{ Bindings: Env }>();
  app.use('*', async (c, next) => {
    c.env = {
      KV: mockKV as unknown as KVNamespace,
      OAUTH_CLIENT_ID: 'test-client-id',
      OAUTH_CLIENT_SECRET: 'test-client-secret',
      OAUTH_JWT_SECRET: 'test-jwt-secret',
      SAAS_MODE: 'active',
      ...envOverrides,
    } as Env;
    return next();
  });
  app.route('/', githubAuthRoutes);
  return app;
}

describe('GitHub OAuth Routes / REQ-AUTH-002 (SaaS mode GitHub OAuth handshake)', () => {
  beforeEach(() => {
    mockKV = createMockKV();
    originalFetch = globalThis.fetch;
    vi.clearAllMocks();
    // Restore default mock behaviour
    vi.mocked(signSessionJWT).mockResolvedValue('mock-jwt-token');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // ─── Login ─────────────────────────────────────────────────────

  describe('GET /login', () => {
    it('requests verified-email access in the GitHub login redirect', async () => {
      mockKV._set('setup:custom_domain', 'codeflare.example.com');
      const app = createApp();
      const res = await app.request('/login');

      expect(res.status).toBe(302);
      const location = new URL(res.headers.get('Location')!);
      expect(location.origin).toBe('https://github.com');
      expect(location.pathname).toBe('/login/oauth/authorize');
      expect(location.searchParams.get('client_id')).toBe('test-client-id');
      expect(location.searchParams.get('scope')?.split(' ')).toEqual(['user:email']);
      expect(location.searchParams.get('state')).toBeTruthy();
      expect(location.searchParams.get('redirect_uri')).toBeTruthy();
    });

    it('does not set oauth_state cookie (stateless HMAC-signed state in URL)', async () => {
      const app = createApp();
      const res = await app.request('/login');

      const setCookie = res.headers.get('Set-Cookie') ?? '';
      expect(setCookie).not.toContain('oauth_state=');
    });

    it('embeds an HMAC-signed state token (nonce.iat.sig) in the GitHub redirect URL', async () => {
      const app = createApp();
      const res = await app.request('/login');

      const location = res.headers.get('Location') ?? '';
      const stateMatch = location.match(/state=([^&]+)/);
      expect(stateMatch).not.toBeNull();
      const state = decodeURIComponent(stateMatch![1]);
      // nonce.iat.sig — three dot-separated segments
      expect(state.split('.')).toHaveLength(3);
    });

    it('REQ-AUTH-002 AC2: login state verifies against the configured HMAC key without a state cookie', async () => {
      const res = await createApp().request('/login');

      expect(res.status).toBe(302);
      expect(res.headers.get('Set-Cookie')).toBeNull();
      const location = new URL(res.headers.get('Location')!);
      expect(location.origin + location.pathname).toBe('https://github.com/login/oauth/authorize');
      const state = location.searchParams.get('state')!;
      expect(state).toBeTruthy();
      const [nonce, issuedAt, signature] = state.split('.');
      // Independently verify the documented state wire format, not its signer/validator.
      const key = await crypto.subtle.importKey(
        'raw', new TextEncoder().encode(TEST_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify'],
      );
      const signatureBytes = Uint8Array.from(
        atob(signature.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - signature.length % 4) % 4)),
        character => character.charCodeAt(0),
      );
      const payload = new TextEncoder().encode(`oauth-state:v1:${nonce}:${issuedAt}`);
      expect(await crypto.subtle.verify('HMAC', key, signatureBytes, payload)).toBe(true);
      const changedPayload = new TextEncoder().encode(`oauth-state:v1:${nonce}:${Number(issuedAt) - 1}`);
      expect(await crypto.subtle.verify('HMAC', key, signatureBytes, changedPayload)).toBe(false);
    });

    it('returns 404 (looks unmounted) when OAUTH_CLIENT_ID missing', async () => {
      const app = createApp({ OAUTH_CLIENT_ID: undefined } as unknown as Partial<Env>);
      const res = await app.request('/login');
      expect(res.status).toBe(404);
    });
  });

  // ─── Callback ──────────────────────────────────────────────────

  describe('GET /callback', () => {
    function mockGitHubSuccess() {
      globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
        const u = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
        if (u.includes('github.com/login/oauth/access_token')) {
          return new Response(JSON.stringify({ access_token: 'gho_test_token' }), {
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (u.includes('api.github.com/user/emails')) {
          return new Response(JSON.stringify([
            { email: 'alice@example.com', primary: true, verified: true },
          ]));
        }
        if (u.includes('api.github.com/user')) {
          return new Response(JSON.stringify({ id: 12345, login: 'alice' }));
        }
        return new Response('unexpected', { status: 500 });
      }) as typeof globalThis.fetch;
    }

    it('returns 404 (looks unmounted) when OAUTH_JWT_SECRET missing', async () => {
      const app = createApp({ OAUTH_JWT_SECRET: undefined } as unknown as Partial<Env>);
      const state = await signOauthState(TEST_SECRET);
      const res = await app.request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);
      expect(res.status).toBe(404);
    });

    it('redirects to /?error=access_denied when GitHub returns error', async () => {
      const app = createApp();
      const res = await app.request('/callback?error=access_denied');

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('error=access_denied');
    });

    it('redirects to /?error=session-expired when state param missing', async () => {
      const app = createApp();
      const res = await app.request('/callback?code=test-code');

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('error=session-expired');
    });

    it('redirects to /?error=session-expired when state signature is forged', async () => {
      const app = createApp();
      // Valid format, garbage signature — must fail HMAC verify
      const res = await app.request('/callback?code=test-code&state=nonce.1700000000.invalidsig');

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('error=session-expired');
    });

    it('redirects to /?error=session-expired when state was signed with a different secret', async () => {
      const app = createApp();
      const wrongSecretState = await signOauthState('different-secret');
      const res = await app.request(`/callback?code=test-code&state=${encodeURIComponent(wrongSecretState)}`);

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('error=session-expired');
    });

    it('REQ-AUTH-002 AC3: rejects a genuinely signed state older than 30 minutes without issuing a session or consuming the nonce', async () => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 1_801_000);
      let state: string;
      try {
        state = await signOauthState(TEST_SECRET);
        expect(await verifyOauthState(state, TEST_SECRET)).toBe(true);
      } finally {
        clock.mockRestore();
      }
      const before = new Map(mockKV._store);
      const provider = vi.fn(async () => { throw new Error('Expired state must not reach GitHub'); });
      globalThis.fetch = provider;
      const startedAt = Date.now();
      const res = await createApp().request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);

      expect(res.status).toBe(302);
      const location = new URL(res.headers.get('Location')!);
      expect(location.pathname + location.search).toBe('/?error=session-expired');
      expect(res.headers.get('Set-Cookie')).toBeNull();
      expect(provider).not.toHaveBeenCalled();
      // Only public rate-limit bookkeeping may change; nonce and user storage stay intact.
      const rateLimit = JSON.parse(mockKV._store.get('github-auth:anonymous')!);
      expect(rateLimit).toEqual({ count: 1, windowStart: expect.any(Number) });
      expect(rateLimit.windowStart).toBeGreaterThanOrEqual(startedAt);
      expect(rateLimit.windowStart).toBeLessThanOrEqual(Date.now());
      before.set('github-auth:anonymous', JSON.stringify(rateLimit));
      expect([...mockKV._store]).toEqual([...before]);
    });

    it.each([
      { tier: 'standard', destination: '/app/' },
      { tier: 'blocked', destination: '/app/subscribe' },
    ])('REQ-AUTH-002 AC4: $tier callback issues a real session and redirects to $destination without persisting or exposing the GitHub token', async ({ tier, destination }) => {
      mockGitHubSuccess();
      mockKV._set('user:alice@example.com', { subscriptionTier: tier });
      const before = new Map(mockKV._store);
      const realSession = await vi.importActual<typeof import('../../lib/session-jwt')>('../../lib/session-jwt');
      vi.mocked(signSessionJWT).mockImplementationOnce(realSession.signSessionJWT);
      const app = createApp();
      const login = await app.request('/login');
      const state = new URL(login.headers.get('Location')!).searchParams.get('state')!;
      const startedAt = Date.now();
      const res = await app.request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);

      expect(res.status).toBe(302);
      expect(new URL(res.headers.get('Location')!).pathname).toBe(destination);
      const cookie = res.headers.get('Set-Cookie')!;
      expect(cookie).toMatch(/^codeflare_session=[^;]+; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=3600$/);
      const token = cookie.match(/^codeflare_session=([^;]+)/)![1];
      const claims = await realSession.verifySessionJWT(token, TEST_SECRET, realSession.SESSION_JWT_AUD);
      expect(claims).toEqual({
        email: 'alice@example.com', sub: '12345', ghLogin: 'alice', aud: 'codeflare-session',
        iat: expect.any(Number), exp: expect.any(Number),
      });
      expect(claims!.exp - claims!.iat).toBe(3600);
      expect(JSON.stringify([...res.headers])).not.toContain('gho_test_token');
      expect(await res.text()).not.toContain('gho_test_token');
      // Full storage allowlist: existing user, login/callback counters and redeemed nonce only.
      const loginLimit = JSON.parse(mockKV._store.get('github-login:anonymous')!);
      const callbackLimit = JSON.parse(mockKV._store.get('github-auth:anonymous')!);
      expect(loginLimit).toEqual({ count: 1, windowStart: expect.any(Number) });
      expect(callbackLimit).toEqual({ count: 1, windowStart: expect.any(Number) });
      expect(callbackLimit.windowStart).toBeGreaterThanOrEqual(startedAt);
      expect(callbackLimit.windowStart).toBeLessThanOrEqual(Date.now());
      before.set('github-login:anonymous', JSON.stringify(loginLimit));
      before.set('github-auth:anonymous', JSON.stringify(callbackLimit));
      before.set(`oauth-nonce:${state.split('.')[0]}`, '1');
      expect([...mockKV._store]).toEqual([...before]);
      expect(connectGithub).not.toHaveBeenCalled();
    });

    it('sets codeflare_session cookie on success', async () => {
      mockGitHubSuccess();
      const app = createApp();
      const state = await signOauthState(TEST_SECRET);
      const res = await app.request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);

      expect(res.status).toBe(302);
      const setCookie = res.headers.get('Set-Cookie') ?? '';
      expect(setCookie).toContain('codeflare_session=');
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('Secure');
      expect(setCookie).toContain('SameSite=Lax');
    });

    it('rejects replay of a previously-redeemed state token (single-use enforcement)', async () => {
      mockGitHubSuccess();
      const app = createApp();
      const state = await signOauthState(TEST_SECRET);

      // First redemption succeeds
      const first = await app.request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);
      expect(first.status).toBe(302);
      expect(first.headers.get('Location')).toContain('/app/');

      // Second redemption with the SAME state must be rejected as a replay,
      // even though the HMAC signature still verifies and the iat is fresh
      const second = await app.request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);
      expect(second.status).toBe(302);
      expect(second.headers.get('Location')).toContain('error=session-expired');
    });

    it('returns 404 (looks unmounted) when OAUTH_CLIENT_ID missing', async () => {
      const app = createApp({ OAUTH_CLIENT_ID: undefined } as unknown as Partial<Env>);
      const res = await app.request(`/callback?code=x&state=y`);
      expect(res.status).toBe(404);
    });

    it('returns 400 when code is missing but state is valid', async () => {
      const app = createApp();
      const state = await signOauthState(TEST_SECRET);
      const res = await app.request(`/callback?state=${encodeURIComponent(state)}`);

      expect(res.status).toBe(400);
    });

    it('returns 502 when GitHub returns 200 with error body (no access_token)', async () => {
      globalThis.fetch = vi.fn(async () =>
        new Response(JSON.stringify({ error: 'bad_verification_code' }), { status: 200 }),
      ) as typeof globalThis.fetch;

      const app = createApp();
      const state = await signOauthState(TEST_SECRET);
      const res = await app.request(`/callback?code=bad-code&state=${encodeURIComponent(state)}`);

      expect(res.status).toBe(502);
    });

    it('redirects to /app/subscribe for new user', async () => {
      mockGitHubSuccess();
      const app = createApp();
      const state = await signOauthState(TEST_SECRET);
      const res = await app.request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('/app/subscribe');
    });

    it('redirects to /app/ for active user', async () => {
      mockGitHubSuccess();
      mockKV._set('user:alice@example.com', {
        subscriptionTier: 'standard', subscribedAt: '2026-01-01',
      });

      const app = createApp();
      const state = await signOauthState(TEST_SECRET);
      const res = await app.request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('/app/');
      expect(res.headers.get('Location')).not.toContain('/subscribe');
    });

    it('redirects to /app/ for free tier user (no subscribedAt)', async () => {
      mockGitHubSuccess();
      mockKV._set('user:alice@example.com', {
        subscriptionTier: 'free',
      });

      const app = createApp();
      const state = await signOauthState(TEST_SECRET);
      const res = await app.request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('/app/');
      expect(res.headers.get('Location')).not.toContain('/subscribe');
    });

    it('redirects to /app/subscribe for pending user', async () => {
      mockGitHubSuccess();
      mockKV._set('user:alice@example.com', {
        subscriptionTier: 'pending',
      });

      const app = createApp();
      const state = await signOauthState(TEST_SECRET);
      const res = await app.request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('/app/subscribe');
    });

    it('returns 502 when GitHub token exchange fails', async () => {
      globalThis.fetch = vi.fn(async () =>
        new Response('Server Error', { status: 500 }),
      ) as typeof globalThis.fetch;

      const app = createApp();
      const state = await signOauthState(TEST_SECRET);
      const res = await app.request(`/callback?code=bad-code&state=${encodeURIComponent(state)}`);

      expect(res.status).toBe(502);
    });

    it('returns 502 when GitHub profile API fails after successful token exchange', async () => {
      globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
        const u = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
        if (u.includes('access_token')) {
          return new Response(JSON.stringify({ access_token: 'gho_test' }));
        }
        // Profile API returns 500
        return new Response('GitHub API Error', { status: 500 });
      }) as typeof globalThis.fetch;

      const app = createApp();
      const state = await signOauthState(TEST_SECRET);
      const res = await app.request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);

      expect(res.status).toBe(502);
    });

    it.each([
      { scenario: 'profile rejected', path: '/user', initialStatus: 401, refresh: 'login-refresh', result: 'signed in', attempts: 1 },
      { scenario: 'emails rejected', path: '/user/emails', initialStatus: 401, refresh: 'login-refresh', result: 'signed in', attempts: 1 },
      { scenario: 'profile rejected while email fetch fails', path: '/user', initialStatus: 401, siblingFails: true, refresh: 'login-refresh', result: 'signed in', attempts: 1 },
      { scenario: 'emails rejected while profile fetch fails', path: '/user/emails', initialStatus: 401, siblingFails: true, refresh: 'login-refresh', result: 'signed in', attempts: 1 },
      { scenario: 'transport failure after refresh', path: '/user', initialStatus: 401, refresh: 'login-refresh', result: 'transport failed', attempts: 1 },
      { scenario: 'still rejected', path: '/user', initialStatus: 401, refresh: 'login-refresh', result: 'failed', attempts: 1 },
      { scenario: 'refresh rejected', path: '/user', initialStatus: 401, refresh: 'login-refresh', result: 'exchange failed', attempts: 1 },
      { scenario: 'no verified email after refresh', path: '/user', initialStatus: 401, refresh: 'login-refresh', result: 'unverified', attempts: 1 },
      { scenario: 'no refresh issued', path: '/user', initialStatus: 401, refresh: undefined, result: 'failed', attempts: 0 },
      { scenario: 'provider unavailable', path: '/user', initialStatus: 503, refresh: 'login-refresh', result: 'failed', attempts: 0 },
      { scenario: 'fetch fails without a known 401', path: '/user', initialStatus: 200, siblingFails: true, refresh: 'login-refresh', result: 'failed', attempts: 0 },
    ])('REQ-AUTH-002: uses only the login grant for bounded identity recovery ($scenario)', async ({ path, initialStatus, siblingFails, refresh, result, attempts }) => {
      mockKV._set('setup:github_oauth_client_id', 'repo-client');
      const repoKey = 'deploy-github:bucket-victim';
      const repoGrant = { githubToken: 'repo-access', githubRefreshToken: 'repo-refresh', githubTokenSource: 'oauth' };
      mockKV._set(repoKey, repoGrant);
      mockKV._set('user:alice@example.com', { subscriptionTier: 'standard' });
      const exchanges: unknown[] = [];
      const reads: string[] = [];
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.hostname === 'github.com' && url.pathname === '/login/oauth/access_token') {
          const body = JSON.parse(String(init?.body));
          exchanges.push(body);
          if (body.code) return Response.json({ access_token: 'login-access', refresh_token: refresh, expires_in: refresh ? 28_800 : undefined });
          if (result === 'exchange failed') return Response.json({ error: 'bad_refresh_token' });
          return Response.json({ access_token: 'renewed-login', refresh_token: 'rotated-login', expires_in: 28_800 });
        }
        expect(url.hostname).toBe('api.github.com');
        const bearer = new Headers(init?.headers).get('Authorization');
        reads.push(`${url.pathname}:${bearer}`);
        if (bearer === 'Bearer login-access') {
          if (url.pathname === path && initialStatus !== 200) return new Response(null, { status: initialStatus });
          if (url.pathname !== path && siblingFails) throw new TypeError('Fetch failed');
          return url.pathname === '/user' ? Response.json({ id: 1, login: 'initial-user' })
            : Response.json([{ email: 'initial@example.com', primary: true, verified: true }]);
        }
        expect(bearer).toBe('Bearer renewed-login');
        if (result === 'failed' && url.pathname === path) return new Response(null, { status: 401 });
        if (result === 'transport failed' && url.pathname === '/user/emails') throw new TypeError('Fetch failed');
        return url.pathname === '/user' ? Response.json({ id: 12345, login: 'alice' })
          : Response.json([{ email: 'alice@example.com', primary: true, verified: result !== 'unverified' }]);
      }) as typeof globalThis.fetch;
      const realSession = await vi.importActual<typeof import('../../lib/session-jwt')>('../../lib/session-jwt');
      if (result === 'signed in') vi.mocked(signSessionJWT).mockImplementationOnce(realSession.signSessionJWT);
      const state = await signOauthState(TEST_SECRET);
      const res = await createApp().request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);
      const signedIn = result === 'signed in';
      expect(res.status).toBe(signedIn || result === 'unverified' ? 302 : 502);
      if (signedIn) {
        expect(new URL(res.headers.get('Location')!).pathname).toBe('/app/');
        const cookie = res.headers.get('Set-Cookie')!;
        expect(cookie).toMatch(/^codeflare_session=[^;]+; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=3600$/);
        const token = cookie.match(/^codeflare_session=([^;]+)/)![1];
        const claims = await realSession.verifySessionJWT(token, TEST_SECRET, realSession.SESSION_JWT_AUD);
        expect(claims).toMatchObject({ email: 'alice@example.com', sub: '12345', ghLogin: 'alice' });
      } else {
        expect(res.headers.get('Set-Cookie')).toBeNull();
        if (result === 'unverified') expect(res.headers.get('Location')).toContain('error=no-verified-email');
      }
      const loginClient = { client_id: 'test-client-id', client_secret: 'test-client-secret' };
      expect(exchanges).toEqual([{ ...loginClient, code: 'test-code' },
        ...(attempts ? [{ ...loginClient, grant_type: 'refresh_token', refresh_token: 'login-refresh' }] : [])]);
      expect(reads.sort()).toEqual(['/user:Bearer login-access', '/user/emails:Bearer login-access',
        ...(attempts && result !== 'exchange failed' ? ['/user:Bearer renewed-login', '/user/emails:Bearer renewed-login'] : [])].sort());
      expect(await mockKV.get(repoKey, 'json')).toEqual(repoGrant);
      const disclosed = JSON.stringify([[...mockKV._store], [...res.headers], await res.text()]);
      expect(disclosed).not.toMatch(/login-access|login-refresh|renewed-login|rotated-login/);
    });

    it('redirects to /?error=no-verified-email when no verified email', async () => {
      globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
        const u = typeof url === 'string' ? url : url instanceof URL ? url.toString() : url.url;
        if (u.includes('access_token')) {
          return new Response(JSON.stringify({ access_token: 'gho_test' }));
        }
        if (u.includes('/user/emails')) {
          return new Response(JSON.stringify([
            { email: 'unverified@example.com', primary: true, verified: false },
          ]));
        }
        if (u.includes('/user')) {
          return new Response(JSON.stringify({ id: 99, login: 'nomail' }));
        }
        return new Response('unexpected', { status: 500 });
      }) as typeof globalThis.fetch;

      const app = createApp();
      const state = await signOauthState(TEST_SECRET);
      const res = await app.request(`/callback?code=test-code&state=${encodeURIComponent(state)}`);

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('error=no-verified-email');
    });
  });

  // ─── Connect callback (REQ-GITHUB-001 link mode) ───────────────
  // The OAuth state is bound to the initiating user's bucket; the callback
  // re-derives identity from the live session and must reject a state that was
  // not minted for THIS session (token-fixation CSRF).

  describe('GET /connect/callback — OAuth state bound to session', () => {
    beforeEach(() => {
      vi.mocked(connectGithub).mockResolvedValue(undefined as unknown as Awaited<ReturnType<typeof connectGithub>>);
      vi.mocked(authenticateRequest).mockResolvedValue({ bucketName: 'bucket-victim' } as Awaited<ReturnType<typeof authenticateRequest>>);
    });

    it('REQ-GITHUB-007: refuses an expired session without consuming state or changing a saved connection', async () => {
      mockKV._set('deploy-github:bucket-victim', { githubToken: 'saved-owner-token', githubTokenSource: 'app' });
      const before = [...mockKV._store];
      const boundState = await signOauthState(TEST_SECRET, 'bucket-victim');
      vi.mocked(authenticateRequest).mockRejectedValueOnce(new Error('Session expired'));
      const startedAt = Date.now();
      const response = await createApp().request(`/connect/callback?code=unusable-code&state=${encodeURIComponent(boundState)}`);
      expect(response.status).toBe(302);
      expect(response.headers.get('Location')).toContain('error=session-expired');
      // The callback's anonymous rate limiter runs before session authentication.
      // Account for exactly that counter, retaining the entire protected KV snapshot.
      const rateLimit = JSON.parse(mockKV._store.get('github-auth:anonymous')!);
      expect(rateLimit).toEqual({ count: 1, windowStart: expect.any(Number) });
      expect(rateLimit.windowStart).toBeGreaterThanOrEqual(startedAt);
      expect(rateLimit.windowStart).toBeLessThanOrEqual(Date.now());
      expect([...mockKV._store]).toEqual([...before, ['github-auth:anonymous', JSON.stringify(rateLimit)]]);
      expect(connectGithub).not.toHaveBeenCalled();
    });

    it('rejects a state bound to a DIFFERENT bucket and does not store a token (CSRF)', async () => {
      const app = createApp();
      // Attacker mints a state bound to their own bucket, then lures the victim
      // (whose session resolves to bucket-victim) to the callback with the
      // attacker's authorization code.
      const attackerState = await signOauthState(TEST_SECRET, 'bucket-attacker');
      const res = await app.request(`/connect/callback?code=attacker-code&state=${attackerState}`);

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('github=expired');
      expect(connectGithub).not.toHaveBeenCalled();
    });

    it('rejects an unbound (login-style) state at the connect callback', async () => {
      const app = createApp();
      const unboundState = await signOauthState(TEST_SECRET); // as /login mints — no bind
      const res = await app.request(`/connect/callback?code=x&state=${unboundState}`);

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('github=expired');
      expect(connectGithub).not.toHaveBeenCalled();
    });

    it('connects when the state is bound to the session bucket', async () => {
      const app = createApp();
      const boundState = await signOauthState(TEST_SECRET, 'bucket-victim');
      const res = await app.request(`/connect/callback?code=valid-code&state=${boundState}`);

      expect(res.status).toBe(302);
      expect(res.headers.get('Location')).toContain('github=connected');
      expect(connectGithub).toHaveBeenCalledWith(expect.anything(), 'bucket-victim', 'valid-code', expect.any(String));
      // A replay must stop at the actual persisted nonce guard rather than
      // reaching the existing provider/token-store boundary a second time.
      vi.mocked(connectGithub).mockClear();
      const claimedState = new Map(mockKV._store);
      const rateLimit = JSON.parse(claimedState.get('github-auth:anonymous')!);
      expect(rateLimit).toEqual({ count: 1, windowStart: expect.any(Number) });
      // Replay still passes through the limiter, but cannot change the nonce or
      // any connection state. Only this exact counter advances in the full snapshot.
      claimedState.set('github-auth:anonymous', JSON.stringify({ count: 2, windowStart: rateLimit.windowStart }));
      const replay = await app.request(`/connect/callback?code=valid-code&state=${boundState}`);
      expect(replay.status).toBe(302);
      expect(replay.headers.get('Location')).toContain('github=expired');
      expect([...mockKV._store]).toEqual([...claimedState]);
      expect(connectGithub).not.toHaveBeenCalled();
    });
  });

  // ─── Logout ────────────────────────────────────────────────────

  describe('GET /logout', () => {
    it('clears codeflare_session cookie', async () => {
      const app = createApp();
      const res = await app.request('/logout');

      expect(res.status).toBe(302);
      const setCookie = res.headers.get('Set-Cookie') ?? '';
      expect(setCookie).toContain('codeflare_session=');
      expect(setCookie).toContain('Max-Age=0');
    });

    it('redirects to /', async () => {
      const app = createApp();
      const res = await app.request('/logout');

      expect(res.status).toBe(302);
      const location = res.headers.get('Location') ?? '';
      expect(location).toMatch(/\/$/);
    });
  });
});
