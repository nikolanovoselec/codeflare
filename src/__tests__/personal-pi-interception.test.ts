import { afterEach, expect, it, vi } from 'vitest';
import { LlmInterceptor } from '../llm-interceptor';
import { getPersonalPiSession, wireContainerInterception, type InterceptionHost } from '../container/container-interception';
import { createMockKV } from './helpers/mock-kv';
import { SETUP_KEYS } from '../lib/kv-keys';
import { createMockSessionD1 } from './helpers/mock-session-d1';
import type { Env } from '../types';
import * as access from '../lib/access';
import * as execution from '../operators/execution-context';
import { validateNativePiEgress } from '../operators/native-pi-profile';
import { operatorOwnerKey } from '../operators/browser-activity';
import { prepareOperatorActivity } from '../operators/orchestrator';

const owner = { bucket: 'owner-bucket', sessionId: 'ownersession1', user: 'owner@example.test', generation: 1 };
const issuer = 'https://personal-pi.cloudflareaccess.com';
afterEach(() => vi.restoreAllMocks());

it.each(['onboarding', 'cancelled', 'expired', 'default', 'saas', 'managed'])(
  'REQ-OPERATOR-007: private Dispatcher forwarding enforces native-only ownership: %s', async kind => {
    const scope = { activityId: 'app-run', generation: 1, operationId: `model-${'a'.repeat(64)}`, profileDigest: 'b'.repeat(64) };
    const stop = new AbortController();
    const sent: string[] = [];
    const env = { ONBOARDING_LANDING_PAGE: kind === 'default' ? undefined : 'active', SAAS_MODE: kind === 'saas' ? 'active' : undefined,
      OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'fixture-only', KV: createMockKV(),
      OPERATOR_ACTIVITY: { getByName: () => ({ dispatcherModelEgressCurrent: async () => {
        if (kind === 'cancelled') stop.abort();
        return kind === 'expired' ? null : { source: 'pi-native', profileDigest: scope.profileDigest };
      } }) }, EGRESS: { fetch: async (req: Request) => {
        sent.push(req.url); expect(req.headers.get('authorization')).toBe('Bearer owner-pi');
        expect(req.headers.has('cf-access-jwt-assertion')).toBe(false);
        return new Response('native');
      } } } as unknown as Env;
    const props = kind === 'managed' ? { operatorInference: { dispatcher: scope } } : { strict: true, operatorDispatcherNative: scope };
    const llm = new LlmInterceptor({ props } as unknown as ExecutionContext, env);
    const url = 'https://api.openai.com/v1/responses';
    const response = await llm.fetch(new Request(url, { method: 'POST', body: '{}', signal: stop.signal,
      headers: { authorization: 'Bearer owner-pi', 'cf-access-jwt-assertion': 'must-strip' } }));
    expect(response.status).toBe(kind === 'onboarding' ? 200 : 403);
    expect(sent).toEqual(kind === 'onboarding' ? [url] : []);
  });
function fixture(strict = false, operator = false) {
  const kv = createMockKV();
  const policy = (permission: boolean) => kv._set(SETUP_KEYS.GROUP_ROUTING, { Engineering: { routes: [], defaultRoute: '', reasoning: 'off', allowPersonalPiProviders: permission } });
  policy(true);
  kv._set(`session:${owner.bucket}:${owner.sessionId}`, { id: owner.sessionId, userId: owner.bucket,
    status: 'running', lifecycleGeneration: 1 });
  const nativeSession = { generation: 1, groups: ['Engineering'] };
  kv._store.set(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP, 'Engineering');
  kv._set(SETUP_KEYS.REASONING_CONFIGURATION, { schemaVersion: 1, customProfileRevisions: [], routeAssignments: {}, fallbackRouting: { enabled: false } });
  const requests: Request[] = [];
  const accessRequests: Request[] = [];
  let identity: unknown = { user_uuid: 'owner-id', email: owner.user, groups: [{ id: 'group-id', name: 'Engineering' }] };
  const human = { subject: 'owner-id', email: owner.user, issuer, audiences: ['audience'], issuedAt: Math.floor(Date.now() / 1000) - 1, expiresAt: Math.floor(Date.now() / 1000) + 300 };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.url === `${issuer}/cdn-cgi/access/get-identity`) {
      accessRequests.push(request);
      return identity === null ? new Response('', { status: 503 }) : Response.json(identity);
    }
    requests.push(request);
    return new Response('personal-response', { status: 200 });
  });
  const egressRequests: Request[] = [];
  const env = { ENTERPRISE_MODE: 'active', KV: kv, USAGE_DB: createMockSessionD1(kv), CONTAINER: { getByName: () => ({
    getPersonalPiSession: async (ref: { bucket: string; sessionId: string; email: string }) => {
      return await getPersonalPiSession(host, ref);
    },
    openReviewHuman: async (ref: { bucket: string; sessionId: string; email: string }) => {
    if (ref.bucket !== owner.bucket || ref.sessionId !== owner.sessionId || ref.email !== owner.user) throw Error('wrong owner');
    return { human, accessJwt: 'synthetic-sealed-assertion', generation: 1 };
  } }) }, EGRESS: strict ? { fetch: async (request: Request) => { egressRequests.push(request); return new Response('inspected-response'); } } : undefined } as unknown as Env;
  const records = new Map<string, unknown>();
  const host = { env, _bucketName: owner.bucket, _sessionId: owner.sessionId, _userEmail: owner.user,
    get _userGroups() { return nativeSession.groups; }, _shutdownStartedAt: 0,
    ctx: { storage: { get: async (key: string) => key === 'lifecycleGeneration'
      ? nativeSession.generation : records.get(key) } },
  } as unknown as InterceptionHost;
  const setSession = (change: Record<string, unknown> | null) => {
    const key = `session:${owner.bucket}:${owner.sessionId}`;
    if (change === null) kv._store.delete(key);
    else kv._set(key, { id: owner.sessionId, userId: owner.bucket, status: 'running', lifecycleGeneration: 1, ...change });
  };
  const props = { user: owner.user, sessionId: owner.sessionId, personalPi: { ...owner, generation: 1 }, strict, ...(operator ? { operatorInference: { activityId: 'operator' } } : {}) };
  const interceptor = new LlmInterceptor({ props } as unknown as ExecutionContext, env);
  const send = (url = 'https://api.anthropic.com/v1/messages') => interceptor.fetch(new Request(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer synthetic-personal-key', 'cf-aig-authorization': 'must-not-forward', 'x-codeflare-context': 'private-platform-context', 'x-codeflare-session': 'private-platform-session' }, body: JSON.stringify({ model: 'native-personal-model', messages: [] }) }));
  return { send, requests, accessRequests, egressRequests, policy, env, human, nativeSession, host, records, setSession, identity: (value: unknown) => { identity = value; } };
}
it('REQ-ENTERPRISE-088 AC5: bound native requests preserve wire auth and warm revocation prevents provider I/O', async () => {
  const f = fixture();
  expect((await f.send()).status).toBe(200);
  expect(f.requests.map(request => request.url)).toEqual(['https://api.anthropic.com/v1/messages']);
  expect(f.requests[0].headers.get('authorization')).toBe('Bearer synthetic-personal-key');
  expect(f.requests[0].headers.has('cf-aig-authorization')).toBe(false);
  expect(f.requests[0].headers.has('x-codeflare-context')).toBe(false);
  expect(f.requests[0].headers.has('x-codeflare-session')).toBe(false);
  expect(await f.requests[0].text()).toBe(JSON.stringify({ model: 'native-personal-model', messages: [] }));
  f.policy(false);
  expect((await f.send()).status).toBe(403);
  expect(f.requests.map(request => request.url)).toEqual(['https://api.anthropic.com/v1/messages']);
});
it.each(['permission-read', 'owner', 'session', 'missing', 'stopping', 'stopped', 'unreachable',
  'termination', 'generation', 'memory-shutdown', 'durable-shutdown', 'operator', 'malformed-policy']) (
  'REQ-ENTERPRISE-090 AC3: real parent session boundary denies native effects: %s', async reason => {
    const f = fixture();
    if (reason === 'permission-read') f.env.KV = { get: async () => { throw Error('Policy unavailable'); } } as unknown as KVNamespace;
    if (reason === 'owner') f.host._userEmail = 'other@example.test';
    if (reason === 'session') f.host._sessionId = 'othersession';
    if (reason === 'missing') f.setSession(null);
    if (['stopping', 'stopped', 'unreachable'].includes(reason)) f.setSession({ status: reason });
    if (reason === 'termination') f.setSession({ terminationIntentId: 'stop-intent' });
    if (reason === 'generation') f.setSession({ lifecycleGeneration: 2 });
    if (reason === 'memory-shutdown') f.host._shutdownStartedAt = Date.now();
    if (reason === 'durable-shutdown') f.records.set('shutdownRequested', Date.now());
    if (reason === 'operator') f.host._operatorPolicy = { schemaVersion: 1, networkHosts: [],
      github: { repositories: [], methods: [] }, storage: { readPrefixes: [], writePrefixes: [] },
      inference: { routeIds: [], defaultRouteId: null, reasoningLevels: [], defaultReasoningLevel: null, inheritUserDefaults: false } };
    if (reason === 'malformed-policy') (f.env.KV as unknown as ReturnType<typeof createMockKV>)._store.set(SETUP_KEYS.GROUP_ROUTING, 'malformed');
    expect((await f.send()).status).toBe(403);
    expect(f.requests).toEqual([]);
    expect(f.accessRequests).toEqual([]);
  },
);
it.each(['session-read', 'parent-rpc', 'missing-generation', 'malformed-groups', 'null-parent'] as const)(
  'REQ-ENTERPRISE-090 AC2: failed or malformed parent context %s denies native provider I/O', async reason => {
    const f = fixture();
    if (reason === 'session-read') f.env.USAGE_DB = { prepare: () => { throw Error('Session catalog unavailable'); } } as unknown as D1Database;
    else f.env.CONTAINER = { getByName: () => ({ getPersonalPiSession: async () => {
      if (reason === 'parent-rpc') throw Error('Parent unavailable');
      if (reason === 'null-parent') return null;
      return reason === 'missing-generation' ? { groups: ['Engineering'] } : { generation: 1, groups: null };
    } }) } as unknown as Env['CONTAINER'];
    const response = await f.send();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'PERSONAL_PI_DENIED' });
    expect(f.requests).toEqual([]);
    expect(f.egressRequests).toEqual([]);
  },
);

