/**
 * Container outbound-HTTPS interception registry (CF-012 companion seam).
 *
 * Every interception transport the container DO wires before start lives here
 * as one registry entry: a mode gate plus a `resolve()` that applies the
 * transport's guards and builds its Worker-side props. The shared
 * `applyInterception` does the actual `ctx.exports` -> `interceptOutboundHttps`
 * registration with the per-transport try/catch isolation, so one transport's
 * wiring failure never disables another (REQ-ENTERPRISE-016 independence).
 *
 * Ordering and precedence (AD72/AD86): per-host registrations co-exist and
 * TAKE PRECEDENCE over the strict-egress `'*'` catch-all (SDK v0.3.7
 * precedence: deniedHosts > per-host > catch-all). Registry order preserves
 * the historical wiring order: OAuth CF-API first (non-enterprise), then the
 * enterprise transports (LLM, GitHub, Browser Rendering, strict egress).
 *
 * All props are resolved once at wiring, Worker-side; no credential, gateway
 * URL, or token ever enters the container.
 */
import type { Env, ManagedResourcePolicy } from '../types';
import { getConfiguredMcpPortals } from '../lib/mcp-portals';
import { HERMES_UPLOAD_HOST, type HermesWriter } from '../lib/hermes-retention';
import { ForbiddenError, toError } from '../lib/error-types';
import { createLogger } from '../lib/logger';
import { isEnterpriseMode } from '../lib/subscription';
import { getAigConfig } from '../lib/aig-config';
import { INTERCEPTED_LLM_HOSTS } from '../llm-interceptor';
import { PERSONAL_PI_HOST_PATTERNS, personalPiConfiguredGithubHosts } from '../lib/personal-pi-destinations';
import { interceptedGithubHosts } from '../github-interceptor';
import { INTERCEPTED_CF_BROWSER_HOSTS, INTERCEPTED_CF_OAUTH_HOSTS } from '../cloudflare-browser-interceptor';
import { CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER } from '../lib/constants';
import { getEnterpriseBrowserCreds } from '../lib/browser-render-token';
import { browserOwnerReference } from './container-browser';
import { getOrImportKey } from '../lib/kv-crypto';
import type { OperatorPolicy } from '../operators/policy';
import { operatorDeployment } from '../lib/operator-identity';
import type { OperatorContainerProfile } from './operator-context';
import type { JwtStampingAuthority, JwtStampingPolicy } from '../operators/jwt-stamping';
import { D1SessionRepository } from '../lib/session-repository';
import { SHUTDOWN_REQUESTED_KEY } from './container-metrics';
import { openOperatorExecutionAccess } from '../operators/execution-context';
import { operatorOwnerKey } from '../operators/browser-activity';
import { parseOperatorConsumerInvocation } from '../operators/consumer-contracts';
import { resolveOperatorInference } from '../operators/inference-selection';
import { canInvokeOperator, resolveOperatorGroupIdentity, resolveBucketName, resolveSessionAccessGroup,
  loadEnterpriseRouteConfig } from '../lib/access';

/** The DO surface the interception registry consumes (explicit interface, not inheritance). */
export interface InterceptionHost {
  readonly env: Env;
  readonly ctx: DurableObjectState<Env>;
  readonly logger: ReturnType<typeof createLogger>;
  _bucketName: string | null;
  _sessionId: string | null;
  _userEmail: string | null;
  _userGroups: string[];
  _shutdownStartedAt?: number;
  _cloudflareApiToken: string | null;
  _r2AccountId: string | null;
  _r2AccessKeyId: string | null;
  _r2SecretAccessKey: string | null;
  _remoteCurationReleaseDigest?: string | null;
  _managedResourcePolicy?: ManagedResourcePolicy;
  _managedResourcePathsDigest?: string | null;
  _r2SseDisabled?: boolean;
  hermesUpload?: HermesWriter;
  /** REQ-ENTERPRISE-016 AC1: resolved once in the DO constructor — never re-read per start. */
  _strictEgress?: boolean;
  /** Present only for a parent-bound operator session; never read from requests. */
  _operatorPolicy?: OperatorPolicy;
  /** Parent-owned identities used for durable sync write sealing. */
  _operatorContainerProfile?: OperatorContainerProfile;
  /** Parent-only automatic stamping configuration and verified authority. */
  _jwtStamping?: JwtStampingPolicy;
  _jwtAuthority?: JwtStampingAuthority;
}

