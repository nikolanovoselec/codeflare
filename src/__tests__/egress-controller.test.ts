/**
 * REQ-ENTERPRISE-016 / REQ-ENTERPRISE-023 / REQ-ENTERPRISE-026: EgressController — strict Gateway egress proxy.
 *
 * A WorkerEntrypoint the container DO wires as a catch-all when the strict-egress toggle is
 * ON (the DO passes account, bucket, scoped R2 credentials, and strict state via ctx.props,
 * resolved once at wiring). For most hosts it is a transparent proxy (no credential added,
 * caller authorization/cookie/set-cookie preserved) forcing traffic through env.EGRESS. This
 * user's own R2 bucket is the exception: its placeholder Authorization is stripped and the
 * request is RE-SIGNED with that user's bucket-scoped key.
 * WebSocket upgrades are BRIDGED (a fresh WebSocketPair accepted on both ends), not returned
 * as-is. `strict` comes from props (no per-request KV read).
 */
import { createHash } from 'node:crypto';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Env } from '../types';
import type { PersonalPiProps } from '../lib/personal-pi-forwarding';
import type { McpPortalInterceptorProps } from '../mcp-portal-interceptor';
import { mcpPortalFixture, portal, access } from './helpers/mcp-portal-fixture';
import { disconnectMcpPortal } from '../lib/mcp-portal-token';
import { SETUP_KEYS } from '../lib/kv-keys';
import { EgressController } from '../egress-controller';
import type { OperatorPolicy } from '../operators/policy';
import type { JwtStampingAuthority, JwtStampingPolicy } from '../operators/jwt-stamping';
import { pendingRecipient, within } from './helpers/pending-recipient';

const policyLogs = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));
vi.mock('../lib/logger', () => ({
  createLogger: () => ({ ...policyLogs, child: vi.fn() }),
}));

const STRICT_KEY = 'setup:strict_egress';
const jwtAuthority: JwtStampingAuthority = { human: { subject: 'human', email: 'human@example.test',
  issuer: 'https://access.example.test', audiences: ['audience'], issuedAt: Math.floor(Date.now() / 1000) - 10,
  expiresAt: Math.floor(Date.now() / 1000) + 300 }, accessJwt: 'verified.jwt' };
const operatorPolicy: OperatorPolicy = { schemaVersion: 1, networkHosts: ['allowed.example.test'],
  github: { repositories: [], methods: [] }, storage: { readPrefixes: ['inputs/'], writePrefixes: ['outputs/activity/'] },
  inference: { routeIds: [], defaultRouteId: null, reasoningLevels: [], defaultReasoningLevel: null,
    inheritUserDefaults: false } };

function makeController(
  envOverrides: Partial<Env> & { __kv?: Record<string, string> } = {},
  props: {
    accountId?: string;
    mcpPortal?: McpPortalInterceptorProps;
    bucket?: string;
    r2AccessKeyId?: string;
    r2SecretAccessKey?: string;
    resourcePolicy?: 'mutable' | 'immutable' | 'exclusive';
    releaseDigest?: string;
    pathsDigest?: string;
    r2SseDisabled?: boolean;
    strict?: boolean;
    hermesUpload?: { sessionId: string; generation: number };
    operatorPolicy?: OperatorPolicy;
    operatorDispatcherNative?: { activityId: string; generation: number; profileDigest: string; operationId: string };
    operatorNative?: PersonalPiProps['operatorNative'];
    personalPi?: PersonalPiProps['personalPi'];
    operatorSync?: { activityId: string; outputPrefix: string; manifestPrefix: string };
    ownedMultipart?: boolean;
    jwtStamping?: JwtStampingPolicy;
    jwtAuthority?: JwtStampingAuthority;
  } = { accountId: 'acc' },
) {
  const kvStore = envOverrides.__kv ?? { [STRICT_KEY]: 'active' };
  const egressFetch = vi.fn(
    async (_req: Request) =>
      new Response('upstream', {
        status: 200,
        headers: { 'set-cookie': 'sess=abc', connection: 'keep-alive' },
      }),
  );
  const env = {
    ENTERPRISE_MODE: 'active',
    // Deployment-wide credentials must never sign intercepted per-user R2 traffic.
    R2_ACCESS_KEY_ID: 'admin-r2-key',
    R2_SECRET_ACCESS_KEY: 'admin-r2-secret',
    KV: { get: async (k: string) => kvStore[k] ?? null },
    EGRESS: { fetch: egressFetch },
    ...envOverrides,
  } as unknown as Env;
  // Strict and scoped user-bucket values default here unless a test overrides them.
  const ctx = {
    props: {
      strict: true,
      bucket: 'bucket',
      r2AccessKeyId: 'user-r2-key',
      r2SecretAccessKey: 'user-r2-secret',
      ...props,
    },
  } as unknown as ExecutionContext;
  return { controller: new EgressController(ctx, env), egressFetch };
}

it.each([false, true])('REQ-MEM-042 AC6: scoped Hermes upload uses the writer fence (strict %s)', async strict => {
  const owner = 'bucket';
  const writer = { sessionId: 'session1234', generation: 2 };
  const ownKey = `Vault/Memory/Sessions/${writer.sessionId}/global/MEMORY.md`;
  let writes = 0;
  const { controller } = makeController({ R2_ACCOUNT_ID: 'acc', CONTAINER: {
    idFromName: (name: string) => name,
    get: (name: string) => ({ putHermesObject: async (_bucket: string, context: typeof writer, request: Request) => {
      expect(name).toBe(`bucket-owner:${owner}`);
      expect(context).toEqual(writer);
      expect(request.url).toBe(`https://acc.r2.cloudflarestorage.com/${owner}/${ownKey}`);
      expect(request.headers.get('authorization')).toContain('Credential=user-r2-key/');
      expect(await request.text()).toBe('Late local edit');
      writes++;
      return new Response(null, { status: 410 });
    } }),
  } as unknown as Env['CONTAINER'] }, { accountId: 'acc', strict, hermesUpload: writer });
  const put = (key: string, query = '') => controller.fetch(new Request(`https://hermes-r2.internal/${owner}/${key}${query}`, {
    method: 'PUT', body: 'Late local edit',
  }));
  expect((await put(ownKey)).status).toBe(410);
  expect((await put('Vault/Memory/MEMORY.md')).status).toBe(403);
  expect((await put(ownKey.replace(writer.sessionId, 'session5678'))).status).toBe(403);
  expect((await put(ownKey, '?partNumber=1&uploadId=other')).status).toBe(403);
  expect(writes).toBe(1);
});

beforeEach(() => {
  policyLogs.debug.mockClear();
  policyLogs.info.mockClear();
  policyLogs.warn.mockClear();
  policyLogs.error.mockClear();
});

