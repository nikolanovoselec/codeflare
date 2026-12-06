/**
 * Security-gap tests for the module-level fetch boundary in src/index.ts.
 *
 * These cover the early returns that bypass Hono's post-handler middleware:
 *   CF-001 - vault/terminal early-return responses must carry SECURITY_HEADERS,
 *            and a 101 WebSocket upgrade must NOT (it cannot carry them).
 *   CF-003 - X-Vault-Csrf must be in the CORS Access-Control-Allow-Headers list.
 *   CF-004 - an over-cap body to /public/stripe/* must be rejected by bodyLimit.
 *
 * The vault and terminal route helpers are mocked so we can drive the exact
 * early-return path under test from index.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { renderVscodeStandaloneRecovery } from '../../lib/vscode-standalone-recovery';

// Controllable terminal route mock: tests flip these between cases.
const wsRouteState = vi.hoisted(() => ({
  validate: undefined as unknown,
  upgrade: undefined as unknown,
}));
const vaultRouteState = vi.hoisted(() => ({
  validate: undefined as unknown,
  request: undefined as unknown,
}));
const vscodeRouteState = vi.hoisted(() => ({
  validate: undefined as unknown,
  request: undefined as unknown,
}));
const piWebResponse = vi.hoisted(() => ({ respond: () => new Response('denied', { status: 403 }) }));
vi.mock('../../routes/pi-web', () => ({ handlePiWebRequest: () => piWebResponse.respond() }));

vi.mock('../../routes/terminal', () => ({
  default: new Hono(),
  validateWebSocketRoute: (req: Request) =>
    (wsRouteState.validate as (r: Request) => unknown)?.(req) ?? { isWebSocketRoute: false },
  handleWebSocketUpgrade: (...args: unknown[]) =>
    (wsRouteState.upgrade as (...a: unknown[]) => unknown)?.(...args),
}));
vi.mock('../../routes/vault', () => ({
  default: new Hono(),
  validateVaultRoute: (req: Request) =>
    (vaultRouteState.validate as (r: Request) => unknown)?.(req) ?? { isVaultRoute: false },
  handleVaultRequest: (...args: unknown[]) =>
    (vaultRouteState.request as (...a: unknown[]) => unknown)?.(...args),
}));
vi.mock('../../routes/vscode', () => ({
  VSCODE_STANDALONE_RECOVERY_PATH: '/_codeflare-standalone',
  validateVscodeRoute: (req: Request) =>
    (vscodeRouteState.validate as (r: Request) => unknown)?.(req) ?? { isVscodeRoute: false },
  handleVscodeRequest: (...args: unknown[]) =>
    (vscodeRouteState.request as (...a: unknown[]) => unknown)?.(...args),
}));
vi.mock('../../routes/user-profile', () => ({ default: new Hono() }));
vi.mock('../../routes/container/index', () => ({ default: new Hono() }));
vi.mock('../../routes/session/index', () => ({ default: new Hono() }));
vi.mock('../../routes/setup/index', () => ({ default: new Hono() }));
vi.mock('../../routes/users', () => ({ default: new Hono() }));
vi.mock('../../routes/storage', () => ({ default: new Hono() }));
vi.mock('../../routes/preferences', () => ({ default: new Hono() }));
vi.mock('../../routes/public/index', () => ({ default: new Hono() }));
// Stripe webhook route: a minimal handler so we can exercise the bodyLimit
// middleware mounted in front of it without invoking real signature logic.
vi.mock('../../routes/stripe-webhook', () => {
  const r = new Hono();
  r.post('/', (c) => c.json({ ok: true }));
  return { default: r };
});

import worker, { withSecurityHeaders } from '../../index';
vi.mock('../../lib/access', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/access')>();
  return {
    ...actual,
    resolveBucketName: vi.fn(async (_env: Env, email: string, workerName?: string) => actual.getBucketName(email, workerName)),
  };
});

function createMockCtx() {
  return { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;
}

function createBaseEnv() {
  const mockKV = {
    get: vi.fn().mockResolvedValue(null),
    put: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn(),
    list: vi.fn().mockResolvedValue({ keys: [], list_complete: true }),
    getWithMetadata: vi.fn().mockResolvedValue({ value: null, metadata: null }),
  };
  return {
    env: { KV: mockKV } as unknown as Parameters<typeof worker.fetch>[1],
    ctx: createMockCtx(),
  };
}

// REQ-SEC-008: Security headers on every response

describe('CF-001: security headers on pre-Hono early-return responses', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vscodeRouteState.validate = undefined;
    vscodeRouteState.request = undefined;
    wsRouteState.validate = undefined;
    wsRouteState.upgrade = undefined;
    vaultRouteState.validate = undefined;
    vaultRouteState.request = undefined;
    piWebResponse.respond = () => new Response('denied', { status: 403 });
  });

  it('REQ-SEC-008 AC7: strips upstream disclosure on proxy and asset responses without losing other headers', async () => {
    vaultRouteState.validate = () => ({ isVaultRoute: true, remainingPath: '/index' });
    vaultRouteState.request = () => new Response('vault', { headers: { 'X-Powered-By': 'private-server', 'ETag': '"keep"' } });
    const { env, ctx } = createBaseEnv();
    const proxy = await worker.fetch(new Request('https://example.com/api/vault/abcd1234/index'), env, ctx);
    expect(proxy.headers.get('X-Powered-By')).toBeNull(); expect(proxy.headers.get('ETag')).toBe('"keep"');
    vaultRouteState.validate = undefined;
    const assets = { ...env, ASSETS: { fetch: async () => new Response('asset', { headers: { 'X-Powered-By': 'private-server', 'ETag': '"keep"' } }) } };
    const asset = await worker.fetch(new Request('https://example.com/setup/example.js'), assets as any, ctx);
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe('asset');
    expect(asset.headers.get('X-Powered-By')).toBeNull(); expect(asset.headers.get('ETag')).toBe('"keep"');
    const api = withSecurityHeaders(new Response('api', { headers: { 'X-Powered-By': 'private-server', 'X-Other': 'keep' } }));
    expect(api.headers.get('X-Powered-By')).toBeNull(); expect(api.headers.get('X-Other')).toBe('keep');
  });

  // CF-001: vault early return carries the headers
  it('CF-001: a vault hand-built response carries SECURITY_HEADERS', async () => {
    vaultRouteState.validate = () => ({ isVaultRoute: true, remainingPath: '/index' });
    vaultRouteState.request = () =>
      new Response('hello', { status: 200, headers: { 'Content-Type': 'text/plain' } });

    const { env, ctx } = createBaseEnv();
    const res = await worker.fetch(new Request('https://example.com/api/vault/abcd1234/index'), env, ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('Strict-Transport-Security')).toContain('max-age=');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
    // Proxied vault content must NOT carry the `default-src 'none'` CSP: it
    // serves SilverBullet's inline scripts/styles/workers, which that policy
    // blocks. A narrow frame-ancestors policy still prevents cross-site framing
    // while allowing the dashboard's same-origin hidden prewarm iframe.
    expect(res.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'self'");
  });

  it.each([
    ['/index', 'text/html; charset=utf-8', 'document', true],
    ['/service_worker.js', 'text/javascript', 'serviceworker', false],
    ['/.fs/Library/plugin.js', 'text/javascript', 'worker', true],
    ['/.fs/Notes/note.md', 'text/markdown', 'empty', true],
  ] as const)('reports whether CSP report-only policy on %s reached the Worker boundary', async (path, type, dest, hasPolicy) => {
    const policy = "connect-src 'none'; report-uri https://reporter.example.test/private-marker";
    vaultRouteState.validate = () => ({ isVaultRoute: true, remainingPath: path });
    vaultRouteState.request = () => new Response('vault', { headers: {
      'Content-Type': type,
      'Server-Timing': 'existing;dur=2',
      ...(hasPolicy && { 'Content-Security-Policy-Report-Only': policy }),
    } });
    const { env, ctx } = createBaseEnv();
    const response = await worker.fetch(new Request(`https://example.com/api/vault/abcd1234${path}`, {
      headers: { 'Sec-Fetch-Dest': dest },
    }), env, ctx);
    expect(response.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'self'");
    expect(response.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
    expect(response.headers.get('Content-Security-Policy-Report-Only')).toBe(hasPolicy ? policy : null);
    expect(response.headers.get('Server-Timing')).toBe(dest === 'empty' ? 'existing;dur=2'
      : `existing;dur=2, vault-csp;desc="worker-exit-${hasPolicy ? 'report-only-present' : 'report-only-absent'}"`);
  });

  // REQ-IDE-001 AC4: the browser-IDE proxy response carries the same
  // embeddable-frame headers as the vault (SAMEORIGIN + frame-ancestors,
  // never default-src 'none') so OpenVSCode runs in the dashboard's
  // same-origin surface; the 101 upgrade no-op is covered by the shared
  // withSecurityHeaders test above.
  it('REQ-IDE-001 AC4: a vscode proxy response carries SAMEORIGIN + frame-ancestors CSP', async () => {
    vscodeRouteState.validate = () => ({ isVscodeRoute: true, sessionId: 'abcd1234', remainingPath: '/stable/out/main.js' });
    vscodeRouteState.request = () =>
      new Response('ide', { status: 200, headers: { 'Content-Type': 'text/javascript' } });

    const { env, ctx } = createBaseEnv();
    const res = await worker.fetch(new Request('https://example.com/api/vscode/abcd1234/stable/out/main.js'), env, ctx);

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
    expect(res.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'self'");
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('REQ-IDE-067: Worker recovery retains matching nonce CSP and denies framing', async () => {
    const sessionId = 'abcd1234';
    const remainingPath = '/_codeflare-standalone';
    const nonce = 'test-recovery-nonce';
    vscodeRouteState.validate = () => ({ isVscodeRoute: true, sessionId, remainingPath });
    vscodeRouteState.request = () => new Response(renderVscodeStandaloneRecovery(sessionId, nonce), {
      headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'` },
    });

    const { env, ctx } = createBaseEnv();
    const response = await worker.fetch(new Request(`https://example.com/api/vscode/${sessionId}${remainingPath}`), env, ctx);
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Frame-Options')).toBe('DENY');
    const csp = response.headers.get('Content-Security-Policy');
    const deliveredNonce = csp?.match(/default-src 'none'; script-src 'nonce-([a-z0-9-]+)'/)?.[1];
    expect(deliveredNonce).toBe(nonce);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(await response.text()).toContain(`<script nonce="${deliveredNonce}">`);
  });

  // CF-001: vault validation errorResponse carries the headers
  it('CF-001: a vault validation errorResponse carries SECURITY_HEADERS', async () => {
    vaultRouteState.validate = () => ({
      isVaultRoute: true,
      errorResponse: new Response(JSON.stringify({ error: 'bad' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }),
    });

    const { env, ctx } = createBaseEnv();
    const res = await worker.fetch(new Request('https://example.com/api/vault/abcd1234/x'), env, ctx);

    expect(res.status).toBe(400);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Content-Security-Policy')).not.toBeNull();
  });

  // CF-001: terminal non-101 error response carries the headers
  it('CF-001: a terminal JSON error response carries SECURITY_HEADERS', async () => {
    wsRouteState.validate = () => ({ isWebSocketRoute: true });
    wsRouteState.upgrade = () =>
      new Response(JSON.stringify({ error: 'denied', code: 'FORBIDDEN' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });

    const { env, ctx } = createBaseEnv();
    const res = await worker.fetch(
      new Request('https://example.com/api/terminal/abcd1234/ws', { headers: { Upgrade: 'websocket' } }),
      env,
      ctx,
    );

    expect(res.status).toBe(403);
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Strict-Transport-Security')).toContain('max-age=');
  });

  // CF-001: 101 WebSocket upgrade must NOT carry the headers (no-op path).
  // A real 101 Response cannot be built via the constructor in this runtime
  // (RangeError: status must be 200-599), so the 101 branch is verified by
  // calling the exported helper directly with a 101-shaped response.
  it('CF-001: withSecurityHeaders is a no-op for 101 WebSocket upgrade responses', () => {
    const upgrade = { status: 101, headers: new Headers() } as unknown as Response;
    const out = withSecurityHeaders(upgrade);

    expect(out).toBe(upgrade);
    expect(out.headers.get('X-Content-Type-Options')).toBeNull();
    expect(out.headers.get('Strict-Transport-Security')).toBeNull();
  });

  it.each([
    { status: 200, upstream: 'SAMEORIGIN', frame: 'SAMEORIGIN', ancestors: 'self' },
    { status: 200, upstream: 'DENY', frame: 'DENY', ancestors: 'none' },
    { status: 422, upstream: 'SAMEORIGIN', frame: 'DENY', ancestors: 'none' },
  ])('Pi Chat retains upstream policies and enforces $frame on HTTP $status after Host normalization', async (testCase) => {
    const { status, upstream, frame, ancestors } = testCase;
    piWebResponse.respond = () => new Response('preview', { status, headers: {
      'Content-Security-Policy': "default-src 'none'; sandbox, img-src 'self'",
      'X-Frame-Options': upstream,
    } });
    const { env, ctx } = createBaseEnv();
    const result = await worker.fetch(new Request('https://example.com/api/pi-web/abcdef0123456789/g/7/preview'), env, ctx);
    expect(result.status).toBe(status);
    expect(result.headers.get('Content-Security-Policy')?.split(',').map(value => value.trim()))
      .toEqual(["default-src 'none'; sandbox", "img-src 'self'", `frame-ancestors '${ancestors}'`]);
    expect(result.headers.get('X-Frame-Options')).toBe(frame);
  });

  it('Pi Chat Worker-generated errors retain the standard deny policy', async () => {
    const { env, ctx } = createBaseEnv();
    const result = await worker.fetch(new Request('https://example.com/api/pi-web/abcdef0123456789/g/7/'), env, ctx);
    expect(result.status).toBe(403);
    expect(result.headers.get('Strict-Transport-Security')).toBe('max-age=63072000; includeSubDomains; preload');
    expect(result.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(result.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(result.headers.get('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=()');
    expect(result.headers.get('Content-Security-Policy')).toBe("default-src 'none'");
    expect(result.headers.get('X-Frame-Options')).toBe('DENY');
  });

  it('CF-001: vault frame policy is applied even if upstream already set a security header', () => {
    const upstream = new Response('vault shell', {
      headers: { 'X-Content-Type-Options': 'nosniff' },
    });
    const res = withSecurityHeaders(upstream, { csp: false, frame: 'sameorigin' });

    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
    expect(res.headers.get('Content-Security-Policy')).toBe("frame-ancestors 'self'");
  });
});

describe('CF-003: CORS allow-headers include X-Vault-Csrf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vscodeRouteState.validate = undefined;
    vscodeRouteState.request = undefined;
    vaultRouteState.validate = undefined;
    vaultRouteState.request = undefined;
    wsRouteState.validate = undefined;
    wsRouteState.upgrade = undefined;
  });

  // CF-003: preflight from an allowed origin advertises X-Vault-Csrf.
  // Use a *.workers.dev origin so it matches DEFAULT_ALLOWED_ORIGINS without
  // any dependency on the in-memory CORS cache or KV state.
  it('CF-003: OPTIONS preflight advertises X-Vault-Csrf in Access-Control-Allow-Headers', async () => {
    const { env, ctx } = createBaseEnv();
    const res = await worker.fetch(
      new Request('https://example.com/api/health', {
        method: 'OPTIONS',
        headers: { Origin: 'https://codeflare.workers.dev' },
      }),
      env,
      ctx,
    );

    const allowHeaders = res.headers.get('Access-Control-Allow-Headers');
    expect(allowHeaders).not.toBeNull();
    expect(allowHeaders).toContain('X-Vault-Csrf');
  });
});

describe('CF-004: stripe webhook is body-limited', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vscodeRouteState.validate = undefined;
    vscodeRouteState.request = undefined;
    vaultRouteState.validate = undefined;
    vaultRouteState.request = undefined;
    wsRouteState.validate = undefined;
    wsRouteState.upgrade = undefined;
  });

  // CF-004: an over-cap (> 1 MiB) body to /public/stripe is rejected
  it('CF-004: an over-cap body to /public/stripe is rejected', async () => {
    const { env, ctx } = createBaseEnv();
    const oversized = 'x'.repeat(1024 * 1024 + 1);
    const res = await worker.fetch(
      new Request('https://example.com/public/stripe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: oversized,
      }),
      env,
      ctx,
    );

    expect(res.status).toBe(413);
  });

  // CF-004: an at-cap body is accepted (the limit is not over-tight)
  it('CF-004: a small stripe body passes the bodyLimit', async () => {
    const { env, ctx } = createBaseEnv();
    const res = await worker.fetch(
      new Request('https://example.com/public/stripe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ small: true }),
      }),
      env,
      ctx,
    );

    expect(res.status).toBe(200);
  });
});