/** One resolved outbound-interception transport, ready to register. */
async function personalPiProps(host: InterceptionHost): Promise<Record<string, unknown>> {
  if (!host._bucketName || !host._sessionId || !host._userEmail) return {};
  let generation: number | undefined = host._operatorContainerProfile?.piProfile.source === 'pi-native'
    ? host._operatorContainerProfile.piProfile.authBinding?.generation : undefined;
  if (generation === undefined) try {
    const session = await new D1SessionRepository(host.env.USAGE_DB).getSession(host._bucketName, host._sessionId);
    if (session && (session.lifecycleState === 'starting' || session.lifecycleState === 'running')
      && Number.isSafeInteger(session.lifecycleGeneration) && session.lifecycleGeneration > 0) {
      generation = session.lifecycleGeneration;
    }
  } catch { /* Missing session authority denies native access, not managed routing. */ }
  return {
    personalPi: { bucket: host._bucketName, sessionId: host._sessionId, user: host._userEmail, generation },
    strict: host._strictEgress === true,
    ...(host._operatorPolicy ? { operatorPolicy: host._operatorPolicy } : {}),
    ...(host._operatorContainerProfile ? { operatorInference: { activityId: host._operatorContainerProfile.activityId } } : {}),
    ...(host._operatorContainerProfile?.piProfile.source === 'pi-native' ? { operatorNative: {
      provider: host._operatorContainerProfile.piProfile.provider, model: host._operatorContainerProfile.piProfile.model,
      api: host._operatorContainerProfile.piProfile.api,
      reasoningLevel: host._operatorContainerProfile.piProfile.thinkingLevel,
      binding: host._operatorContainerProfile.piProfile.authBinding,
    } } : {}),
  };
}

/** Parent-only native context: no browser credential or Review authority is required. */
export async function getPersonalPiSession(host: InterceptionHost, ref: {
  bucket: string; sessionId: string; email: string;
}, ordinaryOnly = false): Promise<{ generation: number; groups: string[] }> {
  if (!ordinaryOnly && host._operatorContainerProfile?.piProfile.source === 'pi-native') {
    return getNativeOperatorPiSession(host, ref);
  }
  return await getOrdinarySessionAuthority(host, ref);
}

/** Ordinary owner/lifecycle authority, independent of native-provider and Review grants. */
export async function getOrdinarySessionAuthority(host: InterceptionHost, ref: {
  bucket: string; sessionId: string; email: string;
}): Promise<{ generation: number; groups: string[] }> {
  const owned = () => host._bucketName === ref.bucket && host._sessionId === ref.sessionId
    && host._userEmail?.toLowerCase() === ref.email.toLowerCase()
    && !host._operatorPolicy && !host._operatorContainerProfile;
  if (!owned()) throw new ForbiddenError('Session ownership mismatch');
  const session = await new D1SessionRepository(host.env.USAGE_DB).getSession(ref.bucket, ref.sessionId);
  const [generation, shutdown] = await Promise.all([
    host.ctx.storage.get<number>('lifecycleGeneration'), host.ctx.storage.get(SHUTDOWN_REQUESTED_KEY),
  ]);
  if (!owned() || (host._shutdownStartedAt ?? 0) > 0 || shutdown || !session
    || (session.lifecycleState !== 'starting' && session.lifecycleState !== 'running')
    || session.terminationIntentId
    || typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation <= 0
    || generation !== session.lifecycleGeneration) {
    throw new ForbiddenError('Session authority unavailable');
  }
  return { generation, groups: [...host._userGroups] };
}

