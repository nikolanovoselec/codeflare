/**
 * REQ-ENTERPRISE-004 / REQ-ENTERPRISE-024: LlmInterceptor — the security core of enterprise LLM routing.
 *
 * A WorkerEntrypoint the container DO wires into container egress. It holds the
 * AI Gateway secrets, maps the intercepted OpenAI host onto the AI Gateway REST
 * API (api.cloudflare.com/.../ai/v1/*), strips the container's placeholder auth,
 * stamps the gateway Authorization header + cf-aig-gateway-id + cf-aig-metadata
 * (per-user, from DO props), and streams the upstream response back WITHOUT
 * buffering. Primary transport is the REST API; on a 404 for a model-routable
 * request it falls back to the deprecated-but-functional gateway.ai.cloudflare.com
 * /compat path (which still carries every provider, e.g. google-ai-studio),
 * authenticating with cf-aig-authorization instead of Authorization (AD74).
 *
 * AC1. api.openai.com/v1/chat/completions
 *      -> api.cloudflare.com/client/v4/accounts/{acct}/ai/v1/chat/completions.
 * AC2. account id + gateway id are derived from AIG_GATEWAY_URL (account in the
 *      URL path; gateway in the cf-aig-gateway-id header).
 * AC3. The upstream response (text/event-stream) is streamed back, status +
 *      content-type preserved. Former AC3 terminator repair is now
 *      REQ-ENTERPRISE-097 AC1–AC3 (idempotent; tool_calls vs stop).
 * AC4. Authorization: Bearer <AIG_TOKEN> carries the gateway token (standard
 *      header, not cf-aig-authorization); cf-aig-metadata carries props.user
 *      stamped verbatim — the user's email (per-user gateway analytics).
 * AC5. The container's inbound Authorization / x-api-key placeholder is NOT
 *      forwarded upstream (replaced by the gateway token); unrelated headers survive.
 * AC6. An unmapped host (incl. api.anthropic.com — not an enterprise agent host)
 *      returns 400 before any fetch.
 * AC7. AIG_GATEWAY_URL unset/unparseable -> 503 before any fetch.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Env } from '../types';
import { listNativeProviderConfigs } from '../lib/ai-gateway-management';
import { setLogLevel } from '../lib/logger';
import { LlmInterceptor, nativeReplayStateKey } from '../llm-interceptor';
import { getBuiltInProfileRef, type ReasoningProfileId } from '../lib/reasoning-profiles';
import { connectionFingerprint } from '../lib/reasoning-verification';
import { createNativeTarget, nativeTargetHandle, serializeNativeAiTargets } from '../lib/native-ai-targets';
import { routingInventoryFixtures, verifiedRoutingConfiguration } from './helpers/verified-routing';
import type { JwtStampingAuthority, JwtStampingPolicy } from '../operators/jwt-stamping';
import type { OperatorPolicy } from '../operators/policy';
import { forwardDispatcherSdkHttp } from '../operators/dispatcher-sdk-services';
import { createOperatorExecutionContext } from '../operators/execution-context';
import type { OperatorRuntimePlan } from '../operators/activity';
import * as access from '../lib/access';
import { bedrockChunkFrame, bedrockEventFrame, bedrockToolResponse, readOpenAiToolTurn } from './helpers/bedrock-eventstream';
import { pendingRecipient, within } from './helpers/pending-recipient';

vi.mock('../lib/ai-gateway-management', async (original) => ({
  ...await original<typeof import('../lib/ai-gateway-management')>(),
  loadActiveRouteVersion: vi.fn(async (_account: string, _gateway: string, route: string) => routingInventoryFixtures.get(route)),
  listNativeProviderConfigs: vi.fn(async () => [
    { id: 'bedrock-default', provider: 'aws-bedrock', gatewayId: 'gw', defaultSelection: true },
    { id: 'gemini-default', provider: 'google-ai-studio', gatewayId: 'gw', alias: 'default', defaultSelection: false },
    { id: 'openai-default', provider: 'openai', gatewayId: 'gw', alias: 'default', defaultSelection: false },
    { id: 'mesh-default', provider: 'codeflare-inference-mesh', gatewayId: 'gw', alias: 'default', defaultSelection: false },
  ]),
  listCustomProviderSlugs: vi.fn(async () => new Set(['codeflare-inference-mesh'])),
}));
const GATEWAY = 'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/gw';
const REST_BASE = 'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai';
const AIG_TOKEN = 'aig-secret-token';
const SESSION_USER = 'nikola@novoselec.ch';
const jwtAuthority: JwtStampingAuthority = { human: { subject: 'human', email: SESSION_USER,
  issuer: 'https://access.example.test', audiences: ['audience'], issuedAt: Math.floor(Date.now() / 1000) - 10,
  expiresAt: Math.floor(Date.now() / 1000) + 300 }, accessJwt: 'verified.jwt' }; // per-session attribution: the user's email (REQ-ENTERPRISE-004 AC4)

/** Construct an interceptor with the given env + per-session props. */
function makeInterceptor(envOverrides: Partial<Env> = {}, props: { user: string; sessionId?: string; groups?: string[]; gatewayUrl?: string; gatewayId?: string; token?: string; jwtStamping?: JwtStampingPolicy; jwtAuthority?: JwtStampingAuthority; operatorInference?: { activityId: string; operatorId: string; policy: OperatorPolicy; trusted: { routeId: string; reasoningLevel: string | null } } } = { user: SESSION_USER, sessionId: 'session-1' }, onKvPut?: (key: string, value: string) => void) {
  // The interceptor now reads the route catalog from KV; tests pass a __kv map
  // of key -> JSON string via envOverrides, which backs a minimal KV.get stub.
  const kvStore: Record<string, string> = { ...((envOverrides as { __kv?: Record<string, string> }).__kv ?? {
    'setup:dynamic_routes': JSON.stringify(['codeflare-enterprise']),
    'setup:default_route': JSON.stringify({ route: 'codeflare-enterprise', reasoning: 'off' }),
    'setup:reasoning_configuration': JSON.stringify({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: { 'codeflare-enterprise': { activeProfile: getBuiltInProfileRef('openai-gpt-chat-tools-off') } } }),
  }) };
  if (kvStore['setup:reasoning_configuration']) {
    try {
      const configuration = verifiedRoutingConfiguration(JSON.parse(kvStore['setup:reasoning_configuration']), { gatewayUrl: props.gatewayUrl ?? envOverrides.AIG_GATEWAY_URL ?? GATEWAY, gatewayId: props.gatewayId ?? envOverrides.AIG_GATEWAY_ID, token: props.token ?? envOverrides.AIG_TOKEN ?? AIG_TOKEN });
      const routes = JSON.parse(kvStore['setup:dynamic_routes'] ?? '[]') as string[];
      const selected = JSON.parse(kvStore['setup:default_route'] ?? 'null');
      configuration.fallbackRouting = routes.length ? { enabled: true, routes, defaultRoute: routes.includes(selected?.route) ? selected.route : routes[0], reasoning: selected?.reasoning ?? 'off' } : { enabled: false };
      kvStore['setup:reasoning_configuration'] = JSON.stringify(configuration);
    } catch { /* malformed fixture stays malformed */ }
  }
  const env = { AIG_GATEWAY_URL: GATEWAY, AIG_TOKEN, KV: { get: async (k: string, type?: string) => {
    const raw = kvStore[k];
    return raw !== undefined && type === 'json' ? JSON.parse(raw) : raw ?? null;
  }, put: async (k: string, value: string) => { kvStore[k] = value; onKvPut?.(k, value); } }, ...envOverrides } as unknown as Env;
  // The DO instantiates this via ctx.exports.LlmInterceptor({ props }); props
  // land on ctx.props. A minimal ctx stub mirrors that shape for the unit test.
  const ctx = { props } as unknown as ExecutionContext;
  return new LlmInterceptor(ctx, env);
}

/** A captured record of the last upstream fetch the interceptor made. */
let lastFetch: { url: string; method: string; headers: Headers; body: string } | null;

beforeEach(() => {
  lastFetch = null;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const req = input as Request;
    const body = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text();
    lastFetch = { url: req.url, method: req.method, headers: req.headers, body };
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"delta":"hi"}\n\n'));
        controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('REQ-ENTERPRISE-004: OpenAI host -> AI Gateway REST API mapping', () => {
  it('REQ-OPERATOR-004: stamps the verified assertion on the actual Gateway recipient without replacing gateway auth', async () => {
    const res = await makeInterceptor({}, { user: SESSION_USER, sessionId: 'session-1',
      jwtStamping: { mode: 'list', destinations: ['api.cloudflare.com'] }, jwtAuthority }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{"model":"dynamic/codeflare-enterprise"}',
        headers: { 'cf-access-jwt-assertion': 'spoof' } }),
    );
    expect(res.status).toBe(200);
    expect(lastFetch?.headers.get('cf-access-jwt-assertion')).toBe('verified.jwt');
    expect(lastFetch?.headers.get('authorization')).toBe(`Bearer ${AIG_TOKEN}`);
  });

  it('AC1: api.openai.com/v1/chat/completions -> REST /ai/v1/chat/completions under the account', async () => {
    const res = await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{"model":"dynamic/codeflare-enterprise"}' }),
    );
    expect(res.status).toBe(200);
    expect(lastFetch?.url).toBe(`${REST_BASE}/v1/chat/completions`);
  });

  it('AC1: preserves the path verbatim under /ai (e.g. /v1/responses)', async () => {
    await makeInterceptor().fetch(new Request('https://api.openai.com/v1/responses', { method: 'POST', body: '{}' }));
    expect(lastFetch?.url).toBe(`${REST_BASE}/v1/responses`);
  });

  it('AC1: preserves the query string when mapping', async () => {
    await makeInterceptor().fetch(new Request('https://api.openai.com/v1/models?limit=5', { method: 'GET' }));
    expect(lastFetch?.url).toBe(`${REST_BASE}/v1/models?limit=5`);
  });

  it('AC2: forwards the gateway id (from AIG_GATEWAY_URL) without overriding Dynamic Route timeout', async () => {
    await makeInterceptor().fetch(new Request('https://api.openai.com/v1/chat/completions', {
      method: 'POST', body: '{}', headers: { 'cf-aig-request-timeout': '1' },
    }));
    expect(lastFetch?.headers.get('cf-aig-gateway-id')).toBe('gw');
    // Dynamic Routes own the timeout on their deployed AIGW model nodes. A
    // container-supplied override is removed rather than forwarded.
    expect(lastFetch?.headers.get('cf-aig-request-timeout')).toBeNull();
  });

  it('AC2: a trailing slash on AIG_GATEWAY_URL is tolerated (account/gateway still parse)', async () => {
    await makeInterceptor({ AIG_GATEWAY_URL: `${GATEWAY}/` } as Partial<Env>).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    expect(lastFetch?.url).toBe(`${REST_BASE}/v1/chat/completions`);
    expect(lastFetch?.headers.get('cf-aig-gateway-id')).toBe('gw');
  });
});

describe('REQ-ENTERPRISE-017: AI Gateway URL/token resolved from props (wizard) with env fallback', () => {
  // The DO resolves the gateway URL+token (wizard KV first, deploy-secret env fallback —
  // getAigConfig) and passes them via props; the interceptor must PREFER the props and
  // fall back to its own env only when a prop is absent.
  const PROPS_GATEWAY = 'https://gateway.ai.cloudflare.com/v1/abcdef0123456789abcdef0123456789/wizgw';
  const PROPS_ACCOUNT_API = 'https://api.cloudflare.com/client/v4/accounts/abcdef0123456789abcdef0123456789/';
  const PROPS_REST_BASE = 'https://api.cloudflare.com/client/v4/accounts/abcdef0123456789abcdef0123456789/ai';

  function interceptorWith(props: { user: string; gatewayUrl?: string; gatewayId?: string; token?: string }, envOverrides: Partial<Env> = {}) {
    return makeInterceptor(envOverrides, props);
  }

  it('routes to the props gateway URL + token, overriding the env', async () => {
    await interceptorWith({ user: SESSION_USER, gatewayUrl: PROPS_GATEWAY, token: 'wizard-token' }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    expect(lastFetch?.url).toBe(`${PROPS_REST_BASE}/v1/chat/completions`);
    expect(lastFetch?.headers.get('authorization')).toBe('Bearer wizard-token');
    expect(lastFetch?.headers.get('cf-aig-gateway-id')).toBe('wizgw');
  });

  it('uses the configured gateway name with the account API base URL', async () => {
    await interceptorWith({ user: SESSION_USER, gatewayUrl: PROPS_ACCOUNT_API, gatewayId: 'wizgw', token: 'wizard-token' }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    expect(lastFetch?.url).toBe(`${PROPS_REST_BASE}/v1/chat/completions`);
    expect(lastFetch?.headers.get('cf-aig-gateway-id')).toBe('wizgw');
  });

  it('falls back to env gateway URL + token when the props are absent', async () => {
    await interceptorWith({ user: SESSION_USER }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    expect(lastFetch?.url).toBe(`${REST_BASE}/v1/chat/completions`);
    expect(lastFetch?.headers.get('authorization')).toBe(`Bearer ${AIG_TOKEN}`);
  });
});

describe('REQ-ENTERPRISE-004: gateway authorization + per-user metadata', () => {
  it('AC4: stamps the standard Authorization header with the gateway token', async () => {
    await makeInterceptor().fetch(new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }));
    expect(lastFetch?.headers.get('authorization')).toBe(`Bearer ${AIG_TOKEN}`);
    // On the REST leg, cf-aig-authorization is NOT set — that header is the compat-leg auth.
    expect(lastFetch?.headers.get('cf-aig-authorization')).toBeNull();
  });

  it('AC4: stamps cf-aig-metadata with props.user verbatim (the user email)', async () => {
    await makeInterceptor({}, { user: SESSION_USER }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    const metadata = lastFetch?.headers.get('cf-aig-metadata');
    expect(metadata).toBeTruthy();
    const parsed = JSON.parse(metadata as string);
    expect(parsed.user).toBe(SESSION_USER);
    expect(parsed.user).toContain('@'); // the per-session prop is now the user's email
  });

  it('AC4: falls back to user="unknown" when props are absent', async () => {
    const interceptor = makeInterceptor({}, { user: undefined as unknown as string });
    await interceptor.fetch(new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }));
    const parsed = JSON.parse(lastFetch?.headers.get('cf-aig-metadata') as string);
    expect(parsed.user).toBe('unknown');
  });

  it('stamps one group_<sanitized>_<hash>=1 tag per matched group and NO scalar group key', async () => {
    await makeInterceptor({}, { user: SESSION_USER, groups: ['codeflare_admins', 'Dev Team'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{"model":"x"}' }),
    );
    const parsed = JSON.parse(lastFetch?.headers.get('cf-aig-metadata') as string);
    expect(parsed.user).toBe(SESSION_USER);
    expect('group' in parsed).toBe(false); // scalar dropped
    const groupKeys = Object.keys(parsed).filter((k) => k.startsWith('group_'));
    expect(groupKeys).toHaveLength(2);
    for (const k of groupKeys) expect(parsed[k]).toBe(1); // value is a filterable scalar
    // sanitization: spaces/case folded into the key
    expect(groupKeys.some((k) => k.includes('dev_team'))).toBe(true);
  });

  it('stamps exactly { user } with no group_* keys when groups is empty/absent', async () => {
    await makeInterceptor().fetch(new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{"model":"x"}' }));
    const parsed = JSON.parse(lastFetch?.headers.get('cf-aig-metadata') as string);
    expect(Object.keys(parsed)).toEqual(['user']);
  });

  it('truncates to 4 group tags (user + 4 = CF 5-tag cap) deterministically in configured order and warns', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await makeInterceptor({}, { user: SESSION_USER, groups: ['g1', 'g2', 'g3', 'g4', 'g5', 'g6'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{"model":"x"}' }),
    );
    const parsed = JSON.parse(lastFetch?.headers.get('cf-aig-metadata') as string);
    const groupKeys = Object.keys(parsed).filter((k) => k.startsWith('group_'));
    expect(groupKeys).toHaveLength(4); // 4 groups + 1 user = 5 total (CF cap)
    expect(groupKeys.some((k) => k.startsWith('group_g1_'))).toBe(true); // first kept
    expect(groupKeys.some((k) => k.startsWith('group_g5_'))).toBe(false); // 5th/6th dropped
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('g5, g6')); // drop logged, not silent
  });
});

describe('REQ-ENTERPRISE-004: placeholder-auth stripping', () => {
  it('AC5: replaces the container Authorization placeholder with the gateway token and strips x-api-key, keeps unrelated headers', async () => {
    await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { Authorization: 'Bearer codeflare-enterprise', 'x-api-key': 'codeflare-enterprise', 'X-Custom': 'keepme' },
        body: '{}',
      }),
    );
    // The placeholder is gone, replaced by the real gateway token (not the placeholder value).
    expect(lastFetch?.headers.get('authorization')).toBe(`Bearer ${AIG_TOKEN}`);
    expect(lastFetch?.headers.get('x-api-key')).toBeNull();
    expect(lastFetch?.headers.get('x-custom')).toBe('keepme');
  });

  // REQ-ENTERPRISE-007: gateway route-pinning — the interceptor derives the gateway id Worker-side
  it('AC5: a client-supplied cf-aig-gateway-id is overwritten with the interceptor-derived gateway id', async () => {
    await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'cf-aig-gateway-id': 'attacker-gateway' },
        body: '{}',
      }),
    );
    // cf-aig-* control headers are interceptor-owned: the client value is replaced
    // by the gateway id parsed from AIG_GATEWAY_URL, never honoured.
    expect(lastFetch?.headers.get('cf-aig-gateway-id')).toBe('gw');
  });

  it('AC5: a client-supplied cf-aig-authorization is stripped, never forwarded on the REST leg', async () => {
    await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'cf-aig-authorization': 'Bearer attacker-token' },
        body: '{}',
      }),
    );
    // cf-aig-authorization is the compat-leg auth and is never set on the REST leg,
    // so a container-supplied value must be stripped — otherwise it would ride the
    // REST leg unmodified (the REST leg authenticates via Authorization: Bearer).
    expect(lastFetch?.headers.get('cf-aig-authorization')).toBeNull();
  });
});