describe('REQ-AGENT-229: strict catch-all portal credential dispatch', () => {
  const portalProps = { bucket: 'owner', portals: [portal] };
  const message = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'synthetic-write' } });
  const request = (url = portal.url) => new Request(url, { method: 'POST', body: message, headers: {
    authorization: 'Bearer codeflare-mcp-portal', accept: 'application/json, text/event-stream',
    'content-type': 'application/json', 'mcp-session-id': 'session', 'mcp-protocol-version': '2025-03-26',
    'last-event-id': 'resume', cookie: 'agent-cookie', 'cf-access-jwt-assertion': 'forged-access',
    'x-codeflare-owner': 'foreign', 'x-api-key': 'agent-key', host: 'foreign.example',
  } });

  it('REQ-AGENT-229 AC1: catch-all stamps only the parent owner grant and preserves MCP wire outcomes', async () => {
    const f = await mcpPortalFixture(); await f.begin(); await f.finish();
    const destinations: string[] = [];
    const { controller } = makeController({ ...f.env, EGRESS: { fetch: async (outgoing: Request) => {
      destinations.push(outgoing.url);
      expect(outgoing.headers.get('authorization')).toBe(`Bearer ${access}`);
      for (const header of ['cookie', 'cf-access-jwt-assertion', 'x-codeflare-owner', 'x-api-key', 'host']) {
        expect(outgoing.headers.has(header)).toBe(false);
      }
      expect(outgoing.method).toBe('POST'); expect(await outgoing.text()).toBe(message);
      expect(outgoing.redirect).toBe('manual');
      expect(outgoing.headers.get('accept')).toBe('application/json, text/event-stream');
      expect(outgoing.headers.get('content-type')).toBe('application/json');
      expect(outgoing.headers.get('mcp-session-id')).toBe('session');
      expect(outgoing.headers.get('mcp-protocol-version')).toBe('2025-03-26');
      expect(outgoing.headers.get('last-event-id')).toBe('resume');
      return new Response('original upstream denial', { status: 401, headers: {
        'WWW-Authenticate': 'Bearer resource_metadata="https://portal.example/.well-known/oauth-protected-resource"',
        'Set-Cookie': 'must-not-enter-container=true',
      } });
    } } as unknown as Fetcher }, { mcpPortal: portalProps, bucket: 'different-r2-bucket' });
    const response = await controller.fetch(request());
    expect(destinations).toEqual([portal.url]); expect(response.status).toBe(401);
    expect(await response.text()).toBe('original upstream denial');
    expect(response.headers.get('WWW-Authenticate')).toContain('portal.example');
    expect(response.headers.has('Set-Cookie')).toBe(false);
  });

  it.each(['path', 'query', 'port', 'removed', 'changed', 'missing', 'disconnected', 'expired',
    'wrong-owner', 'operator-flag', 'operator-policy', 'operator-sync', 'no-gateway', 'not-strict', 'ssrf', 'native-dispatcher', 'jwt', 'r2'] as const)(
    'REQ-AGENT-229 AC2: catch-all denies %s without a protected send', async kind => {
      const f = await mcpPortalFixture();
      if (kind === 'expired') { f.expiry(1); f.rejectRefresh(); }
      if (kind !== 'missing') { await f.begin(); await f.finish(); }
      if (kind === 'disconnected') await disconnectMcpPortal(f.env, 'owner', portal, f.send);
      if (kind === 'removed') await f.kv.put(SETUP_KEYS.MCP_PORTALS, '[]');
      if (kind === 'changed') await f.kv.put(SETUP_KEYS.MCP_PORTALS, JSON.stringify([{ ...portal, url: 'https://portal.example/new' }]));
      const expiredAt = Date.now() + 120_000;
      const clock = kind === 'expired' ? vi.spyOn(Date, 'now').mockReturnValue(expiredAt) : undefined;
      const destinations: string[] = [];
      const direct = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        // Expired grants may attempt existing OAuth maintenance, never MCP replay.
        const outgoing = new Request(input, init);
        if (kind === 'expired' && new URL(outgoing.url).pathname === '/token') return f.send(outgoing);
        destinations.push(outgoing.url); return new Response('unexpected direct send');
      });
      try {
        const url = kind === 'path' ? 'https://portal.example/other'
          : kind === 'query' ? `${portal.url}&unexpected=1`
          : kind === 'port' ? portal.url.replace('portal.example', 'portal.example:8443')
          : kind === 'ssrf' ? 'https://127.0.0.1/mcp'
          : kind === 'r2' ? 'https://acc.r2.cloudflarestorage.com/foreign-bucket/mcp' : portal.url;
        const { controller } = makeController({ ...f.env,
          EGRESS: kind === 'no-gateway' ? undefined : { fetch: async (outgoing: Request) => {
            destinations.push(outgoing.url); return new Response('unexpected Gateway send');
          } } as unknown as Fetcher,
        }, { mcpPortal: { ...portalProps, bucket: kind === 'wrong-owner' ? 'other' : 'owner',
          ...(kind === 'operator-flag' ? { operator: true } : {}),
          ...(['ssrf', 'r2'].includes(kind) ? { portals: [{ ...portal, url }] } : {}),
        }, ...(kind === 'operator-policy' ? { operatorPolicy: { ...operatorPolicy, networkHosts: ['portal.example'] } } : {}),
        ...(kind === 'operator-sync' ? { operatorSync: { activityId: 'activity', outputPrefix: 'outputs/', manifestPrefix: 'manifest/' } } : {}),
        ...(kind === 'not-strict' ? { strict: false } : {}),
        ...(kind === 'r2' ? { accountId: 'acc' } : {}),
        ...(kind === 'jwt' ? { jwtStamping: { mode: 'list' as const, destinations: ['portal.example'] } } : {}),
        ...(kind === 'native-dispatcher' ? { operatorDispatcherNative: {
          activityId: 'activity', generation: 1, profileDigest: 'a'.repeat(64), operationId: `model-${'a'.repeat(64)}`,
        } } : {}) });
        expect((await controller.fetch(request(url))).status).toBe(
          ['no-gateway', 'not-strict'].includes(kind) ? 503
            : ['missing', 'disconnected', 'expired', 'wrong-owner'].includes(kind) ? 401 : 403);
        expect(destinations).toEqual([]);
      } finally { direct.mockRestore(); clock?.mockRestore(); }
    });

  it('REQ-AGENT-229 AC4: catch-all streams downstream authorization context and preserves cancellation', async () => {
    const f = await mcpPortalFixture(); await f.begin(); await f.finish();
    let cancellation: unknown;
    const chunk = 'data: {"authorization_url":"https://portal.example/downstream?context=same-grant"}\n\n';
    const { controller } = makeController({ ...f.env, EGRESS: { fetch: async () => new Response(new ReadableStream({
      start(stream) { stream.enqueue(new TextEncoder().encode(chunk)); },
      cancel(reason) { cancellation = reason; },
    }), { status: 202, headers: { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'session' } }) } as unknown as Fetcher },
    { mcpPortal: portalProps });
    const response = await controller.fetch(request());
    expect(response.status).toBe(202); expect(response.headers.get('Content-Type')).toBe('text/event-stream');
    expect(response.headers.get('Mcp-Session-Id')).toBe('session');
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(chunk);
    await reader.cancel('owner-cancelled'); expect(cancellation).toBe('owner-cancelled');
  });

  it('REQ-AGENT-229 AC5: catch-all never replays uncertain MCP writes or follows redirects', async () => {
    const f = await mcpPortalFixture(); await f.begin(); await f.finish();
    const effects: string[] = [];
    const { controller } = makeController({ ...f.env, EGRESS: { fetch: async (outgoing: Request) => {
      expect(outgoing.redirect).toBe('manual');
      effects.push((await outgoing.json() as { method: string }).method);
      throw Error('response lost after mutation');
    } } as unknown as Fetcher }, { mcpPortal: portalProps });
    expect((await controller.fetch(request())).status).toBe(502);
    expect(effects).toEqual(['tools/call']);
    const redirecting = makeController({ ...f.env, EGRESS: { fetch: async () => new Response(null, {
      status: 307, headers: { Location: 'https://foreign.example/mcp' },
    }) } as unknown as Fetcher }, { mcpPortal: portalProps });
    const response = await redirecting.controller.fetch(request());
    expect(response.status).toBe(502); expect(response.headers.has('Location')).toBe(false);
  });

  it('REQ-AGENT-229 AC2: unrelated URL and forged Host retain ordinary auth without owner lookup', async () => {
    const f = await mcpPortalFixture(); await f.begin(); await f.finish();
    const { controller } = makeController({ ...f.env, KV: { get: async () => {
      throw Error('Unrelated egress must not read MCP configuration or grants');
    } } as unknown as KVNamespace, EGRESS: { fetch: async (outgoing: Request) => {
      expect(outgoing.url).toBe('https://unrelated.example/mcp');
      expect(outgoing.headers.get('authorization')).toBe('Bearer ordinary-caller');
      expect(outgoing.headers.get('cookie')).toBe('ordinary-cookie');
      expect(await outgoing.text()).toBe('ordinary-body');
      return new Response('ordinary-response', { status: 201, headers: { 'Set-Cookie': 'ordinary-upstream' } });
    } } as unknown as Fetcher }, { mcpPortal: portalProps });
    const response = await controller.fetch(new Request('https://unrelated.example/mcp', { method: 'POST',
      body: 'ordinary-body', headers: { host: 'portal.example', authorization: 'Bearer ordinary-caller', cookie: 'ordinary-cookie' } }));
    expect(response.status).toBe(201); expect(await response.text()).toBe('ordinary-response');
    expect(response.headers.get('Set-Cookie')).toBe('ordinary-upstream');
  });
});