/** Explicit Conductor native grant only: never a general Operator/personal bypass. */
async function getNativeOperatorPiSession(host: InterceptionHost, ref: {
  bucket: string; sessionId: string; email: string;
}): Promise<{ generation: number; groups: string[] }> {
  const profile = host._operatorContainerProfile;
  const binding = profile?.piProfile.authBinding;
  const owned = () => profile === host._operatorContainerProfile && profile?.piProfile.source === 'pi-native'
    && host._bucketName === ref.bucket && profile.ownerBucket === ref.bucket
    && host._sessionId === ref.sessionId && profile.sessionId === ref.sessionId
    && host._userEmail?.toLowerCase() === ref.email.toLowerCase() && profile.human.email === ref.email.toLowerCase()
    && !!host._jwtAuthority?.accessJwt && host._jwtAuthority.human.expiresAt * 1000 > Date.now()
    && profile.deadline > Date.now() && !(host._shutdownStartedAt ?? 0);
  if (!binding || !owned() || !host.env.OPERATOR_ACTIVITY || !host.env.OPERATOR_REGISTRY
    || await host.ctx.storage.get(SHUTDOWN_REQUESTED_KEY)) throw new ForbiddenError('Native operator authority unavailable');
  const activity = host.env.OPERATOR_ACTIVITY.getByName(profile!.activityId);
  if (!await activity.operatorGenerationCurrent(binding.generation)) throw new ForbiddenError('Native operator generation changed');
  const plan = await activity.getRuntimePlan();
  if (!plan || plan.authFailure || !('selection' in plan.receipt) || plan.activityId !== profile!.activityId
    || plan.deadline !== binding.deadline || binding.activityId !== plan.activityId
    || binding.sessionId !== ref.sessionId || plan.executionContext.policyDigest !== profile!.policyDigest) {
    throw new ForbiddenError('Native operator admission unavailable');
  }
  const pinned = plan.receipt.selection;
  const current = await host.env.OPERATOR_REGISTRY.getByName('registry').resolveManagementExecution(pinned.installation.id);
  if (!current.ok || current.value.operator.profile !== 'conductor'
    || current.value.operator.operatorId !== profile!.operatorId
    || current.value.installation.revision !== pinned.installation.revision
    || current.value.operator.revision !== pinned.operator.revision
    || current.value.controlsRevision !== pinned.controlsRevision
    || current.value.release.bundleDigest !== pinned.release.bundleDigest) throw new ForbiddenError('Native operator installation changed');
  const authority = await openOperatorExecutionAccess(plan.executionContext, host.env);
  if (!authority.accessJwt) throw new ForbiddenError('Native operator requires Enterprise Access');
  const human = await resolveOperatorGroupIdentity(authority.human, authority.accessJwt);
  if (!canInvokeOperator(human, current.value.operator) || await operatorOwnerKey(human) !== binding.ownerKey
    || human.email.toLowerCase() !== ref.email.toLowerCase()
    || await resolveBucketName(host.env, human.email) !== ref.bucket
    || await operatorOwnerKey(host._jwtAuthority!.human) !== binding.ownerKey) throw new ForbiddenError('Native operator owner changed');
  const groups = await resolveSessionAccessGroup(new Request('https://operator.internal/', {
    headers: { 'cf-access-jwt-assertion': authority.accessJwt },
  }), host.env);
  const routes = await loadEnterpriseRouteConfig(host.env, groups);
  const selected = parseOperatorConsumerInvocation(JSON.parse(plan.invocationJson)).resources.inference;
  if (!selected || !('source' in selected) || selected.source !== 'pi-native'
    || selected.provider !== profile!.piProfile.provider || selected.model !== profile!.piProfile.model
    || selected.api !== profile!.piProfile.api
    || selected.reasoningLevel !== profile!.piProfile.thinkingLevel || selected.profileDigest !== binding.profileDigest) {
    throw new ForbiddenError('Native operator selection changed');
  }
  const selectionDigest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify(selected))))).map(byte => byte.toString(16).padStart(2, '0')).join('');
  if (selectionDigest !== binding.selectionDigest) throw new ForbiddenError('Native operator selection changed');
  for (const policy of [profile!.policy, current.value.installation.policy, current.value.operator.policy]) {
    if (!policy.inference) throw new ForbiddenError('Native operator inference approval unavailable');
    resolveOperatorInference({ eligible: { routeIds: routes.routeCatalog, defaultRouteId: routes.defaultRoute,
      defaultReasoningLevel: routes.defaultReasoning, allowPersonalPiProviders: routes.allowPersonalPiProviders },
      policy: { inference: policy.inference }, trusted: selected });
  }
  if (!owned() || await host.ctx.storage.get(SHUTDOWN_REQUESTED_KEY)
    || !await activity.operatorGenerationCurrent(binding.generation)) throw new ForbiddenError('Native operator authority changed');
  const finalPlan = await activity.getRuntimePlan();
  if (!finalPlan || finalPlan.authFailure) throw new ForbiddenError('Native operator authority changed');
  return { generation: binding.generation, groups };
}