describe('REQ-ENTERPRISE-032: selected-route capability translation', () => {
  const configuredRoutes = () => ({
    __kv: {
      'setup:dynamic_routes': JSON.stringify(['general_usage', 'development']),
      'setup:default_route': JSON.stringify({ route: 'general_usage', reasoning: 'off' }),
      'setup:route_context_windows': JSON.stringify({ general_usage: 262144, development: 262144 }),
      'setup:reasoning_configuration': JSON.stringify({
        schemaVersion: 1,
        customProfileRevisions: [],
        routeAssignments: {
          general_usage: { activeProfile: getBuiltInProfileRef('workers-ai-glm-thinking') },
          development: { activeProfile: getBuiltInProfileRef('workers-ai-kimi-k-thinking') },
        },
      }),
    },
  } as unknown as Partial<Env>);

  const send = async (model: string, effort?: unknown) => {
    const response = await makeInterceptor(configuredRoutes()).fetch(
      new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'hello' }],
          ...(effort !== undefined && { reasoning_effort: effort }),
          reasoning: { effort: 'high' },
          chat_template_kwargs: { unrelated: 'preserved', enable_thinking: false },
        }),
      }),
    );
    return { response, payload: lastFetch ? JSON.parse(lastFetch.body) as Record<string, any> : null };
  };

  it('REQ-ENTERPRISE-004: enabled personal permission preserves sanctioned Dynamic Route routing', async () => {
    const env = configuredRoutes() as Partial<Env> & { __kv: Record<string, string> };
    env.__kv['setup:enterprise_access_group'] = 'engineering';
    env.__kv['setup:group_routing'] = JSON.stringify({ engineering: {
      routes: ['general_usage', 'development'], defaultRoute: 'general_usage', reasoning: 'off', allowPersonalPiProviders: true,
    } });
    const personalPi = { bucket: 'owner-bucket', sessionId: 'ownersession1', user: 'owner@example.test', generation: 1 };
    const props = { user: personalPi.user, sessionId: personalPi.sessionId, groups: ['engineering'], personalPi };
    const response = await makeInterceptor({ ...env, ENTERPRISE_MODE: 'active', CONTAINER: {
      getByName: () => ({ getPersonalPiSession: async () => ({ generation: 1, groups: ['engineering'] }) }),
    } } as unknown as Partial<Env>, props).fetch(new Request('https://api.openai.com/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer synthetic-personal-key', 'x-api-key': 'synthetic-personal-key' },
      body: JSON.stringify({ model: 'development', reasoning_effort: 'medium', messages: [{ role: 'user', content: 'hello' }] }),
    }));
    expect(lastFetch?.url).toBe(`${REST_BASE}/v1/chat/completions`);
    expect(JSON.parse(lastFetch!.body)).toMatchObject({ model: 'dynamic/development', reasoning_effort: 'medium' });
    expect(lastFetch?.headers.get('authorization')).toBe(`Bearer ${AIG_TOKEN}`);
    expect(lastFetch?.headers.get('cf-aig-authorization')).toBeNull();
    expect(lastFetch?.headers.get('x-api-key')).toBeNull();
    expect(lastFetch?.headers.get('cf-aig-gateway-id')).toBe('gw');
    expect(JSON.parse(lastFetch!.headers.get('cf-aig-metadata')!)).toMatchObject({ user: 'owner@example.test' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const text = await response.text();
    expect(text).toContain('data: {"delta":"hi"}');
    expect(text).toContain('data: [DONE]');
  });

  it('AC2: loads the profile for the route selected through Pi /model', async () => {
    const glm = await send('general_usage', 'off');
    expect(glm.response.status).toBe(200);
    expect(glm.payload!.model).toBe('dynamic/general_usage');
    expect(glm.payload!.chat_template_kwargs.enable_thinking).toBe(false);

    const kimi = await send('development', 'medium');
    expect(kimi.response.status).toBe(200);
    expect(kimi.payload!.model).toBe('dynamic/development');
    expect(kimi.payload!.chat_template_kwargs.enable_thinking).toBe(true);
  });

  it('AC2: unknown or disallowed handles preserve the existing safe fallback to the scope default', async () => {
    const { response, payload } = await send('not-allowed');
    expect(response.status).toBe(200);
    expect(payload!.model).toBe('dynamic/general_usage');
    expect(payload!.chat_template_kwargs.enable_thinking).toBe(false);
  });

  it('REQ-ENTERPRISE-100 AC3: exact-model requests never fall back after the selected Gateway route is revoked', async () => {
    const request = (model: string) => new Request('https://api.openai.com/v1/chat/completions', {
      method: 'POST', headers: { 'x-codeflare-exact-model': '1' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'merge fixture' }] }),
    });
    const selected = configuredRoutes() as Partial<Env> & { __kv: Record<string, string> };
    selected.__kv['setup:default_route'] = JSON.stringify({ route: 'development', reasoning: 'medium' });
    expect((await makeInterceptor(selected).fetch(request('development'))).status).toBe(200);
    expect(JSON.parse(lastFetch!.body).model).toBe('dynamic/development');
    expect(lastFetch!.headers.has('x-codeflare-exact-model')).toBe(false);

    vi.mocked(globalThis.fetch).mockClear();
    expect((await makeInterceptor(configuredRoutes()).fetch(request('development'))).status).toBe(403);
    const revoked = configuredRoutes() as Partial<Env> & { __kv: Record<string, string> };
    revoked.__kv['setup:dynamic_routes'] = JSON.stringify(['general_usage']);
    expect((await makeInterceptor(revoked).fetch(request('development'))).status).toBe(403);
    expect(vi.mocked(globalThis.fetch)).not.toHaveBeenCalled();
  });

  it('AC2: uses the scope default only when Pi sends no canonical level', async () => {
    const { payload } = await send('general_usage');
    expect(payload!.chat_template_kwargs.enable_thinking).toBe(false);
  });

  it('prefers Medium on a selected route when the scope default Off is not supported and no level was requested', async () => {
    const { response, payload } = await send('development');
    expect(response.status).toBe(200);
    expect(payload!.reasoning_effort).toBe('medium');
  });

  it('REQ-ENTERPRISE-071: applies Bedrock tool-name repair to a Dynamic Route provider-default profile', async () => {
    const env = { __kv: {
      'setup:dynamic_routes': JSON.stringify(['bedrock_opus']),
      'setup:default_route': JSON.stringify({ route: 'bedrock_opus', reasoning: 'off' }),
      'setup:reasoning_configuration': JSON.stringify({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: {
        bedrock_opus: { activeProfile: getBuiltInProfileRef('dynamic-bedrock-anthropic-provider-default') },
      } }),
    } } as unknown as Partial<Env>;
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
      const request = input as Request; lastFetch = { url: request.url, method: request.method, headers: request.headers, body: await request.text() };
      return new Response([
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'bedrock-call', type: 'function', function: { name: 'lookup', arguments: '{}' } }] }, finish_reason: null }] })}`,
        `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'lookup', arguments: '' } }] }, finish_reason: null }] })}`,
        'data: [DONE]', '',
      ].join('\n\n'), { headers: { 'content-type': 'text/event-stream' } });
    });
    const response = await makeInterceptor(env).fetch(new Request('https://api.openai.com/v1/chat/completions', {
      method: 'POST', body: JSON.stringify({ model: 'bedrock_opus', messages: [], tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }] }),
    }));
    expect(JSON.parse(lastFetch!.body).model).toBe('dynamic/bedrock_opus');
    const text = await response.text();
    expect((text.match(/"name":"lookup"/g) ?? [])).toHaveLength(1);
    expect(text).toContain('"finish_reason":"tool_calls"');
  });

  it.each([
    ['off', 'low'],
    ['minimal', 'low'],
    ['medium', 'medium'],
    ['max', 'high'],
  ])('REQ-ENTERPRISE-032: translates Kimi %s within the selected profile to wire effort %s, using the next higher level for Off', async (level, effort) => {
    const { response, payload } = await send('development', level);
    expect(response.status).toBe(200);
    expect(payload).toEqual({
      model: 'dynamic/development',
      messages: [{ role: 'user', content: 'hello' }],
      reasoning_effort: effort,
      chat_template_kwargs: { unrelated: 'preserved', enable_thinking: true, clear_thinking: false },
    });
  });

  it('REQ-ENTERPRISE-032: an unrecognized reasoning hint uses the selected route preferred mapping', async () => {
    const { response, payload } = await send('development', 'unrecognized');
    expect(response.status).toBe(200);
    expect(payload!.model).toBe('dynamic/development');
    expect(payload!.reasoning_effort).toBe('medium');
  });

  it.each(['off', 'max'])('REQ-ENTERPRISE-032: maps %s to the only executable level in the assigned off-only Dynamic Route profile', async (level) => {
    const response = await makeInterceptor().fetch(new Request('https://api.openai.com/v1/chat/completions', {
      method: 'POST', body: JSON.stringify({ model: 'codeflare-enterprise', reasoning_effort: level, messages: [{ role: 'user', content: 'hello' }] }),
    }));
    expect(response.status).toBe(200);
    expect(JSON.parse(lastFetch!.body)).toEqual({
      model: 'dynamic/codeflare-enterprise', reasoning_effort: 'none', messages: [{ role: 'user', content: 'hello' }],
    });
  });

  it.each(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])('REQ-ENTERPRISE-032: normalizes Dynamic Route provider-default %s without losing tools, replay, or unrelated fields', async (level) => {
    const env = { __kv: {
      'setup:dynamic_routes': JSON.stringify(['bedrock_opus']),
      'setup:default_route': JSON.stringify({ route: 'bedrock_opus', reasoning: 'off' }),
      'setup:reasoning_configuration': JSON.stringify({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: {
        bedrock_opus: { activeProfile: getBuiltInProfileRef('dynamic-bedrock-anthropic-provider-default') },
      } }),
    } } as unknown as Partial<Env>;
    const preserved = {
      stream: true, temperature: 0.4,
      messages: [
        { role: 'user', content: 'Look up x' },
        { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }] },
        { role: 'tool', tool_call_id: 'call_1', content: 'found' },
      ],
      tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }],
      tool_choice: 'auto',
    };
    const response = await makeInterceptor(env).fetch(new Request('https://api.openai.com/v1/chat/completions', {
      method: 'POST', body: JSON.stringify({
        ...preserved, model: 'bedrock_opus', reasoning_effort: level, reasoning: { effort: 'high' }, thinking: { type: 'enabled', budget_tokens: 1024 },
        chat_template_kwargs: { enable_thinking: true, thinking: true, clear_thinking: false, unrelated: { value: 'keep' } },
      }),
    }));
    expect(response.status).toBe(200);
    expect(lastFetch?.url).toBe(`${REST_BASE}/v1/chat/completions`);
    expect(JSON.parse(lastFetch!.body)).toEqual({ ...preserved, model: 'dynamic/bedrock_opus', chat_template_kwargs: { unrelated: { value: 'keep' } } });
  });

  it('denies legacy assignments without server verification when the atomic configuration is absent', async () => {
    const env = configuredRoutes() as any;
    delete env.__kv['setup:reasoning_configuration'];
    env.__kv['setup:route_context_windows'] = JSON.stringify({
      general_usage: { contextWindow: 262144, reasoningProfile: 'workers-ai-glm-5.3' },
      development: { contextWindow: 262144, reasoningProfile: 'workers-ai-kimi-k2.6' },
    });
    const response = await makeInterceptor(env).fetch(new Request('https://api.openai.com/v1/chat/completions', {
      method: 'POST', body: JSON.stringify({ model: 'development', messages: [], reasoning_effort: 'low' }),
    }));
    expect(response.status).toBe(403);
    expect(lastFetch).toBeNull();
  });

  it('AC3: fails closed when atomic data is unreadable or legacy data is malformed, ambiguous, or GPT-OSS', async () => {
    const fixtures: Array<{ atomic?: string; legacy: string | Record<string, unknown> }> = [
      { atomic: '{not-json', legacy: { development: { contextWindow: 262144, reasoningProfile: 'workers-ai-kimi-k2.6' } } },
      { legacy: '{not-json' },
      { legacy: { development: { contextWindow: 262144, reasoningProfile: 'workers-ai-gpt-oss' } } },
      { legacy: { development: 262144 } },
    ];
    for (const fixture of fixtures) {
      lastFetch = null;
      const env = configuredRoutes() as any;
      if (fixture.atomic === undefined) delete env.__kv['setup:reasoning_configuration'];
      else env.__kv['setup:reasoning_configuration'] = fixture.atomic;
      env.__kv['setup:route_context_windows'] = typeof fixture.legacy === 'string'
        ? fixture.legacy
        : JSON.stringify(fixture.legacy);
      const response = await makeInterceptor(env).fetch(new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST', body: JSON.stringify({ model: 'development', messages: [], reasoning_effort: 'low' }),
      }));
      expect(response.status).toBe(403);
      expect(lastFetch).toBeNull();
    }
  });
});

describe('REQ-ENTERPRISE-004: streaming passthrough (no buffering)', () => {
  it('AC3: preserves the text/event-stream content-type and streams the body', async () => {
    const res = await makeInterceptor().fetch(new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }));
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const text = await res.text();
    expect(text).toContain('data: {"delta":"hi"}');
    expect(text).toContain('data: [DONE]');
  });

  it('AC3: forwards the upstream status verbatim', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response('rate limited', { status: 429, headers: { 'content-type': 'text/plain' } }),
    );
    const res = await makeInterceptor().fetch(new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }));
    expect(res.status).toBe(429);
  });
});

// REQ-ENTERPRISE-097 AC1–AC3: extracted from REQ-ENTERPRISE-004 AC3; legacy test titles remain unchanged.
describe('REQ-ENTERPRISE-004: streaming terminator repair (AC3 — dynamic-route finish_reason fix)', () => {
  const dataLine = (obj: unknown): string => `data: ${JSON.stringify(obj)}\n\n`;
  const sse = (chunks: string[]): Response => {
    const stream = new ReadableStream({
      start(controller) {
        for (const c of chunks) controller.enqueue(new TextEncoder().encode(c));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };

  it('injects a finish_reason:"stop" chunk before [DONE] when the upstream omits it (dynamic-route bug)', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async () =>
      sse([
        dataLine({ id: 'x', model: 'm', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] }),
        dataLine({ id: 'x', model: 'm', choices: [{ index: 0, delta: {}, finish_reason: null }] }),
        'data: [DONE]\n\n',
      ]),
    );
    const res = await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    const text = await res.text();
    expect(text).toContain('"finish_reason":"stop"');
    expect(text.indexOf('"finish_reason":"stop"')).toBeLessThan(text.indexOf('data: [DONE]'));
  });

  it('is idempotent: does not add a second terminator when the upstream already sends finish_reason', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async () =>
      sse([
        dataLine({ id: 'x', model: 'm', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] }),
        dataLine({ id: 'x', model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
        'data: [DONE]\n\n',
      ]),
    );
    const res = await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    const text = await res.text();
    expect((text.match(/"finish_reason":"stop"/g) ?? []).length).toBe(1);
  });

  it('synthesizes finish_reason:"tool_calls" when the stream carried tool-call deltas', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async () =>
      sse([
        dataLine({
          id: 'x',
          model: 'm',
          choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: 'read' } }] }, finish_reason: null }],
        }),
        'data: [DONE]\n\n',
      ]),
    );
    const res = await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    const text = await res.text();
    expect(text).toContain('"finish_reason":"tool_calls"');
    expect(text.indexOf('"finish_reason":"tool_calls"')).toBeLessThan(text.indexOf('data: [DONE]'));
  });

  it('does not touch a non-chat-completions stream (e.g. /responses passes through unchanged)', async () => {
    const chunks = ['data: {"type":"response.output_text.delta","delta":"héllo 🌍"}\n\n', 'data: [DONE]\n\n'];
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => {
      const upstream = sse(chunks);
      return new Response(upstream.body, { status: 202, headers: { 'content-type': 'text/event-stream', 'x-request-id': 'responses-preserved' } });
    });
    const res = await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/responses', { method: 'POST', body: '{}' }),
    );
    expect(res.status).toBe(202);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    expect(res.headers.get('x-request-id')).toBe('responses-preserved');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new TextEncoder().encode(chunks.join('')));
  });

  it('reassembles a [DONE] marker split across chunk boundaries (line-buffering)', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async () =>
      sse([
        dataLine({ id: 'x', model: 'm', choices: [{ index: 0, delta: { content: 'hi' }, finish_reason: null }] }),
        'data: [DO',
        'NE]\n\n',
      ]),
    );
    const res = await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    const text = await res.text();
    expect((text.match(/"finish_reason":"stop"/g) ?? []).length).toBe(1);
    expect(text.indexOf('"finish_reason":"stop"')).toBeLessThan(text.indexOf('data: [DONE]'));
  });

  it('reassembles a content frame split mid-JSON across chunk boundaries (no corruption, single terminator)', async () => {
    const frame = dataLine({ id: 'x', model: 'm', choices: [{ index: 0, delta: { content: 'hello' }, finish_reason: null }] });
    const mid = Math.floor(frame.length / 2);
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async () =>
      sse([frame.slice(0, mid), frame.slice(mid), 'data: [DONE]\n\n']),
    );
    const res = await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    const text = await res.text();
    expect(text).toContain('"content":"hello"');
    expect((text.match(/"finish_reason":"stop"/g) ?? []).length).toBe(1);
  });
});

describe('Feature C: catalog-driven dynamic-route mapping (replaces AIG_LANGUAGE_MODEL) / REQ-ENTERPRISE-007', () => {
  // Setup persists the catalog under SETUP_KEYS.DYNAMIC_ROUTES (JSON string[]) and
  // the default under SETUP_KEYS.DEFAULT_ROUTE (JSON { route, reasoning }). The
  // harness injects both via the __kv map (see makeInterceptor).
  const withCatalog = (routes: string[], def?: string) =>
    ({
      __kv: {
        'setup:dynamic_routes': JSON.stringify(routes),
        'setup:route_context_windows': JSON.stringify(Object.fromEntries(routes.map((route) => [route, 262144]))),
        'setup:reasoning_configuration': JSON.stringify({
          schemaVersion: 1,
          customProfileRevisions: [],
          routeAssignments: Object.fromEntries(routes.map((route) => [route, { activeProfile: getBuiltInProfileRef('workers-ai-glm-thinking') }])),
        }),
        ...(def !== undefined && { 'setup:default_route': JSON.stringify({ route: def, reasoning: 'off' }) }),
      },
    } as unknown as Partial<Env>);

  it('REQ-OPERATOR-007: enforces parent-trusted route/reasoning over child payload and stamps trusted attribution', async () => {
    const restricted: OperatorPolicy = { schemaVersion: 1, networkHosts: [], github: { repositories: [], methods: [] },
      storage: { readPrefixes: [], writePrefixes: [] }, inference: { routeIds: ['production'],
        defaultRouteId: 'production', reasoningLevels: ['high'], defaultReasoningLevel: 'high', inheritUserDefaults: false } };
    await makeInterceptor(withCatalog(['development', 'production'], 'development'), { user: SESSION_USER,
      operatorInference: { activityId: 'activity-1', operatorId: 'operator-1', policy: restricted,
        trusted: { routeId: 'production', reasoningLevel: 'high' } } }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({
        model: 'development', reasoning_effort: 'off', messages: [],
      }) }),
    );
    const sent = JSON.parse(lastFetch?.body as string);
    expect(sent.model).toBe('dynamic/production');
    expect(sent.reasoning_effort).toBe('high');
    const metadata = JSON.parse(lastFetch?.headers.get('cf-aig-metadata') as string);
    expect(metadata).toMatchObject({ user: SESSION_USER, operator: 'operator-1', activity: 'activity-1' });
  });

  it('REQ-OPERATOR-007: rejects a parent selection outside current user eligibility without fallback', async () => {
    const restricted: OperatorPolicy = { schemaVersion: 1, networkHosts: [], github: { repositories: [], methods: [] },
      storage: { readPrefixes: [], writePrefixes: [] }, inference: { routeIds: ['missing'],
        defaultRouteId: 'missing', reasoningLevels: ['off'], defaultReasoningLevel: 'off', inheritUserDefaults: false } };
    const response = await makeInterceptor(withCatalog(['development'], 'development'), { user: SESSION_USER,
      operatorInference: { activityId: 'activity-1', operatorId: 'operator-1', policy: restricted,
        trusted: { routeId: 'missing', reasoningLevel: 'off' } } }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'development' }) }),
    );
    expect(response.status).toBe(403);
    expect(lastFetch).toBeNull();
  });

  it('maps a known slash-free handle to dynamic/<route> on chat/completions', async () => {
    await makeInterceptor(withCatalog(['development', 'production'], 'development')).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'production', messages: [] }) }),
    );
    expect(JSON.parse(lastFetch?.body as string).model).toBe('dynamic/production');
  });

  it.each(['GET', 'HEAD'])('REQ-ENTERPRISE-007 AC1: %s on an inference path retains method and query without a model body', async (method) => {
    const response = await makeInterceptor(withCatalog(['development'], 'development')).fetch(
      new Request('https://api.openai.com/v1/chat/completions?model=unknown&keep=1', { method }),
    );
    expect(response.status).toBe(200);
    expect(lastFetch).toMatchObject({ method, body: '', url: `${REST_BASE}/v1/chat/completions?model=unknown&keep=1` });
  });

  it('fails safe to the default route on an unknown handle', async () => {
    await makeInterceptor(withCatalog(['development', 'production'], 'development')).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'bogus' }) }),
    );
    expect(JSON.parse(lastFetch?.body as string).model).toBe('dynamic/development');
  });

  it('resolves the default to the first catalog entry when none is configured', async () => {
    await makeInterceptor(withCatalog(['alpha', 'beta'])).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'unknown' }) }),
    );
    expect(JSON.parse(lastFetch?.body as string).model).toBe('dynamic/alpha');
  });

  it('denies an empty catalog without forwarding an agent model', async () => {
    const response = await makeInterceptor({ __kv: {} } as unknown as Partial<Env>).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'codeflare' }) }),
    );
    expect(response.status).toBe(403);
    expect(lastFetch).toBeNull();
  });

  it('does NOT rewrite a non-model-routable path (e.g. /v1/embeddings)', async () => {
    await makeInterceptor(withCatalog(['development'], 'development')).fetch(
      new Request('https://api.openai.com/v1/embeddings', { method: 'POST', body: JSON.stringify({ model: 'text-embedding-3-small' }) }),
    );
    expect(JSON.parse(lastFetch?.body as string).model).toBe('text-embedding-3-small');
  });

  it.each(['/v1/chat/completions', '/v1/responses'])('retains an allowed pre-prefixed route distinct from the default on %s', async (path) => {
    await makeInterceptor(withCatalog(['development', 'production'], 'development')).fetch(
      new Request(`https://api.openai.com${path}`, { method: 'POST', body: JSON.stringify({ model: 'dynamic/production', ...(path.endsWith('/responses') ? { input: 'x' } : { messages: [{ role: 'user', content: 'x' }] }) }) }),
    );
    expect(JSON.parse(lastFetch?.body as string).model).toBe('dynamic/production');
  });

  // REQ-ENTERPRISE-013: the per-request mapping resolves through the SAME shared
  // resolver as the container env fan, so a matched group's catalog/default applies.
  it('maps using the matched group catalog/default (group overrides global)', async () => {
    const env = {
      __kv: {
        'setup:dynamic_routes': JSON.stringify(['general_usage', 'development', 'code_review']),
        'setup:default_route': JSON.stringify({ route: 'general_usage', reasoning: 'off' }),
        'setup:route_context_windows': JSON.stringify(Object.fromEntries(['general_usage', 'development', 'code_review'].map((route) => [route, 262144]))),
        'setup:reasoning_configuration': JSON.stringify({
          schemaVersion: 1, customProfileRevisions: [],
          routeAssignments: Object.fromEntries(['general_usage', 'development', 'code_review'].map((route) => [route, { activeProfile: getBuiltInProfileRef('workers-ai-glm-thinking') }])),
        }),
        'setup:group_routing': JSON.stringify({
          developers: { routes: ['code_review', 'development'], defaultRoute: 'code_review', reasoning: 'high' },
        }),
      },
    } as unknown as Partial<Env>;
    // Unknown handle for this group → the GROUP default (code_review), not the global one.
    await makeInterceptor(env, { user: SESSION_USER, groups: ['developers'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'bogus' }) }),
    );
    expect(JSON.parse(lastFetch?.body as string).model).toBe('dynamic/code_review');
  });

  it('a user whose groups have no policy uses the explicitly enabled fallback default', async () => {
    const env = {
      __kv: {
        'setup:dynamic_routes': JSON.stringify(['general_usage', 'development']),
        'setup:default_route': JSON.stringify({ route: 'general_usage', reasoning: 'off' }),
        'setup:route_context_windows': JSON.stringify(Object.fromEntries(['general_usage', 'development'].map((route) => [route, 262144]))),
        'setup:reasoning_configuration': JSON.stringify({
          schemaVersion: 1, customProfileRevisions: [],
          routeAssignments: Object.fromEntries(['general_usage', 'development'].map((route) => [route, { activeProfile: getBuiltInProfileRef('workers-ai-glm-thinking') }])),
        }),
        'setup:group_routing': JSON.stringify({
          developers: { routes: ['development'], defaultRoute: 'development', reasoning: 'high' },
        }),
      },
    } as unknown as Partial<Env>;
    await makeInterceptor(env, { user: SESSION_USER, groups: ['unconfigured'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'bogus' }) }),
    );
    expect(JSON.parse(lastFetch?.body as string).model).toBe('dynamic/general_usage');
  });

  it('rejects non-JSON inference bodies that cannot be assigned an eligible route', async () => {
    const response = await makeInterceptor(withCatalog(['development'], 'development')).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: 'not-json' }),
    );
    expect(response.status).toBe(400);
    expect(lastFetch).toBeNull();
  });

  it('assigns the eligible scope default when a JSON inference body omits model', async () => {
    await makeInterceptor(withCatalog(['development'], 'development')).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ messages: [] }) }),
    );
    const sent = JSON.parse(lastFetch?.body as string);
    expect(sent.model).toBe('dynamic/development');
    expect(sent.messages).toEqual([]);
  });

  it('preserves the rest of the payload verbatim when mapping the model', async () => {
    await makeInterceptor(withCatalog(['development', 'production'], 'development')).fetch(
      new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ model: 'production', messages: [{ role: 'user', content: 'hi' }] }),
      }),
    );
    const sent = JSON.parse(lastFetch?.body as string);
    expect(sent.model).toBe('dynamic/production');
    expect(sent.messages).toEqual([{ role: 'user', content: 'hi' }]);
  });
});

