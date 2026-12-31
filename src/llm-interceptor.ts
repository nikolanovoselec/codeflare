/**
 * LlmInterceptor — enterprise-mode outbound LLM interception (REQ-ENTERPRISE-004).
 *
 * A WorkerEntrypoint instantiated per container session via
 * `ctx.exports.LlmInterceptor({ props: { user } })` and wired into the
 * container's egress with `ctx.container.interceptOutboundHttps(host, worker)`
 * (see src/container/index.ts onStart). The container's HTTPS calls to the real
 * provider host (api.openai.com) are routed HERE at the platform level — they
 * never leave for the public internet, so this path is never exposed to
 * Cloudflare Access and NO credential, gateway URL, or token is ever placed
 * inside the container.
 *
 * This entrypoint holds the AI Gateway secrets (AIG_GATEWAY_URL + AIG_TOKEN),
 * resolved by the DO (Setup-wizard KV first, deploy-secret env fallback —
 * REQ-ENTERPRISE-017) and passed in via props; the interceptor falls back to
 * `env.AIG_GATEWAY_URL`/`env.AIG_TOKEN` when a prop is absent. It forwards each
 * request to the customer's AI Gateway
 * over two transports — the REST API (`api.cloudflare.com/.../ai/v1/*`) first,
 * falling back to the deprecated-but-functional compat path
 * (`gateway.ai.cloudflare.com/v1/{acct}/{gw}/compat/*`) on a 404 — with the
 * gateway authorization + per-user attribution stamped on. The user id comes
 * from the per-session DO props — the user's email, so the gateway's per-user
 * analytics attribute usage to the real identity (an enterprise requirement).
 *
 * The enterprise agent set (REQ-ENTERPRISE-003) is OpenAI-wire-format only
 * (Copilot, Pi): they call api.openai.com and their requests map onto the
 * gateway's OpenAI-compatible REST endpoint. Backend model selection — native
 * provider, Amazon Bedrock, Workers AI, or a dynamic route — is gateway-side.
 * The Worker maps each agent-sent slash-free handle to a gateway dynamic route
 * `dynamic/<route>` from the Setup-configured catalog in KV (see fetch() and
 * loadRouteCatalog), failing safe to the default route on an unknown handle: the
 * agent only needs a clean, slash-free model id to reach this host, and the
 * gateway route name never enters the container. This sidesteps Pi parsing a
 * `dynamic/<route>` model id as `provider/id` and misrouting to a built-in
 * provider (the request would never reach this host).
 * Auth is per transport: the REST API takes `Authorization: Bearer <AIG_TOKEN>`
 * (the token's Workers AI scope); the compat fallback takes `cf-aig-authorization:
 * Bearer <AIG_TOKEN>` (the token's AI Gateway Run scope) — so AIG_TOKEN must hold
 * BOTH scopes. The REST API does not carry every provider (google-ai-studio 404s),
 * so compat — which carries all providers + dynamic routing — backstops it until
 * CF migrates them onto the REST API (see AD74, dual transport).
 *
 * Dormant on non-enterprise deploys: the DO only wires interception when
 * ENTERPRISE_MODE=active, so this class is never instantiated otherwise.
 */
import { WorkerEntrypoint } from 'cloudflare:workers';
import { forwardPersonalPi, type PersonalPiProps } from './lib/personal-pi-forwarding';
import { operatorDeployment } from './lib/operator-identity';
import { ForbiddenError } from './lib/error-types';
import type { Env } from './types';
import { resolveRouteCatalog } from './lib/access';
import { SETUP_KEYS } from './lib/kv-keys';
import { canonicalHash, isPiReasoningLevel, stripRuntimeReasoningRequest,
  translateRuntimeReasoningRequest, type NormalizedReasoningProfile } from './lib/reasoning-profiles';
import { compatibilityRequest, compatibilityResponse, type CompatibilityWire } from './lib/ai-capability-discovery/compatibility-wire';
import { getProfileForRef, getRouteReasoningProfile, parseReasoningConfigurationWithLegacyFallback } from './lib/reasoning-configuration';
import { verificationMatches } from './lib/reasoning-verification';
import { getAigConfig } from './lib/aig-config';
import { gatewayCoordinates } from './lib/ai-gateway-management';
import { repairRepeatedCompleteToolNames } from './lib/openai-sse-tool-name-repair';
import { nativeProviderSelector } from './lib/native-ai-targets';
import { exposeGeminiThoughtSignatures, restoreGeminiThoughtSignatures } from './lib/gemini-thought-signature-adapter';
import { adaptBedrockAnthropicResponse, bedrockAnthropicGatewayPath, buildBedrockAnthropicRequest, selectBedrockAnthropicTransport, type BedrockAnthropicTransport, type BedrockReplayState } from './lib/bedrock-anthropic-native-adapter';
import { inferenceDiagnostic, inferenceDiagnosticLocal, type InferenceDiagnosticWireContext } from './lib/inference-diagnostics';
import { emitRaw } from '../host/src/operator-raw-logging';
import { encryptForKV, getAndDecrypt, getOrImportKey } from './lib/kv-crypto';
import { prepareJwtStampedRequest, type JwtStampingAuthority, type JwtStampingPolicy } from './operators/jwt-stamping';
import type { OperatorPolicy } from './operators/policy';
import { resolveOperatorInference, type EffectiveOperatorInference } from './operators/inference-selection';

/**
 * Hosts the DO must intercept for enterprise LLM routing. Only the OpenAI host
 * is intercepted: the enterprise agent set (REQ-ENTERPRISE-003) is OpenAI-wire-
 * format only (Copilot, Pi), so Anthropic-native traffic (Claude Code) never
 * occurs. An unmapped host reaching fetch() is a misconfiguration and fails closed.
 */
export const INTERCEPTED_LLM_HOSTS: readonly string[] = ['api.openai.com'];