function jwtProps(host: InterceptionHost): Record<string, unknown> {
  return host._jwtStamping ? {
    jwtStamping: host._jwtStamping,
    ...(host._jwtAuthority ? { jwtAuthority: host._jwtAuthority } : {}),
  } : {};
}

interface InterceptorRegistration {
  /** `ctx.exports` entrypoint name holding the interceptor WorkerEntrypoint. */
  entrypoint: string;
  /** Worker-side props (resolved once at wiring; never enter the container). */
  props: Record<string, unknown>;
  /** Host patterns to claim (`'*'` = strict-egress catch-all). */
  hosts: readonly string[];
  /** Mandatory registrations fail startup rather than allowing provider bypass. */
  mandatory?: boolean;
  wiredLog: string;
  wiredLogData?: Record<string, unknown>;
  failLog: string;
}

interface InterceptorSpec {
  /**
   * Deploy-mode gate: 'enterprise' entries run only when ENTERPRISE_MODE=active;
   * 'non-enterprise' entries run only when it is not — so the OAuth CF-API
   * transport can never wire or collide on a host the enterprise Browser
   * Rendering interceptor owns (REQ-AGENT-078 double-guard).
   */
  mode: 'enterprise' | 'non-enterprise';
  /** Apply the transport's guards; null = skip (guards log their own reason). */
  resolve(host: InterceptionHost): InterceptorRegistration | null | Promise<InterceptorRegistration | null>;
}

/**
 * api.cloudflare.com -> CloudflareBrowserInterceptor in OAuth mode (REQ-AGENT-078).
 * NON-enterprise ONLY, and ONLY for OAuth "Connect to Cloudflare" sessions — detected by the
 * injected OAuth placeholder (`applyCloudflareOAuthToken` sets it; a PAT session keeps its real
 * long-lived token, a plain session has none). The container holds only the placeholder; the
 * interceptor stamps a fresh, refreshed token per request.
 */
const cloudflareOauthApi: InterceptorSpec = {
  mode: 'non-enterprise',
  resolve(host) {
    if (host._cloudflareApiToken !== CLOUDFLARE_OAUTH_TOKEN_PLACEHOLDER) return null;
    const bucket = host._bucketName;
    if (!bucket) return null;
    return {
      entrypoint: 'CloudflareBrowserInterceptor',
      props: { bucket },
      hosts: INTERCEPTED_CF_OAUTH_HOSTS,
      wiredLog: 'Cloudflare OAuth API interception wired',
      wiredLogData: { hostCount: INTERCEPTED_CF_OAUTH_HOSTS.length },
      failLog: 'Failed to wire Cloudflare OAuth API interception',
    };
  },
};

/**
 * LLM provider hosts -> LlmInterceptor (REQ-ENTERPRISE-004). The AI Gateway URL + token are
 * resolved wizard-first (KV) with deploy-secret (env) fallback via {@link getAigConfig}
 * (REQ-ENTERPRISE-017). The per-session `user` prop is the user's email (stamped into
 * cf-aig-metadata for per-user analytics), falling back to the bucket id; the optional
 * `groups` prop carries the user's matched Access groups for per-group gateway policies.
 */