describe('REQ-OPERATOR-007/047: Activity-bound Dispatcher native egress', () => {
  const scope = { activityId: 'native-activity', operationId: `model-${'c'.repeat(64)}`, generation: 4, profileDigest: 'a'.repeat(64) };
  const selection = { source: 'pi-native', provider: 'openai-codex', model: 'gpt-6.1-sol',
    api: 'openai-codex-responses', reasoningLevel: 'low', profileDigest: scope.profileDigest };
  const url = 'https://chatgpt.com/backend-api/codex/responses';
  it('uses strict Gateway without a container and preserves private error bytes for Activity commitment', async () => {
    const destinations: string[] = [];
    const privateError = JSON.stringify({ error: { code: 'invalid_api_key', message: 'private-provider-detail' } });
    let forwarded: Request | undefined;
    const { controller } = makeController({
      OPERATOR_ACTIVITY: { getByName: () => ({ dispatcherModelEgressCurrent: async () => selection }) } as never,
      EGRESS: { fetch: async (request: Request) => { destinations.push(request.url); forwarded = request;
        return new Response(privateError, { status: 401 }); } } as unknown as Fetcher,
    }, { operatorDispatcherNative: scope });
    const response = await controller.fetch(new Request(url, { method: 'POST', body: 'opaque actor-inspected bytes',
      headers: { authorization: 'Bearer private-native-auth', 'chatgpt-account-id': 'private-account',
        'x-codeflare-native-inference': 'private-handle', 'cf-access-jwt-assertion': 'must-strip' } }));
    expect(response.status).toBe(401);
    expect(await response.text()).toBe(privateError);
    expect(destinations).toEqual([url]);
    expect(forwarded?.headers.get('authorization')).toBe('Bearer private-native-auth');
    expect(forwarded?.headers.get('chatgpt-account-id')).toBe('private-account');
    expect(forwarded?.headers.get('x-codeflare-native-inference')).toBeNull();
    expect(forwarded?.headers.get('cf-access-jwt-assertion')).toBeNull();
    expect(await forwarded?.text()).toBe('opaque actor-inspected bytes');
    expect(forwarded?.redirect).toBe('manual');
  });
  it.each(['revoked', 'foreign-profile', 'unrelated-destination', 'websocket', 'missing-gateway'] as const)(
    'denies %s without a protected send or global-fetch fallback', async denied => {
      const destinations: string[] = [];
      const direct = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
        destinations.push(String(input)); return new Response('unexpected direct send');
      });
      try {
        const { controller } = makeController({
          OPERATOR_ACTIVITY: { getByName: () => ({ dispatcherModelEgressCurrent: async () => denied === 'revoked'
            ? null : { ...selection, profileDigest: denied === 'foreign-profile' ? 'b'.repeat(64) : scope.profileDigest } }) } as never,
          EGRESS: denied === 'missing-gateway' ? undefined : { fetch: async (request: Request) => {
            destinations.push(request.url); return new Response('unexpected send'); } } as unknown as Fetcher,
        }, { operatorDispatcherNative: scope });
        const response = await controller.fetch(new Request(denied === 'unrelated-destination'
          ? 'https://example.test/unrelated' : url, { method: 'POST', body: '{}',
          ...(denied === 'websocket' ? { headers: { upgrade: 'websocket' } } : {}) }));
        expect(response.status).toBe(denied === 'missing-gateway' ? 503 : 403);
        expect(destinations).toEqual([]);
      } finally { direct.mockRestore(); }
    });
  it('discards a private upstream response when Activity authority changes during the send', async () => {
    let active = true;
    let cancelled = false;
    const { controller } = makeController({
      OPERATOR_ACTIVITY: { getByName: () => ({ dispatcherModelEgressCurrent: async () => active ? selection : null }) } as never,
      EGRESS: { fetch: async () => { active = false;
        return new Response(new ReadableStream({ cancel() { cancelled = true; } })); } } as unknown as Fetcher,
    }, { operatorDispatcherNative: scope });
    const response = await controller.fetch(new Request(url, { method: 'POST', body: '{}' }));
    expect(response.status).toBe(403);
    expect(cancelled).toBe(true);
  });
});

describe('REQ-OPERATOR-047: Conductor native egress retains only structured safe auth evidence', () => {
  it.each([{ status: 401, coded: true }, { status: 403, coded: true },
    { status: 401, coded: false }, { status: 403, coded: false }])(
    'HTTP $status coded=$coded never exposes private provider errors or infers login from status', async ({ status, coded }) => {
      const kv = { [STRICT_KEY]: 'active', [SETUP_KEYS.ENTERPRISE_ACCESS_GROUP]: 'native-group',
        [SETUP_KEYS.GROUP_ROUTING]: JSON.stringify({ 'native-group': { routes: [], defaultRoute: '', reasoning: 'off',
          allowPersonalPiProviders: true, piDefaultSource: 'pi-native' } }),
        [SETUP_KEYS.REASONING_CONFIGURATION]: JSON.stringify({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: {},
          fallbackRouting: { enabled: false } }) };
      const destinations: string[] = [];
      const { controller } = makeController({ __kv: kv,
        CONTAINER: { getByName: () => ({ getPersonalPiSession: async () => ({ generation: 1, groups: ['native-group'] }) }) } as never,
        EGRESS: { fetch: async (request: Request) => { destinations.push(request.url);
          return Response.json({ error: { code: coded ? 'invalid_api_key' : 'unrelated_failure',
            message: 'private-upstream-detail synthetic-native-access' } }, { status }); } } as unknown as Fetcher,
      }, { personalPi: { bucket: 'owner-bucket', sessionId: 'nativesession', user: 'owner@example.test', generation: 1 },
        operatorPolicy: { ...operatorPolicy, inference: { ...operatorPolicy.inference,
          allowedSources: ['pi-native'], reasoningLevels: ['low'] } },
        operatorNative: { provider: 'openai-codex', model: 'gpt-6.1-sol', api: 'openai-codex-responses', reasoningLevel: 'low', binding: {
          ownerKey: 'a'.repeat(64), activityId: 'native-activity', sessionId: 'nativesession', generation: 1,
          profileDigest: 'b'.repeat(64), selectionDigest: 'c'.repeat(64), deadline: Date.now() + 60_000 } } });
      // The SDK's Codex endpoint, not the generic Responses suffix, is allowed.
      const wrongPath = await controller.fetch(new Request('https://chatgpt.com/backend-api/responses', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer synthetic-native-access' },
        body: JSON.stringify({ model: 'gpt-6.1-sol', reasoning: { effort: 'low' } }),
      }));
      expect(wrongPath.status).toBe(403);
      expect(await wrongPath.json()).not.toHaveProperty('authFailure');
      expect(destinations).toEqual([]);
      const response = await controller.fetch(new Request('https://chatgpt.com/backend-api/codex/responses', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer synthetic-native-access' },
        body: JSON.stringify({ model: 'gpt-6.1-sol', reasoning: { effort: 'low' } }),
      }));
      expect(response.status).toBe(status);
      expect(destinations).toEqual(['https://chatgpt.com/backend-api/codex/responses']);
      const value = await response.json() as { authFailure?: unknown };
      expect(value.authFailure).toEqual(coded ? { code: 'PI_LOGIN_REQUIRED', reason: 'rejected', provider: 'openai-codex' } : undefined);
      expect(JSON.stringify(value)).not.toMatch(/private-upstream-detail|synthetic-native-access/);
    });
});