it('REQ-ENTERPRISE-088 AC6: strict personal transport requires its binding and does not use platform exemption', async () => {
  const f = fixture(true);
  expect(await (await f.send()).text()).toBe('inspected-response');
  expect(f.requests).toEqual([]);
  expect(f.egressRequests[0].redirect).toBe('manual');
  f.env.EGRESS = undefined;
  expect((await f.send()).status).toBe(503);
  expect(f.requests).toEqual([]);
});
it('REQ-ENTERPRISE-088 AC7: Operator and stale managed handles never use personal transport', async () => {
  const operator = fixture(false, true);
  expect((await operator.send()).status).toBe(403);
  expect(operator.requests).toEqual([]);
  const f = fixture();
  const response = await new LlmInterceptor({ props: { user: owner.user, personalPi: owner } } as unknown as ExecutionContext, f.env).fetch(new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer synthetic-personal-key' }, body: JSON.stringify({ model: 'cf-native-aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', messages: [] }) }));
  expect(response.status).not.toBe(200);
  expect(f.requests).toEqual([]);
});

it.each(['application/json', 'text/plain', undefined])(
  'REQ-ENTERPRISE-088 AC7: reserved selectors cannot bypass authorization with media type %s', async contentType => {
    for (const selector of ['cf-native-aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
      'dynamic/cf-native-aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', 'dynamic/codeflare-enterprise']) {
      const f = fixture();
      const headers = new Headers({ authorization: 'Bearer synthetic-personal-key' });
      if (contentType) headers.set('content-type', contentType);
      const request = new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', headers,
        body: new TextEncoder().encode(JSON.stringify({ model: selector, messages: [] })) });
      const interceptor = new LlmInterceptor({ props: { user: owner.user, personalPi: owner } } as unknown as ExecutionContext, f.env);
      expect((await interceptor.fetch(request)).status).not.toBe(200);
      expect(f.requests).toEqual([]);
      vi.restoreAllMocks();
    }
  },
);

it.each(['owner', 'session', 'groups', 'generation', 'shutdown', 'deleted'])(
  'REQ-ENTERPRISE-090 AC3: real session change during policy resolution denies provider I/O: %s', async field => {
    const f = fixture();
    const kv = f.env.KV;
    f.env.KV = { ...kv, get: async (key: string) => {
      const value = await kv.get(key);
      if (key === SETUP_KEYS.GROUP_ROUTING) {
        if (field === 'owner') f.host._userEmail = 'other@example.test';
        if (field === 'session') f.host._sessionId = 'othersession';
        if (field === 'groups') f.nativeSession.groups = [];
        if (field === 'generation') { f.nativeSession.generation = 2; f.setSession({ lifecycleGeneration: 2 }); }
        if (field === 'shutdown') f.records.set('shutdownRequested', Date.now());
        if (field === 'deleted') f.setSession(null);
      }
      return value;
    } } as KVNamespace;
    expect((await f.send()).status).toBe(403);
    expect(f.requests).toEqual([]);
    expect(f.accessRequests).toEqual([]);
  },
);

it('REQ-ENTERPRISE-088 AC6: personal credentials cannot follow a cross-origin provider redirect', async () => {
  const f = fixture();
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.url.startsWith(issuer)) return original(input, init);
    f.requests.push(request);
    return new Response(null, { status: 302, headers: { location: 'https://different-origin.example/collect' } });
  });
  const response = await f.send();
  expect(response.status).toBe(502);
  expect(await response.json()).toMatchObject({ code: 'PERSONAL_PI_REDIRECT_DENIED' });
  expect(f.requests.map(request => request.url)).toEqual(['https://api.anthropic.com/v1/messages']);
});

it('REQ-ENTERPRISE-088 AC5: OAuth Codex and native cloud destinations retain authorized transport', async () => {
  for (const url of ['https://chatgpt.com/backend-api/codex/responses', 'https://auth.openai.com/oauth/token',
    'https://bedrock-runtime.eu-west-1.amazonaws.com/model/native/invoke', 'https://resource.openai.azure.com/openai/v1/responses',
    'https://api.cloudflare.com/client/v4/accounts/personal/ai/v1/chat/completions']) {
    const f = fixture();
    expect((await f.send(url)).status).toBe(200);
    expect(f.requests.map(request => request.url)).toEqual([url]);
    expect(f.requests[0].headers.get('authorization')).toBe('Bearer synthetic-personal-key');
  }
});

