// @ts-expect-error Vite raw-loader module used only by the Workers test runtime.
import bootScript from '../../web-ui/boot.js?raw';
// @ts-expect-error Vite raw-loader module used only by the Workers test runtime.
import appShell from '../../web-ui/index.html?raw';
import { createHash } from 'node:crypto';
import { brandingDb, initializeBranding } from './helpers/branding-db';
import { patchBranding, resetDashboardTips } from '../lib/branding-storage';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { Hono } from 'hono';
import type { Env } from '../types';
import { AppError } from '../lib/error-types';
import { setLogLevel } from '../lib/logger';

const lifecycleLogBoundary = vi.hoisted(() => ({ failure: null as Error | null }));
import {
  DESIGN_READY_CSP_HASH,
  DESIGN_READY_SCRIPT,
} from '../lib/design-ready';

// Create a minimal Hono app to use as mock route default export
const _mockHonoApp = new Hono();

// Mock all route modules to prevent import side effects and provide valid Hono apps
vi.mock('../routes/terminal', () => ({
  default: new Hono(),
  validateWebSocketRoute: vi.fn(() => ({ isWebSocketRoute: false })),
  handleWebSocketUpgrade: vi.fn(),
}));
vi.mock('../routes/user', () => ({ default: new Hono() }));
vi.mock('../routes/container/index', () => {
  const app = new Hono();
  app.post('/start', c => {
    if (lifecycleLogBoundary.failure) throw lifecycleLogBoundary.failure;
    return c.notFound();
  });
  return { default: app };
});
vi.mock('../routes/session/index', () => {
  const app = new Hono();
  app.delete('/:id', c => {
    if (lifecycleLogBoundary.failure) throw lifecycleLogBoundary.failure;
    return c.notFound();
  });
  return { default: app };
});
vi.mock('../routes/setup', () => {
  const app = new Hono();
  // Provide a minimal /status endpoint so tests for /api/setup/status work
  app.get('/status', (c) => c.json({ configured: false }));
  return { default: app };
});
vi.mock('../routes/admin', () => ({ default: new Hono() }));

// Import after mocks are set up
import worker from '../index';
import { resetSetupCache as resetSetupCacheShared } from '../lib/cache-reset';
import { validateWebSocketRoute, handleWebSocketUpgrade } from '../routes/terminal';
import { createMockKV } from './helpers/mock-kv';
import { signSessionJWT, SESSION_JWT_AUD } from '../lib/session-jwt';

beforeAll(initializeBranding);

function createMockEnv(): { env: Env; mockKV: ReturnType<typeof createMockKV>; mockAssets: { fetch: ReturnType<typeof vi.fn> } } {
  const mockKV = createMockKV();
  const mockAssets = {
    fetch: vi.fn(async () => new Response('SPA content', { status: 200 })),
  };

  const env = {
    USAGE_DB: brandingDb,
    KV: mockKV as unknown as KVNamespace,
    ASSETS: mockAssets as unknown as Fetcher,
    ONBOARDING_LANDING_PAGE: 'inactive',
  } as Env;

  return { env, mockKV, mockAssets };
}

function createMockCtx(): ExecutionContext {
  return {
    waitUntil: vi.fn(),
    passThroughOnException: vi.fn(),
  } as unknown as ExecutionContext;
}

it.each([
  '/api/vscode',
  '/api/vscode/',
  '/api/vscode//stable/out/main.js',
  '/api/vscode/abcdef1234567890',
])('REQ-IDE-001 AC1: %s returns an API 404 without Container I/O', async path => {
  const { env } = createMockEnv();
  env.SERVICE_AUTH_SECRET = 'test-editor-service-secret';
  const containerAccess = vi.fn(() => { throw new Error('Unexpected Container access'); });
  env.CONTAINER = {
    idFromName: containerAccess,
    get: containerAccess,
    getByName: containerAccess,
  } as unknown as Env['CONTAINER'];

  const response = await worker.fetch(new Request(`https://example.com${path}`, {
    headers: { 'X-Service-Auth': env.SERVICE_AUTH_SECRET },
  }), env, createMockCtx());

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'Not found' });
  expect(containerAccess).not.toHaveBeenCalled();
});