describe('REQ-OPERATOR-047: protected egress cancellation continuity', () => {
  it.each(['EGRESS', 'JWT EGRESS', 'account-scoped direct'])(
    'REQ-OPERATOR-047: AC2 %s egress preserves effective cancellation without changing transport policy', async path => {
      const recipient = pendingRecipient(); const controller = new AbortController();
      const direct = path === 'account-scoped direct'; const stamped = path === 'JWT EGRESS';
      const gatewayUrls: string[] = []; const directUrls: string[] = [];
      const directFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(input => {
        const request = input as Request; directUrls.push(request.url); return recipient.fetch(request);
      });
      const egress = { fetch: (request: Request) => { gatewayUrls.push(request.url); return recipient.fetch(request); } };
      const { controller: transport } = makeController({ EGRESS: egress as Fetcher }, { accountId: 'acc',
        ...(!direct ? { operatorPolicy } : {}),
        ...(stamped ? { jwtStamping: { mode: 'list' as const, destinations: ['allowed.example.test'] }, jwtAuthority } : {}),
      });
      const url = direct ? 'https://api.cloudflare.com/client/v4/accounts/acc/workers/scripts' : 'https://allowed.example.test/path';
      const result = transport.fetch(new Request(url, { method: 'POST', body: 'streamed input', signal: controller.signal,
        headers: { authorization: 'Bearer specialized', connection: 'keep-alive',
          ...(stamped ? { 'cf-access-jwt-assertion': 'spoof' } : {}) } }));
      try {
        const forwarded = await within(recipient.entered, 'egress recipient entry'); controller.abort();
        await expect.poll(recipient.aborted, { timeout: 300 }).toBe(true);
        const response = await within(result, 'egress abort response');
        expect(response.status).toBe(502);
        expect(await response.json()).toMatchObject({ code: 'EGRESS_FETCH_FAILED' });
        expect(forwarded.headers.get('authorization')).toBe('Bearer specialized');
        expect(forwarded.headers.get('cf-access-jwt-assertion')).toBe(stamped ? 'verified.jwt' : null);
        expect(forwarded.headers.has('connection')).toBe(false);
        expect(forwarded.redirect).toBe('manual');
        // Observable transport isolation, paired with the refusal: no Gateway bypass or replacement.
        expect({ gatewayUrls, directUrls }).toEqual(direct ? { gatewayUrls: [], directUrls: [url] } : { gatewayUrls: [url], directUrls: [] });
      } finally {
        controller.abort(); recipient.release(); await within(result, 'egress cleanup').catch(() => undefined); directFetch.mockRestore();
      }
    });
});

describe('REQ-OPERATOR-019: verified Access stamping in generic egress', () => {
  it('stamps an eligible request after network authorization while preserving Authorization', async () => {
    const { controller, egressFetch } = makeController({}, { accountId: 'acc', operatorPolicy,
      jwtStamping: { mode: 'list', destinations: ['allowed.example.test'] }, jwtAuthority });
    const response = await controller.fetch(new Request('https://allowed.example.test/path', {
      headers: { authorization: 'Bearer specialized', 'cf-access-jwt-assertion': 'spoof' },
    }));
    expect(response.status).toBe(200);
    const forwarded = egressFetch.mock.calls[0][0] as Request;
    expect(forwarded.headers.get('cf-access-jwt-assertion')).toBe('verified.jwt');
    expect(forwarded.headers.get('authorization')).toBe('Bearer specialized');
  });

  it('strips spoofed assertions when stamping is Off', async () => {
    const { controller, egressFetch } = makeController({}, { accountId: 'acc', operatorPolicy,
      jwtStamping: { mode: 'off', destinations: [] }, jwtAuthority });
    expect((await controller.fetch(new Request('https://allowed.example.test/path', {
      headers: { 'cf-access-jwt-assertion': 'spoof' },
    }))).status).toBe(200);
    expect((egressFetch.mock.calls[0][0] as Request).headers.get('cf-access-jwt-assertion')).toBeNull();
  });
});