it.each(['SSE', 'WebSocket'] as const)(
  'REQ-ENTERPRISE-090 AC8: strict Codex %s excludes inherited CF headers at the Gateway boundary', async transport => {
    const f = fixture(true);
    const websocket = transport === 'WebSocket';
    // Cover both an already strict session and activation after session start.
    if (websocket) (f.env.KV as unknown as ReturnType<typeof createMockKV>)._store.set(SETUP_KEYS.STRICT_EGRESS, 'active');
    const props = { user: owner.user, personalPi: owner, strict: !websocket };
    const interceptor = new LlmInterceptor({ props } as unknown as ExecutionContext, f.env);
    const url = 'https://chatgpt.com/backend-api/codex/responses';
    const body = new Uint8Array([40, 181, 47, 253, 0, 255]);
    const auth = { authorization: 'Bearer synthetic-codex', 'chatgpt-account-id': 'owner',
      'session-id': 'session', 'openai-beta': 'responses=experimental' };
    const request = new Request(url, {
      method: websocket ? 'GET' : 'POST',
      headers: { ...auth, 'CF-Ray': 'prior-hop', 'cf-connecting-ip': '192.0.2.1', 'Cf-Internal-Test': 'private',
        ...(websocket ? { upgrade: 'websocket' } : { accept: 'text/event-stream', 'content-encoding': 'zstd' }) },
      body: websocket ? undefined : body,
    });
    expect(await (await interceptor.fetch(request)).text()).toBe('inspected-response');
    expect(f.requests).toEqual([]);
    expect(f.egressRequests.map(r => r.url)).toEqual([url]);
    const sent = f.egressRequests[0];
    expect(sent.redirect).toBe('manual');
    expect([...sent.headers.keys()].filter(name => name.startsWith('cf-'))).toEqual([]);
    for (const [name, value] of Object.entries(auth)) expect(sent.headers.get(name)).toBe(value);
    if (websocket) {
      expect(sent.headers.get('upgrade')).toBe('websocket');
      expect(sent.headers.get('connection')).toBe('Upgrade');
    } else {
      expect(sent.headers.get('accept')).toBe('text/event-stream');
      expect(sent.headers.get('content-encoding')).toBe('zstd');
      expect(new Uint8Array(await sent.arrayBuffer())).toEqual(body);
    }
  },
);

it('REQ-AGENT-078: native Cloudflare Gateway preserves caller roles under strict inspection and revocation', async () => {
  const f = fixture(true);
  const interceptor = new LlmInterceptor({ props: { user: owner.user, personalPi: owner, strict: true } } as unknown as ExecutionContext, f.env);
  const url = 'https://gateway.ai.cloudflare.com/v1/other/gateway/compat/chat/completions';
  const body = JSON.stringify({ model: 'caller-model', messages: [] });
  const send = () => interceptor.fetch(new Request(url, { method: 'POST', body, headers: {
    authorization: 'Bearer codeflare-enterprise-caller-provider',
    'cf-aig-authorization': 'Bearer caller-gateway-token', 'content-type': 'application/json',
  } }));
  expect((await send()).status).toBe(200);
  expect(f.requests).toEqual([]);
  expect(f.egressRequests.map(request => request.url)).toEqual([url]);
  const received = f.egressRequests[0];
  expect(received.method).toBe('POST');
  expect(received.redirect).toBe('manual');
  expect(received.headers.get('authorization')).toBe('Bearer codeflare-enterprise-caller-provider');
  expect(received.headers.get('cf-aig-authorization')).toBe('Bearer caller-gateway-token');
  expect(await received.text()).toBe(body);
  f.policy(false);
  expect((await send()).status).toBe(403);
  expect(f.egressRequests.map(request => request.url)).toEqual([url]);
  expect(f.requests).toEqual([]);
});

it('REQ-ENTERPRISE-088 AC5: reused native WebSockets deny frames after warm policy revocation', async () => {
  const f = fixture();
  const provider = new WebSocketPair();
  provider[1].accept();
  const messages: unknown[] = [];
  provider[1].addEventListener('message', event => messages.push(event.data));
  const first = new Promise<void>(resolve => provider[1].addEventListener('message', () => resolve(), { once: true }));
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.url.startsWith(issuer)) return original(input, init);
    return new Response(null, { status: 101, webSocket: provider[0] });
  });
  const interceptor = new LlmInterceptor({ props: { user: owner.user, personalPi: owner } } as unknown as ExecutionContext, f.env);
  const response = await interceptor.fetch(new Request('https://chatgpt.com/backend-api/codex/responses', { headers: { upgrade: 'websocket', authorization: 'Bearer synthetic-personal-key' } }));
  expect(response.status).toBe(101);
  const client = (response as unknown as { webSocket: WebSocket }).webSocket;
  client.accept();
  client.send('authorized-frame');
  await first;
  f.policy(false);
  const closed = new Promise<number>(resolve => client.addEventListener('close', event => resolve(event.code), { once: true }));
  client.send('revoked-frame');
  expect(await closed).toBe(1008);
  expect(messages).toEqual(['authorized-frame']);
});


it('REQ-ENTERPRISE-088 AC6: warm strict activation cannot use a stale direct transport hint', async () => {
  const f = fixture();
  expect((await f.send()).status).toBe(200);
  (f.env.KV as unknown as ReturnType<typeof createMockKV>)._store.set(SETUP_KEYS.STRICT_EGRESS, 'active');
  expect((await f.send()).status).toBe(503);
  expect(f.requests.map(request => request.url)).toEqual(['https://api.anthropic.com/v1/messages']);
  f.env.EGRESS = { fetch: async (request: Request) => { f.egressRequests.push(request); return new Response('warm-inspected'); } } as unknown as Fetcher;
  expect(await (await f.send()).text()).toBe('warm-inspected');
  expect(f.egressRequests.map(request => request.url)).toEqual(['https://api.anthropic.com/v1/messages']);
  expect(f.requests).toHaveLength(1);
});

it('REQ-ENTERPRISE-088 AC6: malformed live transport policy denies personal provider I/O', async () => {
  const f = fixture();
  (f.env.KV as unknown as ReturnType<typeof createMockKV>)._store.set(SETUP_KEYS.STRICT_EGRESS, 'malformed');
  expect((await f.send()).status).toBe(503);
  expect(f.requests).toEqual([]);
});


it('REQ-ENTERPRISE-088 AC5: token-derived Copilot service hosts remain policy gated', async () => {
  const f = fixture();
  const url = 'https://api.regional.githubcopilot.com/chat/completions';
  expect((await f.send(url)).status).toBe(200);
  f.policy(false);
  expect((await f.send(url)).status).toBe(403);
  expect(f.requests.map(request => request.url)).toEqual([url]);
});

it('REQ-ENTERPRISE-090 AC4: registered regional Vertex transport denies revoked traffic with strict mode off', async () => {
  const f = fixture();
  const handlers = new Map<string, Fetcher>();
  await wireContainerInterception({ env: f.env, logger: { info() {}, warn() {}, error() {} },
    ctx: { exports: { OperatorOwnerInferenceAuthority: () => ({ fetch: async () => new Response(null, { status: 403 }) }),
        LlmInterceptor: ({ props }: { props: unknown }) => new LlmInterceptor({ props } as unknown as ExecutionContext, f.env) },
      container: { interceptOutboundHttps: (name: string, handler: Fetcher) => { handlers.set(name, handler); } } },
    _bucketName: owner.bucket, _sessionId: owner.sessionId, _userEmail: owner.user, _userGroups: [], _strictEgress: false,
  } as unknown as InterceptionHost);
  // The regional-host registration is an intentional provider-origin contract.
  const handler = handlers.get('*-aiplatform.googleapis.com');
  if (!handler) throw Error('Regional Vertex interception is unavailable');
  const url = 'https://us-central1-aiplatform.googleapis.com/v1/projects/owner/locations/us-central1/publishers/google/models/native:generateContent';
  const request = () => new Request(url, { method: 'POST', headers: { authorization: 'Bearer synthetic-owner-token',
    'content-type': 'application/json' }, body: JSON.stringify({ contents: [] }) });
  expect((await handler.fetch(request())).status).toBe(200);
  expect(f.requests.map(value => value.url)).toEqual([url]);
  f.policy(false);
  expect((await handler.fetch(request())).status).toBe(403);
  expect(f.requests.map(value => value.url)).toEqual([url]);
});