describe('REQ-SESSION-025: final Worker lifecycle error logging', () => {
  it.each([
    ['POST', '/api/container/start', 'start_failed'],
    ['DELETE', '/api/sessions/log-privacy-target', 'native_destroy_failed'],
  ] as const)('%s %s retains response behavior without re-serializing private failures', async (method, path, errorClass) => {
    const privateValue = 'PRIVATE_LIFECYCLE_VALUE /private/lifecycle-path';
    const output: string[] = [];
    const capture = (line: unknown) => { output.push(String(line)); };
    const spies = [vi.spyOn(console, 'log').mockImplementation(capture),
      vi.spyOn(console, 'warn').mockImplementation(capture), vi.spyOn(console, 'error').mockImplementation(capture)];
    try {
      for (const failure of [new Error(privateValue), new AppError('TEST_LIFECYCLE_FAILURE', 403, privateValue)]) {
        output.length = 0;
        lifecycleLogBoundary.failure = failure;
        const { env } = createMockEnv(); env.LOG_LEVEL = 'info';
        const response = await worker.fetch(new Request(`https://example.com${path}`, { method }), env, createMockCtx());
        expect(response.status).toBe(failure instanceof AppError ? 403 : 500);
        expect(await response.json()).toEqual(failure instanceof AppError ? failure.toJSON() : { error: 'An unexpected error occurred' });
        expect(output.join('\n')).not.toContain(privateValue);
        const entries = output.flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
        expect(entries).toEqual(expect.arrayContaining([expect.objectContaining({
          data: expect.objectContaining({ errorClass, requestId: expect.any(String) }),
        })]));
      }
    } finally {
      lifecycleLogBoundary.failure = null;
      setLogLevel('silent');
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe('REQ-OPERATOR-091: mounted private raw read no-store boundary', () => {
  const paths = ['/api/operator-activities/diagnostics/v2/raw', '/api/operator-activities/diagnostics/v2/raw/export'];

  it.each(paths)('outer API body-limit rejection remains no-store at %s', async path => {
    const { env } = createMockEnv();
    env.ENTERPRISE_MODE = 'active';
    const response = await worker.fetch(new Request(`https://example.com${path}`, {
      method: 'POST', body: `PRIVATE_RAW_CANARY${'x'.repeat(64 * 1024)}`,
      headers: { 'content-length': String('PRIVATE_RAW_CANARY'.length + 64 * 1024) },
    }), env, createMockCtx());
    expect(response.status).toBe(413);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).not.toContain('PRIVATE_RAW_CANARY');
  });

  it.each(paths)('outer authentication failures remain generic, private and no-store at %s', async path => {
    resetSetupCacheShared();
    const { env, mockKV } = createMockEnv();
    env.ENTERPRISE_MODE = 'active';
    // Resolve only the existing namespace handles; authentication fails before any read RPC.
    Object.assign(env, { OPERATOR_REGISTRY: { getByName: () => ({}) }, OPERATOR_ACTIVITY: { getByName: () => ({}) } });
    const privateValue = 'PRIVATE_RAW_CANARY private.access.jwt';
    mockKV.get.mockRejectedValue(new Error(privateValue));
    const output: string[] = [];
    const capture = (...args: unknown[]) => { output.push(args.map(String).join(' ')); };
    const spies = [vi.spyOn(console, 'log').mockImplementation(capture), vi.spyOn(console, 'warn').mockImplementation(capture),
      vi.spyOn(console, 'error').mockImplementation(capture)];
    try {
      const response = await worker.fetch(new Request(`https://example.com${path}`, { headers: {
        'cf-access-authenticated-user-email': 'owner@example.test', 'cf-access-jwt-assertion': 'private.access.jwt',
      } }), env, createMockCtx());
      expect(response.status).toBe(503);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(await response.json()).toEqual({ code: 'RAW_CAPTURE_UNAVAILABLE' });
      expect(output.join('\n')).not.toContain('PRIVATE_RAW_CANARY');
      expect(output.join('\n')).not.toContain('private.access.jwt');
    } finally { for (const spy of spies) spy.mockRestore(); resetSetupCacheShared(); }
  });

  it.each(paths)('outer early misconfiguration rejection remains no-store at %s', async path => {
    const { env } = createMockEnv();
    env.ENTERPRISE_MODE = 'active';
    env.SAAS_MODE = 'active';
    env.STRESS_TEST_MODE = 'active';
    const response = await worker.fetch(new Request(`https://example.com${path}`), env, createMockCtx());
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('Edge-level setup redirect', () => {
  it.each([
    ['GET', '/api/llm-keys'],
    ['PUT', '/api/llm-keys'],
    ['DELETE', '/api/llm-keys'],
    ['GET', '/api/admin/operators'],
    ['POST', '/api/admin/operators'],
    ['GET', '/api/admin/operators/demo'],
    ['POST', '/api/admin/operators/demo/policy'],
  ])('returns 404 for the retired endpoint %s %s', async (method, path) => {
    const { env } = createMockEnv();
    env.ENTERPRISE_MODE = 'active';
    const response = await worker.fetch(new Request(`https://example.com${path}`, { method }), env, createMockCtx());
    expect(response.status).toBe(404);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset the in-memory cache before each test
    resetSetupCacheShared();

    // Reset the terminal mock to default (not a WebSocket route)
    vi.mocked(validateWebSocketRoute).mockReturnValue({ isWebSocketRoute: false });
  });

  it('redirects GET / to /setup when setup:complete is not set in KV', async () => {
    const { env, mockKV } = createMockEnv();
    mockKV.get.mockResolvedValue(null);

    const request = new Request('https://example.com/');
    const response = await worker.fetch(request, env, createMockCtx());

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/setup');
  });

  it('does NOT redirect GET /setup (no redirect loop)', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    mockKV.get.mockResolvedValue(null);

    const request = new Request('https://example.com/setup');
    const response = await worker.fetch(request, env, createMockCtx());

    // Should pass through to ASSETS, not redirect
    expect(response.status).toBe(200);
    expect(mockAssets.fetch).toHaveBeenCalled();
  });

  it('does NOT redirect GET /api/health', async () => {
    const { env, mockKV } = createMockEnv();
    mockKV.get.mockResolvedValue(null);

    const request = new Request('https://example.com/api/health');
    const response = await worker.fetch(request, env, createMockCtx());

    // API routes go through Hono, not redirected
    expect(response.status).not.toBe(302);
    // /api/health returns JSON from Hono
    expect(response.status).toBe(200);
    const body = await response.json() as { status: string };
    expect(body.status).toBe('ok');
  });

  it('does NOT redirect GET /api/setup/status', async () => {
    const { env, mockKV } = createMockEnv();
    mockKV.get.mockResolvedValue(null);

    const request = new Request('https://example.com/api/setup/status');
    const response = await worker.fetch(request, env, createMockCtx());

    // API routes go through Hono, not redirected
    expect(response.status).not.toBe(302);
    expect(response.status).toBe(200);
  });

  it('REQ-OPERATOR-029: routes the public webhook family through Hono instead of SPA assets', async () => {
    const { env, mockAssets } = createMockEnv();
    env.ENTERPRISE_MODE = 'active';

    const response = await worker.fetch(new Request(
      'https://example.com/operator-webhook/v1/activities/gate1-probe/status',
    ), env, createMockCtx());

    expect(response.status).toBe(401);
    expect(response.headers.get('Content-Type')).toBe('application/json');
    expect(await response.json()).toEqual({
      error: 'Capability required',
      code: 'WEBHOOK_CAPABILITY_REQUIRED',
    });
    expect(mockAssets.fetch).not.toHaveBeenCalled();
  });

  it('redirects GET / to /app when setup is complete and onboarding landing is inactive', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    mockKV.get.mockResolvedValue('true');

    const request = new Request('https://example.com/');
    const response = await worker.fetch(request, env, createMockCtx());

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/app/');
    expect(mockAssets.fetch).not.toHaveBeenCalled();
  });

  it('REQ-LANDING-001: serves the static landing at / when onboarding mode is active (unauthenticated)', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    env.ONBOARDING_LANDING_PAGE = 'active';
    mockKV.get.mockResolvedValue('true');

    const request = new Request('https://example.com/');
    const response = await worker.fetch(request, env, createMockCtx());

    // The request is rewritten to the prerendered landing app in assets.
    // (If the landing build is absent, SPA not_found_handling falls back to
    // the OnboardingLanding component — same 200 path.)
    expect(response.status).toBe(200);
    const fetchedRequest = mockAssets.fetch.mock.calls[0][0] as Request;
    expect(new URL(fetchedRequest.url).pathname).toBe('/landing/');
  });

  it('REQ-LANDING-004 AC4: landing response authorizes only the integrity-pinned design-ready script', async () => {
    const { env, mockKV } = createMockEnv();
    env.ONBOARDING_LANDING_PAGE = 'active';
    mockKV.get.mockResolvedValue('true');

    const response = await worker.fetch(new Request('https://example.com/'), env, createMockCtx());
    const csp = response.headers.get('Content-Security-Policy');
    const digest = createHash('sha256').update(DESIGN_READY_SCRIPT).digest('base64');

    expect(response.status).toBe(200);
    expect(DESIGN_READY_CSP_HASH).toBe(`sha256-${digest}`);
    expect(csp).toContain(`'${DESIGN_READY_CSP_HASH}'`);
    expect(csp).toContain("frame-src 'self' https://challenges.cloudflare.com");
    const scriptSrc = csp!
      .split(';')
      .map((directive) => directive.trim().split(/\s+/))
      .find(([name]) => name === 'script-src');
    expect(scriptSrc).toBeDefined();
    expect(scriptSrc).not.toContain("'unsafe-inline'");
  });

  it('REQ-LANDING-001: serves the static landing at / in SaaS mode (unauthenticated)', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    env.SAAS_MODE = 'active';
    mockKV.get.mockResolvedValue('true');

    const request = new Request('https://example.com/');
    const response = await worker.fetch(request, env, createMockCtx());

    expect(response.status).toBe(200);
    const fetchedRequest = mockAssets.fetch.mock.calls[0][0] as Request;
    expect(new URL(fetchedRequest.url).pathname).toBe('/landing/');
  });

  it.each([
    { state: 'active', tier: 'advanced', destination: '/app/' },
    { state: 'pending', tier: 'pending', destination: '/app/subscribe' },
    { state: 'blocked', tier: 'blocked', destination: '/app/subscribe' },
  ] as const)('REQ-LANDING-017 AC4: signed-in SaaS $state user redirects GET / to $destination without landing assets', async ({ tier, destination }) => {
    const { env, mockKV, mockAssets } = createMockEnv();
    const email = 'active@example.com';
    const secret = 'test-session-signing-secret';
    env.SAAS_MODE = 'active';
    env.OAUTH_CLIENT_ID = 'gh-client-id';
    env.OAUTH_JWT_SECRET = secret;
    mockKV._store.set('setup:complete', 'true');
    mockKV._set(`user:${email}`, {
      addedBy: 'setup', addedAt: '2024-01-01', role: 'user',
      accessTier: tier, subscriptionTier: tier,
    });
    // Reuse the access.test.ts bucket-identity fixture; only the storage
    // boundary is simulated, not authentication or root dispatch.
    const bucketOwners = new Map<string, string>();
    env.CONTAINER = {
      idFromName: (name: string) => name,
      get: (id: string) => ({
        claimBucketOwner: async (owner: string, allowInitialClaim: boolean) => {
          const existing = bucketOwners.get(id);
          if (existing === owner) return 'owned' as const;
          if (existing) return 'conflict' as const;
          if (!allowInitialClaim) return 'ambiguous' as const;
          bucketOwners.set(id, owner);
          return 'owned' as const;
        },
      }),
    } as unknown as Env['CONTAINER'];
    const landingBody = '<!doctype html><title>Landing asset sentinel</title>';
    mockAssets.fetch.mockResolvedValue(new Response(landingBody, {
      headers: { 'Content-Type': 'text/html' },
    }));
    // Same real HMAC signer, audience and fresh TTL as session-refresh-transparent.test.ts.
    const token = await signSessionJWT(
      { email, sub: 'gh|1', ghLogin: 'octocat', aud: SESSION_JWT_AUD }, secret, 3600,
    );

    const response = await worker.fetch(new Request('https://example.com/', {
      method: 'GET', headers: { Cookie: `codeflare_session=${token}` },
    }), env, createMockCtx());

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(destination);
    expect(await response.text()).not.toContain(landingBody);
    expect(mockAssets.fetch).not.toHaveBeenCalled();
  });

  it('REQ-LANDING-001: keeps redirecting / to /app in default mode (no landing)', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    mockKV.get.mockResolvedValue('true');

    const response = await worker.fetch(new Request('https://example.com/'), env, createMockCtx());

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/app/');
    expect(mockAssets.fetch).not.toHaveBeenCalled();
  });

  it('REQ-ENTERPRISE-008/REQ-AUTH-022: Enterprise public providers cannot select a SaaS login on SPA root navigation', async () => {
    const { env, mockKV } = createMockEnv();
    env.ENTERPRISE_MODE = 'active';
    mockKV._store.set('setup:complete', 'true');
    mockKV._store.set('setup:idp_list', JSON.stringify([
      { id: 'google-idp', type: 'google', name: 'Google' },
      { id: 'github-idp', type: 'github', name: 'GitHub' },
    ]));
    const response = await worker.fetch(new Request('https://example.com/public/auth/providers'), env, createMockCtx());
    expect(response.status).toBe(200);
    // Wire contract consumed by RootPage: Enterprise sign-in belongs to Access, not provider marketing.
    expect(await response.json()).toEqual({ providers: [] });
    const root = await worker.fetch(new Request('https://example.com/'), env, createMockCtx());
    expect(root.status).toBe(302);
    expect(root.headers.get('Location')).toBe('/app/');
  });

  it.each(['default', 'onboarding'] as const)('REQ-AUTH-001: %s retains its configured public Access providers', async mode => {
    const { env, mockKV } = createMockEnv();
    if (mode === 'onboarding') env.ONBOARDING_LANDING_PAGE = 'active';
    const providers = [{ id: 'google-idp', type: 'google', name: 'Google' },
      { id: 'github-idp', type: 'github', name: 'GitHub' }];
    mockKV._store.set('setup:idp_list', JSON.stringify(providers));
    const response = await worker.fetch(new Request('https://example.com/public/auth/providers'), env, createMockCtx());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ providers });
  });

  it('REQ-AUTH-002: SaaS retains its direct GitHub login provider', async () => {
    const { env } = createMockEnv();
    env.SAAS_MODE = 'active';
    env.OAUTH_CLIENT_ID = 'github-client';
    const response = await worker.fetch(new Request('https://example.com/public/auth/providers'), env, createMockCtx());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ providers: [
      { id: 'github', type: 'github', name: 'GitHub', loginUrl: '/auth/github/login' },
    ] });
  });

  it('REQ-AUTH-009: Enterprise recovery reaches Access logout rather than the SPA login root', async () => {
    const { env, mockKV } = createMockEnv();
    env.ENTERPRISE_MODE = 'active';
    mockKV._store.set('setup:auth_domain', 'enterprise-team.cloudflareaccess.com');
    mockKV._store.set('setup:custom_domain', 'example.com');
    const response = await worker.fetch(new Request('https://example.com/auth/logout'), env, createMockCtx());
    expect(response.status).toBe(302);
    const destination = new URL(response.headers.get('Location')!);
    expect(destination.origin).toBe('https://enterprise-team.cloudflareaccess.com');
    expect(destination.pathname).toBe('/cdn-cgi/access/logout');
    expect(destination.searchParams.get('returnTo')).toBe('https://example.com/');
  });

  it('serves SPA assets for /app when setup is complete', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    mockKV.get.mockResolvedValue('true');

    const request = new Request('https://example.com/app');
    const response = await worker.fetch(request, env, createMockCtx());

    expect(response.status).toBe(200);
    expect(mockAssets.fetch).toHaveBeenCalled();
  });

  it('REQ-SEC-009: bound the branding envelope separately from other API routes', async () => {
    const { env } = createMockEnv();
    const send = async (path: string, length: number) => worker.fetch(new Request(`https://example.com/api/${path}`, {
      method: 'PUT', body: 'x'.repeat(length), headers: { 'Content-Length': String(length) },
    }), env, createMockCtx());
    expect((await send('admin/configuration/branding', 88 * 1024 + 1)).status).toBe(413);
    expect((await send('admin/configuration/mcp-portals', 64 * 1024 + 1)).status).toBe(413);
    expect((await send('admin/configuration/branding', 88 * 1024)).status).not.toBe(413);
  });

  it('REQ-SETUP-034: the launch document carries the saved tips default and reset revision', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    await mockKV.put('setup:complete', 'true');
    const launch = async () => {
      mockAssets.fetch.mockResolvedValueOnce(new Response('<html data-wordmark="CODEFLARE"></html>', {
        headers: { 'Content-Type': 'text/html' },
      }));
      return (await worker.fetch(new Request('https://example.com/app/'), env, createMockCtx())).text();
    };
    await patchBranding(brandingDb, { tipsDefault: true });
    expect(await launch()).toContain('data-brand-tips="true"');
    await patchBranding(brandingDb, { tipsDefault: false });
    await resetDashboardTips(brandingDb);
    const reset = await launch();
    expect(reset).not.toContain('data-brand-tips="true"');
    expect(reset).toContain('data-brand-tips-revision="1"');
  });

  it('REQ-SETUP-034: a font alone reaches the launch document and clears on reset', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    await mockKV.put('setup:complete', 'true');
    const launch = async () => {
      mockAssets.fetch.mockResolvedValueOnce(new Response('<html data-wordmark="CODEFLARE"><head></head></html>', {
        headers: { 'Content-Type': 'text/html' },
      }));
      return (await worker.fetch(new Request('https://example.com/app/'), env, createMockCtx())).text();
    };
    await patchBranding(brandingDb, { allowPersonalOverrides: true });
    expect(await launch()).toContain('data-brand-overrides="true"');
    await patchBranding(brandingDb, { allowPersonalOverrides: false });
    expect(await launch()).not.toContain('data-brand-overrides');
    await patchBranding(brandingDb, { fontFamily: 'system' });
    expect(await launch()).toContain('data-brand-font="system"');
    await patchBranding(brandingDb, { fontFamily: 'source-serif-4' });
    expect(await launch()).toContain('data-brand-font="source-serif-4"');
    await patchBranding(brandingDb, { fontFamily: '' });
    expect(await launch()).not.toContain('data-brand-font');
    await patchBranding(brandingDb, { uiScale: 110 });
    expect(await launch()).toContain('data-brand-scale="110"');
    await patchBranding(brandingDb, { uiScale: 90 });
    expect(await launch()).not.toContain('data-brand-scale');
  });

  it('REQ-SETUP-034: deliver safe branding before the startup script without stale HTML validators', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    await mockKV.put('setup:complete', 'true');
    await patchBranding(brandingDb, {
      icon: 'not-public', title: 'A & B "<studio>"', accentColor: '#123456', iconVersion: 'a'.repeat(64),
    });
    mockAssets.fetch.mockResolvedValue(new Response('<html data-wordmark="CODEFLARE"><head><title>Codeflare</title><link rel="apple-touch-icon" href="/apple-touch-icon.png"><script>init()</script></head></html>', {
      headers: { 'Content-Type': 'text/html', ETag: 'unbranded' },
    }));
    const response = await worker.fetch(new Request('https://example.com/app/'), env, createMockCtx());
    const html = await response.text();
    expect(html).toContain('data-brand-title="A%20%26%20B%20%22%3Cstudio%3E%22"');
    expect(html).toContain('data-brand-accent="#123456"');
    expect(html).toContain('data-brand-icon="' + 'a'.repeat(64) + '"');
    expect(html).not.toContain('not-public');
    expect(html).toContain('apple-mobile-web-app-title');
    expect(html).toContain(`/branding/${'a'.repeat(64)}/192.png`);
    expect(html).not.toContain('<studio>');
    expect(response.headers.has('ETag')).toBe(false);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
  });

  it.each([[true, true], [true, false], [false, true], [false, false]])(
    'REQ-SETUP-033: installed manifest preserves launch identity with title=%s icon=%s', async (title, icon) => {
      const { env, mockKV, mockAssets } = createMockEnv();
      await mockKV.put('setup:complete', 'true');
      const version = 'a'.repeat(64);
      await patchBranding(brandingDb, { title: title ? 'Studio' : '', icon: icon ? 'image' : '', iconVersion: icon ? version : '' });
      const original = { name: 'Codeflare', short_name: 'Codeflare', start_url: '/', display: 'standalone', icons: [{ src: '/icon-192.png' }] };
      mockAssets.fetch.mockResolvedValue(new Response(JSON.stringify(original), { headers: { 'Content-Type': 'application/manifest+json' } }));
      const url = 'https://example.com/manifest.webmanifest';
      const response = await worker.fetch(new Request(url, { headers: { 'If-None-Match': 'old' } }), env, createMockCtx());
      const name = title ? 'Studio' : 'Codeflare';
      expect(await response.json()).toEqual({ ...original, name, short_name: name,
        icons: icon ? [192, 512].map(size => ({ src: `/branding/${version}/${size}.png`, sizes: `${size}x${size}`, type: 'image/png' })) : original.icons });
      expect(response.headers.get('Cache-Control')).toContain('no-store');
    });

  it('REQ-SETUP-033: install images only resolve for current version and supported sizes', async () => {
    const { env, mockKV } = createMockEnv();
    await mockKV.put('setup:complete', 'true');
    const version = 'c'.repeat(64);
    await patchBranding(brandingDb, { icon: 'iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAYAAADimHc4AAAAO0lEQVR4nO3BMQEAAADCoPVPbQhfoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgNcAkGAAAR9NKNUAAAAASUVORK5CYII=', iconVersion: version });
    const fetchIcon = (id: string, size: number) => worker.fetch(new Request(`https://example.com/branding/${id}/${size}.png`), env, createMockCtx());
    expect((await fetchIcon(version, 999)).status).toBe(404);
    const response = await fetchIcon(version, 192);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(response.headers.get('Cache-Control')).toContain('immutable');
    expect(new DataView(await response.arrayBuffer()).getUint32(16)).toBe(192);
    await patchBranding(brandingDb, { icon: '', iconVersion: '' });
    expect((await fetchIcon(version, 192)).status).toBe(404);
  });

  it.each(['/app', '/app/'])('permits the SPA Vault bootstrap frame, Gravatar probe, and same-origin microphone at %s', async (path) => {
    const { env, mockKV, mockAssets } = createMockEnv();
    mockKV.get.mockResolvedValue('true');
    mockAssets.fetch.mockResolvedValue(new Response('SPA content', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    }));

    const response = await worker.fetch(new Request(`https://example.com${path}`), env, createMockCtx());
    const csp = response.headers.get('Content-Security-Policy');

    const digest = createHash('sha256').update(bootScript).digest('base64');
    expect(csp).toContain(`'sha256-${digest}'`);
    expect(csp?.split(';').find(d => d.trim().startsWith('script-src'))).not.toContain("'unsafe-inline'");
    expect(csp).toContain("frame-src 'self' https://challenges.cloudflare.com");
    expect(csp).toContain('connect-src \'self\' wss: https://cloudflareinsights.com https://www.gravatar.com');
    expect(response.headers.get('Permissions-Policy')).toBe('camera=(), microphone=(self), geolocation=()');
  });

  it.each([
    ['/app', new Response('SPA content', { status: 200, headers: { 'Content-Type': 'text/plain' } })],
    ['/app', new Response('SPA content', { status: 500, headers: { 'Content-Type': 'text/html' } })],
    ['/login', new Response('SPA content', { status: 200, headers: { 'Content-Type': 'text/html' } })],
  ])('keeps microphone denied outside successful app HTML responses at %s', async (path, assetResponse) => {
    const { env, mockKV, mockAssets } = createMockEnv();
    mockKV.get.mockResolvedValue('true');
    mockAssets.fetch.mockResolvedValue(assetResponse);

    const response = await worker.fetch(new Request(`https://example.com${path}`), env, createMockCtx());

    expect(response.headers.get('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=()');
  });

  it('REQ-LANDING-008: marks the public login response noindex without blocking the asset', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    env.SAAS_MODE = 'active';
    mockKV.get.mockResolvedValue('true');

    const response = await worker.fetch(new Request('https://example.com/login'), env, createMockCtx());

    expect(response.status).toBe(200);
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow');
    expect(mockAssets.fetch).toHaveBeenCalled();
  });

  it('REQ-LANDING-025: serves public reading formats without SPA fallback', async () => {
    const { env, mockAssets, mockKV } = createMockEnv();
    env.ONBOARDING_LANDING_PAGE = 'active';
    mockKV.get.mockResolvedValue('true');
    const get = (path: string, accept = '*/*') => worker.fetch(new Request(`https://codeflare.ch${path}`, {
      headers: { Accept: accept },
    }), env, createMockCtx());
    for (const [path, source] of [['/index.md', '/'], ['/landing/privacy/index.md', '/landing/privacy/'], ['/llms-full.txt', '']]) {
      mockAssets.fetch.mockResolvedValueOnce(new Response('Public prose', { headers: { 'Content-Type': 'text/plain' } }));
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toContain(source ? 'text/markdown' : 'text/plain');
      expect(response.headers.get('X-Robots-Tag')).toContain('noindex');
      expect(await response.text()).toBe('Public prose');
      if (source) {
        expect(response.headers.get('Link')).toBe(`<https://codeflare.ch${source}>; rel="canonical"`);
        mockAssets.fetch.mockImplementationOnce(async (r: Request) => new Response(new URL(r.url).pathname));
        const negotiated = await get(source, 'text/markdown');
        expect(negotiated.headers.get('Vary')).toContain('Accept');
        expect(await negotiated.text()).toBe(path);
      }
      mockAssets.fetch.mockResolvedValueOnce(new Response('<html>SPA</html>', { headers: { 'Content-Type': 'text/html' } }));
      expect((await get(path)).status).toBe(404);
      const privateMode = createMockEnv();
      expect((await worker.fetch(new Request(`https://codeflare.ch${path}`), privateMode.env, createMockCtx())).status).toBe(404);
    }
  });

  it('REQ-LANDING-025: returns 404 instead of the app shell for missing public Markdown', async () => {
    const { env, mockAssets, mockKV } = createMockEnv();
    env.ONBOARDING_LANDING_PAGE = 'active';
    mockKV.get.mockResolvedValue('true');
    mockAssets.fetch.mockImplementation(async () => new Response(appShell, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
    const read = (path: string, method = 'GET') => worker.fetch(new Request(`https://codeflare.ch${path}`, { method }), env, createMockCtx());
    for (const path of ['/missing.md', '/landing/missing.md', '/landing/privacy/missing.md?source=link', '/docs/guide.md']) {
      for (const method of ['GET', 'HEAD']) {
        const response = await read(path, method);
        expect(response.status).toBe(404);
        expect(response.headers.get('Content-Type')).not.toContain('text/html');
        if (method === 'HEAD') expect(await response.text()).toBe('');
        else expect(await response.text()).not.toContain('<html');
      }
    }
    for (const path of ['/app/notes.md', '/admin/analytics/users/user.md', '/missing']) {
      expect((await read(path)).status).toBe(200);
    }
    env.ONBOARDING_LANDING_PAGE = 'inactive';
    expect((await read('/missing.md')).status).toBe(200);
  });

  it('REQ-LANDING-025: excludes private and fallback HTML from indexing', async () => {
    const { env, mockAssets, mockKV } = createMockEnv();
    mockKV.get.mockResolvedValue('true');
    const html = async (path: string, document = '<html></html>') => {
      mockAssets.fetch.mockResolvedValueOnce(new Response(document, { headers: { 'Content-Type': 'text/html' } }));
      return worker.fetch(new Request(`https://codeflare.ch${path}`), env, createMockCtx());
    };
    expect((await html('/landing/')).headers.get('X-Robots-Tag')).toContain('noindex');
    env.ONBOARDING_LANDING_PAGE = 'active';
    expect((await html('/missing')).headers.get('X-Robots-Tag')).toContain('noindex');
    for (const path of ['/', '/landing/privacy/']) {
      const fallback = await html(path, appShell);
      expect(fallback.status).toBe(200);
      expect(await fallback.text()).toMatch(/<meta\s+name="robots"\s+content="noindex[,"]+/i);
      const response = await html(path);
      expect(response.headers.has('X-Robots-Tag')).toBe(false);
      expect(response.headers.get('Vary')).toContain('Accept');
    }
  });

  // REQ-LANDING-003: discoverability documents served at the deployment root,
  // mode-aware (public marketing surface advertises indexable docs; private
  // app deployments disallow all crawling and expose no sitemap/llms).
  it('REQ-LANDING-003: serves an indexable robots.txt with the sitemap in a public mode', async () => {
    const { env, mockAssets } = createMockEnv();
    env.SAAS_MODE = 'active';

    const response = await worker.fetch(new Request('https://example.com/robots.txt'), env, createMockCtx());

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('text/plain');
    const body = await response.text();
    expect(body).toContain('Allow: /');
    expect(body).toContain('Sitemap: https://codeflare.ch/sitemap.xml');
    // Served before the setup gate and without touching the SPA assets.
    expect(mockAssets.fetch).not.toHaveBeenCalled();
  });

  it('REQ-LANDING-003: serves a disallow-all robots.txt with no sitemap in a private (default) mode', async () => {
    const { env } = createMockEnv();
    // Neither SaaS nor onboarding: a private app deployment.

    const response = await worker.fetch(new Request('https://example.com/robots.txt'), env, createMockCtx());

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('Disallow: /');
    expect(body).not.toContain('Sitemap:');
  });

  it('REQ-LANDING-003: serves sitemap.xml + llms.txt in a public mode and 404s them in a private mode', async () => {
    const { env } = createMockEnv();
    env.ONBOARDING_LANDING_PAGE = 'active';

    const sitemap = await worker.fetch(new Request('https://example.com/sitemap.xml'), env, createMockCtx());
    expect(sitemap.status).toBe(200);
    expect(sitemap.headers.get('Content-Type')).toContain('application/xml');
    expect(await sitemap.text()).toContain('<loc>https://codeflare.ch/</loc>');

    const llms = await worker.fetch(new Request('https://example.com/llms.txt'), env, createMockCtx());
    expect(llms.status).toBe(200);
    expect(await llms.text()).toMatch(/^# Codeflare/);

    // Private deployment: the marketing-only documents do not exist.
    const { env: privateEnv } = createMockEnv();
    const sitemap404 = await worker.fetch(new Request('https://example.com/sitemap.xml'), privateEnv, createMockCtx());
    expect(sitemap404.status).toBe(404);
    const llms404 = await worker.fetch(new Request('https://example.com/llms.txt'), privateEnv, createMockCtx());
    expect(llms404.status).toBe(404);
  });

  it('does NOT affect WebSocket upgrade requests', async () => {
    const { env, mockKV } = createMockEnv();
    mockKV.get.mockResolvedValue(null);

    // Mock WebSocket route handling - use 200 since Workers runtime doesn't allow 101
    // In real Workers, WebSocket upgrades return 101 via the runtime, but mocks use 200
    const wsResponse = new Response(null, { status: 200 });
    vi.mocked(validateWebSocketRoute).mockReturnValue({
      isWebSocketRoute: true,
      errorResponse: undefined,
    } as ReturnType<typeof validateWebSocketRoute>);
    vi.mocked(handleWebSocketUpgrade).mockResolvedValue(wsResponse);

    const request = new Request('https://example.com/api/terminal/abc123-1/ws', {
      headers: { Upgrade: 'websocket' },
    });
    const response = await worker.fetch(request, env, createMockCtx());

    // WebSocket route was detected and handled (not redirected to /setup)
    expect(response.status).toBe(200);
    expect(handleWebSocketUpgrade).toHaveBeenCalled();
    // KV should NOT have been checked since WebSocket is handled before redirect logic
    expect(mockKV.get).not.toHaveBeenCalled();
  });

  it('caches setup status in memory after first KV check', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    mockKV.get.mockResolvedValue('true');

    const ctx = createMockCtx();

    // First request - should hit KV
    await worker.fetch(new Request('https://example.com/'), env, ctx);
    expect(mockKV.get).toHaveBeenCalledTimes(1);

    // Second request - should use cached value, not hit KV again
    await worker.fetch(new Request('https://example.com/app'), env, ctx);
    expect(mockKV.get).toHaveBeenCalledTimes(1);

    // Root path redirects, /app serves assets
    expect(mockAssets.fetch).toHaveBeenCalledTimes(1);
  });

  it('resetSetupCache clears the in-memory cache', async () => {
    const { env, mockKV } = createMockEnv();
    // First: setup complete
    mockKV.get.mockResolvedValue('true');

    const ctx = createMockCtx();
    await worker.fetch(new Request('https://example.com/'), env, ctx);
    expect(mockKV.get).toHaveBeenCalledTimes(1);

    // Reset cache
    resetSetupCacheShared();

    // Now setup is NOT complete
    mockKV.get.mockResolvedValue(null);
    const response = await worker.fetch(new Request('https://example.com/'), env, ctx);

    // Should have checked KV again and redirected
    expect(mockKV.get).toHaveBeenCalledTimes(2);
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/setup');
  });

  it('shared cache reset (used by setup route) also clears edge setup redirect cache', async () => {
    const { env, mockKV } = createMockEnv();
    const ctx = createMockCtx();

    // First request caches "not configured"
    mockKV.get.mockResolvedValueOnce(null);
    const first = await worker.fetch(new Request('https://example.com/'), env, ctx);
    expect(first.status).toBe(302);
    expect(first.headers.get('Location')).toBe('/setup');
    expect(mockKV.get).toHaveBeenCalledTimes(1);

    // Simulate setup completion + shared cache reset from /api/setup/configure
    resetSetupCacheShared();
    mockKV.get.mockResolvedValueOnce('true');

    const second = await worker.fetch(new Request('https://example.com/'), env, ctx);
    expect(second.status).toBe(302);
    expect(second.headers.get('Location')).toBe('/app/');
    expect(mockKV.get).toHaveBeenCalledTimes(2);
  });

  it('redirects non-setup SPA paths when setup is not complete', async () => {
    const { env, mockKV } = createMockEnv();
    mockKV.get.mockResolvedValue(null);

    const request = new Request('https://example.com/app');
    const response = await worker.fetch(request, env, createMockCtx());

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/setup');
  });

  it('does NOT redirect paths starting with /setup (subpaths)', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    mockKV.get.mockResolvedValue(null);

    const request = new Request('https://example.com/setup/step-2');
    const response = await worker.fetch(request, env, createMockCtx());

    // Should pass through to ASSETS, not redirect
    expect(response.status).toBe(200);
    expect(mockAssets.fetch).toHaveBeenCalled();
  });
});

