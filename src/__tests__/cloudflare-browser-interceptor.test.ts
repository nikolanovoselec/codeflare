/**
 * REQ-BROWSER-008: CloudflareBrowserInterceptor — enterprise Browser Rendering token injection.
 *
 * The container holds only the non-secret CLOUDFLARE_API_TOKEN placeholder. This interceptor,
 * wired for api.cloudflare.com, strips the placeholder and injects the real admin Browser
 * Rendering token — but ONLY for the wizard-configured browser account's /browser-rendering/*
 * path (REST + CDP WebSocket). Management APIs use a separate parent owner grant;
 * foreign Browser namespace routing stays unchanged. Real tokens stay Worker-side.
 *
 * Construction mirrors the DO: new CloudflareBrowserInterceptor(ctx, env) with the per-session
 * props on ctx (browserAccountId, browserToken, strict).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMockKV } from './helpers/mock-kv';
import { withDeployCredentialOwner } from './helpers/deploy-credential-owner';
import { mockCloudflareOAuthAccountPolicy } from './helpers/mock-cloudflare-oauth-account-policy';
import type { Env } from '../types';
import {
  CloudflareBrowserInterceptor,
  isBrowserRenderingPath,
  INTERCEPTED_CF_BROWSER_HOSTS,
  INTERCEPTED_CF_OAUTH_HOSTS,
} from '../cloudflare-browser-interceptor';
import { getValidCloudflareCredential, fetchCloudflareAccounts } from '../lib/cloudflare-token';
import type { JwtStampingAuthority, JwtStampingPolicy } from '../operators/jwt-stamping';
import type { OperatorPolicy } from '../operators/policy';

vi.mock('../lib/cloudflare-token', () => ({ getValidCloudflareCredential: vi.fn(), fetchCloudflareAccounts: vi.fn() }));
const mockGetValidCredential = vi.mocked(getValidCloudflareCredential);
const mockCredential = (token: string) => mockGetValidCredential.mockImplementation(async (_env, _bucket, permits) =>
  permits && !await permits('oauth') ? 'denied' : { source: 'oauth', token });

const PLACEHOLDER = 'codeflare-enterprise';
const REAL_TOKEN = 'real-browser-rendering-token';
const OAUTH_PLACEHOLDER = 'codeflare-oauth';
const FRESH_TOKEN = 'cf_refreshed_oauth_token';
const jwtAuthority: JwtStampingAuthority = { human: { subject: 'human', email: 'human@example.test',
  issuer: 'https://access.example.test', audiences: ['audience'], issuedAt: Math.floor(Date.now() / 1000) - 10,
  expiresAt: Math.floor(Date.now() / 1000) + 300 }, accessJwt: 'verified.jwt' };

/** OAuth-mode construction: only the bound bucket in props (no enterprise browser token/account). */
function makeOAuthInterceptor(bucket = 'session-bucket', policy = mockCloudflareOAuthAccountPolicy()) {
  const env = { ENTERPRISE_MODE: undefined, USAGE_DB: policy.db } as unknown as Env;
  const ctx = { props: { bucket } } as unknown as ExecutionContext;
  return new CloudflareBrowserInterceptor(ctx, env);
}

function makeInterceptor(
  props: { browserAccountId?: string; browserToken?: string; ownerBucket?: string; strict?: boolean; operatorPolicy?: OperatorPolicy;
    jwtStamping?: JwtStampingPolicy; jwtAuthority?: JwtStampingAuthority } = {},
  envOverrides: Partial<Env> = {},
) {
  const egressFetch = vi.fn(async (_req: Request) => new Response('gateway', { status: 200 }));
  const env = {
    ENTERPRISE_MODE: 'active',
    USAGE_DB: mockCloudflareOAuthAccountPolicy().db,
    CONTAINER: { getByName: () => ({ getOwnedBrowser: async () => 'owned-browser' }) },
    EGRESS: { fetch: egressFetch },
    ...envOverrides,
  } as unknown as Env;
  const ctx = {
    props: { browserAccountId: 'acc', browserToken: REAL_TOKEN, strict: true,
      browserOwner: { bucket: 'owner', sessionId: 'session1234', email: 'owner@example.test', generation: 1, configuration: 'bound-config' },
      ...props },
  } as unknown as ExecutionContext;
  return { interceptor: new CloudflareBrowserInterceptor(ctx, env), egressFetch };
}