describe('REQ-ENTERPRISE-004: compat fallback on REST 404 (dual transport — AD74 amendment)', () => {
  const COMPAT_BASE = `${GATEWAY}/compat`;

  /**
   * Replace the default mock with a two-leg recorder: the REST API returns
   * `restStatus` (404 by default), the compat host returns 200. Returns the
   * array of captured upstream calls so a test can assert order + headers + body.
   */
  function mockRestThenCompat(restStatus = 404) {
    const calls: { url: string; method: string; headers: Headers; body: string }[] = [];
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation(async (input: RequestInfo | URL) => {
      const req = input as Request;
      const body = req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text();
      calls.push({ url: req.url, method: req.method, headers: req.headers, body });
      if (req.url.startsWith(REST_BASE)) {
        return new Response('{"error":"Model not found"}', { status: restStatus, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
    });
    return calls;
  }

  it('AC1: replays a model-routable request to the compat path when the REST API returns 404', async () => {
    const calls = mockRestThenCompat();
    const res = await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ model: 'google-ai-studio/gemini-3.1-pro-preview' }),
      }),
    );
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe(`${REST_BASE}/v1/chat/completions`); // REST tried first
    expect(calls[1].url).toBe(`${COMPAT_BASE}/chat/completions`); // compat fallback (/v1 stripped)
    expect(res.status).toBe(200);
  });

  it('AC4: the compat leg authenticates with cf-aig-authorization, not Authorization: Bearer', async () => {
    const calls = mockRestThenCompat();
    await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        body: '{"model":"google-ai-studio/gemini-3.1-pro-preview"}',
      }),
    );
    const compat = calls[1];
    expect(compat.headers.get('cf-aig-authorization')).toBe(`Bearer ${AIG_TOKEN}`);
    expect(compat.headers.get('authorization')).toBeNull(); // the REST-leg header is not carried over
    // per-user attribution is still stamped on the fallback leg
    expect(JSON.parse(compat.headers.get('cf-aig-metadata') as string).user).toBe(SESSION_USER);
  });

  it('replays the SAME buffered (catalog-mapped) body on the compat leg', async () => {
    const calls = mockRestThenCompat();
    const env = {
      __kv: {
        'setup:dynamic_routes': JSON.stringify(['codeflare']),
        'setup:default_route': JSON.stringify({ route: 'codeflare', reasoning: 'off' }),
        'setup:route_context_windows': JSON.stringify({ codeflare: 262144 }),
        'setup:reasoning_configuration': JSON.stringify({
          schemaVersion: 1, customProfileRevisions: [],
          routeAssignments: { codeflare: { activeProfile: getBuiltInProfileRef('workers-ai-glm-thinking') } },
        }),
      },
    } as unknown as Partial<Env>;
    await makeInterceptor(env).fetch(
      new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ model: 'codeflare', messages: [{ role: 'user', content: 'hi' }] }),
      }),
    );
    // both legs carry the mapped model, byte-identical (the buffered replay)
    expect(JSON.parse(calls[0].body).model).toBe('dynamic/codeflare');
    expect(calls[1].body).toBe(calls[0].body);
  });

  it('falls back on /responses too (compat path strips the /v1 prefix)', async () => {
    const calls = mockRestThenCompat();
    await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/responses', {
        method: 'POST',
        body: '{"model":"google-ai-studio/gemini-3.1-pro-preview"}',
      }),
    );
    expect(calls[1].url).toBe(`${COMPAT_BASE}/responses`);
  });

  it('does NOT fall back on a non-404 error (e.g. 429 is returned as-is, single call)', async () => {
    const calls = mockRestThenCompat(429);
    const res = await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{"model":"x"}' }),
    );
    expect(calls).toHaveLength(1);
    expect(res.status).toBe(429);
  });

  it('does NOT fall back for a non-model-routable path (a 404 on /v1/embeddings is returned as-is)', async () => {
    const calls = mockRestThenCompat();
    const res = await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/embeddings', { method: 'POST', body: '{"model":"text-embedding-3-small"}' }),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${REST_BASE}/v1/embeddings`);
    expect(res.status).toBe(404);
  });

  it('strips store + prompt_cache_key on the compat leg (non-OpenAI provider 400-on-unknown-field fix)', async () => {
    const calls = mockRestThenCompat();
    await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ model: 'google-ai-studio/gemini-2.5-flash', store: false, prompt_cache_key: 'k', messages: [] }),
      }),
    );
    const restBody = JSON.parse(calls[0].body);
    const compatBody = JSON.parse(calls[1].body);
    // REST leg keeps the OpenAI-only fields; compat leg has them stripped.
    expect(restBody.store).toBe(false);
    expect(restBody.prompt_cache_key).toBe('k');
    expect(compatBody.store).toBeUndefined();
    expect(compatBody.prompt_cache_key).toBeUndefined();
    // the rest of the payload survives on the compat leg
    expect(compatBody.model).toBe('dynamic/codeflare-enterprise');
    expect(compatBody.messages).toEqual([]);
  });

  it('keeps store + prompt_cache_key when the REST leg succeeds (no fallback — OpenAI caching intact)', async () => {
    // Default mock returns 200, so the REST leg succeeds and there is no compat retry.
    await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({ model: 'gpt-5.5', store: false, prompt_cache_key: 'k' }),
      }),
    );
    const sent = JSON.parse(lastFetch?.body as string);
    expect(sent.store).toBe(false);
    expect(sent.prompt_cache_key).toBe('k');
  });
});