const llm: InterceptorSpec = {
  mode: 'enterprise',
  async resolve(host) {
    const aig = await getAigConfig(host.env);
    if (!aig.gatewayUrl) {
      host.logger.warn('Enterprise mode active but AI Gateway URL unset (wizard + env); LLM requests will fail closed');
    }
    if (!aig.token) {
      // Wire interception anyway, but warn loudly: without the gateway token the
      // interceptor cannot send the `Authorization: Bearer` header, so the customer's
      // AI Gateway will reject every request unless it is configured for unauthenticated
      // access. This is almost always a config omission (wizard or deploy secret).
      host.logger.warn('Enterprise mode active and AI Gateway configured but token unset; gateway requests will be unauthenticated');
    }
    const user = host._userEmail ?? host._bucketName ?? 'unknown';
    return {
      entrypoint: 'LlmInterceptor',
      props: {
        ...await personalPiProps(host),
        user,
        ...(host._sessionId ? { sessionId: host._sessionId } : {}),
        ...(host._userGroups.length > 0 ? { groups: host._userGroups } : {}),
        gatewayUrl: aig.gatewayUrl,
        ...(aig.gatewayId ? { gatewayId: aig.gatewayId } : {}),
        token: aig.token,
        ...(host._operatorContainerProfile ? { operatorInference: {
          activityId: host._operatorContainerProfile.activityId,
          operatorId: host._operatorContainerProfile.operatorId,
          policy: host._operatorContainerProfile.policy,
          trusted: { routeId: host._operatorContainerProfile.piProfile.model,
            reasoningLevel: host._operatorContainerProfile.piProfile.thinkingLevel },
        } } : {}),
        ...jwtProps(host),
      },
      hosts: [...new Set([...INTERCEPTED_LLM_HOSTS, ...PERSONAL_PI_HOST_PATTERNS.filter(pattern => host._operatorContainerProfile?.piProfile.source === 'pi-native'
        || !(host._operatorPolicy || host._operatorContainerProfile) || !pattern.startsWith('*')), ...personalPiConfiguredGithubHosts(host.env)])],
      mandatory: true,
      wiredLog: 'Enterprise LLM interception wired',
      wiredLogData: { hostCount: INTERCEPTED_LLM_HOSTS.length },
      failLog: 'Failed to wire enterprise LLM interception',
    };
  },
};

/**
 * GitHub hosts -> GitHubInterceptor (REQ-GITHUB-003). The interceptor resolves the per-user
 * token from the deploy-keys KV entry keyed by the BOUND session bucket (fixed here, never
 * read from the request), so the real token never enters the container. Skipped without a
 * bucket (no user to resolve). REQ-ENTERPRISE-016: `strict` is added only when ON so an OFF
 * deploy retains the existing bound `{ user, bucket }` credential scope; ordinary
 * human sessions additionally carry their parent-bound session reference, never a JWT.
 */
const github: InterceptorSpec = {
  mode: 'enterprise',
  async resolve(host) {
    const bucket = host._bucketName;
    if (!bucket) {
      host.logger.warn('Enterprise mode active but bucket name unset; skipping GitHub interception');
      return null;
    }
    const user = host._userEmail ?? bucket;
    const hosts = interceptedGithubHosts(host.env);
    let lifecycleGeneration: number | null = null;
    if (host._sessionId && !host._operatorPolicy && host.env.USAGE_DB) {
      try {
        const session = await new D1SessionRepository(host.env.USAGE_DB).getSession(bucket, host._sessionId);
        if (session && (session.lifecycleState === 'starting' || session.lifecycleState === 'running')
          && Number.isSafeInteger(session.lifecycleGeneration) && session.lifecycleGeneration > 0) {
          lifecycleGeneration = session.lifecycleGeneration;
        }
      } catch { /* Git traffic still works without Review authority. */ }
    }
    return {
      entrypoint: 'GitHubInterceptor',
      props: {
        ...await personalPiProps(host),
        user, bucket,
        ...(host._sessionId && !host._operatorPolicy ? { sessionId: host._sessionId } : {}),
        ...(lifecycleGeneration ? { lifecycleGeneration } : {}),
        ...((host._strictEgress || host._operatorPolicy) ? { strict: true } : {}),
        ...(host._operatorPolicy ? { operatorPolicy: host._operatorPolicy } : {}),
        ...jwtProps(host),
      },
      hosts,
      wiredLog: 'Enterprise GitHub interception wired',
      wiredLogData: { hostCount: hosts.length },
      failLog: 'Failed to wire enterprise GitHub interception',
    };
  },
};