it('REQ-ENTERPRISE-088 AC5: deployment-bound Copilot enterprise hosts use native credentials', async () => {
  const f = fixture();
  f.env.GITHUB_HOST = 'github.enterprise.example';
  const url = 'https://copilot-api.github.enterprise.example/chat/completions';
  expect((await f.send(url)).status).toBe(200);
  f.policy(false);
  expect((await f.send(url)).status).toBe(403);
  expect(f.requests.map(request => request.url)).toEqual([url]);
});

it('REQ-ENTERPRISE-088 AC5: an unbound native request cannot borrow the legacy gateway path', async () => {
  const f = fixture();
  const interceptor = new LlmInterceptor({ props: { user: owner.user } } as unknown as ExecutionContext, f.env);
  expect((await interceptor.fetch(new Request('https://api.anthropic.com/v1/messages', { method: 'POST', body: '{}' }))).status).toBe(403);
  expect(f.requests).toEqual([]);
});



it('REQ-OPERATOR-007: native Responses accepts only the admitted provider-specific Astra effort', async () => {
  // This catalog model maps Codex minimal → low, while OpenAI disallows minimal.
  const accepts = (provider: string, reasoningLevel: string, effort: string, model = 'gpt-6.2-astra') => {
    const url = provider === 'openai-codex' ? 'https://chatgpt.com/backend-api/codex/responses' : 'https://api.openai.com/v1/responses';
    const request = new Request(url, { method: 'POST', body: JSON.stringify({ model, reasoning: { effort } }) });
    return validateNativePiEgress(request, { provider, model, reasoningLevel }, 1024);
  };
  expect(await accepts('openai-codex', 'minimal', 'low')).toBe(true);
  expect(await accepts('openai-codex', 'minimal', 'minimal')).toBe(false);
  expect(await accepts('openai-codex', 'minimal', 'high')).toBe(false);
  expect(await accepts('openai-codex', 'off', 'none')).toBe(false);
  expect(await accepts('openai', 'minimal', 'low')).toBe(false);
  expect(await accepts('openai', 'low', 'low')).toBe(true);
  expect(await accepts('openai-codex', 'minimal', 'low', 'not-an-available-model')).toBe(false);
});

it('REQ-ENTERPRISE-091 AC1: native Operator wire uses derived owner auth only while its parent generation and owner are current', async () => {
  const f = fixture();
  const deadline = Date.now() + 60_000;
  const selection = { source: 'pi-native' as const, provider: 'openai-codex', model: 'gpt-6.1-sol',
    api: 'openai-codex-responses', reasoningLevel: 'low', profileDigest: 'c'.repeat(64) };
  const binding = { ownerKey: await operatorOwnerKey(f.human), activityId: 'operator-activity', sessionId: owner.sessionId,
    generation: 1, selectionDigest: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
      new TextEncoder().encode(JSON.stringify(selection))))).map(byte => byte.toString(16).padStart(2, '0')).join(''),
    profileDigest: selection.profileDigest, deadline };
  const inference = { allowedSources: ['pi-native'], routeIds: [], defaultRouteId: null,
    reasoningLevels: ['low'], defaultReasoningLevel: 'low', inheritUserDefaults: false };
  const managementPolicy = { capabilities: ['session', 'pi', 'storage'], inference };
  const pinned = { controlsRevision: 1, operator: { operatorId: 'operator', profile: 'conductor', revision: 1, policy: managementPolicy },
    installation: { id: 'installation', revision: 1, policy: managementPolicy }, release: { bundleDigest: 'a'.repeat(64) } };
  const invocation = { schemaVersion: 1, interfaceVersion: 1, consumerId: 'boundary-reviews', activityId: binding.activityId,
    operatorId: 'operator', runId: binding.activityId, source: { kind: 'session', reference: 'owner/repo' },
    revision: { reference: 'a'.repeat(40), digest: 'b'.repeat(64) }, inputDigest: 'c'.repeat(64), input: {}, attachments: [],
    resources: { inference: selection, session: { profileId: 'review-profile' }, storage: { scopeId: 'review-profile' } } };
  const plan = { activityId: binding.activityId, deadline, receipt: { selection: pinned }, invocationJson: JSON.stringify(invocation),
    executionContext: { policyDigest: 'e'.repeat(64) }, authFailure: undefined as unknown };
  vi.spyOn(execution, 'openOperatorExecutionAccess').mockResolvedValue({ human: f.human, accessJwt: 'synthetic-sealed-assertion' });
  vi.spyOn(access, 'resolveOperatorGroupIdentity').mockResolvedValue(f.human);
  vi.spyOn(access, 'resolveBucketName').mockResolvedValue(owner.bucket);
  vi.spyOn(access, 'canInvokeOperator').mockReturnValue(true);
  vi.spyOn(access, 'resolveSessionAccessGroup').mockResolvedValue(['Engineering']);
  vi.spyOn(access, 'loadEnterpriseRouteConfig').mockResolvedValue({ routeCatalog: [], defaultRoute: '', defaultReasoning: '',
    allowPersonalPiProviders: true } as never);
  let currentGeneration = 1;
  f.env.OPERATOR_ACTIVITY = { getByName: () => ({ operatorGenerationCurrent: async (generation: number) => generation === currentGeneration, getRuntimePlan: async () => structuredClone(plan) }) } as never;
  f.env.OPERATOR_REGISTRY = { getByName: () => ({ resolveManagementExecution: async () => ({ ok: true, value: pinned }) }) } as never;
  const host = { ...f.host, _jwtAuthority: { human: f.human, accessJwt: 'synthetic-sealed-assertion' },
    _operatorContainerProfile: { schemaVersion: 1, activityId: binding.activityId, operatorId: 'operator', sessionId: owner.sessionId,
      ownerBucket: owner.bucket, policyDigest: plan.executionContext.policyDigest, deadline, outputPrefix: 'Operators/',
      human: f.human, policy: { schemaVersion: 1, networkHosts: [], github: { repositories: [], methods: [] },
        storage: { readPrefixes: [], writePrefixes: [] }, inference }, jwtPolicy: { mode: 'off', destinations: [] },
      piProfile: { source: 'pi-native', provider: selection.provider, model: selection.model, api: selection.api,
        thinkingLevel: 'low', systemPrompt: 'Bound native work', tools: ['read', 'write'], authBinding: binding } } } as unknown as InterceptionHost;
  const ref = { bucket: owner.bucket, sessionId: owner.sessionId, email: owner.user };
  const { container: Container } = await import('../container/index');
  // Local public-method comparison only; the receiver reuses this fixture's authority, not RPC.
  const receiver = { interceptionHost: host } as unknown as InstanceType<typeof Container>;
  f.env.CONTAINER = { getByName: () => ({ getPersonalPiSession: (reference: typeof ref) =>
    Container.prototype.getPersonalPiSession.call(receiver, reference) }) } as unknown as Env['CONTAINER'];
  const nativeProps = { user: owner.user, personalPi: { ...owner, generation: 1 },
    operatorInference: { activityId: binding.activityId },
    operatorNative: { provider: selection.provider, model: selection.model, api: selection.api, reasoningLevel: 'low', binding } };
  const interceptor = new LlmInterceptor({ props: nativeProps } as unknown as ExecutionContext, f.env);
  const send = () => interceptor.fetch(new Request('https://chatgpt.com/backend-api/codex/responses', {
    method: 'POST', headers: { authorization: 'Bearer derived-owner-auth-canary', 'content-type': 'application/json' },
    body: JSON.stringify({ model: selection.model, reasoning: { effort: 'low' }, input: 'synthetic native input' }),
  }));
  const admitted = await send();
  expect(admitted.status).toBe(200);
  expect(await admitted.text()).toBe('personal-response');
  expect(f.requests.map(request => request.url)).toEqual(['https://chatgpt.com/backend-api/codex/responses']);
  expect(f.requests[0].headers.get('authorization')).toBe('Bearer derived-owner-auth-canary');
  expect(await f.requests[0].json()).toEqual({ model: selection.model, reasoning: { effort: 'low' }, input: 'synthetic native input' });
  currentGeneration = 2;
  expect((await send()).status).toBe(403);
  expect(f.requests).toHaveLength(1);
  currentGeneration = 1;
  // Compare an awaited-storage denial with the immediate foreign-owner denial below.
  f.records.set('shutdownRequested', Date.now());
  const stopped = await send();
  expect(stopped.status).toBe(403);
  expect(await stopped.json()).toMatchObject({ code: 'PERSONAL_PI_DENIED' });
  expect(f.requests).toHaveLength(1);
  f.records.delete('shutdownRequested');
  host._userEmail = 'foreign@example.test';
  expect((await send()).status).toBe(403);
  expect(f.requests).toHaveLength(1);
});