describe('REQ-SETUP-031: live owner Cloudflare account policy', () => {
  it('denies a disallowed account before forwarding and immediately respects changes', async () => {
    const allowed = 'a'.repeat(32);
    const personal = 'b'.repeat(32);
    const policy = mockCloudflareOAuthAccountPolicy(allowed);
    const { interceptor, egressFetch } = makeInterceptor({ ownerBucket: 'workspace-owner' }, { USAGE_DB: policy.db });
    mockCredential('owner-oauth');
    const deploy = (account: string) => interceptor.fetch(new Request(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/release`, { method: 'PUT' }));
    expect((await deploy(personal)).status).toBe(403);
    expect(egressFetch).not.toHaveBeenCalled();
    expect((await deploy(allowed)).status).toBe(200);
    expect(egressFetch.mock.calls.at(-1)?.[0].headers.get('authorization')).toBe('Bearer owner-oauth');
    policy.set(personal);
    egressFetch.mockClear();
    expect((await deploy(allowed)).status).toBe(403);
    expect(egressFetch).not.toHaveBeenCalled();
    expect((await deploy(personal)).status).toBe(200);
  });
  it('filters managed account discovery and never stamps credentials for an unknown zone', async () => {
    const allowed = 'a'.repeat(32);
    const personal = 'b'.repeat(32);
    const zone = 'c'.repeat(32);
    const policy = mockCloudflareOAuthAccountPolicy(allowed);
    const { interceptor, egressFetch } = makeInterceptor({ ownerBucket: 'workspace-owner' }, { USAGE_DB: policy.db });
    mockCredential('owner-oauth');
    vi.mocked(fetchCloudflareAccounts).mockResolvedValue([{ id: allowed, name: 'Approved' }, { id: personal, name: 'Personal' }]);
    const response = await interceptor.fetch(new Request('https://api.cloudflare.com/client/v4/accounts'));
    expect(await response.json()).toMatchObject({ success: true, result: [{ id: allowed, name: 'Approved' }] });
    const list = Response.json({ success: true, result: [{ id: zone, account: { id: personal } }] });
    egressFetch.mockResolvedValueOnce(list);
    const zoneRequest = () => interceptor.fetch(new Request(`https://api.cloudflare.com/client/v4/zones/${zone}/dns_records`, { method: 'POST' }));
    expect((await zoneRequest()).status).toBe(403);
    expect(egressFetch.mock.calls.map(([r]) => new URL(r.url).pathname)).toEqual(['/client/v4/zones']);
    egressFetch.mockClear();
    egressFetch.mockResolvedValueOnce(Response.json({ success: true, result: [{ id: zone, account: { id: allowed } }] }));
    expect((await zoneRequest()).status).toBe(200);
    expect(egressFetch.mock.calls.map(([r]) => new URL(r.url).pathname)).toEqual(['/client/v4/zones', `/client/v4/zones/${zone}/dns_records`]);
  });
  it('applies the same active policy to the non-Enterprise OAuth gateway path', async () => {
    const allowed = 'a'.repeat(32), personal = 'b'.repeat(32);
    const policy = mockCloudflareOAuthAccountPolicy(allowed);
    const interceptor = makeOAuthInterceptor('workspace-owner', policy);
    mockCredential('owner-oauth');
    const transport = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('approved'));
    try {
      const invoke = (account: string) => interceptor.fetch(new Request(`https://gateway.ai.cloudflare.com/v1/${account}/gateway/run`,
        { method: 'POST', headers: { 'cf-aig-authorization': `Bearer ${OAUTH_PLACEHOLDER}` } }));
      expect((await invoke(personal)).status).toBe(403);
      expect(transport).not.toHaveBeenCalled();
      expect((await invoke(allowed)).status).toBe(200);
      const forwarded = transport.mock.calls.at(-1)?.[0];
      expect(forwarded).toBeInstanceOf(Request);
      if (!(forwarded instanceof Request)) throw new Error('Expected upstream request');
      expect(forwarded.headers.get('cf-aig-authorization')).toBe('Bearer owner-oauth');
    } finally { transport.mockRestore(); }
  });
  it('keeps stored Enterprise PAT and administrator Browser Run outside the managed OAuth account policy', async () => {
    const policy = mockCloudflareOAuthAccountPolicy('a'.repeat(32));
    const kv = createMockKV();
    kv._set('deploy-keys:workspace-owner', { cloudflareTokenSource: 'pat', cloudflareApiToken: 'stored-owner-pat' });
    const env = withDeployCredentialOwner(kv as unknown as Env['KV'], { USAGE_DB: policy.db });
    const { interceptor, egressFetch } = makeInterceptor({ ownerBucket: 'workspace-owner' },
      { KV: env.KV, CONTAINER: env.CONTAINER, USAGE_DB: policy.db });
    const actual = await vi.importActual<typeof import('../lib/cloudflare-token')>('../lib/cloudflare-token');
    mockGetValidCredential.mockImplementation(actual.getValidCloudflareCredential);
    const pat = await interceptor.fetch(new Request(`https://api.cloudflare.com/client/v4/accounts/${'b'.repeat(32)}/workers/scripts`));
    expect(await pat.text()).toBe('gateway');
    expect(egressFetch.mock.calls.at(-1)?.[0].headers.get('authorization')).toBe('Bearer stored-owner-pat');
    const browser = await interceptor.fetch(new Request('https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/snapshot'));
    expect(browser.status).toBe(200);
    expect(egressFetch.mock.calls.at(-1)?.[0].headers.get('authorization')).toBe(`Bearer ${REAL_TOKEN}`);
  });
  it('does not apply managed policy to explicitly supplied credentials', async () => {
    const policy = mockCloudflareOAuthAccountPolicy('a'.repeat(32));
    const { interceptor, egressFetch } = makeInterceptor({ ownerBucket: 'workspace-owner' }, { USAGE_DB: policy.db });
    const response = await interceptor.fetch(new Request(`https://api.cloudflare.com/client/v4/accounts/${'b'.repeat(32)}/workers/scripts`,
      { headers: { Authorization: 'Bearer explicit-caller' } }));
    expect(response.status).toBe(200);
    expect(egressFetch.mock.calls.at(-1)?.[0].headers.get('authorization')).toBe('Bearer explicit-caller');
  });
});

describe('REQ-BROWSER-008: isBrowserRenderingPath (account-scoped trust)', () => {
  it('matches ONLY the configured account browser-rendering path; fail-secure otherwise', () => {
    const trusted = new URL('https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/snapshot');
    expect(isBrowserRenderingPath(trusted, 'acc')).toBe(true);
    // Different account → not trusted (closes cross-account use of the injected token).
    expect(isBrowserRenderingPath(new URL('https://api.cloudflare.com/client/v4/accounts/other/browser-rendering/snapshot'), 'acc')).toBe(false);
    // Non-browser-rendering path on the same account → not trusted.
    expect(isBrowserRenderingPath(new URL('https://api.cloudflare.com/client/v4/accounts/acc/tokens/verify'), 'acc')).toBe(false);
    // Empty/absent configured account → nothing trusted (fail-secure).
    expect(isBrowserRenderingPath(trusted, '')).toBe(false);
    expect(isBrowserRenderingPath(trusted, undefined)).toBe(false);
    // Wrong host that merely contains the path → not trusted.
    expect(isBrowserRenderingPath(new URL('https://evil.example.com/client/v4/accounts/acc/browser-rendering/x'), 'acc')).toBe(false);
  });
});

describe('REQ-BROWSER-008: CloudflareBrowserInterceptor REST path', () => {
  it('REQ-OPERATOR-004: denies the specialized admin Browser credential to operator sessions before forwarding', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('unsafe', { status: 200 }));
    try {
      const operatorPolicy: OperatorPolicy = { schemaVersion: 1, networkHosts: ['api.cloudflare.com'],
        github: { repositories: [], methods: [] }, storage: { readPrefixes: [], writePrefixes: [] },
        inference: { routeIds: [], defaultRouteId: null, reasoningLevels: [], defaultReasoningLevel: null,
          inheritUserDefaults: false } };
      const { interceptor, egressFetch } = makeInterceptor({ browserAccountId: 'acc', browserToken: REAL_TOKEN, operatorPolicy });
      const response = await interceptor.fetch(new Request('https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/snapshot'));
      expect(response.status).toBe(403);
      expect((await response.json() as { code?: string }).code).toBe('OPERATOR_BROWSER_DENIED');
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(egressFetch).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });

  it.each([true, false])('REQ-OPERATOR-004: stamps verified Access while preserving the Browser credential with strict=%s', async strict => {
    const direct: Request[] = [];
    const inspected: Request[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      direct.push(input as Request);
      return new Response('ok');
    });
    try {
      const { interceptor } = makeInterceptor({ browserAccountId: 'acc', browserToken: REAL_TOKEN, strict,
        jwtStamping: { mode: 'list', destinations: ['api.cloudflare.com'] }, jwtAuthority }, {
        EGRESS: { fetch: async (request: Request) => { inspected.push(request); return new Response('ok'); } } as Fetcher,
      });
      expect((await interceptor.fetch(new Request('https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/snapshot', {
        headers: { 'cf-access-jwt-assertion': 'spoof' },
      }))).status).toBe(200);
      const outgoing = strict ? inspected : direct;
      expect(outgoing.map(request => request.url)).toEqual(['https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/snapshot']);
      expect(outgoing[0]?.headers.get('cf-access-jwt-assertion')).toBe('verified.jwt');
      expect(outgoing[0]?.headers.get('authorization')).toBe(`Bearer ${REAL_TOKEN}`);
      expect(strict ? direct : inspected).toEqual([]);
    } finally { fetchSpy.mockRestore(); }
  });

  it.each([true, false])('managed REST preserves the request and wrapped Markdown response with strict=%s', async strict => {
    const direct: Request[] = [];
    const inspected: Request[] = [];
    const markdown = { success: true, result: '# Public page\n\nRendered **Markdown**.' };
    const respond = () => Response.json(markdown, { headers: { 'set-cookie': 'upstream=private' } });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      direct.push(input as Request);
      return respond();
    });
    try {
      const { interceptor } = makeInterceptor({ strict }, {
        EGRESS: { fetch: async (request: Request) => { inspected.push(request); return respond(); } } as Fetcher,
      });
      const url = 'https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/markdown';
      const body = JSON.stringify({ url: 'https://example.com/page', gotoOptions: { waitUntil: 'networkidle0' } });
      const response = await interceptor.fetch(new Request(url, {
        method: 'POST', headers: { authorization: `Bearer ${PLACEHOLDER}`, 'content-type': 'application/json' }, body,
      }));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(markdown);
      expect(response.headers.get('set-cookie')).toBeNull();
      const outgoing = strict ? inspected : direct;
      expect(outgoing.map(request => request.url)).toEqual([url]);
      const [forwarded] = outgoing;
      expect(forwarded.method).toBe('POST');
      expect(forwarded.redirect).toBe('manual');
      expect(await forwarded.text()).toBe(body);
      expect(forwarded.headers.get('content-type')).toBe('application/json');
      expect(forwarded.headers.get('authorization')).toBe(`Bearer ${REAL_TOKEN}`);
      expect(strict ? direct : inspected).toEqual([]);
    } finally { fetchSpy.mockRestore(); }
  });

  // REST and CDP share the managed transport refusal contract. A direct success fixture
  // makes an inspection bypass observable without contacting any real destination.
  it.each([
    { upgrade: false, failure: 'missing binding' }, { upgrade: true, failure: 'missing binding' },
    { upgrade: false, failure: 'policy refusal' }, { upgrade: true, failure: 'policy refusal' },
    { upgrade: false, failure: 'binding throw' }, { upgrade: true, failure: 'binding throw' },
  ])('managed strict REST/CDP upgrade=$upgrade fails closed on $failure without identity fallback', async ({ upgrade, failure }) => {
    const direct: Request[] = [];
    const inspected: Request[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      direct.push(input as Request);
      return Response.json({ success: true, result: 'unsafe direct result' });
    });
    try {
      const refusal = 'Gateway policy refusal';
      const { interceptor } = makeInterceptor({}, {
        EGRESS: failure === 'missing binding' ? undefined : { fetch: async (request: Request) => {
          inspected.push(request);
          if (failure === 'binding throw') throw new Error('Gateway transport unavailable');
          return new Response(refusal, { status: 403 });
        } } as Fetcher,
      });
      const url = `https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/${upgrade ? 'devtools/browser' : 'markdown'}`;
      const response = await interceptor.fetch(new Request(url, {
        headers: { authorization: `Bearer ${PLACEHOLDER}`, ...(upgrade ? { upgrade: 'websocket' } : {}) },
      }));
      expect(response.status).toBe(failure === 'missing binding' ? 503 : failure === 'binding throw' ? 502 : 403);
      expect(response.webSocket).toBeNull();
      if (failure === 'policy refusal') expect(await response.text()).toBe(refusal);
      else expect(await response.json()).toMatchObject({
        code: failure === 'missing binding' ? 'EGRESS_UNAVAILABLE' : 'BROWSER_FETCH_FAILED',
      });
      expect(direct).toEqual([]);
      expect(inspected.map(request => ({ url: request.url, authorization: request.headers.get('authorization'),
        redirect: request.redirect, upgrade: request.headers.get('upgrade') }))).toEqual(failure === 'missing binding' ? [] : [{
        url: upgrade ? `${url}/owned-browser` : url, authorization: `Bearer ${REAL_TOKEN}`, redirect: 'manual', upgrade: upgrade ? 'websocket' : null,
      }]);
    } finally { fetchSpy.mockRestore(); }
  });

  it('fails closed 401 on the trusted path when NO admin token is configured (no upstream call)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { interceptor, egressFetch } = makeInterceptor({ browserAccountId: 'acc', browserToken: undefined });
    const res = await interceptor.fetch(
      new Request('https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/snapshot'),
    );
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(egressFetch).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('routes a DIFFERENT account browser-rendering path to the Gateway, never injecting the real token', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('x'));
    const { interceptor, egressFetch } = makeInterceptor({ browserAccountId: 'acc', browserToken: REAL_TOKEN, strict: true });
    await interceptor.fetch(
      new Request('https://api.cloudflare.com/client/v4/accounts/other/browser-rendering/snapshot', {
        headers: { authorization: `Bearer ${PLACEHOLDER}` },
      }),
    );
    expect(egressFetch).toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    const fwd = egressFetch.mock.calls[0][0] as Request;
    expect(fwd.headers.get('authorization')).not.toBe(`Bearer ${REAL_TOKEN}`);
    fetchSpy.mockRestore();
  });

  it.each(['workers/scripts', 'browser-run/markdown'])('routes own-account %s through Gateway with only the owner grant', async path => {
    mockCredential(FRESH_TOKEN);
    const direct: Request[] = [];
    const inspected: Request[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      direct.push(input as Request); return new Response('unsafe direct result');
    });
    try {
      const { interceptor } = makeInterceptor({ ownerBucket: 'bound-owner' }, { EGRESS: { fetch: async (request: Request) => {
        inspected.push(request); return new Response('gateway');
      } } as Fetcher });
      const url = `https://api.cloudflare.com/client/v4/accounts/acc/${path}`;
      const response = await interceptor.fetch(new Request(url, { headers: { authorization: `Bearer ${PLACEHOLDER}` } }));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('gateway');
      expect(inspected.map(request => ({ url: request.url, authorization: request.headers.get('authorization') }))).toEqual([
        { url, authorization: `Bearer ${FRESH_TOKEN}` },
      ]);
      expect(direct).toEqual([]);
    } finally { fetchSpy.mockRestore(); }
  });

  it('fails closed 403 for an untrusted path when strict egress is OFF (no Gateway to inspect through)', async () => {
    const { interceptor, egressFetch } = makeInterceptor({ browserAccountId: 'acc', browserToken: REAL_TOKEN, strict: false });
    const res = await interceptor.fetch(
      new Request('https://api.cloudflare.com/client/v4/accounts/other/browser-rendering/snapshot'),
    );
    expect(res.status).toBe(403);
    expect(egressFetch).not.toHaveBeenCalled();
  });

  it('returns 503 for an untrusted path when strict is ON but EGRESS is unbound (fail closed)', async () => {
    const { interceptor } = makeInterceptor(
      { browserAccountId: 'acc', browserToken: REAL_TOKEN, strict: true },
      { EGRESS: undefined } as Partial<Env>,
    );
    const res = await interceptor.fetch(
      new Request('https://api.cloudflare.com/client/v4/accounts/other/browser-rendering/snapshot'),
    );
    expect(res.status).toBe(503);
  });
});