// AI Gateway measures request timeout until the provider returns its first
// response bytes. Native Bedrock has no Dynamic Route model-node setting, so
// the Worker owns its first-byte allowance. Dynamic Routes instead own their
// timeout in the deployed AIGW graph and must not be overridden here.
const AIG_REQUEST_TIMEOUT_MS = '120000';

/**
 * Request headers stripped before forwarding upstream. The agent sends a
 * NON-SECRET placeholder Authorization (the provider key entrypoint.sh sets to
 * put each CLI in API mode); it must never reach the gateway — gateway auth is
 * stamped separately as the standard Authorization header below. Hop-by-hop /
 * CF-managed headers are dropped so the upstream fetch builds clean.
 */
const STRIPPED_HEADERS: readonly string[] = [
  'authorization',
  'x-api-key',
  'host',
  'content-length',
  // cf-aig-* control headers are interceptor-owned: strip any client-supplied
  // value so they are set only from the Worker env / DO props below, never the
  // container. (cf-aig-gateway-id and cf-aig-metadata are re-set after stripping;
  // cf-aig-authorization is re-set only on the compat leg, so stripping it here
  // also stops a container-supplied value from riding the REST leg unset.)
  'cf-aig-metadata',
  'cf-aig-gateway-id',
  'cf-aig-authorization',
  'cf-aig-byok-alias',
  'cf-aig-request-timeout',
  'x-codeflare-exact-model',
];

/**
 * Response headers stripped before the upstream response reaches the container.
 * Hop-by-hop headers (RFC 7230 §6.1) are connection-scoped and must not be
 * forwarded; transfer-encoding is re-derived by the runtime for the streamed
 * body; set-cookie must never cross the gateway boundary into the agent's client.
 */
const RESPONSE_STRIPPED_HEADERS: readonly string[] = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'set-cookie',
];

/** Per-session props attached when the DO instantiates this entrypoint. */
interface InterceptorProps extends PersonalPiProps {
  /** The user's email — stamped into cf-aig-metadata for per-user gateway analytics. */
  user: string;
  /** Bound container session identity used only to isolate confidential native replay state. */
  sessionId?: string;
  /**
   * The user's matched Cloudflare Access groups, when the deployment configures
   * group gating. Each becomes one cf-aig-metadata tag (group_<sanitized>_<hash>=1) so
   * the gateway can branch routing/cost/rate-limit policies per group with an
   * equals filter (CF metadata log filters support equals/not-equals only — no
   * contains — so per-group KEYS, not a CSV value). Omitted when empty.
   */
  groups?: string[];
  /**
   * The AI Gateway URL + token resolved by the DO (wizard-first KV, deploy-secret env
   * fallback — REQ-ENTERPRISE-017). Worker-internal (never enters the container). The
   * interceptor falls back to env.AIG_GATEWAY_URL / env.AIG_TOKEN when a prop is absent,
   * so existing deploys that haven't run the wizard keep working.
   */
  gatewayUrl?: string;
  gatewayId?: string;
  token?: string;
  jwtStamping?: JwtStampingPolicy;
  jwtAuthority?: JwtStampingAuthority;
  /** Parent-owned selection; child payload cannot widen or replace it. */
  operatorInference?: { activityId: string; operatorId: string; policy: OperatorPolicy;
    trusted: { routeId: string; reasoningLevel: string | null }; diagnosticContext?: InferenceDiagnosticWireContext;
    dispatcher?: PersonalPiProps['operatorDispatcherNative'] };
}

/**

/**
 * OpenAI-only request fields that non-OpenAI providers reject with a 400
 * ("Invalid JSON payload received. Unknown name ..."). Cloudflare's compat layer
 * forwards them verbatim, so the interceptor strips them — but ONLY on the compat
 * fallback leg (see fetch()), which is the only path that reaches a non-OpenAI
 * provider (e.g. google-ai-studio). The REST/OpenAI leg keeps them so OpenAI
 * prompt caching (`prompt_cache_key`) and `store` are unaffected.
 */
const COMPAT_INCOMPATIBLE_FIELDS = ['store', 'prompt_cache_key'] as const;
const NATIVE_REPLAY_TTL_SECONDS = 30 * 24 * 60 * 60;

export function nativeReplayStateKey(user: string, sessionId: string, targetId: string, toolId: string, binding?: string): string {
  return `native-ai-replay:${canonicalHash({ user, sessionId, targetId, toolId, binding })}`;
}

/** Return `raw` with COMPAT_INCOMPATIBLE_FIELDS removed; non-JSON/non-object bodies pass through unchanged. */
function stripOpenAiOnlyFields(raw: string): string {
  try {
    const payload = JSON.parse(raw) as Record<string, unknown>;
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      for (const field of COMPAT_INCOMPATIBLE_FIELDS) delete payload[field];
      return JSON.stringify(payload);
    }
  } catch {
    /* not JSON: forward the original bytes unchanged */
  }
  return raw;
}

// CF AI Gateway metadata keys must be simple strings; a group name can contain
// spaces / punctuation / unicode. Sanitize to [a-z0-9_]: lowercase, replace each
// run of non-[a-z0-9] with a single '_', trim leading/trailing '_'. To avoid two
// distinct group names colliding onto the same sanitized key (e.g. "Dev Team" and
// "dev-team" both → "dev_team"), append a short stable hash suffix of the ORIGINAL
// name so the key is unique per source name while staying equals-filterable.
const MAX_METADATA_TAGS = 5; // CF hard cap; extras are silently dropped upstream.
function sanitizeGroupKey(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'group';
  // djb2-ish short hash of the original (collision avoidance across sanitized keys).
  let h = 5381;
  for (let i = 0; i < name.length; i++) h = ((h << 5) + h + name.charCodeAt(i)) >>> 0;
  return `group_${base}_${h.toString(36)}`;
}