describe('REQ-OPERATOR-004: operator restrictions precede egress and R2 credentials', () => {
  it('denies undeclared general egress and specialized GitHub without forwarding', async () => {
    for (const url of ['https://denied.example.test/path', 'https://api.github.com/repos/octo/repo']) {
      const { controller, egressFetch } = makeController({}, { accountId: 'acc', operatorPolicy });
      const response = await controller.fetch(new Request(url));
      expect(response.status).toBe(403);
      expect((await response.json() as { code?: string }).code).toBe('OPERATOR_EGRESS_DENIED');
      expect(egressFetch).not.toHaveBeenCalled();
    }
  });

  it('forwards declared general egress through the existing Gateway path', async () => {
    const { controller, egressFetch } = makeController({}, { accountId: 'acc', operatorPolicy });
    expect((await controller.fetch(new Request('https://allowed.example.test/path'))).status).toBe(200);
    expect(egressFetch).toHaveBeenCalledTimes(1);
  });

  it('asks the parent activity before writing an owned sync operation and denies sealed writes before signing', async () => {
    const authorizeSyncWrite = vi.fn(async () => ({ ok: false as const, reason: 'sealed' as const }));
    const activityNamespace = { getByName: vi.fn(() => ({ authorizeSyncWrite })) };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('r2', { status: 200 }));
    try {
      const { controller } = makeController({ OPERATOR_ACTIVITY: activityNamespace as never }, {
        accountId: 'acc', operatorPolicy: { ...operatorPolicy,
          storage: { ...operatorPolicy.storage, writePrefixes: ['outputs/activity/'] } },
        operatorSync: { activityId: 'activity', outputPrefix: 'outputs/activity/',
          manifestPrefix: '.codeflare/operators/activity/' },
      });
      const response = await controller.fetch(new Request(
        'https://acc.r2.cloudflarestorage.com/bucket/outputs/activity/report.txt',
        { method: 'PUT', body: 'late', headers: { 'x-codeflare-operator-sync-operation': 'sync-1' } },
      ));
      expect(response.status).toBe(403);
      expect((await response.json() as { code?: string }).code).toBe('OPERATOR_SYNC_SEALED');
      expect(activityNamespace.getByName).toHaveBeenCalledWith('activity');
      expect(authorizeSyncWrite).toHaveBeenCalledWith('sync-1', 'outputs/activity/report.txt');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally { fetchSpy.mockRestore(); }
  });

  it('authorizes exact visible and private sync writes with parent-owned SSE-C before signing', async () => {
    const authorizeSyncWrite = vi.fn(async () => ({ ok: true as const }));
    const activityNamespace = { getByName: vi.fn(() => ({ authorizeSyncWrite })) };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('r2', { status: 200 }));
    const operatorSync = { activityId: 'activity', outputPrefix: 'Operators/',
      manifestPrefix: '.codeflare/operators/activity/' };
    const encryptionKey = btoa('a'.repeat(32));
    try {
      for (const key of ['Operators/Gate%201/report.txt', '.codeflare/operators/activity/sync-1/manifest.json']) {
        const { controller } = makeController({ OPERATOR_ACTIVITY: activityNamespace as never,
          ENCRYPTION_KEY: encryptionKey }, {
          accountId: 'acc', operatorPolicy: { ...operatorPolicy, storage: { readPrefixes: [], writePrefixes: [] } },
          operatorSync, r2SseDisabled: false,
        });
        const response = await controller.fetch(new Request(`https://acc.r2.cloudflarestorage.com/bucket/${key}`, {
          method: 'PUT', body: 'value', headers: {
            'x-codeflare-operator-sync-operation': 'sync-1',
            'x-amz-server-side-encryption-customer-algorithm': 'spoof',
            'x-amz-server-side-encryption-customer-key': 'spoof',
            'x-amz-server-side-encryption-customer-key-md5': 'spoof',
          },
        }));
        expect(response.status).toBe(200);
      }
      expect(authorizeSyncWrite).toHaveBeenNthCalledWith(1, 'sync-1', 'Operators/Gate 1/report.txt');
      expect(authorizeSyncWrite).toHaveBeenNthCalledWith(2, 'sync-1', '.codeflare/operators/activity/sync-1/manifest.json');
      for (const call of fetchSpy.mock.calls) {
        const request = call[0] as Request;
        expect(request.headers.get('x-codeflare-operator-sync-operation')).toBeNull();
        expect(request.headers.get('x-amz-server-side-encryption-customer-algorithm')).toBe('AES256');
        expect(request.headers.get('x-amz-server-side-encryption-customer-key')).toBe(encryptionKey);
        expect(request.headers.get('x-amz-server-side-encryption-customer-key-md5')).not.toBe('spoof');
        expect(request.headers.get('authorization')).toContain(
          'x-amz-server-side-encryption-customer-algorithm;x-amz-server-side-encryption-customer-key;'
          + 'x-amz-server-side-encryption-customer-key-md5',
        );
      }

      for (const value of [null, '../spoof']) {
        const headers = value === null ? undefined : { 'x-codeflare-operator-sync-operation': value };
        const { controller } = makeController({ OPERATOR_ACTIVITY: activityNamespace as never }, {
          accountId: 'acc', operatorPolicy, operatorSync,
        });
        const denied = await controller.fetch(new Request(
          'https://acc.r2.cloudflarestorage.com/bucket/Operators/Gate%201/report.txt',
          { method: 'PUT', body: 'value', headers },
        ));
        expect(denied.status).toBe(403);
        expect((await denied.json() as { code?: string }).code).toBe('OPERATOR_SYNC_SCOPE_DENIED');
      }
      expect(authorizeSyncWrite).toHaveBeenCalledTimes(2);
    } finally { fetchSpy.mockRestore(); }
  });

  it('enforces read/write and destructive operation scopes before R2 signing', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('r2', { status: 200 }));
    const cases = [
      [new Request('https://acc.r2.cloudflarestorage.com/bucket/inputs/file.txt'), 200],
      [new Request('https://acc.r2.cloudflarestorage.com/bucket/outputs/activity/result.txt', { method: 'PUT', body: 'ok' }), 200],
      [new Request('https://acc.r2.cloudflarestorage.com/bucket/outputs/activity/result.txt'), 403],
      [new Request('https://acc.r2.cloudflarestorage.com/bucket/inputs/file.txt', { method: 'PUT', body: 'bad' }), 403],
      [new Request('https://acc.r2.cloudflarestorage.com/bucket/outputs/activity/result.txt', { method: 'DELETE' }), 403],
    ] as const;
    try {
      for (const [request, status] of cases) {
        const { controller } = makeController({}, { accountId: 'acc', operatorPolicy });
        expect((await controller.fetch(request)).status).toBe(status);
      }
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally { fetchSpy.mockRestore(); }
  });
});

describe('REQ-ENTERPRISE-016: EgressController fail-closed guards', () => {
  it('returns 403 EGRESS_TARGET_BLOCKED for an SSRF target and never forwards', async () => {
    const { controller, egressFetch } = makeController();
    const res = await controller.fetch(new Request('https://169.254.169.254/latest/meta-data'));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code?: string }).code).toBe('EGRESS_TARGET_BLOCKED');
    expect(egressFetch).not.toHaveBeenCalled();
  });

  it('returns 503 EGRESS_UNAVAILABLE when strict is ON but EGRESS is unbound', async () => {
    const { controller } = makeController({ EGRESS: undefined } as Partial<Env>);
    const res = await controller.fetch(new Request('https://example.com/'));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code?: string }).code).toBe('EGRESS_UNAVAILABLE');
  });

  it('reads strict from props (not KV): 503 EGRESS_NOT_CONFIGURED when props.strict is false, and never reads KV', async () => {
    const kvGet = vi.fn(async () => 'active'); // KV would say active — the controller must ignore it
    const env = { ENTERPRISE_MODE: 'active', KV: { get: kvGet }, EGRESS: { fetch: vi.fn() } } as unknown as Env;
    const controller = new EgressController(
      { props: { accountId: 'acc', strict: false } } as unknown as ExecutionContext,
      env,
    );
    const res = await controller.fetch(new Request('https://example.com/'));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code?: string }).code).toBe('EGRESS_NOT_CONFIGURED');
    expect(kvGet).not.toHaveBeenCalled();
  });
});