function nextFrame(socket: WebSocket): Promise<string | ArrayBuffer> {
  return new Promise((resolve, reject) => {
    socket.addEventListener('message', event => resolve(event.data), { once: true });
    socket.addEventListener('error', () => reject(new Error('CDP socket failed')), { once: true });
  });
}

describe('REQ-BROWSER-008: CloudflareBrowserInterceptor CDP WebSocket', () => {

  // Capture every WebSocketPair the interceptor creates and close both ends after each test so
  // the vitest-pool-workers isolate tears down cleanly (a live accepted socket crashes the pool).
  const createdPairs: Array<Record<string, WebSocket>> = [];
  const RealWebSocketPair = WebSocketPair;
  beforeEach(() => {
    createdPairs.length = 0;
    vi.stubGlobal('WebSocketPair', function WebSocketPairCapture() {
      const pair = new RealWebSocketPair();
      createdPairs.push(pair as unknown as Record<string, WebSocket>);
      return pair;
    });
  });
  afterEach(() => {
    for (const pair of createdPairs) {
      for (const end of Object.values(pair)) {
        try { end.close(); } catch { /* already closed / handed to the Response */ }
      }
    }
    vi.unstubAllGlobals();
  });

  it.each([true, false])('bridges trusted CDP with a fresh client, text/binary and lifecycle propagation with strict=%s', async strict => {
    const upstreamPair = new WebSocketPair();
    const upstreamWs = upstreamPair[0];
    const browser = upstreamPair[1];
    browser.accept();
    const direct: Request[] = [];
    const inspected: Request[] = [];
    const upgrade = () => new Response(null, { status: 101, webSocket: upstreamWs });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      direct.push(input as Request);
      return upgrade();
    });
    const { interceptor } = makeInterceptor({ strict,
      jwtStamping: { mode: 'list', destinations: ['api.cloudflare.com'] }, jwtAuthority }, {
      EGRESS: { fetch: async (request: Request) => { inspected.push(request); return upgrade(); } } as Fetcher,
    });
    let clientWs: WebSocket | undefined;
    try {
      const url = 'https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/devtools/browser';
      const res = await interceptor.fetch(new Request(url, {
        headers: { Upgrade: 'websocket', authorization: `Bearer ${PLACEHOLDER}`, 'cf-access-jwt-assertion': 'spoof' },
      }));
      expect(res.status).toBe(101);
      clientWs = res.webSocket!;
      expect(clientWs).not.toBe(upstreamWs);
      clientWs.accept();
      const command = JSON.stringify({ id: 1, method: 'Browser.getVersion' });
      const atBrowser = nextFrame(browser);
      clientWs.send(command);
      expect(await atBrowser).toBe(command);
      const reply = JSON.stringify({ id: 1, result: { product: 'Chrome/test' } });
      const atClient = nextFrame(clientWs);
      browser.send(reply);
      expect(await atClient).toBe(reply);
      for (const [sender, receiver] of [[clientWs, browser], [browser, clientWs]]) {
        const received = nextFrame(receiver);
        sender.send(new Uint8Array([0, 1, 127, 255]).buffer);
        expect(new Uint8Array(await received as ArrayBuffer)).toEqual(new Uint8Array([0, 1, 127, 255]));
      }
      const outgoing = strict ? inspected : direct;
      expect(outgoing.map(request => ({ url: request.url, authorization: request.headers.get('authorization'),
        access: request.headers.get('cf-access-jwt-assertion'), upgrade: request.headers.get('upgrade'),
        redirect: request.redirect }))).toEqual([{
        url: `${url}/owned-browser`, authorization: `Bearer ${REAL_TOKEN}`, access: 'verified.jwt', upgrade: 'websocket', redirect: 'manual',
      }]);
      expect(strict ? direct : inspected).toEqual([]);
      // Exercise actual close/error propagation at the socket boundary, not listener wiring.
      const closed = new Promise<CloseEvent>(resolve => {
        (strict ? clientWs! : browser).addEventListener('close', resolve, { once: true });
      });
      if (strict) upstreamWs.dispatchEvent(new Event('error'));
      else clientWs.close(1000, 'client done');
      const event = await closed;
      expect(event.code).toBe(strict ? 1011 : 1000);
      expect(event.reason).toBe(strict ? 'upstream error' : 'client done');
    } finally {
      clientWs?.close();
      browser.close();
      fetchSpy.mockRestore();
    }
  });

  it('fails closed 401 on a trusted CDP upgrade with no token configured (no upstream)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { interceptor } = makeInterceptor({ browserAccountId: 'acc', browserToken: undefined });
    const res = await interceptor.fetch(
      new Request('https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/devtools/browser', {
        headers: { Upgrade: 'websocket' },
      }),
    );
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('REQ-AGENT-078: CloudflareBrowserInterceptor OAuth mode (non-enterprise) — REST', () => {
  beforeEach(() => { mockGetValidCredential.mockReset(); });

  it('stamps a FRESH refreshed token on ANY api.cloudflare.com path (e.g. wrangler), egress DIRECT', async () => {
    mockCredential(FRESH_TOKEN);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));
    const interceptor = makeOAuthInterceptor('session-bucket');
    // A NON-browser-rendering path — OAuth mode trusts ALL paths (the OAuth token is a full API token).
    await interceptor.fetch(new Request('https://api.cloudflare.com/client/v4/accounts/x/workers/scripts', {
      method: 'GET', headers: { authorization: `Bearer ${OAUTH_PLACEHOLDER}` },
    }));
    expect(mockGetValidCredential).toHaveBeenCalledWith(expect.anything(), 'session-bucket', expect.any(Function));
    const fwd = fetchSpy.mock.calls[0][0] as Request;
    // The forwarded credential is the REFRESHED token, not the placeholder — fails if a static
    // baked token were used instead of the managed credential resolver.
    expect(fwd.headers.get('authorization')).toBe(`Bearer ${FRESH_TOKEN}`);
    fetchSpy.mockRestore();
  });

  it('strips the container placeholder — never forwards it upstream', async () => {
    mockCredential(FRESH_TOKEN);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
    const interceptor = makeOAuthInterceptor();
    await interceptor.fetch(new Request('https://api.cloudflare.com/client/v4/user/tokens/verify', {
      headers: { authorization: `Bearer ${OAUTH_PLACEHOLDER}` },
    }));
    const fwd = fetchSpy.mock.calls[0][0] as Request;
    expect(fwd.headers.get('authorization')).not.toContain(OAUTH_PLACEHOLDER);
    fetchSpy.mockRestore();
  });

  it('fails closed 401 with NO upstream when no valid token can be minted', async () => {
    mockGetValidCredential.mockResolvedValue(null);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const interceptor = makeOAuthInterceptor();
    const res = await interceptor.fetch(new Request('https://api.cloudflare.com/client/v4/user/tokens/verify'));
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('resolves the token from the BOUND bucket only, never from the request (no cross-user spoof)', async () => {
    mockCredential(FRESH_TOKEN);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
    const interceptor = makeOAuthInterceptor('the-session-bucket');
    await interceptor.fetch(new Request('https://api.cloudflare.com/client/v4/user', {
      headers: { 'x-bucket': 'attacker-bucket', authorization: `Bearer ${OAUTH_PLACEHOLDER}` },
    }));
    expect(mockGetValidCredential).toHaveBeenCalledWith(expect.anything(), 'the-session-bucket', expect.any(Function));
    expect(mockGetValidCredential).not.toHaveBeenCalledWith(expect.anything(), 'attacker-bucket', expect.any(Function));
    fetchSpy.mockRestore();
  });

  it('fails closed 502 with NO upstream when the token lookup THROWS (not just null)', async () => {
    mockGetValidCredential.mockRejectedValue(new Error('kv decrypt boom'));
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const interceptor = makeOAuthInterceptor();
    const res = await interceptor.fetch(new Request('https://api.cloudflare.com/client/v4/user'));
    expect(res.status).toBe(502);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('returns 502 when the upstream fetch throws after a token is minted', async () => {
    mockCredential(FRESH_TOKEN);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network down'));
    const interceptor = makeOAuthInterceptor();
    const res = await interceptor.fetch(new Request('https://api.cloudflare.com/client/v4/user', {
      headers: { authorization: `Bearer ${OAUTH_PLACEHOLDER}` },
    }));
    expect(res.status).toBe(502);
    fetchSpy.mockRestore();
  });
});

describe('REQ-AGENT-078: OAuth mode — AI Gateway data-plane (gateway.ai.cloudflare.com)', () => {
  beforeEach(() => { mockGetValidCredential.mockReset(); });

  it('stamps the FRESH token as cf-aig-authorization (gateway auth), NOT as Authorization', async () => {
    mockCredential(FRESH_TOKEN);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok', { status: 200 }));
    const interceptor = makeOAuthInterceptor('session-bucket');
    await interceptor.fetch(new Request(
      'https://gateway.ai.cloudflare.com/v1/acct/codeflare-enterprise/compat/chat/completions',
      { method: 'POST', headers: { authorization: 'Bearer provider-key' }, body: '{}' },
    ));
    expect(mockGetValidCredential).toHaveBeenCalledWith(expect.anything(), 'session-bucket', expect.any(Function));
    const fwd = fetchSpy.mock.calls[0][0] as Request;
    // Gateway auth rides cf-aig-authorization with the refreshed token (the aig.run scope) — fails if
    // a static/placeholder token were used, or if it were stamped on Authorization instead.
    expect(fwd.headers.get('cf-aig-authorization')).toBe(`Bearer ${FRESH_TOKEN}`);
    fetchSpy.mockRestore();
  });

  it('leaves the caller Authorization (upstream provider / BYOK key) untouched on the gateway host', async () => {
    mockCredential(FRESH_TOKEN);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
    const interceptor = makeOAuthInterceptor();
    await interceptor.fetch(new Request(
      'https://gateway.ai.cloudflare.com/v1/acct/gw/compat/chat/completions',
      { method: 'POST', headers: { authorization: 'Bearer provider-key' }, body: '{}' },
    ));
    const fwd = fetchSpy.mock.calls[0][0] as Request;
    expect(fwd.headers.get('authorization')).toBe('Bearer provider-key');
    fetchSpy.mockRestore();
  });

  it('strips a container-supplied cf-aig-authorization placeholder before stamping the fresh token', async () => {
    mockCredential(FRESH_TOKEN);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'));
    const interceptor = makeOAuthInterceptor();
    await interceptor.fetch(new Request(
      'https://gateway.ai.cloudflare.com/v1/acct/gw/compat/chat/completions',
      { method: 'POST', headers: { 'cf-aig-authorization': `Bearer ${OAUTH_PLACEHOLDER}` }, body: '{}' },
    ));
    const fwd = fetchSpy.mock.calls[0][0] as Request;
    expect(fwd.headers.get('cf-aig-authorization')).toBe(`Bearer ${FRESH_TOKEN}`);
    expect(fwd.headers.get('cf-aig-authorization')).not.toContain(OAUTH_PLACEHOLDER);
    fetchSpy.mockRestore();
  });

  it('fails closed 401 with NO upstream on the gateway host when no valid token can be minted', async () => {
    mockGetValidCredential.mockResolvedValue(null);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const interceptor = makeOAuthInterceptor();
    const res = await interceptor.fetch(new Request(
      'https://gateway.ai.cloudflare.com/v1/acct/gw/compat/chat/completions', { method: 'POST', body: '{}' },
    ));
    expect(res.status).toBe(401);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('REQ-AGENT-078: enterprise isolation — the AI Gateway host is OAuth-mode only', () => {
  it('has gateway.ai.cloudflare.com in the OAuth host list but NEVER in the enterprise browser host list', () => {
    // Enterprise wiring (browserRendering registry entry) iterates INTERCEPTED_CF_BROWSER_HOSTS;
    // OAuth wiring (cloudflareOauthApi registry entry) iterates INTERCEPTED_CF_OAUTH_HOSTS. If the gateway
    // host ever leaked into the enterprise list, enterprise would intercept its own LlmInterceptor
    // gateway rewrites and break LLM routing — this pins the separation.
    expect(INTERCEPTED_CF_BROWSER_HOSTS).not.toContain('gateway.ai.cloudflare.com');
    expect(INTERCEPTED_CF_OAUTH_HOSTS).toContain('gateway.ai.cloudflare.com');
    expect(INTERCEPTED_CF_OAUTH_HOSTS).toContain('api.cloudflare.com');
  });
});

// OAuth CDP is exercised through real token resolution and registration in
// container/browser-interception.test.ts; no owned token helper is mocked there.

describe('REQ-AGENT-078: caller Cloudflare credential precedence', () => {
  beforeEach(() => { mockGetValidCredential.mockRejectedValue(new Error('Managed connection unavailable')); });
  afterEach(() => vi.restoreAllMocks());

  // Wire contract: caller identity survives even with no usable managed connection,
  // including an upstream auth refusal. Provider Authorization is a different role.
  it.each<{ url: string; status: number; headers: Record<string, string> }>([
    { url: 'https://api.cloudflare.com/client/v4/user/tokens/verify', status: 401,
      headers: { authorization: 'Bearer caller-cloudflare-token' } },
    { url: 'https://api.cloudflare.com/client/v4/accounts/other/logpush/jobs', status: 403,
      headers: { 'x-auth-key': 'caller-global-key', 'x-auth-email': 'caller@example.test' } },
    { url: 'https://gateway.ai.cloudflare.com/v1/other/gateway/compat/chat/completions', status: 401,
      headers: { 'cf-aig-authorization': 'Bearer caller-gateway-token', authorization: 'Bearer provider-token' } },
  ])('preserves caller credentials and upstream$status at $url', async ({ url, status, headers }) => {
    let received: Request | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      received = input as Request;
      return new Response('upstream auth refusal', { status });
    });
    const response = await makeOAuthInterceptor().fetch(new Request(url, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{"input":"caller"}',
    }));
    expect(response.status).toBe(status);
    expect(await response.text()).toBe('upstream auth refusal');
    expect(received?.url).toBe(url);
    expect(received?.redirect).toBe('manual');
    expect(await received?.text()).toBe('{"input":"caller"}');
    for (const [name, value] of Object.entries(headers)) expect(received?.headers.get(name)).toBe(value);
  });

  // Error-code contract: ambiguous caller intent cannot select the managed identity.
  it.each<Record<string, string>>([
    { authorization: 'Basic caller-credential' },
    { 'x-auth-key': 'incomplete-key' },
    { 'x-auth-key': OAUTH_PLACEHOLDER, 'x-auth-email': 'caller@example.test' },
    { authorization: 'Bearer caller-token', 'x-auth-key': 'key', 'x-auth-email': 'caller@example.test' },
    { authorization: `Bearer ${PLACEHOLDER}` },
  ])('refuses malformed, incomplete, conflicting or wrong-mode caller auth: %j', async headers => {
    const outgoing: Request[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      outgoing.push(input as Request);
      return new Response('must not forward');
    });
    const response = await makeOAuthInterceptor().fetch(new Request('https://api.cloudflare.com/client/v4/user', {
      headers,
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'CF_CREDENTIALS_INVALID' });
    expect(outgoing).toEqual([]);
  });
});

describe('REQ-AGENT-078: Enterprise owner API boundary', () => {
  afterEach(() => vi.restoreAllMocks());

  it('rejects missing JWT authority before owner credential resolution', async () => {
    mockGetValidCredential.mockRejectedValue(new Error('Owner lookup must not precede authorization'));
    const { interceptor } = makeInterceptor({ ownerBucket: 'bound-owner',
      jwtStamping: { mode: 'all', destinations: [] }, jwtAuthority: undefined });
    const response = await interceptor.fetch(new Request('https://api.cloudflare.com/client/v4/accounts'));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'JWT_STAMPING_AUTHORITY_UNAVAILABLE' });
  });

  it.each([false, true])('preserves encoded management resource keys with strict=%s', async strict => {
    mockCredential(FRESH_TOKEN);
    const outgoing: Request[] = [];
    const respond = async (request: Request) => { outgoing.push(request); return new Response('stored value'); };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => respond(input as Request));
    const { interceptor } = makeInterceptor({ ownerBucket: 'bound-owner', strict }, { EGRESS: { fetch: respond } as Fetcher });
    const url = 'https://api.cloudflare.com/client/v4/accounts/owner-account/storage/kv/namespaces/ns/values/folder%2Fkey';
    expect(await (await interceptor.fetch(new Request(url))).text()).toBe('stored value');
    expect(outgoing.map(request => ({ url: request.url, authorization: request.headers.get('authorization') })))
      .toEqual([{ url, authorization: `Bearer ${FRESH_TOKEN}` }]);
  });

  it.each([
    { url: 'http://api.cloudflare.com/client/v4/accounts', status: 403 },
    { url: 'https://api.cloudflare.com:8443/client/v4/accounts', status: 403 },
    { url: 'https://foreign.example/client/v4/accounts', status: 403 },
    { url: 'https://gateway.ai.cloudflare.com/client/v4/accounts', status: 403, code: 'PERSONAL_PI_DENIED' },
    { url: 'https://api.cloudflare.com/client/v4/accounts/acc/%62rowser-rendering/snapshot', status: 403 },
    { url: 'https://api.cloudflare.com/client/v4/accounts', status: 503 },
  ])('validates destination and required binding before unavailable owner lookup: $url', async ({ url, status, code }) => {
    mockGetValidCredential.mockRejectedValue(new Error('Owner lookup must not precede validation'));
    const outgoing: Request[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      outgoing.push(input as Request); return new Response('unsafe direct');
    });
    const { interceptor } = makeInterceptor({ ownerBucket: 'bound-owner' }, { EGRESS: undefined });
    const response = await interceptor.fetch(new Request(url));
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code: code ?? (status === 503 ? 'EGRESS_UNAVAILABLE' : 'CF_API_BLOCKED') });
    expect(outgoing).toEqual([]);
  });

  it.each([false, true])('reuses JWT stamping and hop-header sanitation for owner traffic strict=%s', async strict => {
    mockCredential(FRESH_TOKEN);
    const outgoing: Request[] = [];
    const respond = async (request: Request) => {
      outgoing.push(request);
      return new Response('owner response', { headers: { 'connection': 'close', 'x-result': 'preserved' } });
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async input => respond(input as Request));
    const { interceptor } = makeInterceptor({ ownerBucket: 'bound-owner', strict,
      jwtStamping: { mode: 'list', destinations: ['api.cloudflare.com'] }, jwtAuthority }, {
      EGRESS: { fetch: respond } as Fetcher,
    });
    const response = await interceptor.fetch(new Request('https://api.cloudflare.com/client/v4/accounts', {
      headers: { authorization: `Bearer ${PLACEHOLDER}`, 'cf-access-jwt-assertion': 'spoof', connection: 'close' },
    }));
    expect(await response.text()).toBe('owner response');
    expect(response.headers.get('connection')).toBeNull();
    expect(response.headers.get('x-result')).toBe('preserved');
    expect(outgoing.map(request => ({ authorization: request.headers.get('authorization'),
      access: request.headers.get('cf-access-jwt-assertion'), connection: request.headers.get('connection'),
      redirect: request.redirect }))).toEqual([{ authorization: `Bearer ${FRESH_TOKEN}`,
      access: 'verified.jwt', connection: null, redirect: 'manual' }]);
  });
});