/**
 * Normalize a streaming chat-completions SSE body so it always ends with a
 * terminal `finish_reason` chunk before `data: [DONE]`.
 *
 * Cloudflare AI Gateway **dynamic routes** drop the terminal
 * `{"choices":[{"delta":{},"finish_reason":"stop"}]}` chunk (and the usage
 * chunk) when they re-emit a streamed response: the content arrives but the
 * stream ends with `finish_reason: null` then `[DONE]`. Verified against the
 * live gateway — the same model is conformant non-streaming and when called
 * directly, but the dynamic-route streaming path strips the terminator. Strict
 * OpenAI-wire clients (Pi, Copilot) treat that as an incomplete stream, error
 * with "Stream ended without finish_reason", and retry — multiplying token cost.
 *
 * This transform passes every byte through verbatim and, when `[DONE]` arrives
 * (or the stream ends) without a preceding non-null `finish_reason`, injects one
 * synthetic terminator chunk first. It is idempotent — when the upstream already
 * sends a non-null `finish_reason` (non-dynamic-route backends, non-streaming)
 * nothing is injected. The synthesized reason is `tool_calls` when the stream
 * carried tool-call deltas, otherwise `stop`, so a tool-calling turn is not
 * falsely terminated as complete.
 */
function ensureStreamTerminator(): TransformStream<Uint8Array, Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';
  let sawFinishReason = false;
  let sawDone = false;
  let sawToolCall = false;
  const meta: { id?: string; model?: string; created?: number } = {};

  const isDone = (line: string): boolean => {
    const t = line.trim();
    return t === 'data: [DONE]' || t === 'data:[DONE]';
  };

  const inspect = (line: string): void => {
    const t = line.trimStart();
    if (!t.startsWith('data:')) return;
    const payload = t.slice(t.indexOf(':') + 1).trim();
    if (payload === '[DONE]') return;
    try {
      const obj = JSON.parse(payload) as {
        id?: string;
        model?: string;
        created?: number;
        choices?: Array<{ finish_reason?: string | null; delta?: { tool_calls?: unknown } }>;
      };
      if (obj.id) meta.id = obj.id;
      if (obj.model) meta.model = obj.model;
      if (typeof obj.created === 'number') meta.created = obj.created;
      // Scan every choice (not just [0]) so an n>1 stream that carries the
      // finish_reason on a later choice is still recognized as terminated.
      for (const choice of obj.choices ?? []) {
        if (choice.finish_reason !== null && choice.finish_reason !== undefined) sawFinishReason = true;
        if (choice.delta?.tool_calls) sawToolCall = true;
      }
    } catch {
      /* non-JSON data line (comment / keepalive): ignore */
    }
  };

  const terminator = (): string => {
    const chunk = {
      id: meta.id ?? 'codeflare-terminator',
      object: 'chat.completion.chunk',
      created: meta.created ?? Math.floor(Date.now() / 1000),
      model: meta.model ?? 'unknown',
      choices: [{ index: 0, delta: {}, finish_reason: sawToolCall ? 'tool_calls' : 'stop' }],
    };
    return `data: ${JSON.stringify(chunk)}\n\n`;
  };

  const handle = (line: string, controller: TransformStreamDefaultController<Uint8Array>): void => {
    if (isDone(line)) {
      if (!sawFinishReason) {
        controller.enqueue(encoder.encode(terminator()));
        sawFinishReason = true;
      }
      sawDone = true;
      controller.enqueue(encoder.encode(line));
      return;
    }
    inspect(line);
    controller.enqueue(encoder.encode(line));
  };

  return new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx + 1);
        buffer = buffer.slice(idx + 1);
        handle(line, controller);
      }
    },
    flush(controller) {
      // If the final buffered line arrived without its trailing newline (a
      // doubly-malformed upstream: no frame terminator AND no [DONE]), insert a
      // frame boundary before any synthesized chunk so it is not concatenated
      // onto the partial line.
      let sep = '';
      if (buffer.length > 0) {
        if (!isDone(buffer) && !buffer.endsWith('\n')) sep = '\n\n';
        handle(buffer, controller);
        buffer = '';
      }
      // Stream ended with neither [DONE] nor any finish_reason: synthesize both
      // so the client sees a complete turn rather than a dangling stream.
      if (!sawDone && !sawFinishReason && (meta.id !== undefined || meta.model !== undefined)) {
        controller.enqueue(encoder.encode(sep + terminator()));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      }
    },
  });
}

function applyEffectiveReasoning(payload: Record<string, unknown>, profile: NormalizedReasoningProfile,
  scopeDefault: string, operatorSelection: EffectiveOperatorInference | null): Record<string, unknown> {
  if (!operatorSelection) return translateRuntimeReasoningRequest(payload, profile, scopeDefault);
  if (operatorSelection.reasoningLevel === null) return stripRuntimeReasoningRequest(payload, profile);
  if (!isPiReasoningLevel(operatorSelection.reasoningLevel)
    || !profile.supportedLevels.includes(operatorSelection.reasoningLevel)) {
    throw new Error('Operator reasoning level is not eligible');
  }
  return translateRuntimeReasoningRequest({ ...payload, reasoning_effort: operatorSelection.reasoningLevel },
    profile, operatorSelection.reasoningLevel);
}