/**
 * api.cloudflare.com -> CloudflareBrowserInterceptor (REQ-BROWSER-008). The container holds
 * only the non-secret CLOUDFLARE_API_TOKEN placeholder; the interceptor strips it and injects
 * the real admin Browser Rendering token worker-side, ONLY for the wizard-configured browser
 * account's /browser-rendering/* path (REST + CDP WebSocket). Wired independent of strict so
 * browser-run works in every enterprise configuration; `strict` is passed so the interceptor
 * routes owner management calls through mandatory Gateway egress when strict is enabled.
 * The separate ownerBucket reference is parent-bound, independent of OAuth client or Browser
 * configuration; only ordinary sessions receive it. Gateway AI stays owned by LlmInterceptor.
 * Caller-owned requests still work without Browser configuration; managed Browser fails closed.
 */
const browserRendering: InterceptorSpec = {
  mode: 'enterprise',
  async resolve(host) {
    let token: string | null = null;
    let accountId: string | null = null;
    try {
      const cryptoKey = await getOrImportKey(host.env);
      ({ token, accountId } = await getEnterpriseBrowserCreds(host.env, cryptoKey));
    } catch (err) {
      host.logger.error('Failed to resolve enterprise Browser Rendering credentials', toError(err));
    }
    return {
      entrypoint: 'CloudflareBrowserInterceptor',
      props: { ...await personalPiProps(host), ...(accountId ? { browserAccountId: accountId } : {}),
        ...(token ? { browserToken: token } : {}), strict: host._strictEgress, ...await browserOwnerReference(host),
        ...(host._bucketName && !host._operatorPolicy && !host._operatorContainerProfile ? { ownerBucket: host._bucketName } : {}),
        ...(host._operatorPolicy ? { operatorPolicy: host._operatorPolicy } : {}), ...jwtProps(host) },
      hosts: INTERCEPTED_CF_BROWSER_HOSTS,
      wiredLog: 'Enterprise Browser Rendering interception wired',
      wiredLogData: { hostCount: INTERCEPTED_CF_BROWSER_HOSTS.length },
      failLog: 'Failed to wire enterprise Browser Rendering interception',
    };
  },
};

/**
 * Strict Gateway egress catch-all -> EgressController (REQ-ENTERPRISE-016, AD86). Only when
 * strict is ON. The `'*'` catch-all routes every host NOT claimed by a per-host interceptor
 * through the EgressController, which forces genuine direct-internet traffic through the
 * mandatory env.EGRESS Workers VPC binding (the customer's Zero Trust Gateway). The
 * account-scoped exemption: `_r2AccountId` is resolved in the DO constructor before wiring;
 * absent => fail-secure (nothing exempt, all egress Gateway-inspected). The bound bucket and
 * its scoped credentials stay Worker-side in props so intercepted R2 cannot use deployment-wide
 * credentials or cross the per-user bucket boundary.
 */
interface StrictEgressSecurityProps {
  bucket?: string;
  r2AccessKeyId?: string;
  r2SecretAccessKey?: string;
  resourcePolicy: ManagedResourcePolicy;
  releaseDigest?: string;
  pathsDigest?: string;
  r2SseDisabled?: boolean;
}