describe('REQ-AGENT-078/REQ-BROWSER-008: Enterprise caller credential precedence', () => {
  beforeEach(() => { mockGetValidCredential.mockRejectedValue(new Error('Owner grant unavailable')); });
  afterEach(() => vi.restoreAllMocks());

  it.each([false, true])('preserves caller auth refusal without owner/admin replay with strict=%s', async strict => {
    const callerHeaders: Record<string, string>[] = [
      { authorization: 'Bearer caller-token' },
      { 'x-auth-key': 'caller-key', 'x-auth-email': 'caller@example.test' },
    ];
    for (const headers of callerHeaders) {
      const direct: Request[] = [];
      const inspected: Request[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
        direct.push(input as Request); return new Response('caller refused', { status: 401 });
      });
      const { interceptor } = makeInterceptor({ strict }, { EGRESS: { fetch: async (request: Request) => {
        inspected.push(request); return new Response('caller refused', { status: 401 });
      } } as Fetcher });
      const url = 'https://api.cloudflare.com/client/v4/accounts/foreign-account/workers/scripts';
      const response = await interceptor.fetch(new Request(url, { method: 'POST', headers, body: 'caller payload' }));
      expect(response.status).toBe(401);
      expect(await response.text()).toBe('caller refused');
      const outgoing = strict ? inspected : direct;
      expect(outgoing.map(request => request.url)).toEqual([url]);
      expect(outgoing[0].redirect).toBe('manual');
      expect(await outgoing[0].text()).toBe('caller payload');
      for (const [name, value] of Object.entries(headers)) expect(outgoing[0].headers.get(name)).toBe(value);
      expect(strict ? direct : inspected).toEqual([]);
    }
  });
});