export class LlmInterceptor extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    const props = (this.ctx as unknown as { props?: InterceptorProps }).props;
    const parentContext = inferenceDiagnosticLocal(props?.operatorInference?.diagnosticContext, work => this.ctx.waitUntil(work));
    const token = props?.token ?? this.env.AIG_TOKEN;
    const context = parentContext ? { ...parentContext,
      credentials: [...(parentContext.credentials ?? []), ...(token ? [token] : [])] } : undefined;
    const began = performance.now();
    try {
      const response = await this.#fetchObserved(request);
      inferenceDiagnostic(context, { stage: 'interceptor-response', outcome: 'observed', status: response.status, elapsedMs: performance.now() - began });
      return response;
    } catch (error) {
      inferenceDiagnostic(context, { stage: 'interceptor-response', outcome: 'failed', failureClass: 'unknown', elapsedMs: performance.now() - began }, () => error);
      throw error;
    }
  }

  async #fetchObserved(request: Request): Promise<Response> {
    // AI Gateway URL/token come from the DO props (wizard-first KV with deploy-secret env
    // fallback — REQ-ENTERPRISE-017); fall back to env directly when a prop is absent.
    const props = (this.ctx as unknown as { props?: InterceptorProps }).props;
    if (props?.operatorInference?.dispatcher && operatorDeployment(this.env) !== 'enterprise') {
      return Response.json({ code: 'OPERATOR_INFERENCE_DENIED' }, { status: 403 });
    }
    const personal = await forwardPersonalPi(request, this.env, props);
    if (personal) return personal;
    const aigToken = props?.token ?? this.env.AIG_TOKEN;
    const parentDiagnostic = inferenceDiagnosticLocal(props?.operatorInference?.diagnosticContext, work => this.ctx.waitUntil(work));
    const diagnosticContext = parentDiagnostic ? { ...parentDiagnostic,
      credentials: [...(parentDiagnostic.credentials ?? []), ...(aigToken ? [aigToken] : [])] } : undefined;
    const gw = gatewayCoordinates({
      gatewayUrl: props?.gatewayUrl ?? this.env.AIG_GATEWAY_URL,
      gatewayId: props?.gatewayId ?? this.env.AIG_GATEWAY_ID,
      token: aigToken,
    });
    if (!gw || !aigToken || (this.env.KV && !(await getAigConfig(this.env)).token)) {
      // Enterprise deploy with interception wired but no gateway configured:
      // fail closed rather than letting the request fall through anywhere.
      return new Response(JSON.stringify({ error: 'LLM gateway not configured', code: 'GATEWAY_UNAVAILABLE' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const url = new URL(request.url);
    if (!INTERCEPTED_LLM_HOSTS.includes(url.hostname)) {
      return new Response(JSON.stringify({ error: 'Unsupported provider host', code: 'BAD_PROVIDER' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // AI Gateway is a platform-native Cloudflare primitive (REQ-ENTERPRISE-016, AD86):
    // the upstream forward to api.cloudflare.com (REST) / gateway.ai.cloudflare.com
    // (compat) ALWAYS egresses DIRECT and never traverses the strict-egress cf1:network
    // path. Those endpoints carry codeflare's own gateway token and have their own AI
    // Gateway audit/analytics, so they are not the agent's policed external reach — only
    // genuine direct-internet container egress takes the Gateway path (the EgressController).
    //
    // Two AI Gateway transports, tried in order — see AD74 (dual transport):
    //   1. REST API — api.cloudflare.com/client/v4/accounts/{acct}/ai/v1/<path>.
    //      Auth: Authorization: Bearer (AIG_TOKEN's Workers AI scope); gateway by
    //      cf-aig-gateway-id header. Carries OpenAI + Workers AI + dynamic routes
    //      to those, but NOT every provider (google-ai-studio returns 404 here).
    //   2. compat — gateway.ai.cloudflare.com/v1/{acct}/{gw}/compat/<path>.
    //      Auth: cf-aig-authorization: Bearer (AIG_TOKEN's AI Gateway Run scope);
    //      gateway in the URL, BYOK supplies the provider key. Deprecated by CF
    //      but still functional, and carries ALL providers (incl. google-ai-studio)
    //      plus dynamic routing.
    // We try the REST API first and fall back to compat only on a 404 (below), so
    // as CF migrates providers onto the REST API the fallback stops firing and
    // traffic rides it with no code change. AIG_TOKEN therefore needs BOTH scopes.
    const restUrl = `https://api.cloudflare.com/client/v4/accounts/${gw.accountId}/ai${url.pathname}${url.search}`;
    const compatUrl = `https://gateway.ai.cloudflare.com/v1/${gw.accountId}/${gw.gatewayId}/compat${url.pathname.replace(/^\/v1/, '')}${url.search}`;

    // Common headers: strip the container's placeholder credential + CF-managed
    // headers and stamp per-user attribution (the user's email from the DO prop,
    // for the gateway's per-user analytics). Transport-specific auth/routing is
    // added per attempt below.
    const baseHeaders = new Headers(request.headers);
    for (const h of STRIPPED_HEADERS) baseHeaders.delete(h);
    const user = props?.user;
    if (!user) {
      // Attribution degrades to 'unknown'; log it so a gap in the gateway's
      // per-user analytics is diagnosable rather than silently missing.
      console.warn('LlmInterceptor: per-session user prop absent; cf-aig-metadata user=unknown');
    }
    // Per-user + per-group attribution. One tag per matched group
    // (group_<sanitized>_<hash>=1) so each is equals-filterable to drive Dynamic-Route
    // if/else (CF filters: equals/not-equals only). Budget: 1 user tag + up to
    // (MAX_METADATA_TAGS-1) group tags. CF silently drops extras past 5, so a
    // user matching more groups than fit is truncated DETERMINISTICALLY (configured
    // order, preserved from resolveUserAccessGroup) and the drop is LOGGED (never
    // silent). The scalar `group` tag is dropped entirely (revised contract).
    const metadata: Record<string, string | number> = { user: user ?? 'unknown',
      ...(props?.operatorInference ? { operator: props.operatorInference.operatorId,
        activity: props.operatorInference.activityId } : {}) };
    const groups = props?.groups ?? [];
    const groupBudget = MAX_METADATA_TAGS - (props?.operatorInference ? 3 : 1); // trusted attribution has priority.
    const kept = groups.slice(0, groupBudget);
    if (groups.length > groupBudget) {
      console.warn(`LlmInterceptor: ${groups.length} matched groups exceed the ${groupBudget}-group metadata budget; keeping the first ${groupBudget} (configured order) and dropping ${groups.slice(groupBudget).join(', ')}`);
    }
    for (const g of kept) metadata[sanitizeGroupKey(g)] = 1;
    baseHeaders.set('cf-aig-metadata', JSON.stringify(metadata));

    // REST transport: standard Authorization header (Workers AI scope) + the
    // customer's named gateway in the cf-aig-gateway-id header.
    const restHeaders = new Headers(baseHeaders);
    if (aigToken) restHeaders.set('authorization', `Bearer ${aigToken}`);
    restHeaders.set('cf-aig-gateway-id', gw.gatewayId);

    // compat transport: cf-aig-authorization (AI Gateway Run scope); the gateway
    // is in the URL and BYOK supplies the provider key, so no Authorization header.
    const compatHeaders = new Headers(baseHeaders);
    if (aigToken) compatHeaders.set('cf-aig-authorization', `Bearer ${aigToken}`);

    // Request body. The RESPONSE is always streamed back unbuffered (below) so
    // SSE token streams pass with constant memory. The REQUEST body is normally
    // passed straight through too — GET/HEAD carry none, so pass undefined.
    //
    // Enterprise route mapping (the one rewrite): the Worker maps the agent-sent
    // slash-free handle (e.g. "development") to a gateway dynamic route
    // `dynamic/<route>` from the Setup-configured catalog (KV). The gateway selects
    // a dynamic route by `model: dynamic/<route>`, but Pi parses a slash-bearing
    // model id as `provider/id` and misroutes to a built-in provider — so a
    // `dynamic/...` id configured in the container never reaches this host. Letting
    // the agent carry only a clean, slash-free handle (which routes correctly to
    // api.openai.com) and stamping the real route HERE removes that whole class of
    // misconfiguration and keeps the route name out of the container. An unknown
    // handle fails safe to the default route. Buffering a chat request body (the
    // prompt) is cheap; only model-routable endpoints are rewritten, everything
    // else passes verbatim.
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const isModelRoutable = url.pathname.endsWith('/chat/completions') || url.pathname.endsWith('/responses');
    let outboundBody: BodyInit | null | undefined = hasBody ? request.body : undefined;
    let nativeRequest = false;
    let effectiveAdapter = '';
    let compatibilityWire: CompatibilityWire | undefined;
    let compatClientStreaming = false;
    let nativeBedrockUrl = '';
    let nativeBedrockTransport: BedrockAnthropicTransport | null = null;
    let nativeBedrockState: BedrockReplayState | null = null;
    let nativeStreamRequested = false;
    let declaredToolNames: string[] = [];
    const exactDefault = request.headers.get('x-codeflare-exact-model') === '1';
    const catalog = isModelRoutable ? await this.loadRouteCatalog(groups, exactDefault) : null;
    if (catalog && catalog.routes.length === 0) {
      return new Response(JSON.stringify({ error: 'No verified routes are available for this user', code: 'ROUTE_NOT_ELIGIBLE' }), {
        status: 403, headers: { 'Content-Type': 'application/json' },
      });
    }
    let operatorSelection: EffectiveOperatorInference | null = null;
    if (catalog && props?.operatorInference) {
      try {
        operatorSelection = resolveOperatorInference({ eligible: { routeIds: catalog.routes,
          defaultRouteId: catalog.defaultRoute, defaultReasoningLevel: catalog.defaultReasoning },
        policy: props.operatorInference.policy, trusted: props.operatorInference.trusted });
      } catch {
        return new Response(JSON.stringify({ error: 'Operator inference selection is not eligible', code: 'ROUTE_NOT_ELIGIBLE' }), {
          status: 403, headers: { 'Content-Type': 'application/json' },
        });
      }
    }
    if (hasBody && isModelRoutable && catalog) {
      // Buffer the body ONCE as text so it can be REPLAYED across both transports
      // on fallback (a stream could only be consumed once). Reading the inbound
      // stream can itself fail (a broken agent->Worker connection); surface that
      // as a clean 400 rather than letting the rejection escape as an opaque 500.
      let raw: string;
      try {
        raw = await request.text();
      } catch {
        return new Response(JSON.stringify({ error: 'Request body unreadable', code: 'BAD_REQUEST_BODY' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      outboundBody = raw;
      // Map the agent-sent slash-free handle (e.g. "development") to the gateway
      // dynamic route `dynamic/<name>`, from the Setup catalog (KV). An unknown
      // handle uses the eligible default route. Missing models also use that
      // default; malformed bodies cannot bypass route assignment.
      if (catalog.routes.length > 0) {
        let payload: Record<string, unknown> | null = null;
        try {
          const parsed = JSON.parse(raw) as unknown;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) payload = parsed as Record<string, unknown>;
        } catch {
          /* not JSON: forward the original bytes unchanged */
        }
        if (!payload || (payload.model !== undefined && typeof payload.model !== 'string')) {
          return new Response(JSON.stringify({ error: 'Invalid model request', code: 'BAD_REQUEST_BODY' }), {
            status: 400, headers: { 'Content-Type': 'application/json' },
          });
        }
        {
          const requestedHandle = typeof payload.model === 'string' ? payload.model.replace(/^dynamic\//, '') : undefined;
          const handle = operatorSelection?.routeId ?? requestedHandle ?? catalog.defaultRoute;
          const requestedNative = handle.startsWith('cf-native-');
          if (requestedNative && !catalog.nativeTargets[handle] && !catalog.routes.includes(handle)) {
            return new Response(JSON.stringify({ error: 'Native target is not authorized', code: 'ROUTE_NOT_ELIGIBLE' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
          }
          // The shutdown job can refuse default drift; it gains no extra route or authority.
          if (exactDefault && (requestedHandle !== handle || handle !== catalog.defaultRoute || !catalog.routes.includes(handle))) {
            return new Response(JSON.stringify({ error: 'Requested route is not eligible', code: 'ROUTE_NOT_ELIGIBLE' }), {
              status: 403, headers: { 'Content-Type': 'application/json' },
            });
          }
          const route = catalog.routes.includes(handle) ? handle : catalog.defaultRoute;
          const native = catalog.nativeTargets[route];
          declaredToolNames = Array.isArray(payload.tools) ? payload.tools.flatMap((tool) => {
            if (!tool || typeof tool !== 'object' || Array.isArray(tool)) return [];
            const fn = (tool as Record<string, unknown>).function;
            return fn && typeof fn === 'object' && !Array.isArray(fn) && typeof (fn as Record<string, unknown>).name === 'string' ? [(fn as Record<string, unknown>).name as string] : [];
          }) : [];
          if (native) {
            if (request.method !== 'POST' || !url.pathname.endsWith('/chat/completions')) {
              return new Response(JSON.stringify({ error: 'Native targets support POST Chat Completions only', code: 'UNSUPPORTED_NATIVE_ENDPOINT' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
            }
            let profile;
            try { profile = getProfileForRef(await this.loadReasoningConfiguration(), native.profileRef); } catch {
              return new Response(JSON.stringify({ error: 'Native profile configuration unavailable', code: 'REASONING_CONFIGURATION_UNAVAILABLE' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
            }
            try {
              payload = applyEffectiveReasoning(payload, profile, catalog.defaultReasoning, operatorSelection);
            } catch {
              return new Response(JSON.stringify({ error: operatorSelection
                ? 'Operator reasoning level is not eligible' : 'Reasoning profile configuration unavailable',
              code: operatorSelection ? 'REASONING_NOT_ELIGIBLE' : 'REASONING_CONFIGURATION_UNAVAILABLE' }), {
                status: operatorSelection ? 403 : 400, headers: { 'Content-Type': 'application/json' },
              });
            }
            if (native.transport === 'aig-legacy-compat') {
              compatibilityWire = profile.compatibility;
              compatClientStreaming = payload.stream === true;
              payload = compatibilityRequest(payload, compatibilityWire);
              payload.model = `${nativeProviderSelector(native.provider, native.customProvider)}/${native.model}`;
              if (native.provider === 'google-ai-studio') restoreGeminiThoughtSignatures(payload);
            } else {
              if (!this.env.KV || !native.region || !props?.user || !props.sessionId) {
                return new Response(JSON.stringify({ error: 'Native Bedrock replay state is unavailable', code: 'NATIVE_STATE_UNAVAILABLE' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
              }
              let encryptionKey: CryptoKey | null;
              try { encryptionKey = await getOrImportKey(this.env); } catch { encryptionKey = null; }
              if (!encryptionKey) {
                return new Response(JSON.stringify({ error: 'Native Bedrock replay state is unavailable', code: 'NATIVE_STATE_UNAVAILABLE' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
              }
              const configuredTransport = native.transport === 'aig-bedrock-anthropic-auto' ? 'auto'
                : native.transport === 'aig-bedrock-anthropic-eventstream' ? 'eventstream' : 'invoke';
              nativeStreamRequested = payload.stream === true;
              if (configuredTransport === 'eventstream' && !nativeStreamRequested) {
                return new Response(JSON.stringify({ error: 'Bedrock eventstream targets require streaming requests', code: 'UNSUPPORTED_NATIVE_TRANSPORT' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
              }
              const stateKey = (toolId: string) => nativeReplayStateKey(props.user, props.sessionId!, native.targetId, toolId, native.replayBinding);
              const replayMetrics = { replayLoads: 0, replayMissing: 0 };
              nativeBedrockState = {
                diagnosticContext,
                load: async (toolId) => {
                  const began = performance.now();
                  try {
                    const value = await getAndDecrypt<unknown[]>(this.env.KV!, stateKey(toolId), encryptionKey);
                    replayMetrics.replayLoads++;
                    if (value === null) replayMetrics.replayMissing++;
                    return value;
                  } catch (error) {
                    inferenceDiagnostic(diagnosticContext, { stage: 'native-replay', outcome: 'failed', failureClass: 'replay-load', elapsedMs: performance.now() - began }, () => error);
                    throw error;
                  }
                },
                save: async (toolId, content) => {
                  const key = stateKey(toolId);
                  let encrypted: string;
                  try { encrypted = await encryptForKV(JSON.stringify(content), encryptionKey!, key); }
                  catch (error) {
                    nativeBedrockState!.diagnosticReplayFailure ??= 'replay-encryption';
                    throw error;
                  }
                  try { await this.env.KV!.put(key, encrypted, { expirationTtl: NATIVE_REPLAY_TTL_SECONDS }); }
                  catch (error) {
                    nativeBedrockState!.diagnosticReplayFailure ??= 'replay-persistence';
                    throw error;
                  }
                },
              };
              try {
                const nativePayload = await buildBedrockAnthropicRequest(payload, nativeBedrockState, native.promptCacheSupported === true);
                // buildBedrockAnthropicRequest has already restored/validated
                // server-held tool state. Stream replay without weakening that
                // boundary or changing a target explicitly configured as Invoke.
                nativeBedrockTransport = selectBedrockAnthropicTransport(configuredTransport, nativePayload.output_config?.effort);
                payload = nativePayload;
                inferenceDiagnostic(diagnosticContext, { stage: 'native-request', outcome: 'completed', ...replayMetrics }, () => payload);
                inferenceDiagnostic(diagnosticContext, { stage: 'route-selection', outcome: 'completed', transport: nativeBedrockTransport });
              } catch (error) {
                inferenceDiagnostic(diagnosticContext, { stage: 'native-request', outcome: 'failed', failureClass: 'request-invalid' }, () => error);
                return new Response(JSON.stringify({ error: error instanceof Error ? error.message : 'Invalid native Bedrock request', code: 'INVALID_NATIVE_REQUEST' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
              }
              if (nativeBedrockTransport === 'eventstream' && !nativeStreamRequested) {
                return new Response(JSON.stringify({ error: 'Bedrock eventstream targets require streaming requests', code: 'UNSUPPORTED_NATIVE_TRANSPORT' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
              }
              nativeBedrockUrl = `https://gateway.ai.cloudflare.com/v1/${gw.accountId}/${gw.gatewayId}${bedrockAnthropicGatewayPath(native.region, native.model, nativeBedrockTransport)}`;
              compatHeaders.set('content-type', 'application/json');
              if (nativeBedrockTransport === 'eventstream') compatHeaders.set('accept', 'application/vnd.amazon.eventstream');
            }
            if (native.byokAlias) compatHeaders.set('cf-aig-byok-alias', native.byokAlias);
            // Native targets bypass Dynamic Route model nodes. Stamp this only
            // after target authorization so an intercepted client cannot choose
            // a shorter timeout and Dynamic Routes retain their AIGW settings.
            compatHeaders.set('cf-aig-request-timeout', AIG_REQUEST_TIMEOUT_MS);
            nativeRequest = true;
            effectiveAdapter = native.adapter;
          } else if (url.pathname.endsWith('/chat/completions')) {
            let profile;
            try {
              const configuration = await this.loadReasoningConfiguration();
              profile = getRouteReasoningProfile(configuration, route);
              if (!verificationMatches(configuration.routeAssignments[route]?.verification, profile, {
                gatewayUrl: props?.gatewayUrl ?? this.env.AIG_GATEWAY_URL,
                gatewayId: props?.gatewayId ?? this.env.AIG_GATEWAY_ID,
                token: aigToken,
              })) throw new Error('Reasoning profile check is no longer current');
            } catch (error) {
              const missing = error instanceof Error && error.message.includes('required for route');
              return new Response(JSON.stringify({
                error: missing ? `Reasoning profile required for route ${route}` : 'Reasoning profile configuration unavailable',
                code: missing ? 'REASONING_PROFILE_REQUIRED' : 'REASONING_CONFIGURATION_UNAVAILABLE',
              }), { status: 400, headers: { 'Content-Type': 'application/json' } });
            }
            effectiveAdapter = profile.id;
            compatibilityWire = profile.compatibility;
            compatClientStreaming = payload.stream === true;
            try {
              payload = applyEffectiveReasoning(payload, profile, catalog.defaultReasoning, operatorSelection);
              payload = compatibilityRequest(payload, compatibilityWire);
            } catch {
              return new Response(JSON.stringify({ error: operatorSelection
                ? 'Operator reasoning level is not eligible' : 'Reasoning profile configuration unavailable',
              code: operatorSelection ? 'REASONING_NOT_ELIGIBLE' : 'REASONING_CONFIGURATION_UNAVAILABLE' }), {
                status: operatorSelection ? 403 : 400, headers: { 'Content-Type': 'application/json' },
              });
            }
          }
          if (!native) payload.model = `dynamic/${route}`;
          outboundBody = JSON.stringify(payload);
        }
      }
    }
    // Send REST-first; fall back to compat only on a 404 for a model-routable
    // request with a replayable (buffered) body. The REST API returns 404 for a
    // provider it does not carry (e.g. google-ai-studio; a dynamic route resolving
    // to one surfaces the masked "Model execution failed", also 404). A 404 is a
    // complete error body — not a stream — so the replay never double-bills or
    // truncates a partial response. Genuine non-404 errors are returned as-is.
    const sendTo = async (target: string, h: Headers, body: BodyInit | null | undefined = outboundBody, fallback = false): Promise<Response> => {
      const grant = props?.operatorInference;
      if (grant?.dispatcher) {
        const { activityId, generation, profileDigest, operationId } = grant.dispatcher;
        const live = activityId === grant.activityId ? await this.env.OPERATOR_ACTIVITY?.getByName(activityId)
          .dispatcherModelEgressCurrent(generation, profileDigest, operationId, fallback ? 'fallback' : target === restUrl ? 'rest' : 'compat') : null;
        if (request.signal.aborted || live?.source !== 'managed' || live.profileDigest !== profileDigest
          || live.routeId !== grant.trusted.routeId || live.reasoningLevel !== grant.trusted.reasoningLevel) {
          return new Response(null, { status: 403 });
        }
      }
      let forward = new Request(target, {
        method: request.method,
        headers: h,
        body,
        signal: request.signal,
        // Do not transparently follow gateway/provider redirects — a 3xx would
        // otherwise be chased to an arbitrary Location host. Surface it to the
        // agent's client instead.
        redirect: 'manual',
      });
      if (props?.jwtStamping) forward = prepareJwtStampedRequest(forward, props.jwtStamping, props.jwtAuthority);
      emitRaw(diagnosticContext, 'gateway-request', () => ({ url: forward.url, method: forward.method,
        headers: forward.headers, body: typeof body === 'string' || body == null ? body : { captureUnavailable: 'unbuffered-request-stream' } }));
      return fetch(forward);
    };

    const fetchBegan = performance.now();
    inferenceDiagnostic(diagnosticContext, { stage: 'gateway-fetch', outcome: 'started', transport: nativeBedrockTransport ?? (nativeRequest ? 'compat' : 'rest') });
    let upstream: Response;
    try {
      const directCompat = nativeRequest || compatibilityWire?.transport === 'compat';
      upstream = directCompat ? await sendTo(nativeBedrockUrl || compatUrl, compatHeaders, nativeBedrockUrl ? outboundBody : stripOpenAiOnlyFields(outboundBody as string)) : await sendTo(restUrl, restHeaders);
      inferenceDiagnostic(diagnosticContext, { stage: 'gateway-fetch', outcome: 'observed', status: upstream.status });
      if (!directCompat && upstream.status === 404 && isModelRoutable && typeof outboundBody === 'string') {
        // Compat reaches non-OpenAI providers (e.g. google-ai-studio) that reject
        // OpenAI-only fields (store, prompt_cache_key) with a 400; strip them on
        // THIS leg only, so the REST/OpenAI leg above keeps prompt caching intact.
        void upstream.body?.cancel().catch(() => undefined);
        upstream = await sendTo(compatUrl, compatHeaders, stripOpenAiOnlyFields(outboundBody), true);
      }
    } catch (err) {
      inferenceDiagnostic(diagnosticContext, { stage: 'gateway-fetch', outcome: 'failed', failureClass: 'gateway-fetch', elapsedMs: performance.now() - fetchBegan }, () => err);
      if (err instanceof ForbiddenError) return new Response(JSON.stringify({
        error: 'Current human Access authority is required', code: 'JWT_STAMPING_AUTHORITY_UNAVAILABLE',
      }), { status: 403, headers: { 'Content-Type': 'application/json' } });
      // A thrown fetch (DNS, TLS, connection reset to the gateway) would otherwise
      // escape as an opaque 500; surface it as a clean 502 and log the cause.
      return new Response(JSON.stringify({ error: 'gateway fetch failed', code: 'GATEWAY_FETCH_FAILED' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    // Strip hop-by-hop and cookie headers from the upstream response before it
    // reaches the container. Returning upstream.body (the ReadableStream) WITHOUT
    // reading it preserves text/event-stream + chunked transfer — tokens reach
    // the agent as they arrive.
    inferenceDiagnostic(diagnosticContext, { stage: 'gateway-fetch', outcome: 'completed', status: upstream.status, elapsedMs: performance.now() - fetchBegan,
      contentType: upstream.headers.get('content-type')?.includes('eventstream') ? 'eventstream' : upstream.headers.get('content-type')?.includes('text/event-stream') ? 'sse' : upstream.headers.get('content-type')?.includes('json') ? 'json' : 'other' },
    () => ({ status: upstream.status, headers: upstream.headers }));
    if (nativeRequest && effectiveAdapter === 'gemini-openai-compat') upstream = exposeGeminiThoughtSignatures(upstream);
    if (nativeBedrockTransport && nativeBedrockState) {
      try { upstream = await adaptBedrockAnthropicResponse(upstream, nativeBedrockTransport, nativeBedrockState, nativeStreamRequested); }
      catch (error) {
        inferenceDiagnostic(diagnosticContext, { stage: 'native-response', outcome: 'failed', failureClass: 'native-response' }, () => error);
        return new Response(JSON.stringify({ error: 'Invalid native Bedrock response', code: 'INVALID_NATIVE_RESPONSE' }), { status: 502, headers: { 'Content-Type': 'application/json' } });
      }
    }
    try { upstream = await compatibilityResponse(upstream, compatibilityWire, compatClientStreaming); }
    catch (error) {
      inferenceDiagnostic(diagnosticContext, { stage: 'interceptor-response', outcome: 'failed', failureClass: 'native-response' }, () => error);
      return Response.json({ error: 'Invalid verified compatibility response', code: 'INVALID_COMPATIBILITY_RESPONSE' }, { status: 502 });
    }
    const responseHeaders = new Headers(upstream.headers);
    for (const h of RESPONSE_STRIPPED_HEADERS) responseHeaders.delete(h);

    // Repair the dynamic-route streaming terminator (see ensureStreamTerminator):
    // only for streamed chat-completions responses outside the native Bedrock
    // adapter, which owns both successful and failed stream completion.
    const contentType = upstream.headers.get('content-type') ?? '';
    const isStreamingChat =
      contentType.includes('text/event-stream') && url.pathname.endsWith('/chat/completions');
    const normalizedBody = upstream.body && isStreamingChat
      && (compatibilityWire?.toolNames === 'repeated-complete' || effectiveAdapter === 'bedrock-anthropic-compat' || effectiveAdapter === 'dynamic-bedrock-anthropic-provider-default')
      ? upstream.body.pipeThrough(repairRepeatedCompleteToolNames(declaredToolNames)) : upstream.body;
    const responseBody = normalizedBody && isStreamingChat && !nativeBedrockTransport
      ? normalizedBody.pipeThrough(ensureStreamTerminator()) : normalizedBody;

    return new Response(responseBody, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }

  /**
   * Resolve the Setup-configured dynamic-route catalog + default route for THIS
   * session's user, honouring per-group routing (REQ-ENTERPRISE-013) via the shared
   * {@link resolveRouteCatalog} — the single source of truth also used by the
   * container env fan ({@link loadEnterpriseRouteConfig}), so the per-request mapping
   * here can never drift from it. The first matched policy wins before filtering;
   * unmatched users need explicit fallback. No eligible catalog denies inference.
   */
  private async loadRouteCatalog(groups?: string[], exactDefault = false): Promise<{ routes: string[]; defaultRoute: string; defaultReasoning: string; nativeTargets: Awaited<ReturnType<typeof resolveRouteCatalog>>['nativeTargets'] }> {
    if (!this.env.KV) return { routes: [], defaultRoute: '', defaultReasoning: 'off', nativeTargets: {} };
    const props = (this.ctx as unknown as { props?: InterceptorProps }).props;
    const { routeCatalog, defaultRoute, defaultReasoning, nativeTargets } = await resolveRouteCatalog(this.env.KV, groups, {
      gatewayUrl: props?.gatewayUrl ?? this.env.AIG_GATEWAY_URL,
      gatewayId: props?.gatewayId ?? this.env.AIG_GATEWAY_ID,
      token: props?.token ?? this.env.AIG_TOKEN,
    }, exactDefault);
    return { routes: routeCatalog, defaultRoute, defaultReasoning: defaultReasoning || 'off', nativeTargets };
  }

  private async loadReasoningConfiguration() {
    if (!this.env.KV) throw new Error('reasoning configuration unavailable');
    const [rawConfiguration, rawLegacyRouteSettings] = await Promise.all([
      this.env.KV.get(SETUP_KEYS.REASONING_CONFIGURATION),
      this.env.KV.get(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS),
    ]);
    return parseReasoningConfigurationWithLegacyFallback(rawConfiguration, rawLegacyRouteSettings);
  }
}
