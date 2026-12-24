import { piClient, useMatchingClient } from '../../routes/pi-client';
import { env as nativeEnv, runInDurableObject } from 'cloudflare:test';
import type { DurableObject as NativeDurableObject } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME, WS_RATE_LIMIT_MAX_CONNECTIONS } from '../../lib/constants';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import { setLogLevel } from '../../lib/logger';
import { D1SessionRepository } from '../../lib/session-repository';
import { handlePiWebRequest } from '../../routes/pi-web';
import type { Env, PiSurface, Session } from '../../types';
import { createMockKV } from '../helpers/mock-kv';
import { createMockSessionD1 } from '../helpers/mock-session-d1';

vi.mock('@cloudflare/containers', async original => ({
  ...await original<typeof import('@cloudflare/containers')>(),
  getContainer: (namespace: DurableObjectNamespace, name: string) => namespace.getByName(name),
}));

const SID = 'abcdef1234567890';
const GENERATION = 7;
const ATTEMPT = 'd00c2f0c-c268-44ad-a23a-384e27941ad1';
const ORIGIN = 'https://codeflare.example:8443';
const PREFIX = `/api/pi-web/${SID}/`;
const APP = `${PREFIX}g/${GENERATION}/`;
const OWNER_EMAIL = 'owner@example.com';
const OWNER = 'codeflare-owner-example-com';
const OTHER_EMAIL = 'other@example.com';
const OTHER = 'codeflare-other-example-com';
const COOKIE_SIGNING_KEY = 'pi-web-route-fixture-signing-key';
const LAST_ACCESS = '2026-01-01T00:00:00.000Z';
const QUERY = '?v=a%2Fb&v=two+words&empty=&bare';

type StoredSession = Session & { lifecycleGeneration: number; terminationIntentId?: string; boundaryActivityId?: string;
  piSurface?: PiSurface; effectivePiSurface?: PiSurface; piSurfaceGeneration?: number; piSurfaceSequence?: number; };
type Ingress = { transport: 'http' | 'native' | 'wake'; container: string; request: Request };

async function loginCookie(email: string): Promise<string> {
  const token = await signSessionJWT({ email, sub: email, ghLogin: email.split('@')[0], aud: SESSION_JWT_AUD }, COOKIE_SIGNING_KEY, 3600);
  return `codeflare_session=${token}`;
}

