import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleVaultRequest, validateVaultRoute, VAULT_NATIVE_SERVICE_WORKER_JS } from '../../routes/vault';
import { getVaultBucketToken } from '../../lib/vault-bucket-token';
import { getVaultEncryptionKey } from '../../routes/vault/crypto';
import type { Env, Session } from '../../types';
import { createMockKV } from '../helpers/mock-kv';
import { createMockSessionD1 } from '../helpers/mock-session-d1';

/**
 * Integration coverage for the vault auth chain (CF-002).
 *
 * handleVaultRequest threads requests through:
 *   authenticateRequest -> origin allowlist -> tier check -> session
 *   ownership -> container health -> rate limit -> container.fetch.
 *
 * The unit suite in vault.test.ts pins each pure helper; this suite
 * drives the full chain so a regression in the ORDER or the branch
 * outcomes of those guards (especially the session-ownership KV-miss
 * branch) cannot ship green. The session-ownership test is the binding
 * anchor: a KV miss under the authenticated bucket MUST return 404, and
 * an inactive tier MUST return 403 BEFORE the session is even looked up.
 *
 * Mock strategy mirrors terminal-ws.test.ts: stub the I/O boundaries
 * (authenticateRequest, isAllowedOrigin, getContainer, container health)
 * but run the real guard ordering inside handleVaultRequest.
 */

vi.mock('../../lib/logger', () => ({
  createLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn().mockReturnThis(),
  })),
}));

const mockAuthResult = vi.hoisted(() => ({
  result: null as { user: Record<string, unknown>; bucketName: string } | null,
  error: null as Error | null,
}));

vi.mock('../../lib/access', () => ({
  authenticateRequest: vi.fn(async () => {
    if (mockAuthResult.error) throw mockAuthResult.error;
    return mockAuthResult.result ?? {
      user: { email: 'test@example.com', authenticated: true },
      bucketName: 'test-bucket',
    };
  }),
  resetAuthConfigCache: vi.fn(),
}));

vi.mock('../../lib/cors-cache', () => ({
  isAllowedOrigin: vi.fn().mockResolvedValue(true),
  resetCorsOriginsCache: vi.fn(),
}));

const mockEnsureVaultKey = vi.fn().mockResolvedValue('AAAA-base64-key-AAAA');
const mockContainerFetch = vi.fn().mockResolvedValue(
  new Response('proxied', { status: 200, headers: { 'content-type': 'text/markdown' } }),
);
const mockAutoStartingFetch = vi.fn(async () => { throw new Error('SDK fetch may start a replacement'); });

vi.mock('@cloudflare/containers', () => ({
  getContainer: vi.fn(() => ({
    fetch: mockAutoStartingFetch,
    forwardExisting: mockContainerFetch,
    ensureVaultKey: mockEnsureVaultKey,
  })),
}));

// safeCheckContainerHealth gates the proxy on a "running + reachable"
// container. Default it to healthy so the auth-chain branches under test
// are reached; individual tests flip it for the container-not-ready case.
const mockHealth = vi.hoisted(() => ({ healthy: true }));
vi.mock('../../lib/container-helpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/container-helpers')>();
  return {
    ...actual,
    safeCheckContainerHealth: vi.fn(async () => mockHealth),
  };
});