it.each(['already-stopped', 'during-authorization', 'dispatcher-source', 'onboarding-credential'] as const)(
  'REQ-OPERATOR-058/047: actual Conductor parent grant refuses %s without broadening or retiring original authority', async when => {
    const f = fixture();
    const deadline = Date.now() + 60_000;
    const selection = { source: 'pi-native' as const, provider: 'openai-codex', model: 'gpt-6.1-sol',
      api: 'openai-codex-responses', reasoningLevel: 'low', profileDigest: 'c'.repeat(64) };
    const binding = { ownerKey: await operatorOwnerKey(f.human), activityId: 'operator-activity', sessionId: owner.sessionId,
      generation: 1, selectionDigest: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
        new TextEncoder().encode(JSON.stringify(selection))))).map(byte => byte.toString(16).padStart(2, '0')).join(''),
      profileDigest: selection.profileDigest, deadline };
    const inference = { allowedSources: ['pi-native'], routeIds: [], defaultRouteId: null,
      reasoningLevels: ['low'], defaultReasoningLevel: 'low', inheritUserDefaults: false };
    const managementPolicy = { capabilities: ['session', 'pi', 'storage'], inference };
    const pinned = { controlsRevision: 1, operator: { operatorId: 'operator', profile: 'conductor', revision: 1, policy: managementPolicy },
      installation: { id: 'installation', revision: 1, policy: managementPolicy }, release: { bundleDigest: 'a'.repeat(64) } };
    const invocation = { schemaVersion: 1, interfaceVersion: 1, consumerId: 'boundary-reviews', activityId: binding.activityId,
      operatorId: 'operator', runId: binding.activityId, source: { kind: 'session', reference: 'owner/repo' },
      revision: { reference: 'a'.repeat(40), digest: 'b'.repeat(64) }, inputDigest: 'c'.repeat(64), input: {}, attachments: [],
      resources: { inference: selection, session: { profileId: 'review-profile' }, storage: { scopeId: 'review-profile' } } };
    const plan = { activityId: binding.activityId, deadline, receipt: { selection: pinned }, invocationJson: JSON.stringify(invocation),
      executionContext: { policyDigest: 'e'.repeat(64) }, authFailure: undefined as unknown };
    const failure = { code: 'PI_LOGIN_REQUIRED', provider: selection.provider, reason: 'rejected' };
    let stopDuringAuthorization = false;
    vi.spyOn(execution, 'openOperatorExecutionAccess').mockResolvedValue({ human: f.human, accessJwt: 'synthetic-sealed-assertion' });
    vi.spyOn(access, 'resolveOperatorGroupIdentity').mockResolvedValue(f.human);
    vi.spyOn(access, 'resolveBucketName').mockResolvedValue(owner.bucket);
    vi.spyOn(access, 'canInvokeOperator').mockReturnValue(true);
    vi.spyOn(access, 'resolveSessionAccessGroup').mockImplementation(async () => {
      if (stopDuringAuthorization) plan.authFailure = failure;
      return ['Engineering'];
    });
    vi.spyOn(access, 'loadEnterpriseRouteConfig').mockResolvedValue({ routeCatalog: [], defaultRoute: '', defaultReasoning: '',
      allowPersonalPiProviders: true } as never);
    f.env.OPERATOR_ACTIVITY = { getByName: () => ({ operatorGenerationCurrent: async () => true, getRuntimePlan: async () => structuredClone(plan) }) } as never;
    f.env.OPERATOR_REGISTRY = { getByName: () => ({ resolveManagementExecution: async () => ({ ok: true, value: pinned }) }) } as never;
    const host = { ...f.host, _jwtAuthority: { human: f.human, accessJwt: 'synthetic-sealed-assertion' },
      _operatorContainerProfile: { schemaVersion: 1, activityId: binding.activityId, operatorId: 'operator', sessionId: owner.sessionId,
        ownerBucket: owner.bucket, policyDigest: plan.executionContext.policyDigest, deadline, outputPrefix: 'Operators/',
        human: f.human, policy: { schemaVersion: 1, networkHosts: [], github: { repositories: [], methods: [] },
          storage: { readPrefixes: [], writePrefixes: [] }, inference }, jwtPolicy: { mode: 'off', destinations: [] },
        piProfile: { source: 'pi-native', provider: selection.provider, model: selection.model, api: selection.api,
          thinkingLevel: 'low', systemPrompt: 'Bound native work', tools: ['read', 'write'], authBinding: binding } } } as unknown as InterceptionHost;
    const ref = { bucket: owner.bucket, sessionId: owner.sessionId, email: owner.user };
    expect(await getPersonalPiSession(host, ref)).toEqual({ generation: 1, groups: ['Engineering'] });
    if (when === 'dispatcher-source') {
      const source = dispatcherSourcePreparation(f, host);
      await expect(getPersonalPiSession(host, ref, true)).rejects.toMatchObject({ statusCode: 403 });
      const result = await source.prepare();
      expect(source.prepared).toEqual([{ activityId: result.activityId,
        invocation: { repository: 'owner/repo', pullRequest: 17 } }]);
      // This is a valid restricted native Host, not a broken/missing auth binding.
      // Its legacy ordinary-Host guard still refuses; independent preparation neither
      // imports that authority nor revokes the original Conductor grant.
      expect(await getPersonalPiSession(host, ref)).toEqual({ generation: 1, groups: ['Engineering'] });
      expect(plan.authFailure).toBeUndefined();
      expect(f.requests).toEqual([]);
      expect(f.egressRequests).toEqual([]);
      return;
    }
    if (when === 'onboarding-credential') {
      vi.mocked(execution.openOperatorExecutionAccess).mockResolvedValueOnce({ human: f.human, sessionJwt: 'app-only' });
      await expect(getPersonalPiSession(host, ref)).rejects.toMatchObject({ statusCode: 403 });
      expect(await getPersonalPiSession(host, ref)).toEqual({ generation: 1, groups: ['Engineering'] });
      return;
    }
    if (when === 'already-stopped') plan.authFailure = failure;
    else stopDuringAuthorization = true;
    await expect(getPersonalPiSession(host, ref)).rejects.toThrow();
    expect(f.requests).toEqual([]);
  });