describe('Pi web Worker proxy (REQ-AGENT-272 AC5)', () => {
  let kv: ReturnType<typeof createMockKV>;
  let env: Env;
  let cookie: string;
  let ingress: Ingress[];
  let liveNativeStub: DurableObjectStub | undefined;
  let ordinary: boolean;
  let authorityDelayMs: number;
  let upstreamStatus: number;
  let upstreamHeaders: HeadersInit;
  let upstreamFailure: Error | undefined;
  let switchStatus: { phase: string; surface: PiSurface } | undefined;
  let beforeSwitchStatus: (() => void) | undefined;

  function putSession(fields: Partial<StoredSession> = {}, owner = OWNER) {
    kv._set(`session:${owner}:${SID}`, {
      id: SID, userId: owner, name: 'Test Pi', status: 'running', lifecycleGeneration: GENERATION,
      agentType: 'pi', terminalMode: 'classic', workspace: 'terminal',
      createdAt: LAST_ACCESS, lastAccessedAt: LAST_ACCESS, ...fields,
    } satisfies StoredSession);
  }

  beforeEach(async () => {
    kv = createMockKV();
    cookie = await loginCookie(OWNER_EMAIL);
    ingress = [];
    liveNativeStub = undefined;
    ordinary = true;
    authorityDelayMs = 0;
    upstreamStatus = 200;
    upstreamHeaders = {};
    upstreamFailure = undefined;
    switchStatus = undefined;
    beforeSwitchStatus = undefined;
    for (const email of [OWNER_EMAIL, OTHER_EMAIL]) {
      kv._set(`user:${email}`, { addedBy: 'test', role: 'user', accessTier: 'standard', subscriptionTier: 'standard' });
    }
    putSession();

    // Signed browser cookie, real dispatcher guards, and D1-shaped storage.
    // Fake only the Cloudflare transport boundary; refused traffic must leave
    // no request at the private port and cannot launch any replacement.
    const push = (transport: Ingress['transport'], container: string, request: Request) => {
      ingress.push({ transport, container, request });
    };
    const namespace = {
      idFromName: (name: string) => name,
      get: (id: string) => ({ claimBucketOwner: async () => id.startsWith('bucket-owner:') ? 'owned' : 'conflict' }),
      getByName: (name: string) => ({
        getPersonalPiSession: async () => {
          if (!ordinary) throw new Error('Ordinary session authority unavailable');
          if (authorityDelayMs) await new Promise(resolve => setTimeout(resolve, authorityDelayMs));
          return { generation: GENERATION, groups: [] };
        },
        forwardPiWebRead: async (request: Request, owner: { bucket: string; sessionId: string; email: string; generation: number }) => {
          if (!ordinary || owner.bucket !== OWNER || owner.sessionId !== SID || owner.email !== OWNER_EMAIL || owner.generation !== GENERATION) {
            return Response.json({ error: 'Pi web session is not authorized' }, { status: 403 });
          }
          if (authorityDelayMs) await new Promise(resolve => setTimeout(resolve, authorityDelayMs));
          push('http', name, request);
          return new Response('pi-web private port', { status: upstreamStatus, headers: upstreamHeaders });
        },
        getState: async () => ({ status: 'running' }),
        startSession: async () => { throw new Error('Proxy must not start a container'); },
        forwardExisting: async (request: Request) => {
          if (new URL(request.url).pathname === '/health') return Response.json({ status: 'healthy', terminalServiceReady: true });
          push('http', name, request);
          if (upstreamFailure) throw upstreamFailure;
          if (switchStatus && request.method === 'GET' && new URL(request.url).pathname === `${PREFIX}_switch`) {
            beforeSwitchStatus?.();
            return Response.json(switchStatus, { status: upstreamStatus, headers: upstreamHeaders });
          }
          return new Response('pi-web private port', { status: upstreamStatus, headers: upstreamHeaders });
        },
        fetch: async (request: Request) => {
          push(request.headers.get('Upgrade')?.toLowerCase() === 'websocket' ? 'native' : 'wake', name, request);
          if (liveNativeStub && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
            return liveNativeStub.fetch(request);
          }
          return new Response('Unexpected native request', { status: 502 });
        },
      }),
    };
    env = {
      KV: kv,
      USAGE_DB: createMockSessionD1(kv),
      CONTAINER: namespace,
      ALLOWED_ORIGINS: 'codeflare.example',
      SAAS_MODE: 'active', OAUTH_CLIENT_ID: 'fixture-oauth-client', OAUTH_JWT_SECRET: COOKIE_SIGNING_KEY,
    } as unknown as Env;
  });

  function request(path: string, options: { upgrade?: boolean; body?: unknown; headers?: HeadersInit } = {}) {
    const headers = new Headers({ Origin: ORIGIN, Cookie: cookie });
    if (options.upgrade) {
      headers.set('Upgrade', 'websocket');
      headers.set('Connection', 'Upgrade');
      headers.set('Sec-WebSocket-Key', 'dGVzdC13ZWJzb2NrZXQta2V5');
      headers.set('Sec-WebSocket-Version', '13');
    }
    if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json');
      headers.set('X-Requested-With', 'XMLHttpRequest');
    }
    new Headers(options.headers).forEach((value, name) => headers.set(name, value));
    return new Request(`${ORIGIN}${path}`, {
      headers, method: options.body === undefined ? 'GET' : 'POST',
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
    });
  }

  it('forwards bounded attachment notification preferences only for the current switch read', async () => {
    const read = (path: string, prefer: string) => handlePiWebRequest(request(path, { headers: { Prefer: prefer } }), env);
    expect((await read(`${PREFIX}_switch?generation=7`, 'wait=2')).ok).toBe(true);
    expect(ingress.at(-1)?.request.headers.get('Prefer')).toBe('wait=2');
    await read(`${PREFIX}_switch?generation=7`, 'wait=90');
    expect(ingress.at(-1)?.request.headers.has('Prefer')).toBe(false);
    await read(`${APP}a/${ATTEMPT}/`, 'wait=2');
    expect(ingress.at(-1)?.request.headers.has('Prefer')).toBe(false);
  });

  it('delivers only signed-in build assets and leaves unmatched container documents scoped', async () => {
    const version = 'a'.repeat(64);
    const asset = `/api/pi-client/${version}/assets/main-abcdef.js`;
    const get = (path: string, signed = true) => piClient.fetch(new Request(ORIGIN + path,
      { headers: signed ? { Cookie: cookie } : {} }), env);
    const dependencies = ['icu/intl-messageformat.js', 'icu/@formatjs/icu-messageformat-parser.js',
      'icu/@formatjs/fast-memoize.js', 'icu/@formatjs/icu-skeleton-parser.js', 'marked.esm.js', 'csstree.esm.js']
      .map(name => `pi-web-dependencies/${name}`);
    const prefix = `/api/pi-client/${version}/`;
    const links = (base: string) => dependencies.map(path => `<${base}${path}>; rel=preload; as=script; crossorigin`).join(', ');
    const files = new Map([[asset, 'export default 1']]);
    env.ASSETS = { fetch: async (input: Request) => {
      const path = new URL(input.url).pathname;
      if (path === '/api/pi-client/manifest.json') return Response.json({ version, modules: [asset, ...dependencies.map(path => prefix + path)] });
      return files.has(path) ? new Response(files.get(path), { headers: { 'Content-Type': 'text/javascript' } })
        : new Response('<html>', { headers: { 'Content-Type': 'text/html' } });
    } } as unknown as Fetcher;
    expect((await get(asset, false)).ok).toBe(false);
    const script = await get(asset);
    expect(await script.text()).toBe('export default 1');
    expect(script.headers.get('Cache-Control')).toContain('private, max-age=31536000, immutable');
    expect((await get(asset + '?session=other')).ok).toBe(false);
    expect((await get(asset.replace('main-', 'styles-'))).ok).toBe(false);
    expect((await get('/api/pi-client/manifest.json')).headers.get('Cache-Control')).toBe('no-store');
    const html = (id: string) => `<html data-pi-build="${id}"><head><link rel="modulepreload" href="./assets/main-abcdef.js"><script type="module" src="./assets/main-abcdef.js"></script></head></html>`;
    const scoped = (id: string) => useMatchingClient(new Response(html(id), { headers: {
      'Content-Type': 'text/html', 'Cache-Control': 'no-store', Link: links('./') } }), new URL(ORIGIN), env);
    const matched = await scoped(version);
    expect(matched.headers.get('Link')).toBe(links(prefix));
    expect(matched.headers.get('Cache-Control')).toBe('no-store');
    expect(await matched.text()).toContain(`src="${asset}"`);
    const other = 'b'.repeat(64);
    const mismatch = await scoped(other);
    expect(mismatch.headers.get('Link')).toBe(links('./'));
    expect(await mismatch.text()).toBe(html(other));
    expect(ingress).toEqual([]);
  });

  it('REQ-AGENT-272/274: only a current owned attachment can submit a valid transcript intent', async () => {
    const scoped = `${APP}a/${ATTEMPT}/_intent`;
    const body = { generation: GENERATION, cwd: '/home/user/workspace', action: 'select', id: ATTEMPT };
    expect((await handlePiWebRequest(request(scoped, { body }), env)).status).toBe(200);
    expect(ingress).toHaveLength(1);
    expect(await ingress[0].request.json()).toEqual(body);
    expect((await handlePiWebRequest(request(scoped, { body: { ...body, generation: GENERATION - 1 } }), env)).status).toBe(409);
    expect((await handlePiWebRequest(request(scoped, { body: { ...body, id: '../escape' } }), env)).status).toBe(400);
    expect((await handlePiWebRequest(request(scoped), env)).status).toBe(405);
    expect((await handlePiWebRequest(request(scoped, { body, headers: { Origin: 'https://other.example' } }), env)).status).toBe(403);
    expect(ingress).toHaveLength(1);
  });

  it('REQ-AGENT-272 AC5: keeps an owned app fetch passive while preserving the exact scoped path, query, and canonical browser origin', async () => {
    const path = `${APP}assets/main.js${QUERY}`;
    const response = await handlePiWebRequest(request(path, {
      headers: {
        Authorization: 'Bearer browser-only', 'Cf-Access-Jwt-Assertion': 'browser-only',
        'X-Forwarded-Host': 'untrusted.example', 'X-Forwarded-Proto': 'http',
        Forwarded: 'host=untrusted.example;proto=http',
      },
    }), env);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('pi-web private port');
    // This observes the public-to-private transport contract, not calls to an internal helper.
    expect(ingress.map(({ transport, container }) => [transport, container])).toEqual([['http', `${OWNER}-${SID}`]]);
    const forwarded = ingress[0].request;
    const url = new URL(forwarded.url);
    expect(`${url.pathname}${url.search}`).toBe(path);
    expect(forwarded.headers.get('Origin')).toBe(ORIGIN);
    expect(forwarded.headers.get('Host') ?? url.host).toBe(new URL(ORIGIN).host);
    expect(forwarded.headers.get('Forwarded')).toBeNull();
    const forwardedHost = forwarded.headers.get('X-Forwarded-Host');
    if (forwardedHost !== null) expect(forwardedHost).toBe(new URL(ORIGIN).host);
    const forwardedProto = forwarded.headers.get('X-Forwarded-Proto');
    if (forwardedProto !== null) expect(forwardedProto).toBe('https');
    for (const header of ['Cookie', 'Authorization', 'Cf-Access-Jwt-Assertion']) {
      expect(forwarded.headers.get(header)).toBeNull();
    }
    expect(await kv.get(`session:${OWNER}:${SID}`, 'json')).toMatchObject({ lifecycleGeneration: GENERATION, lastAccessedAt: LAST_ACCESS });
  });

  it.each(['pi-web-plugins/codeflare-chrome/index.js', 'pi-web-plugins/manifest.json', 'api/theme-bootstrap',
    'api/sessions/fixture/snapshot'])('never caches scoped Chat startup responses across generations: %s', async path => {
    const url = `${APP}a/${ATTEMPT}/${path}`;
    upstreamHeaders = { 'Cache-Control': 'public, immutable', 'CDN-Cache-Control': 'max-age=3600' };
    const response = await handlePiWebRequest(request(url), env);
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.has('CDN-Cache-Control')).toBe(false);
    putSession({ lifecycleGeneration: GENERATION + 1 });
    expect((await handlePiWebRequest(request(url), env)).ok).toBe(false);
    expect(ingress).toHaveLength(1);
  });

  it('reports bounded proxy timings only for a successful authorized document', async () => {
    const logs: { message: string; data?: Record<string, unknown> }[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((output: string) => {
      if (output.includes('Pi Web proxy timing')) logs.push(JSON.parse(output));
    });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.99);
    setLogLevel('info');
    try {
      authorityDelayMs = 50;
      const response = await handlePiWebRequest(request(`${APP}a/${ATTEMPT}/${QUERY}`), env);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('pi-web private port');
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.has('Server-Timing')).toBe(false);
      ordinary = false;
      expect((await handlePiWebRequest(request(APP), env)).ok).toBe(false);
      expect(logs).toHaveLength(1);
      expect(logs[0].data).toEqual({ kind: 'document', authMs: expect.any(Number), eligibilityMs: expect.any(Number),
        dispatchMs: expect.any(Number) });
      expect(logs[0].data?.dispatchMs).toBeGreaterThanOrEqual(49);
    } finally {
      setLogLevel('silent');
      random.mockRestore();
      log.mockRestore();
    }
  });

  it('samples successful stock GETs but does not time non-success responses', async () => {
    const records: { data: Record<string, unknown> }[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((output: string) => {
      if (output.includes('Pi Web proxy timing')) records.push(JSON.parse(output));
    });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    const asset = `${APP}a/${ATTEMPT}/assets/main.js`;
    setLogLevel('info');
    try {
      const sampled = await handlePiWebRequest(request(asset), env);
      expect(sampled.status).toBe(200);
      expect(sampled.headers.get('Cache-Control')).toBe('no-store');
      expect(sampled.headers.has('Server-Timing')).toBe(false);
      expect(records.map(record => record.data)).toEqual([
        { kind: 'asset', authMs: expect.any(Number), eligibilityMs: expect.any(Number),
          dispatchMs: expect.any(Number) },
      ]);

      random.mockReturnValue(0.99);
      expect((await handlePiWebRequest(request(asset), env)).status).toBe(200);
      expect(records).toHaveLength(1);

      random.mockReturnValue(0);
      upstreamStatus = 503;
      const unavailable = await handlePiWebRequest(request(APP), env);
      expect(unavailable.status).toBe(503);
      expect(unavailable.headers.get('Cache-Control')).toBe('no-store');
      expect(unavailable.headers.has('Server-Timing')).toBe(false);
      expect(records).toHaveLength(1);
    } finally {
      setLogLevel('silent');
      random.mockRestore();
      log.mockRestore();
    }
  });

  it('logs a bounded private Chat failure without disclosing its diagnostic header', async () => {
    const records: unknown[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((output: string) => {
      if (output.includes('Pi Web proxy failure')) records.push(JSON.parse(output).data);
    });
    const header = 'x-codeflare-pi-web-failure';
    const path = `${APP}a/${ATTEMPT}/api/sessions/private-fixture-id/commands/run${QUERY}`;
    const body = { text: '/fixture-private-command' };
    setLogLevel('warn');
    try {
      upstreamStatus = 503;
      upstreamHeaders = { [header]: 'timeout' };
      const response = await handlePiWebRequest(request(path, { body }), env);
      expect(response.status).toBe(503);
      expect(response.headers.get(header)).toBeNull();
      expect(await response.text()).toBe('pi-web private port');
      expect(records).toEqual([{ requestId: expect.any(String), hop: 'worker', kind: 'command', operation: 'POST', stage: 'upstream-response',
        cause: 'timeout', status: 503, dispatchMs: expect.any(Number) }]);

      const snapshotPath = `${APP}a/${ATTEMPT}/api/machines/local/sessions/private-fixture-id/transcript-snapshot${QUERY}`;
      const snapshot = await handlePiWebRequest(request(snapshotPath), env);
      expect(snapshot.status).toBe(503);
      expect(snapshot.headers.get(header)).toBeNull();
      expect(records[1]).toEqual({ requestId: expect.any(String), hop: 'worker', kind: 'snapshot', operation: 'GET', stage: 'upstream-response',
        cause: 'timeout', status: 503, dispatchMs: expect.any(Number) });

      for (const cause of ['private-fixture-value', 'cancelled']) {
        upstreamHeaders = { [header]: cause };
        const ignored = await handlePiWebRequest(request(path, { body }), env);
        expect(ignored.headers.get(header)).toBeNull();
      }
      expect(records).toHaveLength(3);
      expect(records[2]).toMatchObject({ cause: 'http-status', status: 503 });
      expect(JSON.stringify(records)).not.toContain('private-fixture');
    } finally {
      setLogLevel('silent');
      warn.mockRestore();
    }
  });

  it('records authenticated browser navigation failures without forwarding diagnostics or accepting arbitrary data', async () => {
    const hint = ATTEMPT;
    const diagnostic = `${APP}a/${ATTEMPT}/_diagnostic`;
    const navigation = `${APP}a/${ATTEMPT}/api/machines/local/navigation/projects/private/workspaces${QUERY}`;
    const header = 'x-codeflare-vibe-request-id';
    const body = { operation: 'navigation-load', requestId: hint };
    const logs: Record<string, unknown>[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((output: string) => {
      if (output.includes('Pi Web browser failure') || output.includes('Pi Web proxy failure')) logs.push(JSON.parse(output).data);
    });
    setLogLevel('warn');
    try {
      expect((await handlePiWebRequest(request(diagnostic, { body, headers: { Cookie: '' } }), env)).status).toBe(401);
      expect((await handlePiWebRequest(request(diagnostic, { body: { ...body, detail: 'private' } }), env)).status).toBe(400);
      expect((await handlePiWebRequest(request(navigation, { headers: { [header]: hint, Cookie: '' } }), env)).status).toBe(401);
      expect((await handlePiWebRequest(request(diagnostic, { body }), env)).status).toBe(204);
      expect(ingress).toEqual([]);
      upstreamStatus = 502;
      const response = await handlePiWebRequest(request(navigation, { headers: { [header]: hint } }), env);
      expect(response.status).toBe(502);
      expect(await response.text()).toBe('pi-web private port');
      const requestId = ingress.at(-1)?.request.headers.get(header);
      expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
      expect(requestId).not.toBe(hint);
      expect(response.headers.has(header)).toBe(false);
      expect(logs).toEqual([
        { requestId: expect.any(String), hop: 'worker', kind: 'navigation-order', operation: 'GET', stage: 'admission',
          cause: 'http-status', status: 401, rootCause: 'unknown' },
        { requestId, hop: 'browser', kind: 'navigation-order', operation: 'navigation-load', stage: 'request',
          cause: 'fetch-rejected', rootCause: 'unknown' },
        { requestId, hop: 'worker', kind: 'navigation-order', operation: 'GET', stage: 'upstream-response',
          cause: 'http-status', status: 502, rootCause: 'unknown', dispatchMs: expect.any(Number) },
      ]);
      const secondScope = `${APP}a/97146664-64e9-4bf8-9835-ecc840abd784/`;
      expect((await handlePiWebRequest(request(secondScope + '_diagnostic', { body }), env)).status).toBe(204);
      expect(ingress).toHaveLength(1);
      const second = await handlePiWebRequest(request(secondScope + 'api/machines/local/navigation/projects',
        { headers: { [header]: hint } }), env);
      expect(second.status).toBe(502);
      const secondId = ingress[1]?.request.headers.get(header);
      expect(secondId).toMatch(/^[a-f0-9-]{36}$/);
      expect(secondId).not.toBe(hint);
      expect(secondId).not.toBe(requestId);
      expect(logs.slice(3).map(record => [record.hop, record.requestId])).toEqual([['browser', secondId], ['worker', secondId]]);
      expect(logs[0].requestId).not.toBe(requestId);
      expect(JSON.stringify(logs)).not.toContain(hint);
      expect(JSON.stringify(logs)).not.toContain('private');
    } finally { setLogLevel('silent'); warn.mockRestore(); }
  });

  it('forwards a navigation PUT once with its original bytes when optional correlation fails', async () => {
    const path = `${APP}a/${ATTEMPT}/api/machines/local/navigation/projects`;
    const body = '{ "ids": ["fixture-project"], "revision": 3 }';
    const header = 'x-codeflare-vibe-request-id';
    const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
    let correlationRejected = false;
    const digest = vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, bytes) => {
      if (ArrayBuffer.isView(bytes) && new TextDecoder().decode(bytes).startsWith('["vibe-diagnostic-v1",')) {
        correlationRejected = true;
        throw new Error('fixture correlation failure');
      }
      return originalDigest(algorithm, bytes);
    });
    try {
      upstreamStatus = 409;
      const response = await handlePiWebRequest(new Request(ORIGIN + path, { method: 'PUT', body, headers: {
        Origin: ORIGIN, Cookie: cookie, 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest', [header]: ATTEMPT,
      } }), env);
      expect(correlationRejected, 'the scoped digest fault must actually fire').toBe(true);
      expect(response.status).toBe(409);
      expect(await response.text()).toBe('pi-web private port');
      expect(ingress).toHaveLength(1);
      const forwarded = ingress[0].request;
      expect(forwarded.method).toBe('PUT');
      expect(new Uint8Array(await forwarded.arrayBuffer())).toEqual(new TextEncoder().encode(body));
      expect(forwarded.headers.get(header)).toMatch(/^[a-f0-9-]{36}$/);
      expect(forwarded.headers.get(header)).not.toBe(ATTEMPT);
    } finally { digest.mockRestore(); }
  });

  it('classifies a non-503 Stop refusal without changing the response or retrying', async () => {
    const logs: unknown[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((output: string) => {
      if (output.includes('Pi Web proxy failure')) logs.push(JSON.parse(output).data);
    });
    setLogLevel('warn');
    try {
      upstreamStatus = 409;
      const path = `${APP}a/${ATTEMPT}/api/machines/local/sessions/private-fixture-id/abort`;
      const response = await handlePiWebRequest(request(path, { body: {} }), env);
      expect(response.status).toBe(409);
      expect(await response.text()).toBe('pi-web private port');
      expect(response.headers.has('Server-Timing')).toBe(false);
      expect(response.headers.has('X-Request-ID')).toBe(false);
      expect(ingress).toHaveLength(1);
      expect(logs).toEqual([expect.objectContaining({ hop: 'worker', kind: 'stop', operation: 'POST', status: 409 })]);
    } finally { setLogLevel('silent'); warn.mockRestore(); }
  });

  it('correlates an authorized Chat Stop 503 without leaking private diagnostic data or replaying Stop', async () => {
    const records: Record<string, unknown>[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((output: string) => {
      if (output.includes('Pi Web Stop failed')) records.push(JSON.parse(output).data);
    });
    const header = 'x-codeflare-pi-web-failure';
    const stage = 'x-codeflare-pi-web-stop-stage';
    const path = `${APP}a/${ATTEMPT}/api/machines/local/sessions/private-fixture-id/abort${QUERY}`;
    setLogLevel('warn');
    try {
      upstreamStatus = 503;
      for (const [privateCause, expected] of [['timeout', 'timeout'], ['connection', 'connection'],
        ['cancelled', 'cancelled'], ['container-not-ready', 'container-not-ready'], ['container-authority', 'container-authority'],
        ['container-port', 'container-port'],
        ['private-fixture-value', 'upstream-503']] as const) {
        const expectedStage = ['timeout', 'connection', 'cancelled'].includes(expected) ? 'awaiting-stock-headers' : null;
        upstreamHeaders = { [header]: privateCause, [stage]: expectedStage ?? 'private-fixture-stage' };
        const offset = ingress.length;
        const response = await handlePiWebRequest(request(path, { body: { cwd: '/private-fixture-cwd' } }), env);
        expect(response.status).toBe(503);
        const requestId = response.headers.get('x-request-id');
        expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
        expect(response.headers.has(header)).toBe(false);
        expect(response.headers.has(stage)).toBe(false);
        expect(response.headers.get('Server-Timing')).toMatch(new RegExp(`^pi-web-stop;desc="${expected}${expectedStage ? `:${expectedStage}` : ''}";dur=\\d+$`));
        expect(records.at(-1)).toEqual({ requestId, cause: expected, hop: 'worker', kind: 'stop', operation: 'POST', status: 503,
          stage: expectedStage ?? 'upstream-response', dispatchMs: expect.any(Number),
          ...(expected === 'upstream-503' && { rootCause: 'unknown' }) });
        expect(ingress.slice(offset).map(({ request }) => request.method)).toEqual(['POST']);
      }
      upstreamFailure = new Error('private-fixture-platform-detail');
      const offset = ingress.length;
      const failure = await handlePiWebRequest(request(path, { body: { cwd: '/private-fixture-cwd' } }), env);
      expect(failure.status).toBe(503);
      const requestId = failure.headers.get('x-request-id');
      expect(requestId).toMatch(/^[a-f0-9-]{36}$/);
      expect(failure.headers.get('Server-Timing')).toMatch(/^pi-web-stop;desc="worker-forward";dur=\d+$/);
      expect(await failure.json()).toEqual({ error: 'Pi web unavailable' });
      expect(records.at(-1)).toEqual({ requestId, cause: 'worker-forward', hop: 'worker', kind: 'stop', operation: 'POST', status: 503,
        stage: 'upstream-dispatch', dispatchMs: expect.any(Number), rootCause: 'unknown' });
      expect(ingress.slice(offset).map(({ request }) => request.method)).toEqual(['POST']);
      expect(records).toHaveLength(8);
    } finally {
      setLogLevel('silent');
      warn.mockRestore();
    }
  });

  it('reports an authenticated Stop admission failure even without a warning log', async () => {
    setLogLevel('silent');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const prepare = env.USAGE_DB.prepare.bind(env.USAGE_DB);
    const failure = vi.spyOn(env.USAGE_DB, 'prepare').mockImplementation(sql => {
      if (sql === 'SELECT * FROM runtime_sessions WHERE owner_key=?1 AND session_id=?2') throw new Error('private-fixture-admission');
      return prepare(sql);
    });
    const path = `${APP}a/${ATTEMPT}/api/machines/local/sessions/private-fixture-id/abort`;
    try {
      const denied = await handlePiWebRequest(request(path, { body: {}, headers: { Cookie: '' } }), env);
      expect(denied.status).toBe(401);
      expect(denied.headers.has('Server-Timing')).toBe(false);
      const response = await handlePiWebRequest(request(path, { body: {} }), env);
      expect(response.status).toBe(503);
      expect(response.headers.get('X-Request-ID')).toMatch(/^[a-f0-9-]{36}$/);
      expect(response.headers.get('Server-Timing')).toBe('pi-web-stop;desc="worker-admission"');
      expect(await response.json()).toEqual({ error: 'Pi web unavailable' });
      expect(ingress).toEqual([]);
      expect(warn.mock.calls.some(([line]) => String(line).includes('Pi Web Stop failed'))).toBe(false);
    } finally {
      failure.mockRestore();
      warn.mockRestore();
    }
  });

  it('REQ-AGENT-276 AC8: a confirmed switch status updates the public session mode before acknowledgement', async () => {
    const receiptHeader = 'x-codeflare-pi-mode-receipt';
    const status = `${PREFIX}_switch?generation=${GENERATION}&requestId=${ATTEMPT}`;
    putSession({ piSurface: 'chat', effectivePiSurface: 'chat' });
    putSession({ piSurface: 'chat', effectivePiSurface: 'chat' }, OTHER);
    const repo = new D1SessionRepository(env.USAGE_DB);
    const forged = JSON.stringify({ generation: GENERATION, sequence: 90, surface: 'terminal' });
    switchStatus = { phase: 'waiting', surface: 'chat' };
    expect((await handlePiWebRequest(request(status, { headers: { [receiptHeader]: forged } }), env)).ok).toBe(true);
    expect(await repo.getSession(OWNER, SID)).toMatchObject({ piSurface: 'chat', effectivePiSurface: 'chat', responseRevision: 0 });

    for (const receipt of [
      { generation: GENERATION - 1, sequence: 90, surface: 'terminal' },
      { generation: GENERATION, sequence: 2, surface: 'terminal' },
      { generation: GENERATION, sequence: 1, surface: 'chat' },
      { generation: GENERATION, sequence: 2, surface: 'terminal' },
    ] as const) {
      upstreamHeaders = { [receiptHeader]: JSON.stringify(receipt) };
      switchStatus = { phase: 'complete', surface: receipt.surface };
      const response = await handlePiWebRequest(request(status), env);
      expect(response.status).toBe(receipt.sequence === 1 ? 409 : 200);
      if (response.ok) expect(await response.json()).toEqual(switchStatus);
      expect(response.headers.has(receiptHeader)).toBe(false);
      const expected = receipt.generation < GENERATION ? 'chat' : 'terminal';
      expect(await repo.getSession(OWNER, SID)).toMatchObject({ piSurface: expected, effectivePiSurface: expected,
        responseRevision: receipt.generation < GENERATION ? 0 : 1 });
    }
    expect(await repo.getSession(OTHER, SID)).toMatchObject({ piSurface: 'chat', effectivePiSurface: 'chat' });

    // A replacement may start while the private response is in flight.
    upstreamHeaders = { [receiptHeader]: JSON.stringify({ generation: GENERATION, sequence: 3, surface: 'terminal' }) };
    beforeSwitchStatus = () => putSession({ lifecycleGeneration: GENERATION + 1, piSurface: 'chat', effectivePiSurface: 'chat' });
    const superseded = await handlePiWebRequest(request(status), env);
    expect(superseded.status).toBe(409);
    expect(superseded.headers.has(receiptHeader)).toBe(false);
    expect(await repo.getSession(OWNER, SID)).toMatchObject({ lifecycleGeneration: GENERATION + 1,
      piSurface: 'chat', effectivePiSurface: 'chat', responseRevision: 0 });
  });

  it.each([
    { change: 'a newer mode', generation: GENERATION, sequence: 3, surface: 'chat' },
    { change: 'a newer sequence for the same mode', generation: GENERATION, sequence: 4, surface: 'terminal' },
    { change: 'a replacement generation', generation: GENERATION + 1, sequence: 0, surface: 'chat' },
  ] as const)('REQ-AGENT-276 AC8: refuses an already recorded receipt superseded by $change in flight', async ({ generation, sequence, surface }) => {
    const receiptHeader = 'x-codeflare-pi-mode-receipt';
    putSession({ piSurface: 'terminal', effectivePiSurface: 'terminal', piSurfaceGeneration: GENERATION, piSurfaceSequence: 2 });
    switchStatus = { phase: 'complete', surface: 'terminal' };
    upstreamHeaders = { [receiptHeader]: JSON.stringify({ generation: GENERATION, sequence: 2, surface: 'terminal' }) };
    beforeSwitchStatus = () => putSession({ lifecycleGeneration: generation, piSurface: surface, effectivePiSurface: surface,
      piSurfaceGeneration: generation, piSurfaceSequence: sequence });

    const response = await handlePiWebRequest(request(`${PREFIX}_switch?generation=${GENERATION}`), env);
    expect(response.status).toBe(409);
    expect(response.headers.has(receiptHeader)).toBe(false);
    const session = await new D1SessionRepository(env.USAGE_DB).getSession(OWNER, SID);
    expect(session).toMatchObject({
      lifecycleGeneration: generation, piSurface: surface, effectivePiSurface: surface, responseRevision: 0,
    });
    expect(session?.piSurfaceReceiptSequence).toBe(sequence || undefined);
  });

  it('REQ-AGENT-272 AC5: submits, reads, and cancels only the owned generation’s exact handoff request', async () => {
    const start = { generation: GENERATION, target: 'terminal', requestId: ATTEMPT };
    const cancel = { generation: GENERATION, requestId: ATTEMPT };
    const statusPath = `${PREFIX}_switch?generation=${GENERATION}&requestId=${ATTEMPT}`;
    for (const input of [request(`${PREFIX}_switch`, { body: start }), request(statusPath), request(`${PREFIX}_cancel`, { body: cancel })]) {
      const result = await handlePiWebRequest(input, env);
      expect(result.ok).toBe(true);
      expect(await result.text()).toBe('pi-web private port');
    }
    const observed = await Promise.all(ingress.map(async ({ transport, container, request: forwarded }) => {
      const url = new URL(forwarded.url);
      return [transport, container, forwarded.method, `${url.pathname}${url.search}`,
        forwarded.method === 'POST' ? await forwarded.json() : null];
    }));
    expect(observed).toEqual([
      ['http', `${OWNER}-${SID}`, 'POST', `${PREFIX}_switch`, start],
      ['http', `${OWNER}-${SID}`, 'GET', statusPath, null],
      ['http', `${OWNER}-${SID}`, 'POST', `${PREFIX}_cancel`, cancel],
    ]);
  });

  it.each(['_switch', '_cancel', '_switch status'] as const)(
    'REQ-AGENT-272 AC5: rejects stale %s after Start advances the lifecycle', async action => {
      const stale = { generation: GENERATION - 1, requestId: ATTEMPT };
      const input = action === '_switch status'
        ? request(`${PREFIX}_switch?generation=${stale.generation}&requestId=${ATTEMPT}`)
        : request(`${PREFIX}${action}`, { body: { ...stale, ...(action === '_switch' && { target: 'chat' }) } });
      const result = await handlePiWebRequest(input, env);
      expect(result.status).toBeGreaterThanOrEqual(400);
      expect(ingress).toEqual([]);
    },
  );

  it('REQ-AGENT-272 AC5: stale stock prompts and reconnects cannot attach to a replacement writer', async () => {
    const previous = `${PREFIX}g/${GENERATION - 1}/`;
    const transcript = 'same-native-transcript';
    for (const scope of [previous, PREFIX]) {
      const result = await handlePiWebRequest(request(`${scope}api/sessions/${transcript}/prompt`, {
        body: { cwd: '/home/user/workspace', text: 'stale input' },
        headers: { 'X-Codeflare-Pi-Generation': String(GENERATION) },
      }), env);
      const events = await handlePiWebRequest(request(`${scope}api/sessions/${transcript}/events`, { upgrade: true }), env);
      const upload = await handlePiWebRequest(request(`${scope}api/sessions/${transcript}/attachments`, {
        body: { cwd: '/home/user/workspace', attachments: [{ kind: 'file', name: 'test.txt', mimeType: 'text/plain', data: 'dGVzdA==' }] },
        headers: { 'X-Codeflare-Pi-Generation': String(GENERATION) },
      }), env);
      expect(result.status).toBe(409);
      expect(upload.status).toBe(409);
      expect(events.status).toBe(409);
      expect(events.webSocket).toBeNull();
    }
    expect(ingress).toEqual([]);
    const current = await handlePiWebRequest(request(`${APP}api/sessions/${transcript}/prompt`, {
      body: { cwd: '/home/user/workspace', text: 'current input' },
    }), env);
    expect(current.status).toBe(200);
    expect(await ingress[0].request.json()).toMatchObject({ text: 'current input' });
  });

  it.each([false, true])('REQ-AGENT-272 AC5: unauthenticated and other-owner requests (upgrade=%s) never reach the private port', async upgrade => {
    const path = `${APP}${upgrade ? 'ws' : 'assets/main.js'}`;
    const unauthenticated = await handlePiWebRequest(request(path, { upgrade, headers: { Cookie: '' } }), env);
    const other = await handlePiWebRequest(request(path, { upgrade, headers: { Cookie: await loginCookie(OTHER_EMAIL) } }), env);
    expect(unauthenticated.status).toBe(401);
    expect(other.status).toBe(404);
    expect(await kv.get(`session:${OTHER}:${SID}`, 'json')).toBeNull();
    expect(ingress).toEqual([]);
  });

  it('REQ-AGENT-317: confines the attention upgrade to the current owner and generation', async () => {
    const path = `${APP}a/${ATTEMPT}/_attention`;
    const otherCookie = await loginCookie(OTHER_EMAIL);
    expect((await handlePiWebRequest(request(path, { upgrade: true, headers: { Cookie: otherCookie } }), env)).status).toBe(404);
    expect((await handlePiWebRequest(request(path, { upgrade: true, headers: { Origin: 'https://other.example' } }), env)).status).toBe(403);
    const stale = `${PREFIX}g/${GENERATION - 1}/a/${ATTEMPT}/_attention`;
    expect((await handlePiWebRequest(request(stale, { upgrade: true }), env)).status).toBe(409);
    expect(ingress).toEqual([]);
  });

  it('REQ-AGENT-272 AC5: rejects cross-origin mutations/upgrades and an authenticated mutation with a mismatched CSRF token', async () => {
    const body = { generation: GENERATION, target: 'terminal', requestId: ATTEMPT };
    const crossOrigin = { Origin: 'https://untrusted.example', 'Sec-Fetch-Site': 'cross-site' };
    for (const input of [
      request(`${PREFIX}_switch`, { body, headers: crossOrigin }),
      request(`${APP}ws`, { upgrade: true, headers: crossOrigin }),
      request(`${PREFIX}_switch`, {
        body, headers: { Cookie: `${cookie}; ${CSRF_COOKIE_NAME}=real-token`, [CSRF_HEADER_NAME]: 'wrong-token' },
      }),
    ]) {
      expect((await handlePiWebRequest(input, env)).status).toBe(403);
    }
    expect(ingress).toEqual([]);
  });

  it.each([
    { status: 'stopped' }, { status: 'stopping', terminationIntentId: 'user-stop' },
  ] satisfies Partial<StoredSession>[])('REQ-AGENT-272 AC5: $status traffic and switch polling cannot wake the session', async fields => {
    putSession(fields);
    for (const input of [
      request(APP), request(`${APP}ws`, { upgrade: true }),
      request(`${PREFIX}_switch?generation=${GENERATION}&requestId=${ATTEMPT}`),
      request(`${PREFIX}_switch`, { body: { generation: GENERATION, target: 'chat', requestId: ATTEMPT } }),
    ]) {
      const result = await handlePiWebRequest(input, env);
      expect(result.status).toBeGreaterThanOrEqual(400);
      expect(result.webSocket).toBeNull();
    }
    expect(ingress).toEqual([]);
    expect(await kv.get(`session:${OWNER}:${SID}`, 'json')).toMatchObject(fields);
  });

  it.each([
    { agentType: 'bash' }, { workspace: 'vscode' },
    { terminalMode: 'herdr' },
    { terminalMode: 'classic', tabConfig: [{ id: '1', command: '', label: 'Terminal 1' }] },
  ] satisfies Partial<StoredSession>[])('REQ-AGENT-272 AC5: rejects ineligible workspace or primary agent %j', async fields => {
    putSession(fields);
    const result = await handlePiWebRequest(request(APP), env);
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(ingress).toEqual([]);
  });

  it('REQ-AGENT-272 AC5: refuses non-ordinary Pi sessions and inactive SaaS users', async () => {
    ordinary = false;
    putSession({ boundaryActivityId: 'boundary-activity-fixture' });
    expect((await handlePiWebRequest(request(APP), env)).status).toBeGreaterThanOrEqual(400);
    ordinary = true;
    putSession();
    kv._set(`user:${OWNER_EMAIL}`, { addedBy: 'test', role: 'user', accessTier: 'pending', subscriptionTier: 'pending' });
    expect((await handlePiWebRequest(request(APP), env)).status).toBe(403);
    expect(ingress).toEqual([]);
  });

  it.each([`/api/pi-web/${SID}`, `/api/pi-web/${SID}%2Fws`, `/api/pi-web/${SID}-extra/ws`, `/api/pi-web-extra/${SID}/ws`])(
    'REQ-AGENT-272 AC5: never proxies outside the exact trailing-slash session prefix (%s)', async path => {
      const result = await handlePiWebRequest(request(path, { upgrade: true }), env);
      expect(result.status).toBeGreaterThanOrEqual(400);
      expect(ingress).toEqual([]);
    },
  );

  it('REQ-AGENT-272 AC5: applies the existing WebSocket limit per authenticated user but leaves HTTP usable', async () => {
    kv._set(`ws-connect:${OWNER_EMAIL}`, { count: WS_RATE_LIMIT_MAX_CONNECTIONS, windowStart: Date.now() });
    const result = await handlePiWebRequest(request(`${APP}ws`, { upgrade: true }), env);
    expect(result.status).toBe(429);
    expect(Number(result.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(ingress).toEqual([]);
    expect((await handlePiWebRequest(request(APP), env)).status).toBe(200);
  });

  it('REQ-AGENT-272 AC5: a current owner’s WebSocket reaches the native DO fetch with the exact session scope', async () => {
    const namespace = (nativeEnv as unknown as { OPERATOR_ACTIVITY: DurableObjectNamespace }).OPERATOR_ACTIVITY;
    liveNativeStub = namespace.get(namespace.newUniqueId());
    await runInDurableObject<NativeDurableObject, void>(liveNativeStub as DurableObjectStub<NativeDurableObject>, async instance => {
      instance.fetch = async (forwarded: Request) => {
        const url = new URL(forwarded.url);
        if (`${url.pathname}${url.search}` !== `${APP}ws${QUERY}` || forwarded.headers.get('Origin') !== ORIGIN
          || forwarded.headers.has('Cookie') || forwarded.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
          return new Response('Invalid forwarded handshake', { status: 400 });
        }
        const pair = new WebSocketPair();
        pair[1].accept();
        pair[1].addEventListener('message', event => pair[1].send(`private port:${event.data}`));
        return new Response(null, { status: 101, webSocket: pair[0] });
      };
    });

    const response = await handlePiWebRequest(request(`${APP}ws${QUERY}`, { upgrade: true }), env);
    expect(response.status).toBe(101);
    const socket = response.webSocket;
    if (!socket) throw new Error('Native DO did not return an upgraded socket');
    socket.accept();
    try {
      let echoed: unknown;
      socket.addEventListener('message', event => { echoed = event.data; });
      socket.send('browser probe');
      await vi.waitFor(() => expect(echoed).toBe('private port:browser probe'), { timeout: 1000 });
      expect(ingress.map(({ transport, container }) => [transport, container])).toEqual([['native', `${OWNER}-${SID}`]]);
    } finally {
      socket.close(1000);
    }
  });
});