// ============================================================================
// X-Request-ID Validation (S5-07)
// ============================================================================
describe('X-Request-ID validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSetupCacheShared();
    vi.mocked(validateWebSocketRoute).mockReturnValue({ isWebSocketRoute: false });
  });

  it('passes through a valid X-Request-ID unchanged', async () => {
    const { env } = createMockEnv();

    const request = new Request('https://example.com/api/health', {
      headers: { 'X-Request-ID': 'abc-123_XYZ' },
    });
    const response = await worker.fetch(request, env, createMockCtx());

    expect(response.headers.get('X-Request-ID')).toBe('abc-123_XYZ');
  });

  it('generates a new ID when X-Request-ID contains invalid characters', async () => {
    const { env } = createMockEnv();

    const request = new Request('https://example.com/api/health', {
      headers: { 'X-Request-ID': '<script>alert(1)</script>' },
    });
    const response = await worker.fetch(request, env, createMockCtx());

    const requestId = response.headers.get('X-Request-ID');
    expect(requestId).not.toBe('<script>alert(1)</script>');
    expect(requestId).toBeDefined();
    expect(requestId!.length).toBeGreaterThan(0);
  });

  it('generates a new ID when X-Request-ID is missing', async () => {
    const { env } = createMockEnv();

    const request = new Request('https://example.com/api/health');
    const response = await worker.fetch(request, env, createMockCtx());

    const requestId = response.headers.get('X-Request-ID');
    expect(requestId).toBeDefined();
    expect(requestId!.length).toBeGreaterThan(0);
  });

  it('rejects X-Request-ID longer than 64 characters', async () => {
    const { env } = createMockEnv();

    const longId = 'a'.repeat(65);
    const request = new Request('https://example.com/api/health', {
      headers: { 'X-Request-ID': longId },
    });
    const response = await worker.fetch(request, env, createMockCtx());

    const requestId = response.headers.get('X-Request-ID');
    expect(requestId).not.toBe(longId);
  });

  it('accepts valid IDs with hyphens and underscores', async () => {
    const { env } = createMockEnv();

    const validId = 'req_abc-DEF_123';
    const request = new Request('https://example.com/api/health', {
      headers: { 'X-Request-ID': validId },
    });
    const response = await worker.fetch(request, env, createMockCtx());

    expect(response.headers.get('X-Request-ID')).toBe(validId);
  });
});