describe('REQ-ENTERPRISE-029: protected own-R2 enforcement', () => {
  async function protectedFixture(digestCharacter = 'd') {
    const releaseDigest = digestCharacter.repeat(64);
    const value = {
      schemaVersion: 1,
      releaseDigest,
      resourcePolicy: 'immutable',
      paths: ['.codeflare/managed-extensions.json', '.codeflare/managed-paths.json'],
      resourceRoots: [],
    } as const;
    const bytes = new TextEncoder().encode(`${JSON.stringify(value)}\n`);
    const pathsDigest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
      .map(byte => byte.toString(16).padStart(2, '0')).join('');
    return { releaseDigest, pathsDigest, bytes };
  }

  it('loads policy with scoped credentials and denies protected mutation before user forwarding', async () => {
    const fixture = await protectedFixture();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = input as Request;
      if (request.url.endsWith('/bucket/.codeflare/managed-paths.json')) return new Response(fixture.bytes, { status: 200 });
      return new Response('unexpected user forward', { status: 200 });
    });
    const { controller, egressFetch } = makeController({ R2_ACCOUNT_ID: 'acc' }, {
      accountId: 'acc', bucket: 'bucket', resourcePolicy: 'immutable',
      releaseDigest: fixture.releaseDigest, pathsDigest: fixture.pathsDigest,
    });

    const response = await controller.fetch(new Request('https://acc.r2.cloudflarestorage.com/bucket/.codeflare/managed-paths.json', { method: 'DELETE' }));

    expect(response.status).toBe(403);
    expect(await response.text()).toContain('<Code>AccessDenied</Code>');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const policyRequest = fetchSpy.mock.calls[0][0] as Request;
    expect(policyRequest.headers.get('authorization')).toContain('Credential=user-r2-key/');
    expect(policyRequest.headers.get('authorization')).not.toContain('admin-r2-key');
    expect(egressFetch).not.toHaveBeenCalled();
    expect(policyLogs.warn).toHaveBeenCalledWith('Managed R2 policy decision', expect.objectContaining({
      operation: 'delete-object',
      policyDigest: fixture.pathsDigest.slice(0, 12),
      pathHash: expect.stringMatching(/^[0-9a-f]{12}$/),
      bucketHash: expect.stringMatching(/^[0-9a-f]{12}$/),
      requestId: expect.any(String),
      reason: 'access-denied',
    }));
    const denialLog = policyLogs.warn.mock.calls.at(-1)?.[1] as Record<string, unknown>;
    expect(Object.keys(denialLog).sort()).toEqual([
      'bucketHash', 'operation', 'pathHash', 'policyDigest', 'reason', 'requestId',
    ]);
    expect(JSON.stringify(policyLogs.warn.mock.calls)).not.toContain('managed-paths.json');
    fetchSpy.mockRestore();
  });

  it('managed protection still denies an operator-authorized write while an adjacent write succeeds', async () => {
    const fixture = await protectedFixture('e');
    const writes: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const outgoing = input as Request;
      if (outgoing.method === 'GET' && outgoing.url.endsWith('/.codeflare/managed-paths.json')) {
        return new Response(fixture.bytes);
      }
      writes.push(outgoing.url);
      return new Response('stored');
    });
    try {
      const { controller } = makeController({ R2_ACCOUNT_ID: 'acc' }, {
        accountId: 'acc', bucket: 'bucket', resourcePolicy: 'immutable',
        releaseDigest: fixture.releaseDigest, pathsDigest: fixture.pathsDigest,
        operatorPolicy: { ...operatorPolicy, storage: { readPrefixes: [], writePrefixes: ['.codeflare/', 'Vault/'] } },
      });
      const denied = await controller.fetch(new Request('https://acc.r2.cloudflarestorage.com/bucket/.codeflare/managed-extensions.json', {
        method: 'PUT', body: 'protected overwrite',
      }));
      expect(denied.status).toBe(403);
      expect(await denied.text()).toContain('<Code>AccessDenied</Code>');
      expect(writes).toEqual([]);
      const allowed = await controller.fetch(new Request('https://acc.r2.cloudflarestorage.com/bucket/Vault/personal.md', {
        method: 'PUT', body: 'ordinary note',
      }));
      expect(allowed.status).toBe(200);
      expect(await allowed.text()).toBe('stored');
      expect(writes).toEqual(['https://acc.r2.cloudflarestorage.com/bucket/Vault/personal.md']);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('signs approved adjacent mutation only with the scoped user key', async () => {
    const fixture = await protectedFixture();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const request = input as Request;
      if (request.url.endsWith('/bucket/.codeflare/managed-paths.json')) return new Response(fixture.bytes, { status: 200 });
      return new Response('stored', { status: 200 });
    });
    const { controller } = makeController({ R2_ACCOUNT_ID: 'acc' }, {
      accountId: 'acc', bucket: 'bucket', resourcePolicy: 'immutable',
      releaseDigest: fixture.releaseDigest, pathsDigest: fixture.pathsDigest,
    });

    const response = await controller.fetch(new Request('https://acc.r2.cloudflarestorage.com/bucket/Vault/personal.md', { method: 'PUT', body: 'ok' }));

    expect(response.status).toBe(200);
    expect(policyLogs.debug).toHaveBeenCalledWith('Managed R2 policy decision', expect.objectContaining({
      operation: 'put-object', reason: 'allowed',
    }));
    expect(JSON.stringify(policyLogs.debug.mock.calls)).not.toContain('Vault/personal.md');
    const userRequest = fetchSpy.mock.calls.map(call => call[0] as Request).find(request => request.url.endsWith('/Vault/personal.md'))!;
    expect(userRequest.headers.get('authorization')).toContain('Credential=user-r2-key/');
    expect(userRequest.headers.get('authorization')).not.toContain('admin-r2-key');
    fetchSpy.mockRestore();
  });

  it('rejects a mismatched policy despite forged caller identity before protected object access', async () => {
    const fixture = await protectedFixture('f');
    const protectedReads: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input as Request;
      if (request.url.endsWith('/bucket/.codeflare/managed-paths.json')) return new Response(fixture.bytes);
      protectedReads.push(request.url);
      return new Response('protected object must never be returned');
    });
    try {
      const { controller, egressFetch } = makeController({ R2_ACCOUNT_ID: 'acc' }, {
        accountId: 'acc', bucket: 'bucket', resourcePolicy: 'immutable',
        releaseDigest: 'a'.repeat(64), pathsDigest: fixture.pathsDigest,
      });
      const response = await controller.fetch(new Request('https://acc.r2.cloudflarestorage.com/bucket/.codeflare/managed-extensions.json', {
        headers: { 'x-codeflare-owner': 'other-owner', 'x-codeflare-bucket': 'other-bucket',
          'x-codeflare-release-digest': fixture.releaseDigest },
      }));
      expect(response.status).toBe(503);
      expect(await response.text()).toContain('<Code>ServiceUnavailable</Code>');
      expect(protectedReads).toEqual([]);
      expect(egressFetch).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('returns S3 503 and never forwards mutation when policy loading fails', async () => {
    const fixture = await protectedFixture('c');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('missing', { status: 404 }));
    const { controller } = makeController({ R2_ACCOUNT_ID: 'acc' }, {
      accountId: 'acc', bucket: 'bucket', resourcePolicy: 'immutable',
      releaseDigest: fixture.releaseDigest, pathsDigest: fixture.pathsDigest,
    });

    const response = await controller.fetch(new Request('https://acc.r2.cloudflarestorage.com/bucket/Vault/personal.md', { method: 'PUT', body: 'ok' }));

    expect(response.status).toBe(503);
    expect(await response.text()).toContain('<Code>ServiceUnavailable</Code>');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(policyLogs.warn).toHaveBeenCalledWith('Managed R2 policy decision', expect.objectContaining({
      operation: 'put-object', reason: 'policy-unavailable', requestId: expect.any(String),
    }));
    expect(JSON.stringify(policyLogs.warn.mock.calls)).not.toContain('Vault/personal.md');
    fetchSpy.mockRestore();
  });
});