async function resolveStrictEgress(
  host: InterceptionHost,
  security: StrictEgressSecurityProps = {
    bucket: host._bucketName ?? undefined,
    r2AccessKeyId: host._r2AccessKeyId ?? undefined,
    r2SecretAccessKey: host._r2SecretAccessKey ?? undefined,
    resourcePolicy: host._managedResourcePolicy ?? 'mutable',
    ...(host._remoteCurationReleaseDigest ? { releaseDigest: host._remoteCurationReleaseDigest } : {}),
    ...(host._managedResourcePathsDigest ? { pathsDigest: host._managedResourcePathsDigest } : {}),
    ...(host._r2SseDisabled ? { r2SseDisabled: true } : {}),
  },
): Promise<InterceptorRegistration | null> {
  if (!host._strictEgress && !host._operatorPolicy) return null;
  const portals = await getConfiguredMcpPortals(host.env.KV);
  return {
    entrypoint: 'EgressController',
    props: {
      ...await personalPiProps(host),
      accountId: host._r2AccountId ?? undefined,
      ...security,
      ...(host.hermesUpload ? { hermesUpload: host.hermesUpload } : {}),
      // Keep portal ownership tied to the parent, not a refreshed R2 bucket.
      // Resolve only at wiring/refresh; generic catch-all requests need no MCP KV read.
      ...(portals.length ? { mcpPortal: { bucket: host._bucketName ?? '', portals,
        operator: !!(host._operatorPolicy || host._operatorContainerProfile) } } : {}),
      strict: true,
      ...(host._operatorPolicy ? { operatorPolicy: host._operatorPolicy } : {}),
      ...(host._operatorContainerProfile ? { operatorSync: {
        activityId: host._operatorContainerProfile.activityId,
        outputPrefix: host._operatorContainerProfile.outputPrefix,
        manifestPrefix: `.codeflare/operators/${host._operatorContainerProfile.activityId}/`,
      } } : {}),
      ...jwtProps(host),
    },
    mandatory: !!host._operatorPolicy,
    hosts: ['*'],
    wiredLog: 'Enterprise strict Gateway egress wired (catch-all)',
    failLog: 'Failed to wire enterprise strict Gateway egress',
  };
}

/** Ordinary-session private lifecycle and Enterprise Review applicability; no Dispatcher inference. */
const ownerInferenceAuthority: InterceptorSpec = {
  mode: 'enterprise',
  resolve(host) {
    if (host._operatorPolicy || host._operatorContainerProfile || !host._bucketName || !host._sessionId
      || !host._userEmail) return null;
    return { entrypoint: 'OperatorOwnerInferenceAuthority',
      props: { bucket: host._bucketName, sessionId: host._sessionId, email: host._userEmail },
      hosts: ['operator.internal'], mandatory: true,
      wiredLog: 'Operator session transport wired', failLog: 'Operator session transport unavailable' };
  },
};

/** The registry: one entry per transport, in wiring order. */
const CONTAINER_INTERCEPTION_REGISTRY: readonly InterceptorSpec[] = [
  cloudflareOauthApi,
  ownerInferenceAuthority,
  llm,
  github,
  browserRendering,
];

/** Register one resolved transport; failures log and never break container start. */
async function applyInterception(
  host: InterceptionHost,
  reg: InterceptorRegistration,
  failClosed = false,
): Promise<boolean> {
  try {
    // interceptOutbound* + ctx.exports are on by default at this worker's
    // compatibility_date (enable_ctx_exports defaulted on 2025-11-17 — see
    // wrangler.toml); the cast isolates the runtime surface from the generated types.
    const cctx = host.ctx as unknown as {
      exports: Record<string, (opts: { props: Record<string, unknown> }) => Fetcher>;
      container?: { interceptOutboundHttps(pattern: string, worker: Fetcher): void | Promise<void> };
    };
    if (!cctx.container?.interceptOutboundHttps) {
      if (reg.mandatory || failClosed) {
        throw new Error(reg.mandatory
          ? 'Mandatory outbound HTTPS interception is unavailable'
          : 'Outbound HTTPS interception is unavailable');
      }
      return false;
    }
    const interceptor = cctx.exports[reg.entrypoint]({ props: reg.props });
    for (const pattern of reg.hosts) {
      await cctx.container.interceptOutboundHttps(pattern, interceptor);
    }
    if (reg.wiredLogData) {
      host.logger.info(reg.wiredLog, reg.wiredLogData);
    } else {
      host.logger.info(reg.wiredLog);
    }
    return true;
  } catch (err) {
    host.logger.error(reg.failLog, toError(err));
    if (reg.mandatory || failClosed) throw err;
    return false;
  }
}