describe('handleVaultRequest auth chain (CF-002)', () => {
  let mockKV: ReturnType<typeof createMockKV>;
  let mockEnv: Env;
  let mockCtx: ExecutionContext;
  // REQ-VAULT-021: the bucket-stable URL token for 'test-bucket', computed from the
  // real helper so the token-path requests below route through the serving branch.
  let TOKEN: string;

  const SID = 'abcdef1234567890';
  const SESSION_KEY = `session:test-bucket:${SID}`;

  beforeEach(async () => {
    TOKEN = await getVaultBucketToken('test-bucket');
    vi.clearAllMocks();
    mockKV = createMockKV();
    mockAuthResult.result = {
      user: { email: 'test@example.com', authenticated: true },
      bucketName: 'test-bucket',
    };
    mockAuthResult.error = null;
    mockHealth.healthy = true;
    mockEnsureVaultKey.mockResolvedValue('AAAA-base64-key-AAAA');
    mockContainerFetch.mockResolvedValue(
      new Response('proxied', { status: 200, headers: { 'content-type': 'text/markdown' } }),
    );

    mockEnv = {
      KV: mockKV as unknown as KVNamespace,
      USAGE_DB: createMockSessionD1(mockKV),
      CONTAINER: {} as DurableObjectNamespace,
      ENCRYPTION_KEY: 'test-encryption-key-master',
    } as unknown as Env;

    mockCtx = {
      waitUntil: vi.fn(),
      passThroughOnException: vi.fn(),
    } as unknown as ExecutionContext;

    const session: Session = {
      id: SID,
      name: 'Test Session',
      userId: 'test-bucket',
      status: 'running',
      createdAt: '2026-01-01T00:00:00.000Z',
      lastAccessedAt: '2026-01-01T00:00:00.000Z',
    };
    mockKV._set(SESSION_KEY, session);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function vaultRequest(path = `/api/vault/${SID}/notes/foo.md`, headers: Record<string, string> = {}): Request {
    return new Request(`https://codeflare.ch${path}`, {
      headers: new Headers({ Origin: 'https://codeflare.ch', ...headers }),
    });
  }

  // REQ-VAULT-021: a request on the bucket-stable SERVING path, carrying the
  // cf_vault_sid routing cookie so handleVaultRequest resolves the container. The
  // session-keyed `vaultRequest` path is now the entry that 302s here.
  function tokenRequest(suffix = '/notes/foo.md', headers: Record<string, string> = {}): Request {
    const extraCookie = headers.Cookie ? `${headers.Cookie}; ` : '';
    return new Request(`https://codeflare.ch/api/vault/${TOKEN}${suffix}`, {
      headers: new Headers({
        Origin: 'https://codeflare.ch',
        ...headers,
        Cookie: `${extraCookie}cf_vault_sid=${SID}`,
      }),
    });
  }

  function route(request: Request) {
    return validateVaultRoute(request);
  }

  it('REQ-SESSION-012 AC4: a surviving vault session remains accessible without SDK auto-start', async () => {
    const request = tokenRequest();
    const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('proxied');
  });

  it('REQ-VAULT-009: forwards a no-Origin upload with intact bytes and synthesized CSRF headers', async () => {
    const payload = '# Note\n\né and binary-safe body bytes';
    const request = new Request(tokenRequest('/Notes/upload.md').url, {
      method: 'PUT', headers: { Cookie: `cf_vault_sid=${SID}; codeflare_vault_csrf=upload-token`, 'content-type': 'text/markdown' },
      body: payload,
    });
    let arrived: { body: string; csrf: string | null; requestedWith: string | null } | undefined;
    mockContainerFetch.mockImplementationOnce(async (forwarded: Request) => {
      arrived = { body: await forwarded.text(), csrf: forwarded.headers.get('X-Vault-Csrf'),
        requestedWith: forwarded.headers.get('X-Requested-With') };
      return new Response('saved', { status: 201 });
    });
    const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
    expect(response.status).toBe(201);
    expect(await response.text()).toBe('saved');
    expect(arrived).toEqual({ body: payload, csrf: 'upload-token', requestedWith: 'XMLHttpRequest' });
    expect(mockAutoStartingFetch).not.toHaveBeenCalled();
  });

  it.each(['application/javascript', 'application/manifest+json', 'application/octet-stream'])(
    'REQ-VAULT-013: dispatch preserves %s response bytes and upstream headers', async contentType => {
      const bytes = new Uint8Array([0, 255, 60, 98, 97, 115, 101, 62, 195, 169]);
      mockContainerFetch.mockResolvedValueOnce(new Response(bytes, { status: 206,
        headers: { 'content-type': contentType, etag: '"asset-version"', 'x-upstream': 'retained' } }));
      const request = tokenRequest('/.client/asset');
      const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
      expect(response.status).toBe(206);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
      expect(response.headers.get('content-type')).toBe(contentType);
      expect(response.headers.get('etag')).toBe('"asset-version"');
      expect(response.headers.get('x-upstream')).toBe('retained');
    },
  );

  it('REQ-VAULT-015: rejects hidden mutations before upstream access but permits an adjacent human note', async () => {
    for (const suffix of ['/Raw/Sessions/capture.md', '/graphify-out/graph.json']) {
      const request = new Request(tokenRequest(suffix).url, { method: 'DELETE' });
      const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: 'FILTERED_PATH' });
    }
    expect(mockContainerFetch).not.toHaveBeenCalled();
    expect(mockAutoStartingFetch).not.toHaveBeenCalled();
    const note = new Request(tokenRequest('/Notes/human.md').url, {
      method: 'PUT', headers: { Cookie: `cf_vault_sid=${SID}` }, body: '# Human note',
    });
    const response = await handleVaultRequest(note, mockEnv, mockCtx, route(note));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('proxied');
  });

  it('REQ-VAULT-015: stale browser file requests cannot read or change private agent memory', async () => {
    for (const suffix of [
      '/.fs/Memory/Sessions/fixture/Projects/workspace/MEMORY.md',
      '/.fs/Memory/Sessions/fixture/global/sessions.db-shm',
      '/.fs/%4demory%2fSessions/fixture/global/sessions.db-wal',
      '/.fs/notes%2F..%2FMemory/MEMORY.md',
      '/Memory/Projects/workspace/MEMORY.md',
    ]) {
      for (const method of ['GET', 'HEAD', 'PUT', 'DELETE']) {
        const req = new Request(tokenRequest(suffix), { method });
        const response = await handleVaultRequest(req, mockEnv, mockCtx, route(req));
        expect(response.status, `${method} ${suffix}`).toBe(404);
        expect(response.headers.get('Cache-Control')).toBe('no-store');
        if (method === 'HEAD') expect(await response.text()).toBe('');
        else expect(await response.json()).toMatchObject({ code: 'FILTERED_PATH' });
      }
    }
    expect(mockContainerFetch).not.toHaveBeenCalled();
    expect(mockAutoStartingFetch).not.toHaveBeenCalled();
    const note = tokenRequest('/.fs/Notes/Memory/MEMORY.md');
    const response = await handleVaultRequest(note, mockEnv, mockCtx, route(note));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('proxied');
  });

  it('forwards to the container on the bucket-stable path when the full auth chain passes', async () => {
    const request = tokenRequest();
    const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
    expect(response.status).toBe(200);
    expect(mockContainerFetch).toHaveBeenCalledTimes(1);
    expect(mockCtx.waitUntil).toHaveBeenCalledTimes(1);
  });

  it('does not schedule same-key session writes for the complete SilverBullet precache shape', async () => {
    const requests = [
      tokenRequest('/?v=cache-1785242408248', { 'Sec-Fetch-Mode': 'no-cors' }),
      ...Array.from({ length: 51 }, (_, index) =>
        tokenRequest(`/.client/asset-${index}.js?v=cache-1785242408248`, {
          'Sec-Fetch-Mode': 'no-cors',
        })),
    ];

    const responses = await Promise.all(
      requests.map((request) => handleVaultRequest(request, mockEnv, mockCtx, route(request))),
    );

    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(mockContainerFetch).toHaveBeenCalledTimes(52);
    expect(mockCtx.waitUntil).not.toHaveBeenCalled();
  });

  it('persists unrelated activity while the parallel precache consumes no same-key write budget', async () => {
    const originalPut = mockKV.put.getMockImplementation()!;
    let sessionWrites = 0;
    mockKV.put.mockImplementation(async (...args) => {
      if (args[0] === SESSION_KEY) {
        sessionWrites += 1;
        if (sessionWrites > 1) throw new Error('KV PUT failed: 429 Too Many Requests');
      }
      await originalPut(...args);
    });
    const deferred: Promise<unknown>[] = [];
    vi.mocked(mockCtx.waitUntil).mockImplementation((promise) => {
      deferred.push(Promise.resolve(promise));
    });
    const precache = [
      tokenRequest('/?v=cache-1785242408248', { 'Sec-Fetch-Mode': 'no-cors' }),
      ...Array.from({ length: 51 }, (_, index) =>
        tokenRequest(`/.client/asset-${index}.js?v=cache-1785242408248`, {
          'Sec-Fetch-Mode': 'no-cors',
        })),
    ];
    const unrelated = tokenRequest('/notes/current.md?v=cache-1785242408248', {
      'Sec-Fetch-Mode': 'no-cors',
    });

    const responses = await Promise.all(
      [...precache, unrelated].map((request) => handleVaultRequest(request, mockEnv, mockCtx, route(request))),
    );
    await Promise.all(deferred);
    const persisted = await mockKV.get(SESSION_KEY, 'json') as Session;

    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(sessionWrites).toBe(1);
    expect(persisted.lastAccessedAt).not.toBe('2026-01-01T00:00:00.000Z');
  });

  it('still records activity for unrelated or navigation GETs with a cache-version query', async () => {
    const requests = [
      tokenRequest('/notes/foo.md?v=cache-1785242408248', { 'Sec-Fetch-Mode': 'no-cors' }),
      tokenRequest('/.client/client.js?v=cache-1785242408248', { 'Sec-Fetch-Mode': 'navigate' }),
      tokenRequest('/.client/client.js?v=cache-1785242408248'),
    ];

    const responses = await Promise.all(
      requests.map((request) => handleVaultRequest(request, mockEnv, mockCtx, route(request))),
    );

    expect(responses.every((response) => response.status === 200)).toBe(true);
    expect(mockCtx.waitUntil).toHaveBeenCalledTimes(3);
  });

  // REQ-VAULT-021: the session-keyed path is the entry — it sets the cf_vault_sid
  // routing cookie and 302s to the bucket-stable URL (no session id in the URL, so
  // SilverBullet's IndexedDB names stay stable across sessions). It must NOT proxy.
  it('the session-keyed entry path sets cf_vault_sid and 302s to the bucket-stable URL', async () => {
    const request = vaultRequest(`/api/vault/${SID}/notes/foo.md`);
    const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(`/api/vault/${TOKEN}/notes/foo.md`);
    const setCookie = response.headers.get('Set-Cookie') ?? '';
    expect(setCookie).toContain(`cf_vault_sid=${SID}`);
    expect(setCookie).toContain(`Path=/api/vault/${TOKEN}/`);
    expect(mockContainerFetch).not.toHaveBeenCalled();
  });

  it('rejects a bucket-stable request whose token is not the authed bucket (403)', async () => {
    const wrongToken = 'f'.repeat(32);
    const request = new Request(`https://codeflare.ch/api/vault/${wrongToken}/notes/foo.md`, {
      headers: new Headers({ Origin: 'https://codeflare.ch', Cookie: `cf_vault_sid=${SID}` }),
    });
    const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
    expect(response.status).toBe(403);
    expect((await response.json() as { code: string }).code).toBe('VAULT_BUCKET_MISMATCH');
    expect(mockContainerFetch).not.toHaveBeenCalled();
  });

  it('rejects a bucket-stable request with no cf_vault_sid routing cookie (409)', async () => {
    const request = new Request(`https://codeflare.ch/api/vault/${TOKEN}/notes/foo.md`, {
      headers: new Headers({ Origin: 'https://codeflare.ch' }),
    });
    const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
    expect(response.status).toBe(409);
    expect((await response.json() as { code: string }).code).toBe('VAULT_NO_SESSION');
    expect(mockContainerFetch).not.toHaveBeenCalled();
  });

  it.each([['GET', '/notes/foo.md'], ['GET', '/.fs/Memory/Sessions/fixture/notes.md'], ['PUT', '/Memory/MEMORY.md']])(
    'returns 401 when authenticateRequest rejects %s %s', async (method, suffix) => {
    const { AuthError } = await import('../../lib/error-types');
      mockAuthResult.error = new AuthError('Unauthorized');

      const request = new Request(tokenRequest(suffix), { method });
      const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
      expect(response.status).toBe(401);
      const body = await response.json() as { code: string };
      expect(body.code).toBe('AUTH_FAILED');
      expect(mockContainerFetch).not.toHaveBeenCalled();
    },
  );

  it('returns 403 when authenticateRequest throws ForbiddenError', async () => {
    const { ForbiddenError } = await import('../../lib/error-types');
    mockAuthResult.error = new ForbiddenError('Forbidden');

    const request = vaultRequest();
    const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
    expect(response.status).toBe(403);
    const body = await response.json() as { code: string };
    expect(body.code).toBe('FORBIDDEN');
  });

  it('returns 403 ORIGIN_NOT_ALLOWED when the origin allowlist rejects', async () => {
    const { isAllowedOrigin } = await import('../../lib/cors-cache');
    vi.mocked(isAllowedOrigin).mockResolvedValueOnce(false);

    const request = vaultRequest(`/api/vault/${SID}/notes/foo.md`, { Origin: 'https://evil.example.com' });
    const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
    expect(response.status).toBe(403);
    const body = await response.json() as { code: string };
    expect(body.code).toBe('ORIGIN_NOT_ALLOWED');
    // Origin rejection short-circuits before authentication.
    const { authenticateRequest } = await import('../../lib/access');
    expect(authenticateRequest).not.toHaveBeenCalled();
  });

  describe('SaaS tier gating (runs BEFORE session ownership)', () => {
    it('returns 403 PENDING when SAAS_MODE=active and tier is pending', async () => {
      (mockEnv as unknown as { SAAS_MODE: string }).SAAS_MODE = 'active';
      mockAuthResult.result = {
        user: { email: 'test@example.com', authenticated: true, accessTier: 'pending', subscriptionTier: 'pending' },
        bucketName: 'test-bucket',
      };

      const request = vaultRequest();
      const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
      expect(response.status).toBe(403);
      const body = await response.json() as { code: string };
      expect(body.code).toBe('PENDING');
      // Tier rejection must precede the session-ownership KV read.
      expect(mockKV.get).not.toHaveBeenCalledWith(SESSION_KEY, 'json');
    });

    it('returns 403 BLOCKED when SAAS_MODE=active and tier is blocked', async () => {
      (mockEnv as unknown as { SAAS_MODE: string }).SAAS_MODE = 'active';
      mockAuthResult.result = {
        user: { email: 'test@example.com', authenticated: true, accessTier: 'blocked', subscriptionTier: 'blocked' },
        bucketName: 'test-bucket',
      };

      const request = vaultRequest();
      const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
      expect(response.status).toBe(403);
      const body = await response.json() as { code: string };
      expect(body.code).toBe('BLOCKED');
    });

    it('proceeds when SAAS_MODE=active and tier is active', async () => {
      (mockEnv as unknown as { SAAS_MODE: string }).SAAS_MODE = 'active';
      mockAuthResult.result = {
        user: { email: 'test@example.com', authenticated: true, accessTier: 'standard', subscriptionTier: 'standard' },
        bucketName: 'test-bucket',
      };

      const request = tokenRequest();
      const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
      expect(response.status).toBe(200);
    });
  });

  describe('session ownership (binding anchor)', () => {
    it('returns 404 SESSION_NOT_FOUND when getSessionKey misses for the authenticated bucket', async () => {
      mockKV._clear();

      const request = tokenRequest();
      const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
      expect(response.status).toBe(404);
      const body = await response.json() as { code: string };
      expect(body.code).toBe('SESSION_NOT_FOUND');
      // Ownership failure short-circuits before any container fetch.
      expect(mockContainerFetch).not.toHaveBeenCalled();
    });

    it('returns 404 when the session exists only under a DIFFERENT bucket (cross-tenant isolation)', async () => {
      // Session is owned by another bucket; the authenticated user
      // (bucket test-bucket) must not reach it.
      mockKV._clear();
      mockKV._set(`session:other-bucket:${SID}`, {
        id: SID, name: 'Other', userId: 'other-bucket',
        createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-01T00:00:00.000Z',
      });

      const request = tokenRequest();
      const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
      expect(response.status).toBe(404);
      const body = await response.json() as { code: string };
      expect(body.code).toBe('SESSION_NOT_FOUND');
      expect(mockContainerFetch).not.toHaveBeenCalled();
    });

    it('returns 503 CONTAINER_STOPPED when the owned session is stopped', async () => {
      mockKV._set(SESSION_KEY, {
        id: SID, name: 'Test', userId: 'test-bucket',
        createdAt: '2026-01-01T00:00:00.000Z', lastAccessedAt: '2026-01-01T00:00:00.000Z',
        status: 'stopped',
      });

      const request = tokenRequest();
      const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
      expect(response.status).toBe(503);
      const body = await response.json() as { code: string };
      expect(body.code).toBe('CONTAINER_STOPPED');
      expect(mockContainerFetch).not.toHaveBeenCalled();
    });
  });

  it('returns 503 CONTAINER_NOT_READY when the health probe is unhealthy', async () => {
    mockHealth.healthy = false;

    const request = tokenRequest();
    const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
    expect(response.status).toBe(503);
    const body = await response.json() as { code: string };
    expect(body.code).toBe('CONTAINER_NOT_READY');
  });

  describe('native SW + shell-302 suppression (REQ-VAULT-017 AC1/AC6/AC7, AD69)', () => {
    it('T4: serves the native SW pre-auth for the registration fetch, container untouched', async () => {
      // service_worker.js + `service-worker: script` short-circuits BEFORE the
      // auth chain (the browser strips cookies on SW registration fetches), so
      // it must never reach the container - and the body is the native worker.
      const request = vaultRequest(`/api/vault/${SID}/service_worker.js`, { 'service-worker': 'script' });
      const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toBe(VAULT_NATIVE_SERVICE_WORKER_JS);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)));
      expect(response.headers.get('X-Codeflare-Vault-Worker')).toBe(Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join(''));
      expect(mockContainerFetch).not.toHaveBeenCalled();
    });

    it('T5: shell `/` navigation redirects to the hop, but the SW precache fetch passes through', async () => {
      // A top-level navigation with no bootstrap cookie must 302 to the hop so
      // the encryption key is wired before SB boots; the container is untouched.
      const nav = tokenRequest('/', { 'Sec-Fetch-Mode': 'navigate' });
      const navRes = await handleVaultRequest(nav, mockEnv, mockCtx, route(nav));
      expect(navRes.status).toBe(302);
      expect(navRes.headers.get('Location')).toBe(`/api/vault/${TOKEN}/.codeflare-bootstrap`);
      expect(mockContainerFetch).not.toHaveBeenCalled();

      // The native SW's cache.addAll precache of `/` is SW-context
      // (Sec-Fetch-Mode != navigate). It must NOT 302 - otherwise the SW
      // install rejects atomically and hangs - so it reaches the container.
      const precache = tokenRequest('/', { 'Sec-Fetch-Mode': 'no-cors' });
      const preRes = await handleVaultRequest(precache, mockEnv, mockCtx, route(precache));
      expect(preRes.status).toBe(200);
      expect(mockContainerFetch).toHaveBeenCalledTimes(1);

      // No Sec-Fetch-Mode at all => fail-safe back to the 302 (a navigation we
      // cannot positively identify must still get the hop, never the raw shell).
      const headerless = tokenRequest('/');
      const hlRes = await handleVaultRequest(headerless, mockEnv, mockCtx, route(headerless));
      expect(hlRes.status).toBe(302);
    });

    it('REQ-VAULT-024 AC3: shell navigation with the completion cookie bypasses the bootstrap hop', async () => {
      const request = tokenRequest('/', { Cookie: 'codeflare_vault_bootstrap=1', 'Sec-Fetch-Mode': 'navigate' });
      const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
      expect(response.status).toBe(200);
      expect(response.headers.get('Location')).toBeNull();
      expect(mockContainerFetch).toHaveBeenCalledOnce();
    });

    it('T8: /.config injection still wires client encryption (regression)', async () => {
      // Swapping the served worker must not disturb the BootConfig key
      // injection - SB reads vaultEncryptionKey + enableClientEncryption from
      // here to wrap the IDB. The hop cookie lets the request reach the proxy.
      mockContainerFetch.mockResolvedValueOnce(
        new Response('{"spaceFolderPath":"/"}', { status: 200, headers: { 'content-type': 'application/json' } }),
      );
      const request = tokenRequest('/.config', { Cookie: 'codeflare_vault_bootstrap=1' });
      const response = await handleVaultRequest(request, mockEnv, mockCtx, route(request));
      expect(response.status).toBe(200);
      const body = await response.json() as { vaultEncryptionKey?: string; enableClientEncryption?: boolean };
      expect(body.enableClientEncryption).toBe(true);
      // REQ-VAULT-021: the key is now bucket-derived (HKDF over ENCRYPTION_KEY + bucket),
      // not the old per-session DO key. It must match the deterministic derivation.
      expect(body.vaultEncryptionKey).toBe(await getVaultEncryptionKey(mockEnv, 'test-bucket'));
      expect(mockEnsureVaultKey).not.toHaveBeenCalled();
      expect(mockAutoStartingFetch).not.toHaveBeenCalled();
    });
  });
});