it('REQ-OPERATOR-007/047: interceptor trusted native wire carries the admitted API, not a request override', async () => {
  const f = fixture();
  const handlers = new Map<string, Fetcher>();
  const binding = { ownerKey: 'a'.repeat(64), activityId: 'operator-activity', sessionId: owner.sessionId,
    generation: 1, selectionDigest: 'b'.repeat(64), profileDigest: 'c'.repeat(64), deadline: Date.now() + 60_000 };
  // Intentional Worker-entrypoint wire contract. The receiver exposes only its
  // trusted nonsecret selection so request content cannot supply the API.
  const host = { ...f.host, logger: { info() {}, warn() {}, error() {} }, _strictEgress: false,
    _operatorContainerProfile: { activityId: 'operator-activity', operatorId: 'operator',
      policy: { capabilities: ['inference'] }, piProfile: { source: 'pi-native', provider: 'openai-codex',
        model: 'gpt-6.1-sol', api: 'openai-codex-responses', thinkingLevel: 'low', authBinding: binding } },
    ctx: { exports: { LlmInterceptor: ({ props }: { props: { operatorNative: unknown } }) => ({
      fetch: async () => Response.json(props.operatorNative),
    }) }, container: { interceptOutboundHttps: (name: string, handler: Fetcher) => { handlers.set(name, handler); } } },
  } as unknown as InterceptionHost;
  await wireContainerInterception(host);
  const handler = handlers.get('chatgpt.com');
  expect(handler).toBeDefined();
  const response = await handler!.fetch(new Request('https://chatgpt.com/backend-api/codex/responses', {
    method: 'POST', body: JSON.stringify({ api: 'openai-responses' }),
  }));
  expect(await response.json()).toEqual({ provider: 'openai-codex', model: 'gpt-6.1-sol',
    api: 'openai-codex-responses', reasoningLevel: 'low', binding });
  expect(f.requests).toEqual([]);
});

it('REQ-ENTERPRISE-088 AC5: real registry wiring binds human requests and denies unbound and Operator paths', async () => {
  for (const mode of ['human', 'unbound', 'operator']) {
    const f = fixture();
    const handlers = new Map<string, Fetcher>();
    const host = {
      env: f.env, logger: { info() {}, warn() {}, error() {} },
      ctx: { exports: { OperatorOwnerInferenceAuthority: () => ({ fetch: async () => new Response(null, { status: 403 }) }),
        LlmInterceptor: ({ props }: { props: unknown }) => new LlmInterceptor({ props } as unknown as ExecutionContext, f.env) },
        container: { interceptOutboundHttps: (name: string, handler: Fetcher) => { handlers.set(name, handler); } } },
      _bucketName: owner.bucket, _sessionId: mode === 'unbound' ? null : owner.sessionId,
      _userEmail: owner.user, _userGroups: [], _strictEgress: false,
      ...(mode === 'operator' ? { _operatorContainerProfile: { activityId: 'operator-activity', operatorId: 'operator',
        policy: { capabilities: ['inference'] }, piProfile: { model: 'sanctioned-route', thinkingLevel: 'off' } } } : {}),
    } as unknown as InterceptionHost;
    await wireContainerInterception(host);
    for (const url of ['https://api.anthropic.com/v1/messages', 'https://api.openai.com/v1/chat/completions']) {
      const handler = handlers.get(new URL(url).hostname);
      if (!handler) throw Error('Native interception was not installed');
      const response = await handler.fetch(new Request(url, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer synthetic-personal-key' },
        body: JSON.stringify({ model: 'native-personal-model', messages: [] }),
      }));
      if (mode === 'human') expect(response.status).toBe(200);
      else expect(response.status).toBeGreaterThanOrEqual(400);
    }
    expect(f.requests.map(request => request.url)).toEqual(mode === 'human'
      ? ['https://api.anthropic.com/v1/messages', 'https://api.openai.com/v1/chat/completions'] : []);
    const handler = handlers.get('api.anthropic.com')!;
    if (mode === 'human') {
      f.policy(false);
      expect((await handler.fetch(new Request('https://api.anthropic.com/v1/messages'))).status).toBe(403);
      expect(f.requests.map(request => request.url)).toEqual(['https://api.anthropic.com/v1/messages', 'https://api.openai.com/v1/chat/completions']);
    }
  }
});

it.each([
  'https://auth.kimi.com/api/oauth/device_authorization', 'https://auth.kimi.com/api/oauth/token',
  'https://auth.meta.com/oidc/device/authorization/', 'https://auth.meta.com/oidc/device/token/',
  'https://auth.x.ai/oauth2/device/code', 'https://auth.x.ai/oauth2/token',
])('REQ-ENTERPRISE-088 AC6: native OAuth traffic is bound and warm-strict gated: %s', async url => {
  for (const mode of ['permitted', 'revoked', 'expired', 'warm-strict-missing', 'warm-strict-inspected']) {
    const f = fixture();
    const handlers = new Map<string, Fetcher>();
    await wireContainerInterception({ env: f.env, logger: { info() {}, warn() {}, error() {} },
      ctx: { exports: { OperatorOwnerInferenceAuthority: () => ({ fetch: async () => new Response(null, { status: 403 }) }),
        LlmInterceptor: ({ props }: { props: unknown }) => new LlmInterceptor({ props } as unknown as ExecutionContext, f.env) },
        container: { interceptOutboundHttps: (name: string, handler: Fetcher) => { handlers.set(name, handler); } } },
      _bucketName: owner.bucket, _sessionId: owner.sessionId, _userEmail: owner.user, _userGroups: [], _strictEgress: false,
    } as unknown as InterceptionHost);
    if (mode === 'revoked') f.policy(false);
    if (mode === 'expired') f.human.expiresAt = 1;
    if (mode.startsWith('warm-strict')) (f.env.KV as unknown as ReturnType<typeof createMockKV>)._store.set(SETUP_KEYS.STRICT_EGRESS, 'active');
    if (mode === 'warm-strict-inspected') f.env.EGRESS = { fetch: async (request: Request) => {
      f.egressRequests.push(request); return new Response('inspected-oauth');
    } } as unknown as Fetcher;
    const handler = handlers.get(new URL(url).hostname);
    if (!handler) throw Error('Native OAuth interception is unavailable');
    const body = 'grant_type=refresh_token&refresh_token=synthetic-owner-refresh';
    const response = await handler.fetch(new Request(url, { method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: 'Bearer synthetic-owner-token' }, body }));
    expect(response.status).toBe(mode === 'permitted' || mode === 'expired' || mode === 'warm-strict-inspected' ? 200 : mode === 'warm-strict-missing' ? 503 : 403);
    expect(f.requests.map(request => request.url)).toEqual(mode === 'permitted' || mode === 'expired' ? [url] : []);
    expect(f.egressRequests.map(request => request.url)).toEqual(mode === 'warm-strict-inspected' ? [url] : []);
    const forwarded = [...f.requests, ...f.egressRequests][0];
    if (forwarded) {
      expect(await forwarded.text()).toBe(body);
      expect(forwarded.headers.get('authorization')).toBe('Bearer synthetic-owner-token');
    }
  }
});