/** Replace the strict catch-all after a warm DO receives a rotated scoped R2 pair. */
export async function refreshStrictEgressInterception(
  host: InterceptionHost,
  security: StrictEgressSecurityProps,
): Promise<void> {
  const reg = await resolveStrictEgress(host, security);
  if (reg) await applyInterception(host, reg, true);
}

/**
 * Wire every applicable transport for this deploy mode. Called from the DO's
 * `startAndWaitForPorts` override BEFORE `super.startAndWaitForPorts()` so the
 * platform mounts the ephemeral containers CA in time for entrypoint.sh to
 * trust it (REQ-ENTERPRISE-004 / REQ-ENTERPRISE-011 pre-start ordering).
 */
export async function wireContainerInterception(host: InterceptionHost): Promise<boolean> {
  const enterprise = isEnterpriseMode(host.env);
  const registrations: InterceptorRegistration[] = [];
  for (const spec of CONTAINER_INTERCEPTION_REGISTRY) {
    if ((spec.mode === 'enterprise') !== enterprise && !(spec === ownerInferenceAuthority && operatorDeployment(host.env) === 'onboarding')) continue;
    const reg = await spec.resolve(host);
    if (reg) registrations.push(reg);
  }
  if (!host._strictEgress && host.hermesUpload && host._r2AccountId && host._bucketName) {
    registrations.push({ entrypoint: 'EgressController', hosts: [HERMES_UPLOAD_HOST], mandatory: false,
      props: { hermesUpload: host.hermesUpload, accountId: host._r2AccountId, bucket: host._bucketName,
        r2AccessKeyId: host._r2AccessKeyId, r2SecretAccessKey: host._r2SecretAccessKey,
        r2SseDisabled: host._r2SseDisabled, resourcePolicy: host._managedResourcePolicy,
        releaseDigest: host._remoteCurationReleaseDigest, pathsDigest: host._managedResourcePathsDigest },
      wiredLog: 'Hermes upload transport wired', failLog: 'Hermes upload transport unavailable' });
  }
  // Every deployment/session mode uses the same Worker-owned portal boundary.
  // Operators never inherit personal grants. Reject host collisions, rather than
  // silently replacing an existing credential transport or its wildcard authority.
  const portals = await getConfiguredMcpPortals(host.env.KV);
  if (portals.length) {
    const hosts = [...new Set(portals.map(p => new URL(p.url).hostname))];
    const claimed = registrations.flatMap(reg => reg.hosts).filter(pattern => pattern !== '*');
    if (hosts.some(name => name === HERMES_UPLOAD_HOST || claimed.some(pattern => pattern === name
      || (pattern.startsWith('*.') && name.endsWith(pattern.slice(1)))))) {
      throw new ForbiddenError('MCP portal host collides with an existing outbound transport');
    }
    registrations.push({ entrypoint: 'McpPortalInterceptor', mandatory: true, hosts,
      props: { bucket: host._bucketName ?? '', portals, strict: host._strictEgress === true,
        operator: !!(host._operatorPolicy || host._operatorContainerProfile) },
      wiredLog: 'MCP portal interception wired', failLog: 'MCP portal interception unavailable' });
  }
  // Cloudflare matches hostname registrations ahead of a later wildcard, not an earlier one.
  const catchAll = enterprise ? await resolveStrictEgress(host) : null;
  if (catchAll) registrations.push(catchAll);
  let hermesReady = false;
  for (const reg of registrations) {
    const installed = await applyInterception(host, reg);
    if (reg.props.hermesUpload) hermesReady = installed && !!host._r2AccountId && !!host._bucketName;
  }
  return hermesReady;
}