// CF-001 + REQ-OPS-008 AC6: STRESS_TEST_MODE must never be active alongside
// SAAS_MODE. Global middleware blocks the misconfiguration with a 503 before
// any route runs, so a downstream rate-limit bypass can't accidentally serve
// real users when both env vars are flipped on.
describe('REQ-OPS-008 AC6 (SAAS_MODE + STRESS_TEST_MODE conflict guard)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSetupCacheShared();
    vi.mocked(validateWebSocketRoute).mockReturnValue({ isWebSocketRoute: false });
  });

  it('returns 503 with misconfiguration message when both SAAS_MODE and STRESS_TEST_MODE are active', async () => {
    const { env } = createMockEnv();
    env.SAAS_MODE = 'active';
    env.STRESS_TEST_MODE = 'active';

    const request = new Request('https://example.com/api/health');
    const response = await worker.fetch(request, env, createMockCtx());

    expect(response.status).toBe(503);
    const body = await response.json() as { error: string };
    expect(body.error).toMatch(/stress test mode/i);
    expect(body.error).toMatch(/SaaS production|saas production|cannot be active/i);
  });

  it.each(['ACTIVE', ' active ', '\tAcTiVe\n'])('REQ-SETUP-003: canonical SaaS variant %s cannot expose stress mode', async value => {
    const { env } = createMockEnv();
    env.SAAS_MODE = value;
    env.STRESS_TEST_MODE = 'active';
    const response = await worker.fetch(new Request('https://example.com/api/health'), env, createMockCtx());
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/stress test mode/i) });
  });

  it('allows the request through when SAAS_MODE is active but STRESS_TEST_MODE is unset (only SaaS)', async () => {
    const { env, mockKV } = createMockEnv();
    env.SAAS_MODE = 'active';
    // STRESS_TEST_MODE intentionally omitted
    mockKV.get.mockResolvedValue('done');

    const request = new Request('https://example.com/api/health');
    const response = await worker.fetch(request, env, createMockCtx());

    expect(response.status).not.toBe(503);
  });

  it('allows the request through when STRESS_TEST_MODE is active but SAAS_MODE is unset (only stress)', async () => {
    const { env, mockKV } = createMockEnv();
    env.STRESS_TEST_MODE = 'active';
    // SAAS_MODE intentionally omitted
    mockKV.get.mockResolvedValue('done');

    const request = new Request('https://example.com/api/health');
    const response = await worker.fetch(request, env, createMockCtx());

    expect(response.status).not.toBe(503);
  });

  it('does NOT block when both env vars are present but neither equals literal "active" (string comparison only)', async () => {
    const { env, mockKV } = createMockEnv();
    env.SAAS_MODE = 'true';
    env.STRESS_TEST_MODE = 'true';
    mockKV.get.mockResolvedValue('done');

    const request = new Request('https://example.com/api/health');
    const response = await worker.fetch(request, env, createMockCtx());

    expect(response.status).not.toBe(503);
  });
});