describe('native provider authorization and compat dispatch', () => {
  type NativeFixtureOptions = {
    provider?: string;
    customProvider?: boolean;
    model?: string;
    profileId?: ReasoningProfileId;
    providerConfigId?: string;
    providerConfigAlias?: string;
    adapterVersion?: 'bedrock-anthropic-compat-v1' | 'bedrock-anthropic-native-v5' | 'native-openai-compat-v1' | 'gemini-openai-compat-v1';
    transport?: 'aig-legacy-compat' | 'aig-bedrock-anthropic-invoke' | 'aig-bedrock-anthropic-eventstream' | 'aig-bedrock-anthropic-auto';
    region?: string;
    discovery?: import('../lib/native-ai-targets').NativeTargetVerification['discovery'];
  };

  function nativeFixture(includeTarget = true, fixture: NativeFixtureOptions = {}) {
    const id = '11111111-1111-4111-8111-111111111111';
    const handle = nativeTargetHandle(id); const provider = fixture.provider ?? 'aws-bedrock';
    const profileRef = getBuiltInProfileRef(fixture.profileId ?? 'bedrock-anthropic-compat');
    const target = createNativeTarget({ id, label: provider, provider, customProvider: fixture.customProvider, model: fixture.model ?? 'eu.anthropic.claude-sonnet-5', contextWindow: 200000,
      providerConfigId: fixture.providerConfigId ?? 'bedrock-default', providerConfigAlias: fixture.providerConfigAlias, profileRef, enabled: true,
      transport: fixture.transport, region: fixture.region });
    const verification = { schemaVersion: 1 as const, ...(fixture.discovery ? { discovery: fixture.discovery } : { method: 'administrator' as const }), targetId: id, provider, ...(fixture.customProvider && { customProvider: true }), model: target.model,
      providerConfigId: target.providerConfigId, ...(target.providerConfigAlias && { providerConfigAlias: target.providerConfigAlias }),
      connectionFingerprint: connectionFingerprint({ gatewayUrl: GATEWAY, token: AIG_TOKEN })!, profileRef, transport: target.transport, ...(target.region && { region: target.region }),
      adapterVersion: fixture.adapterVersion ?? 'bedrock-anthropic-compat-v1', checkedAt: new Date().toISOString() };
    return { id, handle, kv: {
      'setup:dynamic_routes': '[]',
      'setup:reasoning_configuration': JSON.stringify({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: {}, fallbackRouting: { enabled: false } }),
      'setup:group_routing': JSON.stringify({ engineering: { routes: [], defaultRoute: '', reasoning: 'off', targets: [{ kind: 'native-target', targetId: id }], defaultTarget: { kind: 'native-target', targetId: id } } }),
      'setup:native_ai_targets': serializeNativeAiTargets({ schemaVersion: 1, targets: includeTarget ? [{ ...target, verification }] : [] }),
    } };
  }

  it.each(['REST', 'native compatibility', 'REST404 fallback', 'JWT REST', 'JWT REST404 fallback'])(
    'REQ-OPERATOR-047: AC2 LLM %s preserves cancellation to the actual recipient', async leg => {
      const recipient = pendingRecipient();
      const controller = new AbortController();
      const fallback = leg.includes('fallback');
      const native = leg === 'native compatibility' ? nativeFixture(true, { provider: 'openai', model: 'gpt-5.6-sol',
        profileId: 'native-openai-compat', providerConfigId: 'openai-default', providerConfigAlias: 'default',
        adapterVersion: 'native-openai-compat-v1' }) : undefined;
      const urls: string[] = [];
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((request: Request) => {
        urls.push(request.url);
        if (fallback && new URL(request.url).hostname === 'api.cloudflare.com') return Promise.resolve(new Response('', { status: 404 }));
        return recipient.fetch(request);
      });
      const stamped = leg.startsWith('JWT');
      const interceptor = makeInterceptor(native ? { __kv: native.kv } as Partial<Env> : {}, {
        user: SESSION_USER, sessionId: 'signal-continuity', ...(native ? { groups: ['engineering'] } : {}),
        ...(stamped ? { jwtStamping: { mode: 'list' as const, destinations: ['api.cloudflare.com', 'gateway.ai.cloudflare.com'] }, jwtAuthority } : {}),
      });
      const result = interceptor.fetch(new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST', signal: controller.signal, headers: { authorization: 'Bearer placeholder',
          ...(stamped ? { 'cf-access-jwt-assertion': 'spoof' } : {}) },
        body: JSON.stringify({ model: native?.handle ?? 'dynamic/codeflare-enterprise', messages: [{ role: 'user', content: 'cancel me' }] }),
      }));
      try {
        const forwarded = await within(recipient.entered, 'LLM recipient entry');
        controller.abort();
        await expect.poll(recipient.aborted, { timeout: 300 }).toBe(true);
        const response = await within(result, 'LLM abort response');
        expect(response.status).toBe(502);
        expect(await response.json()).toEqual({ error: 'gateway fetch failed', code: 'GATEWAY_FETCH_FAILED' });
        const compat = fallback || !!native;
        expect(new URL(forwarded.url).hostname).toBe(compat ? 'gateway.ai.cloudflare.com' : 'api.cloudflare.com');
        expect(forwarded.headers.get(compat ? 'cf-aig-authorization' : 'authorization')).toBe(`Bearer ${AIG_TOKEN}`);
        expect(forwarded.headers.get('cf-access-jwt-assertion')).toBe(stamped ? 'verified.jwt' : null);
        expect(forwarded.redirect).toBe('manual');
        // Recipient trace is paired with abort/error policy: no post-abort replacement leg.
        expect(urls).toEqual(fallback ? [`${REST_BASE}/v1/chat/completions`, `${GATEWAY}/compat/chat/completions`] : [forwarded.url]);
      } finally {
        controller.abort(); recipient.release();
        await within(result, 'LLM cleanup').catch(() => undefined);
      }
    });

  it('REQ-OPERATOR-047: AC2 cancellation before REST404 fallback cannot start live compatibility work', async () => {
    const recipient = pendingRecipient(); const controller = new AbortController();
    let entered!: () => void; const restEntered = new Promise<void>(resolve => { entered = resolve; });
    let finish!: (response: Response) => void; const rest = new Promise<Response>(resolve => { finish = resolve; });
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation((request: Request) => {
      if (new URL(request.url).hostname === 'api.cloudflare.com') { entered(); return rest; }
      return recipient.fetch(request);
    });
    const result = makeInterceptor().fetch(new Request('https://api.openai.com/v1/chat/completions', {
      method: 'POST', signal: controller.signal, body: '{"model":"dynamic/codeflare-enterprise","messages":[{"role":"user","content":"cancel"}]}',
    }));
    try {
      await within(restEntered, 'REST entry'); controller.abort(); finish(new Response('', { status: 404 }));
      const response = await within(result, 'pre-aborted fallback response');
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({ code: 'GATEWAY_FETCH_FAILED' });
      expect(recipient.activeUrls).toEqual([]);
    } finally {
      controller.abort(); finish(new Response('', { status: 404 })); recipient.release();
      await within(result, 'fallback cleanup').catch(() => undefined);
    }
  });

  it('REQ-OPERATOR-048: Dispatcher uses real native inference with stable Activity-isolated signed tool replay', async () => {
    const fixture = nativeFixture(true, { model: 'eu.anthropic.claude-opus-5', profileId: 'bedrock-anthropic-native-opus-stream',
      transport: 'aig-bedrock-anthropic-eventstream', region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5' });
    const kv = fixture.kv as Record<string, string>;
    const encryption = Buffer.alloc(32, 7).toString('base64');
    const installationPolicy = { capabilities: ['inference', 'fetch'], resourceProfileId: null,
      inference: { allowedSources: ['managed'], routeIds: [fixture.handle], defaultRouteId: null,
        reasoningLevels: ['medium'], defaultReasoningLevel: null, inheritUserDefaults: false } };
    const profile = { source: 'managed' as const, provider: 'codeflare-gateway', routeId: fixture.handle, model: fixture.handle,
      api: 'openai-completions', reasoningLevel: 'medium' as const, profileDigest: 'c'.repeat(64) };
    const selection = { controlsRevision: 1,
      installation: { id: 'installation', operatorId: 'operator', releaseId: 'release', revision: 1,
        configurationJson: '{}', policy: installationPolicy },
      operator: { id: 'operator', operatorId: 'operator', repositoryId: 417, profile: 'dispatcher', revision: 1,
        policy: installationPolicy, invokers: { users: [SESSION_USER], groups: [] } },
      release: { id: 'release', operatorId: 'operator', applicationVersion: 3,
        requestedCapabilities: installationPolicy.capabilities, bundleDigest: 'a'.repeat(64) },
      manifestJson: JSON.stringify({ schemaVersion: 1, interfaceVersion: 1, id: 'operator', name: 'Inference fixture',
        description: 'Signed replay through managed Dispatcher authority', coreVersion: '1', intentVersion: '1',
        profile: 'dispatcher', application: { controlVersion: 1 }, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
        requiredCapabilities: ['inference', 'fetch'],
        artifact: { path: '/operator-bundle.json', sha256: 'a'.repeat(64) } }) };
    const environment = { ENTERPRISE_MODE: 'active', ENCRYPTION_KEY: encryption, AIG_GATEWAY_URL: GATEWAY, AIG_TOKEN,
      KV: { get: async (key: string, type?: string) => type === 'json' && kv[key] ? JSON.parse(kv[key]) : kv[key] ?? null },
      OPERATOR_REGISTRY: { getByName: () => ({ resolveManagementExecution: async () => ({ ok: true, value: selection }) }) },
    } as unknown as Env;
    vi.spyOn(access, 'resolveOperatorGroupIdentity').mockImplementation(async human => human);
    vi.spyOn(access, 'observeOperatorAccessIdentity').mockImplementation(async human => ({ status: 'current', groups: [...(human.groups ?? [])], routingGroups: ['engineering'] }));
    vi.spyOn(access, 'resolveBucketName').mockResolvedValue('owner-bucket');
    vi.spyOn(access, 'loadEnterpriseRouteConfig').mockResolvedValue({ piDefaultSource: 'managed', allowPersonalPiProviders: true, routeCatalog: [fixture.handle], defaultRoute: fixture.handle, defaultReasoning: 'medium',
      routeContextWindows: {}, routeReasoningLevels: {}, modelDisplayNames: {} });
    const parentExports = { LlmInterceptor: ({ props }: { props: any }) => makeInterceptor(
      { __kv: kv, ENTERPRISE_MODE: environment.ENTERPRISE_MODE, ENCRYPTION_KEY: encryption, OPERATOR_ACTIVITY: { getByName: (id: string) => ({
        dispatcherModelEgressCurrent: async () => id === props.operatorInference.activityId ? profile : null }) } } as unknown as Partial<Env>, props, (key, value) => { kv[key] = value; }),
    } as unknown as Parameters<typeof forwardDispatcherSdkHttp>[0]['exports'];
    const inference = async (activityId: string, messages: unknown[]) => {
      const now = Math.floor(Date.now() / 1000);
      const executionContext = await createOperatorExecutionContext({ activityId, operatorId: 'operator', artifactDigest: 'a'.repeat(64),
        policyDigest: 'b'.repeat(64), human: { ...jwtAuthority.human, issuedAt: now - 1, expiresAt: now + 300 }, accessJwt: jwtAuthority.accessJwt }, environment);
      const plan = { activityId, deadline: (now + 300) * 1000, invocationJson: JSON.stringify({ repository: 'authorized/project' }),
        executionContext, configuredSelection: profile, receipt: { selection } } as unknown as OperatorRuntimePlan;
      const request = new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: profile.model, stream: true,
          messages, tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }] }),
      });
      return (await forwardDispatcherSdkHttp({ plan, env: environment, request, exports: parentExports, current: async () => true,
        ownerScope: { email: SESSION_USER.toLowerCase(), bucket: 'owner-bucket' }, generation: 1, selection: profile,
        operationId: `model-${'d'.repeat(64)}` })).response;
    };
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => bedrockToolResponse([
      { type: 'thinking', thinking: 'Plan', signature: 'signed-native-replay' },
      { type: 'tool_use', id: 'call_dispatcher', name: 'lookup', input: {} },
    ], 'eventstream'));
    const first = await inference('activity-one', [{ role: 'user', content: 'Research' }]);
    expect(first.status).toBe(200);
    const turn = await readOpenAiToolTurn(first);
    expect(turn.message.tool_calls[0].function.name).toBe('lookup');
    expect(turn.wire).not.toContain('signed-native-replay');
    const continuation = [{ role: 'user', content: 'Research' }, turn.message,
      { role: 'tool', tool_call_id: turn.message.tool_calls[0].id, content: 'Found' }];
    let replayBody: unknown;
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
      replayBody = await (input as Request).json();
      return bedrockToolResponse([{ type: 'text', text: 'Verified answer' }], 'eventstream');
    });
    const second = await inference('activity-one', continuation);
    expect(second.status).toBe(200);
    expect(await second.text()).toContain('Verified answer');
    expect(JSON.stringify(replayBody)).toContain('signed-native-replay');
    const foreign = await inference('activity-two', continuation);
    expect(foreign.status).toBe(400);
    expect(await foreign.json()).toMatchObject({ code: 'INVALID_NATIVE_REQUEST' });
  });

  it('REQ-ENTERPRISE-004: enabled personal permission preserves sanctioned managed Native Route routing', async () => {
    const fixture = nativeFixture(true, { provider: 'openai', model: 'gpt-5.6-sol', profileId: 'native-openai-compat',
      providerConfigId: 'openai-default', providerConfigAlias: 'default', adapterVersion: 'native-openai-compat-v1' });
    const policy = JSON.parse(fixture.kv['setup:group_routing']);
    policy.engineering.allowPersonalPiProviders = true;
    const personalPi = { bucket: 'owner-bucket', sessionId: 'ownersession1', user: 'owner@example.test', generation: 1 };
    const props = { user: personalPi.user, sessionId: personalPi.sessionId, groups: ['engineering'], personalPi };
    const response = await makeInterceptor({ ENTERPRISE_MODE: 'active', __kv: { ...fixture.kv,
      'setup:enterprise_access_group': 'engineering', 'setup:group_routing': JSON.stringify(policy),
    }, CONTAINER: {
      getByName: () => ({ getPersonalPiSession: async () => ({ generation: 1, groups: ['engineering'] }) }),
    } } as unknown as Partial<Env>, props).fetch(new Request('https://api.openai.com/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer synthetic-personal-key', 'x-api-key': 'synthetic-personal-key' },
      body: JSON.stringify({ model: fixture.handle, messages: [{ role: 'user', content: 'hello' }] }),
    }));
    expect(lastFetch?.url).toBe(`${GATEWAY}/compat/chat/completions`);
    expect(JSON.parse(lastFetch!.body).model).toBe('openai/gpt-5.6-sol');
    expect(lastFetch?.headers.get('cf-aig-authorization')).toBe(`Bearer ${AIG_TOKEN}`);
    expect(lastFetch?.headers.get('authorization')).toBeNull();
    expect(lastFetch?.headers.get('x-api-key')).toBeNull();
    expect(lastFetch?.headers.get('cf-aig-byok-alias')).toBe('default');
    expect(JSON.parse(lastFetch!.headers.get('cf-aig-metadata')!)).toMatchObject({ user: 'owner@example.test' });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const text = await response.text();
    expect(text).toContain('data: {"delta":"hi"}');
    expect(text).toContain('data: [DONE]');
  });

  it('REQ-ENTERPRISE-050: dispatches an authorized native handle once through compat with its Worker-only model selector', async () => {
    const fixture = nativeFixture();
    const response = await makeInterceptor({ __kv: fixture.kv } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, messages: [] }) }),
    );
    expect(response.status).toBe(200);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(lastFetch?.url).toBe(`${GATEWAY}/compat/chat/completions`);
    expect(JSON.parse(lastFetch!.body).model).toBe('aws-bedrock/eu.anthropic.claude-sonnet-5');
    expect(lastFetch?.headers.get('cf-aig-authorization')).toBe(`Bearer ${AIG_TOKEN}`);
    expect(lastFetch?.headers.get('authorization')).toBeNull();
  });

  it.each<[NativeFixtureOptions, string, string | undefined]>([
    [{ provider: 'openai', model: 'gpt-5.6-sol', profileId: 'native-openai-compat', providerConfigId: 'openai-default', providerConfigAlias: 'default', adapterVersion: 'native-openai-compat-v1' }, 'openai/gpt-5.6-sol', 'none'],
    [{ provider: 'codeflare-inference-mesh', customProvider: true, model: 'ornith-1-5-9b-gguf-q8-0', profileId: 'native-codeflare-inference-mesh-compat', providerConfigId: 'mesh-default', providerConfigAlias: 'default', adapterVersion: 'native-openai-compat-v1' }, 'custom-codeflare-inference-mesh/ornith-1-5-9b-gguf-q8-0', undefined],
  ])('REQ-ENTERPRISE-050: dispatches %s through its exact Worker-owned selector', async (input, selector, effort) => {
    const fixture = nativeFixture(true, input);
    const response = await makeInterceptor({ __kv: fixture.kv } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, messages: [] }) }),
    );
    expect(response.status).toBe(200);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(lastFetch!.body)).toMatchObject({ model: selector, ...(effort && { reasoning_effort: effort }) });
    expect(lastFetch?.headers.get('cf-aig-byok-alias')).toBe('default');
  });

  it('REQ-ENTERPRISE-050 AC2/AC3: a stored custom BYOK alias changes only Worker wire authority, not opaque public identity', async () => {
    const fixture = nativeFixture(true, { provider: 'openai', model: 'gpt-5.6-sol', profileId: 'native-openai-compat',
      providerConfigId: 'openai-default', providerConfigAlias: 'private-custom-key', adapterVersion: 'native-openai-compat-v1' });
    const before = structuredClone(fixture.kv);
    const env = { ENTERPRISE_MODE: 'active', AIG_GATEWAY_URL: GATEWAY, AIG_TOKEN: 'custom-alias-fixture',
      KV: { get: async (key: string) => fixture.kv[key as keyof typeof fixture.kv] ?? null } } as unknown as Env;
    const document = JSON.parse(fixture.kv['setup:native_ai_targets']);
    document.targets[0].verification.connectionFingerprint = connectionFingerprint({ gatewayUrl: GATEWAY, token: env.AIG_TOKEN });
    fixture.kv['setup:native_ai_targets'] = JSON.stringify(document);
    const stored = structuredClone(fixture.kv);
    vi.mocked(listNativeProviderConfigs).mockResolvedValueOnce([{ id: 'openai-default', provider: 'openai', gatewayId: 'gw',
      alias: 'private-custom-key', defaultSelection: true }]);
    const publicBefore = await access.loadEnterpriseRouteConfig(env, ['engineering']);
    const response = await makeInterceptor({ __kv: fixture.kv, AIG_TOKEN: env.AIG_TOKEN } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, messages: [] }) }),
    );
    expect(response.status).toBe(200);
    expect(lastFetch?.url).toBe(`${GATEWAY}/compat/chat/completions`);
    expect(lastFetch?.headers.get('cf-aig-byok-alias')).toBe('private-custom-key');
    expect(JSON.parse(lastFetch!.body)).toMatchObject({ model: 'openai/gpt-5.6-sol' });
    const metadata = JSON.parse(lastFetch!.headers.get('cf-aig-metadata')!);
    expect(metadata.user).toBe(SESSION_USER);
    expect(Object.entries(metadata).filter(([key]) => key !== 'user')).toEqual([[expect.stringMatching(/^group_engineering_[a-z0-9]+$/), 1]]);
    expect(Object.keys(metadata).length).toBeLessThanOrEqual(5);
    const publicAfter = await access.loadEnterpriseRouteConfig(env, ['engineering']);
    expect(publicAfter).toEqual(publicBefore);
    expect(publicAfter.routeCatalog).toEqual([fixture.handle]);
    expect(publicAfter.defaultRoute).toBe(fixture.handle);
    for (const secret of ['private-custom-key', 'openai-default', 'gpt-5.6-sol', 'custom-alias-fixture']) {
      expect(JSON.stringify(publicAfter)).not.toContain(secret);
      expect(await response.clone().text()).not.toContain(secret);
    }
    expect(fixture.kv).toEqual(stored);
    expect(JSON.parse(before['setup:native_ai_targets']).targets[0].id).toBe(document.targets[0].id);
  });

  it('REQ-ENTERPRISE-073: isolates native replay keys by authenticated user and session', () => {
    const base = nativeReplayStateKey('one@example.com', 'session-1', 'target-1', 'call_1');
    expect(nativeReplayStateKey('two@example.com', 'session-1', 'target-1', 'call_1')).not.toBe(base);
    expect(nativeReplayStateKey('one@example.com', 'session-2', 'target-1', 'call_1')).not.toBe(base);
    expect(nativeReplayStateKey('one@example.com', 'session-1', 'target-1', 'call_1', 'changed-authority')).not.toBe(base);
  });

  it('REQ-ENTERPRISE-073: refuses authentic ciphertext under changed replay identity and authority, then replays exactly for its owner', async () => {
    const fixture = nativeFixture(true, { model: 'eu.anthropic.claude-synthetic-future-2099-v1:0',
      profileId: 'bedrock-anthropic-native-provider-default', transport: 'aig-bedrock-anthropic-auto',
      region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5' });
    const encryption = Buffer.alloc(32, 7).toString('base64');
    const props = { user: SESSION_USER, sessionId: 'authority-isolation', groups: ['engineering'] };
    const content = [{ type: 'thinking', thinking: 'private-authority-reasoning', signature: 'private-authority-signature' },
      { type: 'tool_use', id: 'call_authority', name: 'lookup', input: { q: 'x' } }];
    const ciphertext: Record<string, string> = {};
    const recipients: Array<{ url: string; body: any }> = [];
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation(async (input: RequestInfo | URL) => {
      const request = input as Request;
      recipients.push({ url: request.url, body: JSON.parse(await request.text()) });
      return bedrockToolResponse(recipients.length === 1 ? content : [{ type: 'text', text: 'Finished' }], 'eventstream');
    });
    const request = (handle: string, messages: unknown[]) => new Request('https://api.openai.com/v1/chat/completions', {
      method: 'POST', body: JSON.stringify({ model: handle, stream: true, messages }),
    });
    const question = { role: 'user', content: 'Use a tool' };
    const seeded = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: encryption } as Partial<Env>, props,
      (key, value) => { ciphertext[key] = value; }).fetch(request(fixture.handle, [question]));
    expect(seeded.status).toBe(200);
    const turn = await readOpenAiToolTurn(seeded);
    expect(turn.finishes).toEqual(['tool_calls']);
    expect(turn.message.tool_calls[0]).toMatchObject({ id: 'call_authority', function: { name: 'lookup', arguments: '{"q":"x"}' } });
    expect(Object.keys(ciphertext)).toHaveLength(1);
    for (const privateValue of ['private-authority-reasoning', 'private-authority-signature']) {
      expect(turn.wire).not.toContain(privateValue);
      expect(JSON.stringify(ciphertext)).not.toContain(privateValue);
    }
    const messages = [question, turn.message, { role: 'tool', tool_call_id: 'call_authority', content: 'found' }];
    // One field at a time. The first six cases retain current authorization and
    // reach the real encrypted replay lookup; stale proofs below deny earlier.
    for (const dimension of ['target', 'tool', 'connection', 'model', 'region', 'transport', 'binding', 'provider-proof', 'profile-revision', 'adapter'] as const) {
      const document = JSON.parse(fixture.kv['setup:native_ai_targets']);
      const target = document.targets[0];
      let changedMessages: unknown[] = messages;
      let changedToken = AIG_TOKEN;
      if (dimension === 'target') {
        target.id = '22222222-2222-4222-8222-222222222222';
        target.verification.targetId = target.id;
      }
      if (dimension === 'tool') changedMessages = [question,
        { ...turn.message, tool_calls: [{ ...turn.message.tool_calls[0], id: 'another_call' }] },
        { role: 'tool', tool_call_id: 'another_call', content: 'found' }];
      if (dimension === 'connection') {
        changedToken = 'rotated-authority-token';
        target.verification.connectionFingerprint = connectionFingerprint({ gatewayUrl: GATEWAY, token: changedToken });
      }
      if (dimension === 'model') target.model = target.verification.model = 'eu.anthropic.claude-other-synthetic-2099';
      if (dimension === 'region') target.region = target.verification.region = 'us-east-1';
      if (dimension === 'transport') target.transport = target.verification.transport = 'aig-bedrock-anthropic-eventstream';
      if (dimension === 'binding') target.providerConfigId = target.verification.providerConfigId = 'unavailable-binding';
      if (dimension === 'provider-proof') target.verification.provider = 'openai';
      if (dimension === 'profile-revision') {
        target.profileRef = { ...target.profileRef, revision: target.profileRef.revision + 1 };
        target.verification.profileRef = target.profileRef;
      }
      if (dimension === 'adapter') target.verification.adapterVersion = 'bedrock-anthropic-native-v4';
      const kv = { ...fixture.kv, ...ciphertext, 'setup:native_ai_targets': JSON.stringify(document),
        'setup:group_routing': JSON.stringify({ engineering: { routes: [], defaultRoute: '', reasoning: 'off',
          targets: [{ kind: 'native-target', targetId: target.id }], defaultTarget: { kind: 'native-target', targetId: target.id } } }) };
      const denied = await makeInterceptor({ __kv: kv, ENCRYPTION_KEY: encryption, AIG_TOKEN: changedToken } as Partial<Env>, props)
        .fetch(request(nativeTargetHandle(target.id), changedMessages));
      const replayLookup = ['target', 'tool', 'connection', 'model', 'region', 'transport'].includes(dimension);
      expect(denied.status, dimension).toBe(replayLookup ? 400 : 403);
      const error = await denied.json() as any;
      if (replayLookup) expect(error).toMatchObject({ code: 'INVALID_NATIVE_REQUEST' });
      expect(JSON.stringify(error)).not.toContain('private-authority');
      expect(recipients.slice(1), dimension).toEqual([]);
    }
    const replayed = await makeInterceptor({ __kv: { ...fixture.kv, ...ciphertext }, ENCRYPTION_KEY: encryption } as Partial<Env>, props)
      .fetch(request(fixture.handle, messages));
    expect(replayed.status).toBe(200);
    const final = await readOpenAiToolTurn(replayed);
    expect(final.message.content).toBe('Finished');
    expect(final.finishes).toEqual(['stop']);
    expect(recipients[1].body.messages[1].content).toEqual(content);
    expect(recipients.map(recipient => recipient.url)).toEqual([
      `${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/eu.anthropic.claude-synthetic-future-2099-v1%3A0/invoke-with-response-stream`,
      `${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/eu.anthropic.claude-synthetic-future-2099-v1%3A0/invoke-with-response-stream`,
    ]);
  });

  it.each(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])('REQ-ENTERPRISE-074: authorized synthetic future model normalizes %s through the shared native boundary', async (level) => {
    const fixture = nativeFixture(true, { model: 'eu.anthropic.claude-synthetic-future-2099-v1:0', profileId: 'bedrock-anthropic-native-provider-default',
      transport: 'aig-bedrock-anthropic-auto', region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5',
      discovery: { schemaVersion: 1, tools: true, replay: true, cache: 'provider-prefix', nativePromptCache: true,
        reasoning: 'provider-default', streaming: 'incremental', grade: 'Optimal' } });
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
      const request = input as Request; const body = JSON.parse(await request.text());
      expect(request.url).toContain('/eu.anthropic.claude-synthetic-future-2099-v1%3A0/invoke-with-response-stream');
      expect(request.headers.get('cf-aig-request-timeout')).toBe('120000');
      expect(body).not.toHaveProperty('thinking'); expect(body).not.toHaveProperty('output_config');
      expect(body.system[0].cache_control).toEqual({ type: 'ephemeral', ttl: '5m' });
      return bedrockToolResponse([{ type: 'text', text: 'Synthetic result' }], 'eventstream');
    });
    const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Partial<Env>,
      { user: SESSION_USER, sessionId: 'generic-session', groups: ['engineering'] }).fetch(new Request('https://api.openai.com/v1/chat/completions', {
        method: 'POST', body: JSON.stringify({ model: fixture.handle, reasoning_effort: level, stream: true, messages: [
          { role: 'system', content: [{ type: 'text', text: 'Synthetic prefix', cache_control: { type: 'ephemeral', ttl: '5m' } }] }, { role: 'user', content: 'Synthetic request' }] }),
      }));
    expect(response.status).toBe(200); expect(await response.text()).toContain('Synthetic result');
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('REQ-ENTERPRISE-073: denies native Bedrock before provider I/O when session identity is absent', async () => {
    const fixture = nativeFixture(true, { model: 'eu.anthropic.claude-opus-5', profileId: 'bedrock-anthropic-native-opus-invoke',
      transport: 'aig-bedrock-anthropic-invoke', region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5' });
    const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, reasoning_effort: 'high', stream: false, messages: [] }) }),
    );
    expect(response.status).toBe(503);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each(['high', 'xhigh', 'max'])('REQ-ENTERPRISE-078: maps Opus %s to High within the explicit eventstream profile without switching to Invoke', async (level) => {
    const fixture = nativeFixture(true, { model: 'eu.anthropic.claude-opus-5', profileId: 'bedrock-anthropic-native-opus-stream',
      transport: 'aig-bedrock-anthropic-eventstream', region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5' });
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
      const request = input as Request; lastFetch = { url: request.url, method: request.method, headers: request.headers, body: await request.text() };
      return new Response('provider failure', { status: 502 });
    });
    const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Partial<Env>, { user: SESSION_USER, sessionId: 'session-1', groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({
        model: fixture.handle, reasoning_effort: level, stream: true, max_completion_tokens: 16_384,
        messages: [{ role: 'user', content: 'Use a tool' }],
        tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }],
      }) }),
    );
    expect(response.status).toBe(502);
    // Failed provider-native requests must not incur a paid retry or transport fallback.
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(lastFetch?.url).toBe(`${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/eu.anthropic.claude-opus-5/invoke-with-response-stream`);
    expect(lastFetch?.headers.get('accept')).toBe('application/vnd.amazon.eventstream');
    expect(JSON.parse(lastFetch!.body)).toEqual({
      anthropic_version: 'bedrock-2023-05-31', max_tokens: 16_384,
      thinking: { type: 'adaptive' }, output_config: { effort: 'high' },
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Use a tool' }] }],
      tools: [{ name: 'lookup', input_schema: { type: 'object' } }],
    });
  });

  it('REQ-ENTERPRISE-073/077: starts native reasoning after paired interrupted tool history without treating it as active replay', async () => {
    const fixture = nativeFixture(true, { model: 'eu.anthropic.claude-opus-5', profileId: 'bedrock-anthropic-native-opus-auto',
      transport: 'aig-bedrock-anthropic-auto', region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5' });
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
      const request = input as Request; lastFetch = { url: request.url, method: request.method, headers: request.headers, body: await request.text() };
      return new Response('provider failure', { status: 502 });
    });
    const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Partial<Env>, { user: SESSION_USER, sessionId: 'session-1', groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({
        model: fixture.handle, reasoning_effort: 'medium', stream: true, messages: [
          { role: 'user', content: 'Look up the project.' },
          { role: 'assistant', tool_calls: [{ id: 'foreign_call', type: 'function', function: { name: 'lookup', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'foreign_call', content: 'found' },
          { role: 'user', content: 'Who are you?' },
        ],
      }) }),
    );
    expect(response.status).toBe(502);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(lastFetch?.url).toBe(`${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/eu.anthropic.claude-opus-5/invoke-with-response-stream`);
    const sent = JSON.parse(lastFetch!.body);
    expect(sent.thinking).toEqual({ type: 'adaptive' });
    expect(sent.output_config).toEqual({ effort: 'medium' });
    expect(sent.messages[1].content).toEqual([{ type: 'tool_use', id: 'foreign_call', name: 'lookup', input: {} }]);
    expect(sent.messages[2].content).toEqual([{ type: 'tool_result', tool_use_id: 'foreign_call', content: 'found' }]);
    expect(sent.messages[3].content).toEqual([{ type: 'text', text: 'Who are you?' }]);
  });

  it('REQ-ENTERPRISE-073: downward mapping of Max still requires signed native tool replay', async () => {
    const fixture = nativeFixture(true, { model: 'eu.anthropic.claude-opus-5', profileId: 'bedrock-anthropic-native-opus-stream',
      transport: 'aig-bedrock-anthropic-eventstream', region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5' });
    const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Partial<Env>, { user: SESSION_USER, sessionId: 'session-1', groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({
        model: fixture.handle, reasoning_effort: 'max', stream: true, messages: [
          { role: 'assistant', tool_calls: [{ id: 'call_missing', type: 'function', function: { name: 'lookup', arguments: '{}' } }] },
          { role: 'tool', tool_call_id: 'call_missing', content: 'found' },
        ],
      }) }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'INVALID_NATIVE_REQUEST', error: 'Native Bedrock signed thinking state is unavailable' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  describe.each([
    { setting: 'original ON', loggingEnabled: true, ownedContext: true },
    { setting: 'original OFF', loggingEnabled: false, ownedContext: true },
    { setting: 'owned omitted flag compatibility', loggingEnabled: undefined, ownedContext: true },
    { setting: 'absent owned context', loggingEnabled: undefined, ownedContext: false },
  ])('REQ-OPERATOR-063/079/082/090: interceptor-to-native diagnostic privacy with $setting', ({ loggingEnabled, ownedContext }) => {
    it.each(['complete', 'native-failure', 'fetch-failure'] as const)('correlates %s while separating bounded privacy from protected original evidence', async scenario => {
      const fixture = nativeFixture(true, { model: 'eu.anthropic.claude-opus-5', profileId: 'bedrock-anthropic-native-opus-stream',
        transport: 'aig-bedrock-anthropic-eventstream', region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5' });
      const marker = 'PRIVATE_INTERCEPTOR_DIAGNOSTIC';
      const fullrawOriginalEvidence = `${marker}:${'original unbounded evidence;'.repeat(2048)}:ORIGINAL_EVIDENCE_END`;
      const inboundToken = 'private-interceptor-inbound-token';
      const records: Array<Record<string, unknown>> = [];
      const protectedRecords: Array<{ message: string; data: { value: unknown } }> = [];
      const raw: string[] = [];
      const spies = ['log', 'warn', 'error'].map(method => vi.spyOn(console, method as 'log').mockImplementation((...values) => {
        raw.push(JSON.stringify(values));
        try {
          const entry = JSON.parse(String(values[0]));
          if (entry.module === 'operator-inference') records.push(entry.data);
          if (entry.module === 'operator-execution') protectedRecords.push(entry);
        } catch { /* Keep every console record above, even outside the structured channels. */ }
      }));
      setLogLevel('info');
      const policy: OperatorPolicy = { schemaVersion: 1, networkHosts: [], github: { repositories: [], methods: [] },
        storage: { readPrefixes: [], writePrefixes: [] }, inference: { routeIds: [fixture.handle], defaultRouteId: fixture.handle,
          reasoningLevels: ['high'], defaultReasoningLevel: 'high', inheritUserDefaults: false } };
      const context = { activityId: 'activity-diagnostic', generation: 1, operationOrdinal: 7, requestDigest: 'd'.repeat(64) };
      const diagnosticContext = { ...context, ...(loggingEnabled === undefined ? {} : { loggingEnabled }) };
      const props = { user: SESSION_USER, sessionId: 'activity-diagnostic', groups: ['engineering'], operatorInference: {
        activityId: 'activity-diagnostic', operatorId: 'dispatcher', policy, trusted: { routeId: fixture.handle, reasoningLevel: 'high' },
        ...(ownedContext ? { diagnosticContext } : {}) } };
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
        const request = input as Request;
        lastFetch = { url: request.url, method: request.method, headers: request.headers, body: await request.text() };
        // A later setting edit must not rewrite this request's original decision.
        diagnosticContext.loggingEnabled = loggingEnabled === false;
        if (scenario === 'fetch-failure') throw new Error(fullrawOriginalEvidence);
        if (scenario === 'complete') return new Response(new ReadableStream<Uint8Array>({ start(controller) {
          for (const event of [
            { type: 'message_start', message: {} },
            { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
            { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: fullrawOriginalEvidence } },
            { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
            { type: 'message_stop' },
          ]) controller.enqueue(bedrockChunkFrame(event));
          controller.close();
        } }), { headers: { 'content-type': 'application/vnd.amazon.eventstream' } });
        return new Response(new ReadableStream<Uint8Array>({ start(controller) {
          controller.enqueue(bedrockEventFrame('modelStreamErrorException', { message: fullrawOriginalEvidence }, 'exception')); controller.close();
        } }), { headers: { 'content-type': 'application/vnd.amazon.eventstream', 'x-private-header': marker } });
      });
      try {
        const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Partial<Env>, props).fetch(
          new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: {
            authorization: `Bearer ${inboundToken}`, 'x-api-key': inboundToken,
          }, body: JSON.stringify({
            model: fixture.handle, stream: true, messages: [{ role: 'user', content: fullrawOriginalEvidence }],
          }) }));
        const body = await response.text();
        expect(response.status).toBe(scenario === 'fetch-failure' ? 502 : 200);
        if (scenario === 'complete') {
          expect(body).toContain('"finish_reason":"stop"');
          expect(body).toContain(fullrawOriginalEvidence);
        }
        if (scenario === 'native-failure') { expect(body).toContain('NATIVE_BEDROCK_STREAM_ERROR'); expect(body).not.toMatch(/"finish_reason":"[^"]+"/); }
        if (scenario === 'fetch-failure') expect(JSON.parse(body).code).toBe('GATEWAY_FETCH_FAILED');
        if (scenario !== 'complete') expect(body).not.toContain(marker);
        expect(lastFetch!.url).toBe(`${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/eu.anthropic.claude-opus-5/invoke-with-response-stream`);
        expect(lastFetch!.headers.get('cf-aig-authorization')).toBe(`Bearer ${AIG_TOKEN}`);
        expect(lastFetch!.headers.get('authorization')).toBeNull();
        expect(lastFetch!.headers.get('x-api-key')).toBeNull();
        expect(JSON.parse(lastFetch!.body).messages[0].content).toEqual([{ type: 'text', text: fullrawOriginalEvidence }]);
        if (loggingEnabled === false && ownedContext) expect(records).toEqual([]);
        else {
          const correlation = ownedContext ? context : {};
          expect(records).toContainEqual(expect.objectContaining({ ...correlation, stage: 'route-selection', outcome: 'completed', transport: 'eventstream' }));
          expect(records).toContainEqual(expect.objectContaining({ ...correlation, stage: 'gateway-fetch', outcome: scenario === 'fetch-failure' ? 'failed' : 'completed' }));
          if (scenario === 'native-failure') expect(records).toContainEqual(expect.objectContaining({ ...correlation, stage: 'native-stream', outcome: 'failed', failureClass: 'provider-exception' }));
        }
        // The bounded channel still excludes all private values. Protected raw
        // evidence may intentionally contain noncredential request/error data.
        for (const privateValue of [marker, SESSION_USER, AIG_TOKEN, 'verified.jwt', 'modelStreamErrorException', 'https://'])
          expect(JSON.stringify(records)).not.toContain(privateValue);
        // Credential safety applies to ALL output, including unknown destinations.
        for (const credential of [AIG_TOKEN, 'verified.jwt', inboundToken]) expect(JSON.stringify(raw)).not.toContain(credential);
        if (ownedContext && loggingEnabled !== false) {
          const requestEvidence = protectedRecords.find(record => record.message === 'gateway-request')!.data.value as { body: string };
          expect(JSON.parse(requestEvidence.body).messages[0].content).toEqual([{ type: 'text', text: fullrawOriginalEvidence }]);
          if (scenario === 'complete') expect(protectedRecords).toContainEqual(expect.objectContaining({ message: 'native-event',
            data: expect.objectContaining({ value: expect.arrayContaining([{ stage: 'provider-stream-event',
              value: { type: 'content_block_delta', index: 0,
                delta: { type: 'text_delta', text: fullrawOriginalEvidence } } }]) }) }));
          if (scenario === 'fetch-failure') expect(protectedRecords).toContainEqual(expect.objectContaining({ message: 'gateway-fetch',
            data: expect.objectContaining({ value: expect.objectContaining({ message: fullrawOriginalEvidence }) }) }));
          if (scenario === 'native-failure') expect(protectedRecords).toContainEqual(expect.objectContaining({ message: 'native-stream',
            data: expect.objectContaining({ value: expect.objectContaining({ failureClass: 'provider-exception',
              message: expect.any(String), stack: expect.any(String) }) }) }));
        } else {
          expect(protectedRecords).toEqual([]);
          expect(JSON.stringify(raw)).not.toContain(marker);
        }
      } finally { setLogLevel('silent'); spies.forEach(spy => spy.mockRestore()); }
    });
  });

  it('REQ-ENTERPRISE-077: dispatches one initial provider-native Bedrock eventstream request', async () => {
    const fixture = nativeFixture(true, { model: 'eu.anthropic.claude-opus-5', profileId: 'bedrock-anthropic-native-opus-stream',
      transport: 'aig-bedrock-anthropic-eventstream', region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5' });
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
      const request = input as Request; lastFetch = { url: request.url, method: request.method, headers: request.headers, body: await request.text() };
      return new Response('provider failure', { status: 502 });
    });
    const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Partial<Env>, { user: SESSION_USER, sessionId: 'session-1', groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, reasoning_effort: 'high', stream: true, messages: [] }) }),
    );
    expect(response.status).toBe(502);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(lastFetch?.url).toBe(`${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/eu.anthropic.claude-opus-5/invoke-with-response-stream`);
  });

  it('REQ-ENTERPRISE-076/077: delivers AWS chunk-wrapped native Bedrock text to Pi without a fallback request', async () => {
    const fixture = nativeFixture(true, { model: 'eu.anthropic.claude-opus-5', profileId: 'bedrock-anthropic-native-opus-stream',
      transport: 'aig-bedrock-anthropic-eventstream', region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5' });
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
      const request = input as Request;
      lastFetch = { url: request.url, method: request.method, headers: request.headers, body: await request.text() };
      const events = [
        { type: 'message_start', message: { id: 'msg_native', model: 'claude' } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Native response received' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
        { type: 'message_stop' },
      ];
      return new Response(new ReadableStream<Uint8Array>({ start(controller) {
        for (const event of events) controller.enqueue(bedrockChunkFrame(event));
        controller.close();
      } }), { headers: { 'content-type': 'application/vnd.amazon.eventstream' } });
    });
    const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Partial<Env>,
      { user: SESSION_USER, sessionId: 'session-1', groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({
        model: fixture.handle, reasoning_effort: 'high', stream: true, messages: [{ role: 'user', content: 'Hello' }],
      }) }),
    );
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(text).toContain('Native response received');
    expect(text).toContain('"finish_reason":"stop"');
    expect(text).not.toContain('NATIVE_BEDROCK_STREAM_ERROR');
    expect(text.match(/data: \[DONE\]/g)).toHaveLength(1);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(lastFetch?.url).toBe(`${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/eu.anthropic.claude-opus-5/invoke-with-response-stream`);
  });

  it('REQ-ENTERPRISE-080: preserves native stream errors without adding a success terminator', async () => {
    const fixture = nativeFixture(true, { model: 'eu.anthropic.claude-opus-5', profileId: 'bedrock-anthropic-native-opus-stream',
      transport: 'aig-bedrock-anthropic-eventstream', region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5' });
    const replayWrites: string[] = [];
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(bedrockEventFrame('modelStreamErrorException', { message: 'private provider detail' }, 'exception'));
      controller.close();
    } }), { headers: { 'content-type': 'application/vnd.amazon.eventstream' } }));
    const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Partial<Env>,
      { user: SESSION_USER, sessionId: 'session-1', groups: ['engineering'] }, (key) => replayWrites.push(key)).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({
        model: fixture.handle, reasoning_effort: 'high', stream: true, messages: [{ role: 'user', content: 'Hello' }],
      }) }),
    );
    const text = await response.text();
    expect(text).toContain('NATIVE_BEDROCK_STREAM_ERROR');
    expect(text).not.toContain('private provider detail');
    expect(text).not.toContain('"finish_reason"');
    expect(text).not.toContain('codeflare-terminator');
    expect(text.match(/data: \[DONE\]/g)).toHaveLength(1);
    expect(replayWrites).toHaveLength(0);
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('REQ-ENTERPRISE-073/077: dispatches provider-native Bedrock Invoke with exact reasoning controls and hides signed replay state', async () => {
    const fixture = nativeFixture(true, { model: 'eu.anthropic.claude-opus-5', profileId: 'bedrock-anthropic-native-opus-invoke',
      transport: 'aig-bedrock-anthropic-invoke', region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5' });
    const replayWrites: Array<{ key: string; value: string }> = [];
    const operations: Array<{ url: string; method: string }> = [];
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation(async (input: RequestInfo | URL) => {
      operations.push({ url: (input as Request).url, method: (input as Request).method });
      const request = input as Request; lastFetch = { url: request.url, method: request.method, headers: request.headers, body: await request.text() };
      return Response.json({ id: 'msg', model: 'claude', content: [{ type: 'thinking', thinking: '', signature: 'private-signature' },
        { type: 'tool_use', id: 'call_1', name: 'lookup', input: { q: 'x' } }], stop_reason: 'tool_use', usage: { input_tokens: 4, output_tokens: 8 } });
    });
    const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64') } as Partial<Env>, { user: SESSION_USER, sessionId: 'session-1', groups: ['engineering'] }, (key, value) => replayWrites.push({ key, value })).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, reasoning_effort: 'xhigh', stream: false, messages: [{ role: 'user', content: 'Use a tool' }], tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }] }) }),
    );
    expect(lastFetch?.url).toBe(`${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/eu.anthropic.claude-opus-5/invoke`);
    expect(JSON.parse(lastFetch!.body)).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'xhigh' }, anthropic_version: 'bedrock-2023-05-31' });
    const body = await response.text();
    expect(body).toContain('"name":"lookup"');
    expect(body).not.toContain('private-signature');
    expect(replayWrites).toHaveLength(1);
    expect(replayWrites[0].key).toMatch(/^native-ai-replay:/);
    expect(replayWrites[0].value).not.toContain('private-signature');
    expect(operations).toEqual([{ method: 'POST', url: `${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/eu.anthropic.claude-opus-5/invoke` }]);
  });

  describe.each(['sonnet', 'opus'] as const)('automatic native %s routing', (family) => {
    const options: NativeFixtureOptions = { model: `eu.anthropic.claude-${family}-5`,
      profileId: family === 'sonnet' ? 'bedrock-anthropic-native-sonnet' : 'bedrock-anthropic-native-opus-auto',
      transport: 'aig-bedrock-anthropic-auto', region: 'eu-central-1', adapterVersion: 'bedrock-anthropic-native-v5' };
    const encryption = Buffer.alloc(32, 7).toString('base64');
    const props = { user: SESSION_USER, sessionId: 'session-1', groups: ['engineering'] };

    it.each(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const)('REQ-ENTERPRISE-072/077/078: dispatches initial %s once with the evidenced mapped effort', async (level) => {
      const fixture = nativeFixture(true, options);
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
        const request = input as Request; lastFetch = { url: request.url, method: request.method, headers: request.headers, body: await request.text() };
        return new Response('provider failure', { status: 502 });
      });
      const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: encryption } as Partial<Env>, props).fetch(
        new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, reasoning_effort: level, stream: true, messages: [{ role: 'user', content: 'Hello' }] }) }),
      );
      const invoke = family === 'opus' && (level === 'xhigh' || level === 'max');
      expect(response.status).toBe(502);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(lastFetch?.url).toBe(`${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/${options.model}/${invoke ? 'invoke' : 'invoke-with-response-stream'}`);
      const sent = JSON.parse(lastFetch!.body);
      expect(sent.thinking).toEqual({ type: level === 'off' ? 'disabled' : 'adaptive' });
      const effort = level === 'minimal' ? 'low' : family === 'sonnet' && (level === 'xhigh' || level === 'max') ? 'high' : level;
      expect(sent.output_config).toEqual(level === 'off' ? undefined : { effort });
      expect(lastFetch?.headers.get('accept')).toBe(invoke ? null : 'application/vnd.amazon.eventstream');
    });

    it('REQ-ENTERPRISE-077: rejects nonstreaming automatic eventstream turns without an Invoke fallback', async () => {
      const fixture = nativeFixture(true, options);
      const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: encryption } as Partial<Env>, props).fetch(
        new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, reasoning_effort: 'high', stream: false, messages: [] }) }),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'UNSUPPORTED_NATIVE_TRANSPORT' });
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('REQ-ENTERPRISE-073: denies automatic routing without an authenticated session before provider I/O', async () => {
      const fixture = nativeFixture(true, options);
      const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: encryption } as Partial<Env>, { ...props, sessionId: undefined }).fetch(
        new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, reasoning_effort: 'high', stream: true, messages: [] }) }),
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'NATIVE_STATE_UNAVAILABLE' });
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it('REQ-ENTERPRISE-049/073: denies unauthorized automatic targets before provider I/O', async () => {
      const fixture = nativeFixture(true, options);
      const response = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: encryption } as Partial<Env>, { ...props, groups: ['other'] }).fetch(
        new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, reasoning_effort: 'high', stream: true, messages: [] }) }),
      );
      expect(response.status).toBe(403);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it.each(['unsigned', 'redacted-only', 'signed'])('REQ-ENTERPRISE-073/077: continues an authentic %s High tool response through encrypted replay and Eventstream', async (kind) => {
      const fixture = nativeFixture(true, options);
      const tool = { type: 'tool_use', id: 'toolu_bdrk_native_read', name: 'read', input: { path: 'README.md', offset: 1 } };
      const content = kind === 'unsigned'
        ? [{ type: 'text', text: 'Looking up ' }, { type: 'text', text: 'the overview.' }, tool]
        : kind === 'signed' ? [{ type: 'thinking', thinking: 'synthetic private reasoning', signature: 'synthetic-private-signature' }, tool]
          : [{ type: 'redacted_thinking', data: 'private-redacted-state' }, tool];
      const calls: Array<{ url: string; body: any }> = [];
      const ciphertext: Record<string, string> = {};
      const responses = [bedrockToolResponse(content, 'eventstream'), bedrockToolResponse([{ type: 'text', text: 'Finished' }], 'eventstream')];
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementation(async (input: RequestInfo | URL) => {
        const request = input as Request;
        calls.push({ url: request.url, body: JSON.parse(await request.text()) });
        const response = responses.shift();
        if (!response) throw new Error('Unexpected provider retry');
        return response;
      });
      const interceptor = makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: encryption } as Partial<Env>, props,
        (key, value) => { ciphertext[key] = value; });
      const request = (messages: unknown[]) => new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({
        model: fixture.handle, reasoning_effort: 'high', stream: true, messages,
        tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object', properties: { path: { type: 'string' }, offset: { type: 'integer' } } } } }],
      }) });
      const question = { role: 'user', content: 'What can you do?' };
      const firstResponse = await interceptor.fetch(request([question]));
      expect(firstResponse.status).toBe(200);
      const first = await readOpenAiToolTurn(firstResponse);
      expect(first.finishes).toEqual(['tool_calls']);
      expect(first.doneCount).toBe(1);
      expect(first.wire).not.toContain('private-redacted-state');
      expect(first.wire).not.toContain('synthetic-private-signature');
      expect(first.wire).not.toContain('synthetic private reasoning');
      expect(first.message.tool_calls).toHaveLength(1);
      const messages = [question, first.message, { role: 'tool', tool_call_id: first.message.tool_calls[0].id, content: 'overview contents' }];
      const secondResponse = await interceptor.fetch(request(messages));
      expect(secondResponse.status, await secondResponse.clone().text()).toBe(200);
      const second = await readOpenAiToolTurn(secondResponse);
      expect(second.message.content).toBe('Finished');
      expect(second.finishes).toEqual(['stop']);
      expect(second.doneCount).toBe(1);
      expect(second.wire).not.toContain('private-redacted-state');
      expect(calls.map((call) => call.url)).toEqual([
        `${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/${options.model}/invoke-with-response-stream`,
        `${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/${options.model}/invoke-with-response-stream`,
      ]);
      expect(calls[1].body.messages[1].content).toEqual(content);
      expect(calls[1].body.messages[2].content).toEqual([{ type: 'tool_result', tool_use_id: first.message.tool_calls[0].id, content: 'overview contents' }]);
      for (const call of calls) {
        expect(call.body.thinking).toEqual({ type: 'adaptive' });
        expect(call.body.output_config).toEqual({ effort: 'high' });
      }
      expect(Object.keys(ciphertext)).toHaveLength(1);
      expect(JSON.stringify(ciphertext)).not.toContain('private-redacted-state');
      expect(JSON.stringify(ciphertext)).not.toContain('synthetic-private-signature');
      expect(JSON.stringify(ciphertext)).not.toContain('synthetic private reasoning');
      expect(JSON.stringify(ciphertext)).not.toContain('README.md');
      // Even real ciphertext produced by this response cannot authorize another user/session.
      for (const otherProps of [{ ...props, sessionId: 'another-session' }, { ...props, user: 'another@example.com' }]) {
        const other = makeInterceptor({ __kv: { ...fixture.kv, ...ciphertext }, ENCRYPTION_KEY: encryption } as Partial<Env>, otherProps);
        const denied = await other.fetch(request(messages));
        expect(denied.status).toBe(400);
        expect(await denied.json()).toMatchObject({ code: 'INVALID_NATIVE_REQUEST' });
      }
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    });

    it('REQ-ENTERPRISE-077/080: delivers replay text while upstream EOF is withheld', async () => {
      const fixture = nativeFixture(true, options);
      // Synthetic signed state exercises the Worker boundary implementation;
      // the separate live report establishes provider acceptance of real state.
      const signed = [{ type: 'thinking', thinking: 'synthetic hidden reasoning', signature: 'synthetic-hidden-signature' },
        { type: 'tool_use', id: 'call_incremental', name: 'lookup', input: { value: 'ok' } }];
      let upstream!: ReadableStreamDefaultController<Uint8Array>;
      let secondUrl = '';
      const ciphertext: Record<string, string> = {};
      const stream = new ReadableStream<Uint8Array>({ start(controller) {
        upstream = controller;
        for (const event of [
          { type: 'message_start', message: { id: 'synthetic-final', usage: { input_tokens: 2, cache_read_input_tokens: 1024 } } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'First part. ' } },
        ]) controller.enqueue(bedrockChunkFrame(event));
        // Deliberately withhold EOF, not a timing heuristic or a character timer.
      } });
      (globalThis.fetch as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce(bedrockToolResponse(signed, 'eventstream'))
        .mockImplementationOnce(async (input: RequestInfo | URL) => {
          const request = input as Request; secondUrl = request.url;
          // The bounded consumer below must fail on buffering itself, not
          // merely on the operation URL. Keep EOF withheld until public text.
          const native = JSON.parse(await request.text());
          expect(native.messages[1].content).toEqual(signed);
          return new Response(stream, { headers: { 'content-type': 'application/vnd.amazon.eventstream' } });
        });
      const interceptor = makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: encryption } as Partial<Env>, props,
        (key, value) => { ciphertext[key] = value; });
      const request = (messages: unknown[]) => new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({
        model: fixture.handle, reasoning_effort: 'high', stream: true, messages,
        tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }],
      }) });
      const question = { role: 'user', content: 'Synthetic tool request' };
      let timer: ReturnType<typeof setTimeout> | undefined;
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Native replay must deliver public text before withheld EOF and then finish within the test deadline')), 2000);
      });
      try {
        const initial = await Promise.race([interceptor.fetch(request([question])), deadline]);
        const first = await Promise.race([readOpenAiToolTurn(initial), deadline]);
        const response = await Promise.race([interceptor.fetch(request([question, first.message,
          { role: 'tool', tool_call_id: first.message.tool_calls[0].id, content: '{"value":"ok"}' }])), deadline]);
        reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let wire = '';
        while (!wire.includes('First part. ')) {
          const next = await Promise.race([reader.read(), deadline]);
          expect(next.done).toBe(false);
          wire += decoder.decode(next.value, { stream: true });
        }
        expect(secondUrl).toBe(`${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/${options.model}/invoke-with-response-stream`);
        expect(wire).not.toMatch(/"finish_reason":"[^"]+"/);
        expect(wire).not.toContain('[DONE]');
        for (const event of [
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Second part.' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 8 } },
          { type: 'message_stop' },
        ]) upstream.enqueue(bedrockChunkFrame(event));
        upstream.close();
        for (;;) {
          const next = await Promise.race([reader.read(), deadline]);
          if (next.done) break;
          wire += decoder.decode(next.value, { stream: true });
        }
        expect(wire).toContain('Second part.');
        expect(wire).toContain('"finish_reason":"stop"');
        expect(wire).toContain('"cached_tokens":1024');
        expect(wire.match(/data: \[DONE\]/g)).toHaveLength(1);
        expect(wire).not.toContain('synthetic-hidden-signature');
        expect(wire).not.toContain('synthetic hidden reasoning');
        expect(JSON.stringify(ciphertext)).not.toContain('synthetic-hidden-signature');
        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      } finally {
        clearTimeout(timer);
        try { upstream.close(); } catch { /* Already closed or cancelled. */ }
        if (reader) { void reader.cancel().catch(() => {}); reader.releaseLock(); }
      }
    });

    it('REQ-ENTERPRISE-073/077: validates signed continuation before Eventstream and keeps state private', async () => {
      // Seed real encrypted replay state through the existing Invoke adapter.
      // Seed with the SAME saved profile/transport authority. State obtained
      // under another transport/profile must no longer cross this boundary.
      const seed = nativeFixture(true, options);
      const replay: Record<string, string> = {};
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(bedrockToolResponse([
        { type: 'thinking', thinking: '', signature: 'private-auto-signature' },
        { type: 'tool_use', id: 'call_auto', name: 'lookup', input: { q: 'x' } },
      ], 'eventstream'));
      const initial = await makeInterceptor({ __kv: seed.kv, ENCRYPTION_KEY: encryption } as Partial<Env>, props, (key, value) => { replay[key] = value; }).fetch(
        new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: seed.handle, reasoning_effort: 'high', stream: true, messages: [{ role: 'user', content: 'Use a tool' }] }) }),
      );
      expect(initial.status).toBe(200);
      expect(await initial.text()).not.toContain('private-auto-signature');
      expect(Object.keys(replay)).toHaveLength(1);
      expect(JSON.stringify(replay)).not.toContain('private-auto-signature');
      const fixture = nativeFixture(true, options);
      const messages = [{ role: 'assistant', tool_calls: [{ id: 'call_auto', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }] }, { role: 'tool', tool_call_id: 'call_auto', content: 'found' }];
      const request = (bodyMessages = messages) => new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, reasoning_effort: 'high', stream: true, messages: bodyMessages }) });
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockClear();
      const missing = await makeInterceptor({ __kv: fixture.kv, ENCRYPTION_KEY: encryption } as Partial<Env>, props).fetch(request());
      expect(missing.status).toBe(400);
      expect(await missing.json()).toMatchObject({ code: 'INVALID_NATIVE_REQUEST' });
      expect(globalThis.fetch).not.toHaveBeenCalled();
      const interceptor = makeInterceptor({ __kv: { ...fixture.kv, ...replay }, ENCRYPTION_KEY: encryption } as Partial<Env>, props);
      const mismatch = await interceptor.fetch(request([{ role: 'assistant', tool_calls: [{ id: 'call_auto', type: 'function', function: { name: 'lookup', arguments: '{"q":"changed"}' } }] }, messages[1]]));
      expect(mismatch.status).toBe(400);
      expect(globalThis.fetch).not.toHaveBeenCalled();
      (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
        const upstream = input as Request; lastFetch = { url: upstream.url, method: upstream.method, headers: upstream.headers, body: await upstream.text() };
        return bedrockToolResponse([{ type: 'text', text: 'Finished' }], 'eventstream');
      });
      const response = await interceptor.fetch(request());
      expect(response.status).toBe(200);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(lastFetch?.url).toBe(`${GATEWAY}/aws-bedrock/bedrock-runtime/eu-central-1/model/${options.model}/invoke-with-response-stream`);
      expect(JSON.parse(lastFetch!.body).messages[0].content).toEqual([
        { type: 'thinking', thinking: '', signature: 'private-auto-signature' },
        { type: 'tool_use', id: 'call_auto', name: 'lookup', input: { q: 'x' } },
      ]);
      expect(await response.text()).toContain('Finished');
    });
  });

  it.each([
    { label: 'exact 32768-byte signature', signature: 'é'.repeat(16384), exposed: true },
    { label: 'oversized multibyte signature', signature: 'é'.repeat(16385), exposed: false },
  ])('REQ-ENTERPRISE-059: exposes only bounded replay metadata for $label without dropping content', async ({ signature, exposed }) => {
    const fixture = nativeFixture(true, { provider: 'google-ai-studio', model: 'gemini-3.1-pro-preview', profileId: 'native-google-ai-studio-compat', providerConfigId: 'gemini-default', providerConfigAlias: 'default', adapterVersion: 'gemini-openai-compat-v1' });
    const delta = { content: 'Unrelated content survives', tool_calls: [{ index: 0, id: 'call_bound', type: 'function',
      function: { name: 'lookup', arguments: '{}' }, extra_content: { google: { thought_signature: signature } } }] };
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(new Response(
      `data: ${JSON.stringify({ choices: [{ delta, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`,
      { headers: { 'content-type': 'text/event-stream' } }));
    const response = await makeInterceptor({ __kv: fixture.kv } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, stream: true, messages: [] }) }));
    expect(response.status).toBe(200);
    const wire = await response.text();
    const event = JSON.parse(wire.split('\n').find(line => line.startsWith('data: {'))!.slice(6));
    expect(event.choices[0].delta).toMatchObject(delta);
    if (exposed) expect(event.choices[0].delta.reasoning_details).toEqual([
      { type: 'reasoning.encrypted', id: 'call_bound', format: 'codeflare.google.thought_signature.v1', data: signature },
    ]);
    else expect(event.choices[0].delta.reasoning_details).toBeUndefined();
    expect(event.choices[0].finish_reason).toBe('tool_calls');
    expect(wire.match(/data: \[DONE\]/g)).toHaveLength(1);
  });

  it('REQ-ENTERPRISE-059: round-trips Gemini thought signatures through Pi replay metadata', async () => {
    const fixture = nativeFixture(true, { provider: 'google-ai-studio', model: 'gemini-3.1-pro-preview', profileId: 'native-google-ai-studio-compat', providerConfigId: 'gemini-default', providerConfigAlias: 'default', adapterVersion: 'gemini-openai-compat-v1' });
    let sent: Record<string, any> | undefined;
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
      const request = input as Request; sent = JSON.parse(await request.text());
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{}' }, extra_content: { google: { thought_signature: 'opaque-state' } } }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    });
    const response = await makeInterceptor({ __kv: fixture.kv } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, messages: [{ role: 'assistant', tool_calls: [{ id: 'call_0', type: 'function', function: { name: 'lookup', arguments: '{}' } }], reasoning_details: [{ type: 'reasoning.encrypted', id: 'call_0', format: 'codeflare.google.thought_signature.v1', data: 'prior-state' }] }, { role: 'tool', tool_call_id: 'call_0', content: 'ok' }] }) }),
    );
    expect(sent?.model).toBe('google-ai-studio/gemini-3.1-pro-preview');
    expect(sent?.messages[0].tool_calls[0].extra_content.google.thought_signature).toBe('prior-state');
    expect(sent?.messages[0].reasoning_details).toBeUndefined();
    expect(await response.text()).toContain('"format":"codeflare.google.thought_signature.v1"');
  });

  it.each(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])('REQ-ENTERPRISE-059: normalizes Gemini provider-default %s while round-tripping thought signatures through Pi replay metadata', async (level) => {
    const fixture = nativeFixture(true, { provider: 'google-ai-studio', model: 'gemini-3.1-pro-preview', profileId: 'native-google-ai-studio-compat', providerConfigId: 'gemini-default', providerConfigAlias: 'default', adapterVersion: 'gemini-openai-compat-v1' });
    let sent: Record<string, any> | undefined;
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
      const request = input as Request; sent = JSON.parse(await request.text());
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{}' }, extra_content: { google: { thought_signature: 'opaque-state' } } }] }, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    });
    const tools = [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object' } } }];
    const response = await makeInterceptor({ __kv: fixture.kv } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({
        model: fixture.handle, reasoning_effort: level, reasoning: { effort: 'high' }, thinking: { type: 'enabled' },
        chat_template_kwargs: { enable_thinking: true, thinking: true, clear_thinking: false, unrelated: 'keep' },
        temperature: 0.4, tools,
        messages: [{ role: 'assistant', tool_calls: [{ id: 'call_0', type: 'function', function: { name: 'lookup', arguments: '{}' } }], reasoning_details: [{ type: 'reasoning.encrypted', id: 'call_0', format: 'codeflare.google.thought_signature.v1', data: 'prior-state' }] }, { role: 'tool', tool_call_id: 'call_0', content: 'ok' }],
      }) }),
    );
    expect(response.status).toBe(200);
    expect(sent).toEqual({
      model: 'google-ai-studio/gemini-3.1-pro-preview', temperature: 0.4, tools,
      chat_template_kwargs: { unrelated: 'keep' },
      messages: [
        { role: 'assistant', tool_calls: [{ id: 'call_0', type: 'function', function: { name: 'lookup', arguments: '{}' }, extra_content: { google: { thought_signature: 'prior-state' } } }] },
        { role: 'tool', tool_call_id: 'call_0', content: 'ok' },
      ],
    });
    const text = await response.text();
    expect(text).toContain('"format":"codeflare.google.thought_signature.v1"');
    expect(text).toContain('"data":"opaque-state"');
  });

  describe.each<[NativeFixtureOptions, string]>([
    [{}, 'aws-bedrock/eu.anthropic.claude-sonnet-5'],
    [{ provider: 'codeflare-inference-mesh', customProvider: true, model: 'ornith-1-5-9b-gguf-q8-0', profileId: 'native-codeflare-inference-mesh-compat', providerConfigId: 'mesh-default', providerConfigAlias: 'default', adapterVersion: 'native-openai-compat-v1' }, 'custom-codeflare-inference-mesh/ornith-1-5-9b-gguf-q8-0'],
  ])('native provider-default normalization for %s', (options, selector) => {
    it.each(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])('REQ-ENTERPRISE-048: ignores %s and removes only reasoning controls while preserving tools and replay', async (level) => {
      const fixture = nativeFixture(true, options);
      const preserved = {
        temperature: 0.4, stream: true,
        messages: [
          { role: 'user', content: 'Look up x' },
          { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'lookup', arguments: '{"q":"x"}' } }] },
          { role: 'tool', tool_call_id: 'call_1', content: 'found' },
        ],
        tools: [{ type: 'function', function: { name: 'lookup', parameters: { type: 'object', properties: { q: { type: 'string' } } } } }],
        tool_choice: 'auto',
      };
      const response = await makeInterceptor({ __kv: fixture.kv } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] }).fetch(
        new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({
          ...preserved, model: fixture.handle, reasoning_effort: level, reasoning: { effort: 'high' }, thinking: { type: 'enabled', budget_tokens: 1024 },
          chat_template_kwargs: { enable_thinking: true, thinking: true, clear_thinking: false, unrelated: { value: 'keep' } },
        }) }),
      );
      expect(response.status).toBe(200);
      expect(lastFetch?.url).toBe(`${GATEWAY}/compat/chat/completions`);
      expect(JSON.parse(lastFetch!.body)).toEqual({ ...preserved, model: selector, chat_template_kwargs: { unrelated: { value: 'keep' } } });
    });
  });

  it.each(['off', 'max'])('REQ-ENTERPRISE-050: maps native OpenAI %s to the only executable off level without changing its assigned target', async (level) => {
    const fixture = nativeFixture(true, { provider: 'openai', model: 'gpt-5.6-sol', profileId: 'native-openai-compat', providerConfigId: 'openai-default', providerConfigAlias: 'default', adapterVersion: 'native-openai-compat-v1' });
    const response = await makeInterceptor({ __kv: fixture.kv } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, reasoning_effort: level, messages: [{ role: 'user', content: 'hello' }] }) }),
    );
    expect(response.status).toBe(200);
    expect(lastFetch?.url).toBe(`${GATEWAY}/compat/chat/completions`);
    expect(JSON.parse(lastFetch!.body)).toEqual({ model: 'openai/gpt-5.6-sol', reasoning_effort: 'none', messages: [{ role: 'user', content: 'hello' }] });
    expect(lastFetch?.headers.get('cf-aig-byok-alias')).toBe('default');
  });

  it.each(['', 'dynamic/'])('REQ-ENTERPRISE-032: dispatches an authorized unowned native-shaped Dynamic Route with %s prefix and its assigned reasoning', async (prefix) => {
    const fixture = nativeFixture(false);
    const route = fixture.handle;
    fixture.kv['setup:dynamic_routes'] = JSON.stringify(['ordinary-route', route]);
    fixture.kv['setup:reasoning_configuration'] = JSON.stringify({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: {
      'ordinary-route': { activeProfile: getBuiltInProfileRef('openai-gpt-chat-tools-off') },
      [route]: { activeProfile: getBuiltInProfileRef('workers-ai-kimi-k-thinking') },
    } });
    fixture.kv['setup:group_routing'] = JSON.stringify({ engineering: {
      routes: ['ordinary-route', route], defaultRoute: 'ordinary-route', reasoning: 'off',
      targets: [{ kind: 'dynamic-route', route: 'ordinary-route' }, { kind: 'dynamic-route', route }],
      defaultTarget: { kind: 'dynamic-route', route: 'ordinary-route' },
    } });
    // makeInterceptor seeds current profile-bound verification and active inventory.
    const response = await makeInterceptor({ __kv: fixture.kv } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({
        model: `${prefix}${route}`, reasoning_effort: 'low', messages: [{ role: 'user', content: 'hello' }],
        chat_template_kwargs: { enable_thinking: false, clear_thinking: true, unrelated: 'keep' },
      }) }),
    );
    expect(response.status).toBe(200);
    expect(lastFetch?.url).toBe(`${REST_BASE}/v1/chat/completions`);
    expect(JSON.parse(lastFetch!.body)).toEqual({
      model: `dynamic/${route}`, reasoning_effort: 'low', messages: [{ role: 'user', content: 'hello' }],
      chat_template_kwargs: { enable_thinking: true, clear_thinking: false, unrelated: 'keep' },
    });
  });

  it.each(['', 'dynamic/'])('REQ-ENTERPRISE-049: rejects a revoked native handle with %s prefix despite an eligible ordinary Dynamic Route', async (prefix) => {
    const fixture = nativeFixture(false);
    fixture.kv['setup:dynamic_routes'] = JSON.stringify(['ordinary-route']);
    fixture.kv['setup:reasoning_configuration'] = JSON.stringify({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: {
      'ordinary-route': { activeProfile: getBuiltInProfileRef('openai-gpt-chat-tools-off') },
    } });
    fixture.kv['setup:group_routing'] = JSON.stringify({ engineering: {
      routes: ['ordinary-route'], defaultRoute: 'ordinary-route', reasoning: 'off',
      targets: [{ kind: 'native-target', targetId: fixture.id }, { kind: 'dynamic-route', route: 'ordinary-route' }],
      defaultTarget: { kind: 'dynamic-route', route: 'ordinary-route' },
    } });
    const interceptor = makeInterceptor({ __kv: fixture.kv } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] });
    const request = (model: string) => new Request('https://api.openai.com/v1/chat/completions', {
      method: 'POST', body: JSON.stringify({ model, reasoning_effort: 'off', messages: [] }),
    });
    // Prove the catalog is nonempty and the alternative is usable, not an empty-catalog denial.
    const allowed = await interceptor.fetch(request('ordinary-route'));
    expect(allowed.status).toBe(200);
    expect(lastFetch?.url).toBe(`${REST_BASE}/v1/chat/completions`);
    expect(JSON.parse(lastFetch!.body)).toEqual({ model: 'dynamic/ordinary-route', reasoning_effort: 'none', messages: [] });
    vi.mocked(globalThis.fetch).mockClear();
    lastFetch = null;

    const denied = await interceptor.fetch(request(`${prefix}${fixture.handle}`));
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: 'ROUTE_NOT_ELIGIBLE' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(lastFetch).toBeNull();
  });

  it('REQ-ENTERPRISE-049: revoked native handles fail before upstream I/O without fallback', async () => {
    const fixture = nativeFixture(false);
    const response = await makeInterceptor({ __kv: fixture.kv } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, messages: [] }) }),
    );
    expect(response.status).toBe(403);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it.each(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])('REQ-ENTERPRISE-049: revoked native handles with %s still fail before upstream I/O without fallback', async (level) => {
    const fixture = nativeFixture(false);
    const response = await makeInterceptor({ __kv: fixture.kv } as Partial<Env>, { user: SESSION_USER, groups: ['engineering'] }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: fixture.handle, reasoning_effort: level, messages: [] }) }),
    );
    expect(response.status).toBe(403);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