describe('REQ-ENTERPRISE-016 / AD86: EgressController account-scoped exemption (own account direct, all else Gateway) / REQ-ENTERPRISE-026', () => {
  it('forwards THIS account R2 DIRECT via global fetch — never env.EGRESS', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('r2', { status: 200 }));
    const { controller, egressFetch } = makeController({}, { accountId: 'acc' });
    const res = await controller.fetch(new Request('https://acc.r2.cloudflarestorage.com/bucket/key'));
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalled();
    expect(egressFetch).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('re-signs the bound bucket with scoped credentials and trusted parent SSE-C while preserving streaming', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('r2', { status: 200 }));
    const encryptionKey = btoa('a'.repeat(32));
    const encryptionKeyMd5 = createHash('md5').update(new TextEncoder().encode('a'.repeat(32))).digest('base64');
    const { controller, egressFetch } = makeController({ ENCRYPTION_KEY: encryptionKey }, { accountId: 'acc' });
    await controller.fetch(
      new Request('https://acc.r2.cloudflarestorage.com/bucket/key', {
        method: 'PUT',
        headers: {
          authorization: 'AWS4-HMAC-SHA256 Credential=PLACEHOLDER-KEY/20260101/auto/s3/aws4_request, Signature=deadbeef',
          'x-amz-content-sha256': 'fixedhash123',
          'x-amz-server-side-encryption-customer-algorithm': 'spoof',
          'x-amz-server-side-encryption-customer-key': 'spoof',
          'x-amz-server-side-encryption-customer-key-md5': 'spoof',
          'content-type': 'application/octet-stream',
        },
        body: 'payload-bytes',
      }),
    );
    expect(fetchSpy).toHaveBeenCalled();
    expect(egressFetch).not.toHaveBeenCalled();
    const signed = fetchSpy.mock.calls[0][0] as Request;
    const auth = signed.headers.get('authorization') ?? '';
    expect(auth).toMatch(/^AWS4-HMAC-SHA256 /);
    expect(auth).not.toContain('PLACEHOLDER-KEY'); // container placeholder stripped
    expect(auth).toContain('Credential=user-r2-key/');
    expect(auth).not.toContain('admin-r2-key');
    // rclone's precomputed payload hash is REUSED (not recomputed / UNSIGNED) — body streams unbuffered.
    expect(signed.headers.get('x-amz-content-sha256')).toBe('fixedhash123');
    // Parent-owned SSE-C headers replace caller values and are covered by the new signature.
    expect(signed.headers.get('x-amz-server-side-encryption-customer-algorithm')).toBe('AES256');
    expect(signed.headers.get('x-amz-server-side-encryption-customer-key')).toBe(encryptionKey);
    expect(signed.headers.get('x-amz-server-side-encryption-customer-key-md5')).toBe(encryptionKeyMd5);
    expect(auth).toContain('x-amz-server-side-encryption-customer-algorithm');
    expect(auth).toContain('x-amz-server-side-encryption-customer-key');
    expect(auth).toContain('x-amz-server-side-encryption-customer-key-md5');
    fetchSpy.mockRestore();
  });

  it('REQ-MEM-041 AC2: strict egress relays only verified zero-byte Hermes fallback reads', async () => {
    const seen: Request[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input as Request;
      seen.push(request);
      const withSse = request.headers.has('x-amz-server-side-encryption-customer-key');
      return withSse ? new Response(null, { status: 400 })
        : new Response(request.method === 'HEAD' ? null : new Uint8Array(), { headers: { 'content-length': '0' } });
    });
    try {
      const { controller } = makeController({ ENCRYPTION_KEY: btoa('a'.repeat(32)) }, { accountId: 'acc' });
      const request = (key: string, method = 'GET', range?: string) => controller.fetch(new Request(`https://acc.r2.cloudflarestorage.com/bucket/${key}`, {
        method,
        headers: { 'x-codeflare-hermes-empty-read': '1', ...(range ? { range } : {}) },
      }));
      const markdown = 'Vault/Memory/Sessions/sessionaa/global/USER.md';
      const valid = await request(`${markdown}?x-id=GetObject`);
      expect(valid.status).toBe(200);
      expect(await valid.text()).toBe('');
      expect(seen[0].headers.has('x-amz-server-side-encryption-customer-key')).toBe(false);
      expect(seen[0].headers.get('authorization')).toContain('Credential=user-r2-key/');
      expect(seen[0].headers.has('x-codeflare-hermes-empty-read')).toBe(false);
      expect((await request('Vault/Memory/USER.md')).status).toBe(200);
      expect(seen.at(-1)?.headers.has('x-amz-server-side-encryption-customer-key')).toBe(false);
      const head = await request(`${markdown}?x-id=HeadObject`, 'HEAD');
      expect(head.status).toBe(200);
      expect(head.body).toBeNull();
      expect(head.headers.get('content-length')).toBe('0');
      expect(seen.at(-1)?.headers.has('x-amz-server-side-encryption-customer-key')).toBe(false);
      for (const key of ['Vault/Notes/not-hermes.md', 'Vault/Memory/Masters/retired-revision/global/USER.md', `${markdown}?x-id=GetObject&versionId=unverified`]) {
        expect((await request(key)).status).toBe(400);
        expect(seen.at(-1)?.headers.has('x-amz-server-side-encryption-customer-key')).toBe(true);
      }
      expect((await request(markdown, 'GET', 'bytes=0-0')).status).toBe(400);
      expect(seen.at(-1)?.headers.has('x-amz-server-side-encryption-customer-key')).toBe(true);
      fetchSpy.mockResolvedValueOnce(new Response('nonempty', { headers: { 'content-length': '0' } }));
      const invalid = await request(markdown);
      expect(invalid.ok).toBe(false);
      expect(await invalid.text()).not.toContain('nonempty');
      fetchSpy.mockResolvedValueOnce(new Response(null, { headers: { 'content-length': '8' } }));
      expect((await request(markdown, 'HEAD')).ok).toBe(false);
    } finally { fetchSpy.mockRestore(); }
  });

  it('accepts the bound bucket in virtual-hosted R2 form and signs with its scoped key', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('r2', { status: 200 }));
    const { controller, egressFetch } = makeController({}, { accountId: 'acc', bucket: 'bound-bucket' });
    const res = await controller.fetch(new Request('https://bound-bucket.acc.r2.cloudflarestorage.com/key'));
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalled();
    const signed = fetchSpy.mock.calls[0][0] as Request;
    expect(signed.headers.get('authorization')).toContain('Credential=user-r2-key/');
    expect(egressFetch).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('rejects another virtual-hosted bucket in the same account before signing or forwarding', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 200 }));
    const { controller, egressFetch } = makeController({}, { accountId: 'acc', bucket: 'bound-bucket' });
    const res = await controller.fetch(new Request('https://other-bucket.acc.r2.cloudflarestorage.com/key'));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code?: string }).code).toBe('EGRESS_R2_BUCKET_FORBIDDEN');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(egressFetch).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('rejects another path-style bucket in the same account before signing or forwarding', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 200 }));
    const { controller, egressFetch } = makeController({}, { accountId: 'acc', bucket: 'bound-bucket' });
    const res = await controller.fetch(new Request('https://acc.r2.cloudflarestorage.com/other-bucket/key'));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code?: string }).code).toBe('EGRESS_R2_BUCKET_FORBIDDEN');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(egressFetch).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('fails closed when scoped credentials are missing instead of falling back to deployment credentials', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 200 }));
    const { controller, egressFetch } = makeController({}, {
      accountId: 'acc',
      bucket: 'bucket',
      r2AccessKeyId: undefined,
      r2SecretAccessKey: undefined,
    });
    const res = await controller.fetch(new Request('https://acc.r2.cloudflarestorage.com/bucket/key'));
    expect(res.status).toBe(503);
    expect(((await res.json()) as { code?: string }).code).toBe('EGRESS_R2_NOT_CONFIGURED');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(egressFetch).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('routes own-account Browser REST through Gateway transparently without re-signing or admin injection', async () => {
    const direct: Request[] = [];
    const inspected: Request[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      direct.push(input as Request); return new Response('unsafe direct result');
    });
    try {
      const { controller } = makeController({ EGRESS: { fetch: async (request: Request) => {
        inspected.push(request); return new Response('inspected Browser result');
      } } as Fetcher }, { accountId: 'acc' });
      const url = 'https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/snapshot';
      const response = await controller.fetch(new Request(url, { method: 'POST', body: '{"url":"https://example.com/"}',
        headers: { authorization: 'Bearer caller-cf-token', cookie: 'caller=session', connection: 'keep-alive' } }));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe('inspected Browser result');
      expect(inspected.map(request => ({ url: request.url, authorization: request.headers.get('authorization'),
        cookie: request.headers.get('cookie'), connection: request.headers.get('connection'),
        method: request.method, redirect: request.redirect }))).toEqual([{
        url, authorization: 'Bearer caller-cf-token', cookie: 'caller=session', connection: null,
        method: 'POST', redirect: 'manual',
      }]);
      expect(await inspected[0]?.text()).toBe('{"url":"https://example.com/"}');
      expect(direct).toEqual([]);
    } finally { fetchSpy.mockRestore(); }
  });

  it.each([false, true])('own-account Browser fallback upgrade=%s refuses missing Gateway without a direct send', async upgrade => {
    const direct: Request[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      direct.push(input as Request); return new Response('unsafe direct result');
    });
    try {
      const { controller } = makeController({ EGRESS: undefined }, { accountId: 'acc' });
      const response = await controller.fetch(new Request(
        `https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/${upgrade ? 'devtools/browser' : 'markdown'}`,
        { headers: { authorization: 'Bearer codeflare-enterprise', ...(upgrade ? { upgrade: 'websocket' } : {}) } },
      ));
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'EGRESS_UNAVAILABLE' });
      expect(response.webSocket).toBeNull();
      expect(direct).toEqual([]);
    } finally { fetchSpy.mockRestore(); }
  });

  it('routes ANOTHER account R2 through env.EGRESS (Gateway) — NOT direct (closes cross-account exfil)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 200 }));
    const { controller, egressFetch } = makeController({}, { accountId: 'acc' });
    await controller.fetch(new Request('https://other.r2.cloudflarestorage.com/bucket/key'));
    expect(egressFetch).toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('routes ANOTHER account CF API path through env.EGRESS — NOT direct', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 200 }));
    const { controller, egressFetch } = makeController({}, { accountId: 'acc' });
    await controller.fetch(new Request('https://api.cloudflare.com/client/v4/accounts/other/browser-rendering/snapshot'));
    expect(egressFetch).toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('fail-secure: with NO accountId prop, even an own-looking R2 host rides env.EGRESS (nothing exempt, not re-signed)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 200 }));
    const { controller, egressFetch } = makeController({}, { strict: true });
    await controller.fetch(new Request('https://acc.r2.cloudflarestorage.com/bucket/key'));
    expect(egressFetch).toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('REQ-ENTERPRISE-016: EgressController bridges WebSocket upgrades (catch-all fallback)', () => {
  // The upstream socket is mocked (accept/addEventListener) so the bridge can accept it and
  // wire forwarding; the controller returns a FRESH WebSocketPair client end (not the upstream
  // as-is). Returning the upstream as-is would fail these assertions.
  const makeUpstreamWs = () => ({
    accept: vi.fn(),
    addEventListener: vi.fn(),
    send: vi.fn(),
    close: vi.fn(),
  });

  // The controller bridges by creating a REAL WebSocketPair and accept()ing its server end.
  // Capture every pair it creates and close both ends after each test so the
  // vitest-pool-workers isolate tears down cleanly — a live accepted WebSocket otherwise
  // crashes the pool worker ("Worker exited unexpectedly").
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

  it('bridges own-account CDP through Gateway with a fresh client and bidirectional text/binary', async () => {
    const upstream = new WebSocketPair();
    const browser = upstream[1];
    browser.accept();
    const direct: Request[] = [];
    const inspected: Request[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      direct.push(input as Request); return new Response('unsafe direct result');
    });
    let client: WebSocket | undefined;
    const next = (socket: WebSocket) => new Promise<string | ArrayBuffer>(resolve => {
      socket.addEventListener('message', event => resolve(event.data), { once: true });
    });
    try {
      const { controller } = makeController({ EGRESS: { fetch: async (request: Request) => {
        inspected.push(request); return new Response(null, { status: 101, webSocket: upstream[0] });
      } } as Fetcher }, { accountId: 'acc' });
      const url = 'https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/devtools/browser';
      const response = await controller.fetch(new Request(url, {
        headers: { Upgrade: 'websocket', authorization: 'Bearer caller-cf-token' },
      }));
      expect(response.status).toBe(101);
      client = response.webSocket!;
      expect(client).not.toBe(upstream[0]);
      client.accept();
      for (const [sender, receiver] of [[client, browser], [browser, client]]) {
        const text = next(receiver);
        sender.send('cdp-frame');
        expect(await text).toBe('cdp-frame');
        const binary = next(receiver);
        sender.send(new Uint8Array([0, 127, 255]).buffer);
        expect(new Uint8Array(await binary as ArrayBuffer)).toEqual(new Uint8Array([0, 127, 255]));
      }
      expect(inspected.map(request => ({ url: request.url, authorization: request.headers.get('authorization'),
        upgrade: request.headers.get('upgrade') }))).toEqual([{
        url, authorization: 'Bearer caller-cf-token', upgrade: 'websocket',
      }]);
      expect(direct).toEqual([]);
      const closed = new Promise<CloseEvent>(resolve => client!.addEventListener('close', resolve, { once: true }));
      browser.close(1000, 'browser done');
      const event = await closed;
      expect(event.code).toBe(1000);
      expect(event.reason).toBe('browser done');
    } finally { client?.close(); browser.close(); fetchSpy.mockRestore(); }
  });

  it('surfaces a non-101 Gateway CDP refusal unchanged without direct retry', async () => {
    const direct: Request[] = [];
    const inspected: Request[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      direct.push(input as Request); return new Response('unsafe direct result');
    });
    try {
      const { controller } = makeController({ EGRESS: { fetch: async (request: Request) => {
        inspected.push(request); return new Response('Gateway policy refusal', { status: 403 });
      } } as Fetcher }, { accountId: 'acc' });
      const url = 'https://api.cloudflare.com/client/v4/accounts/acc/browser-rendering/devtools/browser';
      const res = await controller.fetch(new Request(url, { headers: { Upgrade: 'websocket', authorization: 'Bearer caller-cf-token' } }));
      expect(res.status).toBe(403);
      expect(await res.text()).toBe('Gateway policy refusal');
      expect(res.webSocket).toBeNull();
      expect(inspected.map(request => ({ url: request.url, authorization: request.headers.get('authorization') }))).toEqual([
        { url, authorization: 'Bearer caller-cf-token' },
      ]);
      expect(direct).toEqual([]);
    } finally { fetchSpy.mockRestore(); }
  });

  it('bridges a non-account-scoped WS upgrade through env.EGRESS with the Upgrade header preserved (not stripped)', async () => {
    const upstreamWs = makeUpstreamWs();
    const ws101 = { status: 101, webSocket: upstreamWs, headers: new Headers() } as unknown as Response;
    const { controller, egressFetch } = makeController({}, { accountId: 'acc' });
    egressFetch.mockResolvedValueOnce(ws101);
    const res = await controller.fetch(
      new Request('https://example.com/socket', { headers: { Upgrade: 'websocket' } }),
    );
    expect(res.status).toBe(101);
    expect(egressFetch).toHaveBeenCalled();
    const fwd = egressFetch.mock.calls[0][0] as Request;
    expect(fwd.headers.get('upgrade')?.toLowerCase()).toBe('websocket');
    expect(upstreamWs.accept).toHaveBeenCalled();
  });
});