describe('REQ-SEC-019 / REQ-OPS-164 AC3: shared Worker mixed-mode ingress refusal', () => {
  const paths = [
    { surface: 'ordinary API', path: '/api/health', upgrade: false },
    { surface: 'static asset', path: '/assets/index-DEADBEEF.css', upgrade: false },
    { surface: 'WebSocket upgrade', path: '/api/terminal/abc123-1/ws', upgrade: true },
  ];
  const saasModes = [
    { mode: 'literal active', value: 'active' },
    { mode: 'uppercase active', value: 'ACTIVE' },
    { mode: 'space-padded active', value: ' active ' },
    { mode: 'mixed-case whitespace-padded active', value: '\tAcTiVe\n' },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    resetSetupCacheShared();
    vi.mocked(validateWebSocketRoute).mockReturnValue({ isWebSocketRoute: false });
    vi.mocked(handleWebSocketUpgrade).mockReset();
  });

  afterEach(() => {
    resetSetupCacheShared();
    vi.mocked(validateWebSocketRoute).mockReturnValue({ isWebSocketRoute: false });
    vi.mocked(handleWebSocketUpgrade).mockReset();
  });

  function createIngressRequest(path: string, upgrade: boolean): Request {
    if (upgrade) {
      vi.mocked(validateWebSocketRoute).mockReturnValue({
        isWebSocketRoute: true,
        fullSessionId: 'abc123-1',
        baseSessionId: 'abc123',
        terminalId: '1',
      });
      // Keep this an entry-dispatch test, not a live socket/container workload.
      // The existing route fixture supplies an ordinary response as in the
      // setup-redirect suite; a mixed-mode refusal must supersede that response.
      vi.mocked(handleWebSocketUpgrade).mockResolvedValue(new Response('terminal route response', {
        status: 200,
        headers: { 'Content-Type': 'text/plain', 'X-Powered-By': 'terminal-upstream' },
      }));
    }
    return new Request(`https://example.com${path}`, upgrade ? { headers: { Upgrade: 'websocket' } } : undefined);
  }

  it.each(paths.flatMap(route => saasModes.map(saas => ({ ...route, ...saas }))))(
    'REQ-SEC-019 / REQ-OPS-164 AC3: returns secured 503 for $surface with $mode SaaS and active stress',
    async ({ path, upgrade, value }) => {
      const { env, mockKV, mockAssets } = createMockEnv();
      env.SAAS_MODE = value;
      env.STRESS_TEST_MODE = 'active';
      mockKV._store.set('setup:complete', 'true');
      mockAssets.fetch.mockResolvedValue(new Response('body{color:teal}', {
        status: 200, headers: { 'Content-Type': 'text/css' },
      }));

      const response = await worker.fetch(createIngressRequest(path, upgrade), env, createMockCtx());

      // Existing public refusal contract, identical for all ingress surfaces.
      expect(response.status).toBe(503);
      expect(response.headers.get('Content-Type')).toContain('application/json');
      expect(await response.json()).toEqual({
        error: 'Misconfiguration: stress test mode cannot be active in SaaS production',
      });
      expect(response.headers.get('Strict-Transport-Security')).toBe('max-age=63072000; includeSubDomains; preload');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(response.headers.get('X-Frame-Options')).toBe('DENY');
      expect(response.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
      expect(response.headers.get('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=()');
      expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'");
      expect(response.headers.get('X-Powered-By')).toBeNull();
    },
  );

  it.each(paths.flatMap(route => [
    { ...route, mode: 'stress-only', saas: undefined, stress: 'active' },
    { ...route, mode: 'SaaS-only', saas: 'active', stress: undefined },
  ]))(
    'REQ-SEC-019 / REQ-OPS-164 AC3: preserves $mode $surface dispatch without a mixed-mode refusal',
    async ({ path, upgrade, saas, stress }) => {
      const { env, mockKV, mockAssets } = createMockEnv();
      if (saas !== undefined) env.SAAS_MODE = saas;
      if (stress !== undefined) env.STRESS_TEST_MODE = stress;
      mockKV._store.set('setup:complete', 'true');
      mockAssets.fetch.mockResolvedValue(new Response('body{color:teal}', {
        status: 200, headers: { 'Content-Type': 'text/css', 'X-Powered-By': 'asset-upstream' },
      }));

      const response = await worker.fetch(createIngressRequest(path, upgrade), env, createMockCtx());

      expect(response.status).toBe(200);
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(response.headers.get('X-Powered-By')).toBeNull();
      if (upgrade) {
        expect(response.headers.get('Content-Type')).toContain('text/plain');
        expect(await response.text()).toBe('terminal route response');
      } else if (path.startsWith('/api/')) {
        expect(response.headers.get('Content-Type')).toContain('application/json');
        expect(await response.json()).toMatchObject({ status: 'ok' });
      } else {
        expect(response.headers.get('Content-Type')).toBe('text/css');
        expect(response.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
        expect(await response.text()).toBe('body{color:teal}');
      }
    },
  );
});

// ============================================================================
// REQ-LANDING-004: immutable caching for content-hashed build assets
// ============================================================================
describe('REQ-LANDING-004: immutable /_astro/ asset caching', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSetupCacheShared();
    vi.mocked(validateWebSocketRoute).mockReturnValue({ isWebSocketRoute: false });
  });

  it('serves content-hashed /_astro/ assets with a long immutable Cache-Control', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    // Setup complete so the request reaches the asset layer instead of redirecting.
    mockKV.get.mockResolvedValue('true');
    // A real hashed asset resolves to its own content type (here CSS), not the SPA shell.
    mockAssets.fetch.mockResolvedValueOnce(
      new Response('body{}', { status: 200, headers: { 'Content-Type': 'text/css' } }),
    );

    const response = await worker.fetch(
      new Request('https://example.com/landing/_astro/index.DEADBEEF.css'),
      env,
      createMockCtx(),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
  });

  it('REQ-AUTH-022 AC7: serves fingerprinted Vite app assets with immutable caching', async () => {
    const { env, mockKV, mockAssets } = createMockEnv();
    mockKV.get.mockResolvedValue('true');
    mockAssets.fetch.mockResolvedValueOnce(
      new Response('body{}', { status: 200, headers: { 'Content-Type': 'text/css' } }),
    );

    const response = await worker.fetch(
      new Request('https://example.com/assets/index-DEADBEEF.css'),
      env,
      createMockCtx(),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=31536000, immutable');
  });

  it.each([
    '/landing/_astro/missing.OLDHASH.js',
    '/assets/missing.OLDHASH.js',
  ])('does NOT immutable-cache the SPA fallback HTML served for %s', async (assetPath) => {
    const { env, mockKV, mockAssets } = createMockEnv();
    mockKV.get.mockResolvedValue('true');
    // not_found_handling = "single-page-application": a missing hashed asset resolves
    // to index.html (text/html, 200) — it must NOT be cached forever-immutable.
    mockAssets.fetch.mockResolvedValueOnce(
      new Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    );

    const response = await worker.fetch(
      new Request(`https://example.com${assetPath}`),
      env,
      createMockCtx(),
    );

    expect(response.headers.get('Cache-Control')).not.toBe('public, max-age=31536000, immutable');
  });

  it('rejects an invalid encryption key before an early discoverability route', async () => {
    const { env, mockAssets } = createMockEnv();
    env.ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64').replace(/=$/, '');

    await expect(worker.fetch(
      new Request('https://example.com/robots.txt'), env, createMockCtx(),
    )).rejects.toThrow('canonical base64');
    expect(mockAssets.fetch).not.toHaveBeenCalled();
  });

  it('does NOT mark a non-hashed asset immutable (HTML/other keep the revalidating default)', async () => {
    const { env, mockKV } = createMockEnv();
    mockKV.get.mockResolvedValue('true');

    const response = await worker.fetch(
      new Request('https://example.com/favicon.svg'),
      env,
      createMockCtx(),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).not.toBe('public, max-age=31536000, immutable');
  });
});