// Fail-closed guards are shared by REQ-ENTERPRISE-004 (interception security core) and
// REQ-ENTERPRISE-006 AC4 (interceptor returns 503 when AIG_GATEWAY_URL is missing/unparseable).
describe('REQ-ENTERPRISE-004 / REQ-ENTERPRISE-006 AC4: fail-closed guards', () => {
  it('AC6: an unmapped host returns 400 and never fetches', async () => {
    const res = await makeInterceptor().fetch(new Request('https://evil.example.com/v1/chat/completions', { method: 'POST', body: '{}' }));
    expect(res.status).toBe(400);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('AC6: api.anthropic.com is NOT an enterprise host — returns 400 and never fetches', async () => {
    const res = await makeInterceptor().fetch(new Request('https://api.anthropic.com/v1/messages', { method: 'POST', body: '{}' }));
    expect(res.status).toBe(400);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('AC7: returns 503 when AIG_GATEWAY_URL is unset and never fetches', async () => {
    const res = await makeInterceptor({ AIG_GATEWAY_URL: undefined }).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    expect(res.status).toBe(503);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('AC7: returns 503 when AIG_GATEWAY_URL is unparseable (no /v1/{acct}/{gw}) and never fetches', async () => {
    const res = await makeInterceptor({ AIG_GATEWAY_URL: 'https://example.com/nope' } as Partial<Env>).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    expect(res.status).toBe(503);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe('REQ-ENTERPRISE-016 / AD86: AI Gateway is platform-native — always direct egress, never cf1:network', () => {
  /** A Fetcher mock that MUST NOT be called: the LLM upstream never rides env.EGRESS. */
  function makeEgress() {
    const fetchFn = vi.fn(async () => new Response('unexpected', { status: 500 }));
    return { fetcher: { fetch: fetchFn } as unknown as Fetcher, fetchFn };
  }

  it('forwards via global fetch (NEVER env.EGRESS) even when the EGRESS binding is present', async () => {
    const egress = makeEgress();
    const res = await makeInterceptor({ EGRESS: egress.fetcher } as Partial<Env>).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{"model":"x"}' }),
    );
    expect(res.status).toBe(200);
    expect(globalThis.fetch).toHaveBeenCalled();
    expect(egress.fetchFn).not.toHaveBeenCalled();
    // routing unchanged: still mapped onto the AI Gateway REST API host/path.
    expect(lastFetch?.url).toBe(`${REST_BASE}/v1/chat/completions`);
  });

  it('does NOT fail closed when no EGRESS binding exists — the AI Gateway path never depends on it', async () => {
    const res = await makeInterceptor({}).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    expect(res.status).toBe(200);
    expect(globalThis.fetch).toHaveBeenCalled();
    expect(lastFetch?.url).toBe(`${REST_BASE}/v1/chat/completions`);
  });

  it('stamps the gateway auth + routing headers on the direct leg', async () => {
    await makeInterceptor({}).fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    expect(lastFetch?.headers.get('authorization')).toBe(`Bearer ${AIG_TOKEN}`);
    expect(lastFetch?.headers.get('cf-aig-gateway-id')).toBe('gw');
  });
});

describe('REQ-ENTERPRISE-004: transport hardening', () => {
  it('MED-1: strips set-cookie from the upstream response, keeps content-type', async () => {
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      new Response('ok', {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'sid=abc; HttpOnly' },
      }),
    );
    const res = await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('content-type')).toBe('application/json');
  });

  it('LOW-1: does not transparently follow upstream redirects (redirect: manual)', async () => {
    let capturedRedirect: string | undefined;
    (globalThis.fetch as ReturnType<typeof vi.fn>).mockImplementationOnce(async (input: RequestInfo | URL) => {
      capturedRedirect = (input as Request).redirect;
      return new Response('ok', { status: 200 });
    });
    await makeInterceptor().fetch(
      new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: '{}' }),
    );
    expect(capturedRedirect).toBe('manual');
  });
});