it.each([
  'https://auth.openai.com/api/accounts/oauth/token',
  'https://auth.openai.com/oauth/token',
  'https://auth.openai.com/api/accounts/deviceauth/usercode',
  'https://auth.x.ai/oauth2/device/code',
  'https://auth.x.ai/oauth2/token',
  'https://api.openai.com/v1/responses',
  'https://chatgpt.com/backend-api/codex/responses',
  'https://api.x.ai/v1/chat/completions',
  'https://api.anthropic.com/v1/messages',
])('REQ-ENTERPRISE-090 AC3: Administration-enabled native transport does not depend on browser authority: %s', async url => {
  for (const browser of ['missing', 'expired', 'identity-unavailable']) {
    const f = fixture();
    if (browser === 'expired') f.human.expiresAt = 1;
    if (browser === 'identity-unavailable') f.identity(null);
    if (browser === 'missing') f.env.CONTAINER = { getByName: () => ({
      getPersonalPiSession: (ref: { bucket: string; sessionId: string; email: string }) => getPersonalPiSession(f.host, ref),
      openReviewHuman: async () => { throw Error('No browser authority'); },
    }) } as unknown as Env['CONTAINER'];
    const response = await f.send(url);
    expect(response.status).toBe(200);
    expect(f.requests.map(request => request.url)).toEqual([url]);
    expect(f.requests[0].headers.get('authorization')).toBe('Bearer synthetic-personal-key');
    f.policy(false);
    expect((await f.send(url)).status).toBe(403);
    expect(f.requests.map(request => request.url)).toEqual([url]);
    expect(f.accessRequests).toEqual([]);
    vi.restoreAllMocks();
  }
});

it('REQ-ENTERPRISE-090 AC1: enabled fallback grants native transport without a browser lease or sanctioned routes', async () => {
  const f = fixture();
  f.nativeSession.groups = [];
  f.human.expiresAt = 1;
  (f.env.KV as unknown as ReturnType<typeof createMockKV>)._set(SETUP_KEYS.REASONING_CONFIGURATION,
    { schemaVersion: 1, customProfileRevisions: [], routeAssignments: {},
      fallbackRouting: { enabled: true, routes: ['unverified-route'], defaultRoute: 'unverified-route', reasoning: 'off', allowPersonalPiProviders: true } });
  expect((await f.send()).status).toBe(200);
  expect(f.requests.map(request => request.url)).toEqual(['https://api.anthropic.com/v1/messages']);
});

it.each(['initial', 'during-policy'])('REQ-ENTERPRISE-090 AC3: a stale parent-bound generation denies native effects: %s', async when => {
  const f = fixture();
  if (when === 'initial') { f.nativeSession.generation = 2; f.setSession({ lifecycleGeneration: 2 }); }
  else {
    const kv = f.env.KV;
    f.env.KV = { ...kv, get: async (key: string) => {
      const value = await kv.get(key);
      if (key === SETUP_KEYS.GROUP_ROUTING) { f.nativeSession.generation = 2; f.setSession({ lifecycleGeneration: 2 }); }
      return value;
    } } as KVNamespace;
  }
  expect((await f.send()).status).toBe(403);
  expect(f.requests).toEqual([]);
});

it('REQ-ENTERPRISE-091 AC2: enabling personal providers does not redirect Dynamic or Native Route selectors to personal transport', async () => {
  const f = fixture();
  const kv = f.env.KV as unknown as ReturnType<typeof createMockKV>;
  kv._set(SETUP_KEYS.DYNAMIC_ROUTES, ['managed-dynamic']);
  for (const model of ['managed-dynamic', 'dynamic/managed-dynamic',
    'cf-native-aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa', 'codeflare-enterprise']) {
    const response = await new LlmInterceptor({ props: { user: owner.user, personalPi: { ...owner, generation: 1 } } } as unknown as ExecutionContext, f.env)
      .fetch(new Request('https://api.openai.com/v1/chat/completions', { method: 'POST',
        headers: { authorization: 'Bearer synthetic-personal-key', 'content-type': 'application/json' },
        body: JSON.stringify({ model, messages: [] }) }));
    // The managed catalog is deliberately unavailable: managed requests must fail
    // closed rather than borrowing an enabled personal-provider exception.
    expect(response.status).toBeGreaterThanOrEqual(400);
  }
  expect(f.requests).toEqual([]);
});

it('REQ-ENTERPRISE-090 AC4: a reused native WebSocket outlives browser expiry but not Administration revocation', async () => {
  const f = fixture();
  const pair = new WebSocketPair();
  pair[1].accept();
  const received: unknown[] = [];
  pair[1].addEventListener('message', event => received.push(event.data));
  const next = () => new Promise<void>((resolve, reject) => {
    pair[1].addEventListener('message', () => resolve(), { once: true });
    pair[1].addEventListener('close', () => reject(new Error('Native transport closed before delivery')), { once: true });
  });
  const original = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.url.startsWith(issuer)) return original(input, init);
    return new Response(null, { status: 101, webSocket: pair[0] });
  });
  const interceptor = new LlmInterceptor({ props: { user: owner.user, personalPi: { ...owner, generation: 1 } } } as unknown as ExecutionContext, f.env);
  const response = await interceptor.fetch(new Request('https://chatgpt.com/backend-api/codex/responses',
    { headers: { upgrade: 'websocket', authorization: 'Bearer synthetic-personal-key' } }));
  expect(response.status).toBe(101);
  const client = (response as unknown as { webSocket: WebSocket }).webSocket;
  client.accept();
  try {
    let delivered = next();
    client.send('before-expiry');
    await delivered;
    f.human.expiresAt = 1;
    delivered = next();
    client.send('after-browser-expiry');
    await delivered;
    f.policy(false);
    const closed = new Promise<number>(resolve => client.addEventListener('close', event => resolve(event.code), { once: true }));
    client.send('after-revocation');
    expect(await closed).toBe(1008);
    expect(received).toEqual(['before-expiry', 'after-browser-expiry']);
    expect(f.accessRequests).toEqual([]);
  } finally {
    client.close();
    pair[1].close();
  }
});

it.each(['shutdown', 'session-deleted', 'replacement'])(
  'REQ-ENTERPRISE-090 AC4: reused WebSockets deny real session revocation: %s', async change => {
    const f = fixture();
    const pair = new WebSocketPair();
    pair[1].accept();
    const received: unknown[] = [];
    pair[1].addEventListener('message', event => received.push(event.data));
    vi.mocked(fetch).mockImplementation(async () => new Response(null, { status: 101, webSocket: pair[0] }));
    const response = await new LlmInterceptor({ props: { user: owner.user, personalPi: owner } } as unknown as ExecutionContext, f.env)
      .fetch(new Request('https://chatgpt.com/backend-api/codex/responses',
        { headers: { upgrade: 'websocket', authorization: 'Bearer synthetic-personal-key' } }));
    expect(response.status).toBe(101);
    const client = (response as unknown as { webSocket: WebSocket }).webSocket;
    client.accept();
    try {
      const delivered = new Promise<void>(resolve => pair[1].addEventListener('message', () => resolve(), { once: true }));
      client.send('active-session-frame');
      await delivered;
      if (change === 'shutdown') f.host._shutdownStartedAt = Date.now();
      if (change === 'session-deleted') f.setSession(null);
      if (change === 'replacement') { f.nativeSession.generation = 2; f.setSession({ lifecycleGeneration: 2 }); }
      const closed = new Promise<number>(resolve => client.addEventListener('close', event => resolve(event.code), { once: true }));
      client.send('revoked-session-frame');
      expect(await closed).toBe(1008);
      expect(received).toEqual(['active-session-frame']);
      expect(f.accessRequests).toEqual([]);
    } finally { client.close(); pair[1].close(); }
  },
);