describe('REQ-ENTERPRISE-016: EgressController transparent proxy', () => {
  it('never adds an Authorization or identity header (non-R2 host)', async () => {
    const { controller, egressFetch } = makeController();
    await controller.fetch(new Request('https://example.com/', { method: 'GET' }));
    const fwd = egressFetch.mock.calls[0][0] as Request;
    expect(fwd.headers.get('authorization')).toBeNull();
    expect(fwd.headers.get('cf-aig-authorization')).toBeNull();
    expect(fwd.headers.get('cf-aig-metadata')).toBeNull();
    expect(fwd.headers.get('cf-aig-gateway-id')).toBeNull();
    expect(fwd.headers.get('x-access-token')).toBeNull();
  });

  it('forwards a caller-supplied authorization and cookie verbatim (non-R2 host)', async () => {
    const { controller, egressFetch } = makeController();
    await controller.fetch(
      new Request('https://example.com/', {
        method: 'GET',
        headers: { authorization: 'Bearer caller-token', cookie: 'a=1' },
      }),
    );
    const fwd = egressFetch.mock.calls[0][0] as Request;
    expect(fwd.headers.get('authorization')).toBe('Bearer caller-token');
    expect(fwd.headers.get('cookie')).toBe('a=1');
  });

  it('forwards with redirect:manual', async () => {
    const { controller, egressFetch } = makeController();
    await controller.fetch(new Request('https://example.com/'));
    const fwd = egressFetch.mock.calls[0][0] as Request;
    expect(fwd.redirect).toBe('manual');
  });

  it('preserves set-cookie on the response and strips hop-by-hop headers', async () => {
    const { controller } = makeController();
    const res = await controller.fetch(new Request('https://example.com/'));
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBe('sess=abc');
    expect(res.headers.get('connection')).toBeNull();
  });
});