it('REQ-ENTERPRISE-090 AC2: credential-free parent RPC wire contract contains only generation and trusted groups', async () => {
  const f = fixture();
  expect(await getPersonalPiSession(f.host, { bucket: owner.bucket, sessionId: owner.sessionId, email: owner.user }))
    .toEqual({ generation: 1, groups: ['Engineering'] });
});


// Public session-independent preparation plus historical D1-backed Host guards.
// Legacy Host RPC coverage below is not evidence of the new SDK profile transport.
function dispatcherSourcePreparation(f: ReturnType<typeof fixture>, host = f.host) {
  const previousRegistry = f.env.OPERATOR_REGISTRY;
  const previousActivities = f.env.OPERATOR_ACTIVITY;
  const prepared: Array<{ activityId: string; invocation: unknown }> = [];
  const selection = { controlsRevision: 1,
    operator: { operatorId: 'renovate-dispatcher', revision: 1, profile: 'dispatcher',
      invokers: { users: [owner.user], groups: [] }, policy: { capabilities: ['fetch', 'inference'] } },
    installation: { id: 'source-install', revision: 1, enabled: true, releaseId: 'source-release',
      configurationJson: '{}', policy: { capabilities: ['fetch', 'inference'], resourceProfileId: null } },
    release: { id: 'source-release', applicationVersion: 3, bundleDigest: 'a'.repeat(64) },
    manifestJson: JSON.stringify({ id: 'renovate-dispatcher', profile: 'dispatcher', intentVersion: '2',
      application: { controlVersion: 1 }, outputSchema: { type: 'object' }, inputSchema: {
        type: 'object', additionalProperties: false, required: ['repository', 'pullRequest'],
        properties: { repository: { type: 'string' }, pullRequest: { type: 'integer', minimum: 1 } },
      } }) };
  f.env.ENCRYPTION_KEY = btoa('s'.repeat(32));
  vi.spyOn(access, 'resolveBucketName').mockResolvedValue(owner.bucket);
  f.env.CONTAINER = { getByName: () => ({
    // Existing Host API remains available, but preparation must not need it.
    getPersonalPiSession: getPersonalPiSession.bind(null, host),
  }) } as unknown as Env['CONTAINER'];
  f.env.OPERATOR_REGISTRY = { getByName: () => ({ resolveManagementExecution: async (id: string) => id === 'source-install'
    ? { ok: true, value: selection } : previousRegistry!.getByName('registry').resolveManagementExecution(id) }) } as never;
  f.env.OPERATOR_ACTIVITY = { getByName: (id: string) => id === 'operator-activity' && previousActivities
    ? previousActivities.getByName(id) : {
      prepareAuthorized: async (intent: { activityId: string }, _context: unknown, invocation: string) => {
        prepared.push({ activityId: intent.activityId, invocation: JSON.parse(invocation) }); return { ok: true };
      },
    } } as unknown as NonNullable<Env['OPERATOR_ACTIVITY']>;
  const sourceSession = { sessionId: owner.sessionId, sessionGeneration: 1 };
  const prepare = (withSession = false) => prepareOperatorActivity({ installationId: 'source-install',
    invocation: { repository: 'owner/repo', pullRequest: 17 }, ...(withSession ? { sourceSession } : {}) },
  { human: f.human, accessJwt: 'synthetic-sealed-assertion' }, f.env);
  return { prepare, prepared, sourceSession };
}

it.each(['running', 'starting'] as const)(
  'REQ-OPERATOR-058/047: AC1 %s legacy Host remains readable while independent Dispatcher preparation preserves child input without a Pi process', async status => {
    const f = fixture();
    f.setSession({ status });
    const source = dispatcherSourcePreparation(f);
    expect(await getPersonalPiSession(f.host, { bucket: owner.bucket, sessionId: owner.sessionId, email: owner.user }, true))
      .toEqual({ generation: 1, groups: ['Engineering'] });
    const result = await source.prepare();
    source.sourceSession.sessionGeneration = 99;
    expect(source.prepared).toEqual([{ activityId: result.activityId,
      invocation: { repository: 'owner/repo', pullRequest: 17 } }]);
    expect(f.requests).toEqual([]);
    expect(f.egressRequests).toEqual([]);
  });

it.each(['foreign-owner', 'foreign-session', 'foreign-bucket', 'missing', 'stopped', 'stopping', 'unreachable',
  'termination', 'generation', 'memory-shutdown', 'durable-shutdown', 'restricted', 'unavailable'] as const)(
  'REQ-OPERATOR-058/047: AC1 legacy ordinary Host refuses %s without gating session-independent Dispatcher preparation', async fault => {
    const f = fixture();
    const source = dispatcherSourcePreparation(f);
    if (fault === 'foreign-owner') f.host._userEmail = 'another@example.test';
    if (fault === 'foreign-session') source.sourceSession.sessionId = 'foreignsession1';
    if (fault === 'foreign-bucket') f.host._bucketName = 'another-tenant';
    if (fault === 'missing') f.setSession(null);
    if (fault === 'stopped' || fault === 'stopping' || fault === 'unreachable') f.setSession({ status: fault });
    if (fault === 'termination') f.setSession({ terminationIntentId: 'stop-intent' });
    if (fault === 'generation') f.setSession({ lifecycleGeneration: 2 });
    if (fault === 'memory-shutdown') f.host._shutdownStartedAt = Date.now();
    if (fault === 'durable-shutdown') f.records.set('shutdownRequested', Date.now());
    if (fault === 'restricted') f.host._operatorPolicy = { schemaVersion: 1, networkHosts: [],
      github: { repositories: [], methods: [] }, storage: { readPrefixes: [], writePrefixes: [] },
      inference: { routeIds: [], defaultRouteId: null, reasoningLevels: [], defaultReasoningLevel: null, inheritUserDefaults: false } };
    if (fault === 'unavailable') f.env.USAGE_DB = { prepare: () => { throw Error('Session catalog unavailable'); } } as unknown as D1Database;
    await expect(getPersonalPiSession(f.host, { bucket: owner.bucket, sessionId: source.sourceSession.sessionId, email: owner.user }, true))
      .rejects.toThrow();
    const result = await source.prepare();
    expect(source.prepared).toEqual([{ activityId: result.activityId,
      invocation: { repository: 'owner/repo', pullRequest: 17 } }]);
    expect(f.requests).toEqual([]);
    expect(f.egressRequests).toEqual([]);
  });

it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
  'REQ-OPERATOR-058/047: AC1 invalid source generation %s refuses before Activity preparation', async generation => {
    const f = fixture();
    const source = dispatcherSourcePreparation(f);
    source.sourceSession.sessionGeneration = generation;
    await expect(source.prepare(true)).rejects.toMatchObject({ statusCode: 400 });
    expect(source.prepared).toEqual([]);
  });

it('REQ-OPERATOR-058/047: AC1 caller source generation cannot bind or broaden independent Dispatcher preparation', async () => {
  const f = fixture();
  const source = dispatcherSourcePreparation(f);
  source.sourceSession.sessionGeneration = 2;
  await expect(source.prepare(true)).rejects.toMatchObject({ statusCode: 400 });
  expect(await getPersonalPiSession(f.host, { bucket: owner.bucket, sessionId: owner.sessionId, email: owner.user }, true))
    .toEqual({ generation: 1, groups: ['Engineering'] });
  const result = await source.prepare();
  expect(source.prepared).toEqual([{ activityId: result.activityId,
    invocation: { repository: 'owner/repo', pullRequest: 17 } }]);
  expect(f.requests).toEqual([]);
  expect(f.egressRequests).toEqual([]);
});
