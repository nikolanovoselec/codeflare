import { Hono, type Context, type Next } from 'hono';
import { z } from 'zod';
import { AgentTypeSchema, type Env } from '../../types';
import { CONFIGURABLE_ENTERPRISE_AGENTS, installedAgents } from '../../lib/agent-allowlist';
import { ValidationError, toError } from '../../lib/error-types';
import { parseJsonBody } from '../../lib/request-helpers';
import { resetSetupCache } from '../../lib/cache-reset';
import { ADMIN_CONFIGURATION_KEYS, getPreferencesKey, SETUP_KEYS } from '../../lib/kv-keys';
import { parseAccessGroups, resolveBucketName } from '../../lib/access';
import { getOrImportKey } from '../../lib/kv-crypto';
import { authMiddleware, requireAdmin, type AuthVariables } from '../../middleware/auth';
import { setupRateLimiter, logger, getWorkerNameFromHostname, upsertStep, withSetupRetry } from './shared';
import type { SetupStep } from './shared';
import { handleGetAccount } from './account';
import { handleDeriveR2Credentials } from './credentials';
import { handleSetSecrets } from './secrets';
import { handleConfigureCustomDomain } from './custom-domain';
import { handleCreateAccessApp } from './access';
import { handleConfigureTurnstile } from './turnstile';
import handlers from './handlers';
import { isOnboardingLandingPageActive, isSaasModeActive, isSessionOidcMode } from '../../lib/onboarding';
import { isEnterpriseMode } from '../../lib/subscription';
import {
  configureManagedEnvironment,
  readManagedEnvironmentSnapshot,
  resolveManagedResourcePolicy,
} from '../../lib/remote-curation';
import { executeConfigurationTask, resolveAdministrationMode } from '../../lib/admin-configuration';
import { reactivateUsageUser } from '../../lib/admin-usage';
import { canonicalJson, parseRouteSettings } from '../../lib/reasoning-profiles';
import {
  createReasoningConfigurationFromProfileIds,
  getRouteReasoningProfile,
  parseReasoningConfiguration,
  validateReasoningConfigurationUpdate,
  type ReasoningConfiguration,
} from '../../lib/reasoning-configuration';

// Feature A/C: a Cloudflare Access group name or a gateway route name. Trimmed,
// 1–256 chars, and MUST NOT contain comma or newline — those are the delimiters
// the runtime split() uses for the CSV-joined ENTERPRISE_ACCESS_GROUP value
// (src/lib/access.ts parseAccessGroups), and they would corrupt the catalog.
const accessNameSchema = z
  .string()
  .transform((s) => s.trim())
  .pipe(
    z.string()
      .min(1, 'Name must not be empty')
      .max(256, 'Name must be at most 256 characters')
      .refine((s) => !/[,\r\n]/.test(s), 'Name must not contain a comma or newline'),
  );

// Pi's thinking-level enum (settings.json defaultThinkingLevel) — passed through
// verbatim to the container, so this list mirrors Pi's own selector exactly.
const reasoningSchema = z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

const ConfigureBodySchema = z.object({
  customDomain: z
    .string()
    .min(1, 'customDomain is required')
    .regex(/^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$/, 'customDomain must be a valid domain (e.g. claude.example.com)'),
  allowedUsers: z
    .array(z.string().email('Each allowedUsers entry must be a valid email'))
    .min(1, 'allowedUsers must not be empty'),
  adminUsers: z
    .array(z.string().email('Each adminUsers entry must be a valid email'))
    .min(1, 'At least one admin user is required'),
  allowedOrigins: z.array(
    z.string().min(1).regex(/^\.[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$/,
      'Origin patterns must start with . and contain valid domain segments (e.g., .workers.dev)')
  ).optional(),
  // Enterprise-only: customer-managed Cloudflare Access group NAMES that gate JIT
  // provisioning (REQ-ENTERPRISE-010). Sent as a validated chip list; persisted
  // comma-joined so access.ts parseAccessGroups keeps reading it. Absent for
  // non-enterprise setups.
  enterpriseAccessGroup: z.array(accessNameSchema).optional(),
  // REQ-ENTERPRISE-014 (enterprise-only): admin Access group NAMES whose members are
  // granted admin (= Setup access), parallel to the email-based adminUsers list.
  // Persisted comma-joined (parseAccessGroups reads it); excluded from per-group
  // routing by construction (only enterpriseAccessGroup keys may carry routing).
  adminAccessGroup: z.array(accessNameSchema).optional(),
  // Feature C (enterprise-only): the gateway dynamic-route catalog (route names)
  // plus an optional default route + reasoning level applied container-side.
  dynamicRoutes: z.array(accessNameSchema).optional(),
  defaultRoute: z
    .object({ route: accessNameSchema, reasoning: reasoningSchema })
    .nullable()
    .optional(),
  // REQ-ENTERPRISE-012: per-route context window map (route name -> positive token
  // count). Sent for the catalog routes; entrypoint defaults any unlisted route to
  // DEFAULT_ROUTE_CONTEXT_WINDOW.
  routeContextWindows: z.record(accessNameSchema, z.number().int().positive()).optional(),
  // REQ-ENTERPRISE-031: one audited reasoning protocol per route. Kept separate
  // in the API while sharing the existing route-context KV object at rest.
  routeReasoningProfiles: z.record(accessNameSchema, z.string().max(64)).optional(),
  reasoningConfiguration: z.unknown().optional(),
  // REQ-BROWSER-007 (enterprise-only): the admin-global Cloudflare Browser Rendering
  // token + account id used by every enterprise session's browser-run. The token is
  // masked on prefill; a blank/masked value on save leaves the stored token in place.
  browserRenderToken: z.string().max(512).optional(),
  browserRenderAccountId: z.string().max(128).optional(),
  // REQ-ENTERPRISE-017 (enterprise-only): the customer's AI Gateway URL + token, moved
  // from deploy-time GitHub secrets into the wizard. The URL is non-secret (plain KV);
  // the token is encrypted at rest and masked on prefill (blank/masked value on save ⇒
  // keep the stored token). The deploy secrets (env.AIG_GATEWAY_URL / env.AIG_TOKEN)
  // remain an OPTIONAL fallback — getAigConfig resolves KV first, env second.
  aigGatewayUrl: z.string().max(512).optional(),
  aigGatewayId: z.string().max(64).optional(),
  aigToken: z.string().max(512).optional(),
  // REQ-GITHUB-008 (admin, any mode): admin-configured GitHub provider. The chooser
  // selects 'app' | 'oauth'; the matching client id is non-secret, the secret is
  // encrypted at rest and masked on prefill (blank on save ⇒ keep the stored secret).
  githubProviderType: z.enum(['app', 'oauth']).optional(),
  githubAppClientId: z.string().max(256).optional(),
  githubAppClientSecret: z.string().max(512).optional(),
  githubOauthClientId: z.string().max(256).optional(),
  githubOauthClientSecret: z.string().max(512).optional(),
  // Connect-to-Cloudflare OAuth client (admin, non-enterprise). The client id is
  // non-secret; the secret is encrypted at rest and masked on prefill (blank on
  // save ⇒ keep the stored secret). Mirrors the GitHub OAuth provider fields.
  cloudflareOauthClientId: z.string().max(256).optional(),
  cloudflareOauthClientSecret: z.string().max(512).optional(),
  // Deployment-level and available in every mode. Empty secret/key values on an
  // enabled reconfigure preserve the selected encrypted trust configuration.
  managedEnvironment: z.discriminatedUnion('enabled', [
    z.object({ enabled: z.literal(false) }).strict(),
    z.object({
      enabled: z.literal(true),
      repository: z.string().max(256).refine(
        (value) => value.trim() === '' || /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/.test(value.trim()),
        'Managed environment repository must use owner/name format',
      ),
      personalAccessToken: z.string().max(2_048),
      publicKey: z.string().refine(
        (value) => value.trim() === '' || /^[0-9a-f]{64}$/.test(value.trim()),
        'Managed environment public key must be 64 lowercase hex characters',
      ),
      immutableResources: z.boolean().optional(),
      disableUserCreatedResources: z.boolean().optional(),
    }).strict(),
  ]).optional(),
  // REQ-ENTERPRISE-013 (enterprise-only): per-group routing. Keyed by Access group
  // name -> { routes (subset of dynamicRoutes), defaultRoute (∈ that group's routes),
  // reasoning }. Absent ⇒ the global catalog applies to everyone (unchanged behavior).
  groupRouting: z
    .record(z.string(), z.object({
      routes: z.array(accessNameSchema),
      defaultRoute: accessNameSchema,
      reasoning: reasoningSchema,
    }))
    .optional(),
  // REQ-ENTERPRISE-016 (enterprise-only): strict gateway egress on/off toggle.
  // Persisted 'active'/'inactive' in KV (default OFF); routes container HTTP/HTTPS
  // egress through the Worker EgressController → Cloudflare Gateway. Absent for
  // non-enterprise setups.
  strictGatewayEgress: z.boolean().optional(),
  // REQ-ENTERPRISE-018 (enterprise-only): Governed Mode — disable R2 SSE-C deployment-wide
  // so corporate-owned bucket data is readable/scannable by the company's security tooling.
  // Persisted 'active'/'inactive' in KV (default OFF). Flipping it triggers a lossless
  // server-side re-encrypt of each bucket on its next session start. Absent for
  // non-enterprise setups.
  r2SseDisabled: z.boolean().optional(),
  // Enterprise-only view-only-storage toggle. Persisted 'active'/'inactive' in KV
  // (default OFF); blocks file downloads in the R2 Storage Panel (open/view only).
  // Absent for non-enterprise setups.
  downloadsDisabled: z.boolean().optional(),
  // REQ-ENTERPRISE-025 (enterprise-only): the wizard-selected active coding agents.
  // Subset of CONFIGURABLE_ENTERPRISE_AGENTS, min 1 — the selectable universe is
  // capped by gateway routability (AD74), so this narrows, never widens. `bash` is
  // always selectable and never sent. Absent for non-enterprise setups.
  activeAgents: z
    .array(AgentTypeSchema)
    .min(1, 'At least one coding agent must remain active')
    .refine(
      (agents) => agents.every((a) => CONFIGURABLE_ENTERPRISE_AGENTS.includes(a)),
      'activeAgents may only contain enterprise-capable coding agents',
    )
    .optional(),
}).refine(
  (data) => data.adminUsers.every((admin) => data.allowedUsers.includes(admin)),
  { message: 'All adminUsers must also be in allowedUsers', path: ['adminUsers'] }
).refine(
  // A chosen default route must name a route that exists in the catalog.
  (data) =>
    !data.defaultRoute ||
    (data.dynamicRoutes ?? []).includes(data.defaultRoute.route),
  { message: 'defaultRoute.route must be one of dynamicRoutes', path: ['defaultRoute'] }
).refine(
  (data) =>
    data.routeReasoningProfiles === undefined ||
    (data.dynamicRoutes ?? []).every((route) => data.routeReasoningProfiles?.[route] !== undefined),
  { message: 'every dynamic route requires a reasoning profile', path: ['routeReasoningProfiles'] }
).refine(
  (data) =>
    data.routeReasoningProfiles === undefined ||
    Object.keys(data.routeReasoningProfiles).every((route) => (data.dynamicRoutes ?? []).includes(route)),
  { message: 'reasoning profiles must use the dynamic route catalog', path: ['routeReasoningProfiles'] }
).refine(
  (data) =>
    data.routeReasoningProfiles === undefined ||
    (data.dynamicRoutes ?? []).every((route) => Boolean(data.routeContextWindows?.[route])),
  { message: 'every profiled dynamic route requires a context window', path: ['routeContextWindows'] }
).refine(
  // REQ-ENTERPRISE-013: each group's defaultRoute must be one of that group's routes.
  (data) =>
    !data.groupRouting ||
    Object.values(data.groupRouting).every((g) => g.routes.includes(g.defaultRoute)),
  { message: "each group's defaultRoute must be one of that group's routes", path: ['groupRouting'] }
).refine(
  // REQ-ENTERPRISE-013: each group's routes must be a subset of the global catalog.
  (data) =>
    !data.groupRouting ||
    Object.values(data.groupRouting).every((g) => g.routes.every((r) => (data.dynamicRoutes ?? []).includes(r))),
  { message: "each group's routes must all be in dynamicRoutes", path: ['groupRouting'] }
).refine(
  // REQ-ENTERPRISE-013: routing may only be configured for configured Access groups.
  (data) =>
    !data.groupRouting ||
    Object.keys(data.groupRouting).every((name) => (data.enterpriseAccessGroup ?? []).includes(name)),
  { message: 'groupRouting keys must be configured Access groups', path: ['groupRouting'] }
);

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

/**
 * Conditional auth middleware factory for setup routes (FIX-11).
 * - First-time setup (setup:complete not set): public access (bootstrap)
 * - After setup complete: require admin auth via CF Access
 */
function createConditionalSetupAuth() {
  return async (c: Context<{ Bindings: Env; Variables: AuthVariables }>, next: Next) => {
    const isComplete = await c.env.KV.get(SETUP_KEYS.COMPLETE);
    if (isComplete === 'true') {
      return authMiddleware(c, async () => requireAdmin(c, next));
    }
    return next();
  };
}

// Apply conditional auth and rate limiting to setup routes
app.use('/detect-token', createConditionalSetupAuth());
app.use('/detect-token', setupRateLimiter);
app.use('/prefill', createConditionalSetupAuth());
app.use('/prefill', setupRateLimiter);

// Register simple endpoint handlers (status, detect-token, prefill)
app.route('/', handlers);

app.use('/configure', createConditionalSetupAuth());

/**
 * POST /api/setup/configure
 * Main setup endpoint - configures everything using extracted step handlers
 *
 * Body: { customDomain: string, allowedUsers: string[], adminUsers: string[], allowedOrigins?: string[] }
 * Token is read from env (CLOUDFLARE_API_TOKEN), not from request body.
 */
app.use('/configure', setupRateLimiter);
app.post('/configure', async (c) => {
  // Validate body synchronously before starting the stream
  const body = await parseJsonBody(c, ConfigureBodySchema);

  const { adminUsers, dynamicRoutes, defaultRoute, routeContextWindows, routeReasoningProfiles, reasoningConfiguration,
    aigToken, githubAppClientSecret, githubOauthClientSecret, cloudflareOauthClientSecret,
    managedEnvironment, groupRouting, strictGatewayEgress, activeAgents } = body;

  if (managedEnvironment !== undefined || strictGatewayEgress === false) {
    const snapshot = await readManagedEnvironmentSnapshot(c.env);
    const currentPolicy = snapshot.config?.resourcePolicy ?? 'mutable';
    const requestedPolicy = managedEnvironment === undefined
      ? currentPolicy
      : resolveManagedResourcePolicy(managedEnvironment, currentPolicy);
    if (requestedPolicy !== 'mutable') {
      if (!isEnterpriseMode(c.env)) {
        throw new ValidationError('Immutable managed resources require Enterprise Mode');
      }
      const effectiveStrictEgress = strictGatewayEgress
        ?? (await c.env.KV.get(SETUP_KEYS.STRICT_EGRESS)) === 'active';
      if (!effectiveStrictEgress || !c.env.EGRESS) {
        throw new ValidationError('Immutable managed resources require Strict Gateway Egress and the EGRESS VPC binding');
      }
    }
  }

  if (isEnterpriseMode(c.env) && activeAgents?.some((agent) => !installedAgents(c.env).includes(agent))) {
    throw new ValidationError('Active coding agents must be installed in this deployment');
  }

  // During reconfiguration, prevent admin from removing themselves
  const currentUser = c.get('user');
  if (currentUser?.email) {
    const normalizedCurrentEmail = currentUser.email.trim().toLowerCase();
    const normalizedAdminList = adminUsers.map(e => e.trim().toLowerCase());
    if (!normalizedAdminList.includes(normalizedCurrentEmail)) {
      throw new ValidationError('You cannot remove yourself from the admin list');
    }
  }

  // Enterprise mode requires at least one dynamic route: every request must
  // resolve to a gateway route (the first route is the default). Validated here,
  // before any KV write, so a rejected configure leaves no partial state.
  if (isEnterpriseMode(c.env) && (dynamicRoutes ?? []).length === 0) {
    throw new ValidationError('At least one dynamic route is required in enterprise mode');
  }

  let submittedReasoningConfiguration: ReasoningConfiguration | undefined;
  if (isEnterpriseMode(c.env) && (reasoningConfiguration !== undefined || routeReasoningProfiles !== undefined)) {
    try {
      submittedReasoningConfiguration = reasoningConfiguration !== undefined
        ? parseReasoningConfiguration(reasoningConfiguration)
        : createReasoningConfigurationFromProfileIds(routeReasoningProfiles!, {
            global: defaultRoute,
            groups: groupRouting,
          });
      const currentReasoningConfiguration = await c.env.KV.get(SETUP_KEYS.REASONING_CONFIGURATION);
      const savedConfiguration = currentReasoningConfiguration ? parseReasoningConfiguration(currentReasoningConfiguration) : null;
      submittedReasoningConfiguration = { ...submittedReasoningConfiguration, routeAssignments: Object.fromEntries(
        Object.entries(submittedReasoningConfiguration.routeAssignments).map(([route, assignment]) => {
          const { verification: submittedVerification, ...draft } = assignment;
          const saved = savedConfiguration?.routeAssignments[route];
          const { verification: savedVerification, ...savedDraft } = saved ?? {};
          const unchanged = saved && canonicalJson(draft) === canonicalJson(savedDraft);
          // Setup cannot mint eligibility by echoing a public discovery report.
          // Only Administration's receipt-backed Save can activate a new check.
          if (submittedVerification && (!unchanged || canonicalJson(submittedVerification) !== canonicalJson(savedVerification))) {
            throw new Error('New route verification requires receipt-backed Administration Save');
          }
          return [route, { ...draft, ...(unchanged && savedVerification && { verification: savedVerification }) }];
        }),
      ) };
      if (currentReasoningConfiguration) {
        submittedReasoningConfiguration = validateReasoningConfigurationUpdate(
          currentReasoningConfiguration,
          submittedReasoningConfiguration,
        );
      }
      const assignmentRoutes = Object.keys(submittedReasoningConfiguration.routeAssignments);
      if ((dynamicRoutes ?? []).some((route) => !submittedReasoningConfiguration!.routeAssignments[route])
        || assignmentRoutes.some((route) => !(dynamicRoutes ?? []).includes(route))) {
        throw new Error('Reasoning assignments must match the dynamic route catalog');
      }
      if ((dynamicRoutes ?? []).some((route) => !routeContextWindows?.[route])) {
        throw new Error('Every assigned route requires a positive context window');
      }
      if (defaultRoute) {
        const profile = getRouteReasoningProfile(submittedReasoningConfiguration, defaultRoute.route);
        if (!profile.supportedLevels.includes(defaultRoute.reasoning)) throw new Error('Default reasoning is not mapped by its route profile');
      }
      for (const [group, routing] of Object.entries(groupRouting ?? {})) {
        const profile = getRouteReasoningProfile(submittedReasoningConfiguration, routing.defaultRoute);
        if (!profile.supportedLevels.includes(routing.reasoning)) throw new Error(`Group ${group} reasoning is not mapped by its default route profile`);
      }
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : 'Invalid reasoning configuration');
    }
  }
  if (isEnterpriseMode(c.env) && !submittedReasoningConfiguration) {
    const stored = await c.env.KV.get(SETUP_KEYS.REASONING_CONFIGURATION);
    if (stored) {
      try {
        submittedReasoningConfiguration = parseReasoningConfiguration(stored);
        const routes = dynamicRoutes ?? [];
        const assignmentRoutes = Object.keys(submittedReasoningConfiguration.routeAssignments);
        if (routes.some((route) => !submittedReasoningConfiguration!.routeAssignments[route])
          || assignmentRoutes.some((route) => !routes.includes(route))) {
          throw new Error('Stored reasoning assignments must be corrected for the submitted route catalog');
        }
        if (defaultRoute && !getRouteReasoningProfile(submittedReasoningConfiguration, defaultRoute.route).supportedLevels.includes(defaultRoute.reasoning)) {
          throw new Error('Default reasoning is not mapped by its route profile');
        }
        for (const [group, routing] of Object.entries(groupRouting ?? {})) {
          if (!getRouteReasoningProfile(submittedReasoningConfiguration, routing.defaultRoute).supportedLevels.includes(routing.reasoning)) {
            throw new Error(`Group ${group} reasoning is not mapped by its default route profile`);
          }
        }
      } catch (error) {
        throw new ValidationError(error instanceof Error ? error.message : 'Invalid stored reasoning configuration');
      }
    }
  }

  // REQ-ENTERPRISE-016: refuse to enable strict Gateway egress while the EGRESS VPC
  // binding is unbound. Persisting 'active' in that state is fail-closed-correct but
  // would 503 every container HTTP/HTTPS call, silently severing all egress. Reject
  // before any KV write so the toggle can only be turned on once Cloudflare Mesh is
  // provisioned and the [[vpc_networks]] EGRESS binding is live (see the enable runbook).
  if (isEnterpriseMode(c.env) && strictGatewayEgress === true && !c.env.EGRESS) {
    throw new ValidationError('Strict Gateway egress requires the EGRESS VPC binding. Provision Cloudflare Mesh and enable the [[vpc_networks]] binding first.');
  }

  // REQ-GITHUB-008 / REQ-ENTERPRISE-017: a secret stored without ENCRYPTION_KEY would be
  // plaintext at rest. Applies to the GitHub provider + Connect-to-Cloudflare OAuth client
  // AND the AI Gateway token (enterprise). Reject before any KV write (so a rejected
  // configure leaves no partial state) rather than silently downgrade — fail closed.
  if (githubAppClientSecret?.trim() || githubOauthClientSecret?.trim() || cloudflareOauthClientSecret?.trim() || (isEnterpriseMode(c.env) && aigToken?.trim())) {
    if (!(await getOrImportKey(c.env))) {
      throw new ValidationError('ENCRYPTION_KEY must be configured before storing a client secret');
    }
  }
  if (managedEnvironment?.enabled && !(await getOrImportKey(c.env))) {
    throw new ValidationError('ENCRYPTION_KEY must be configured before storing the managed repository PAT');
  }

  const owner = c.env.CONTAINER.getByName('setup:configuration') as unknown as {
    configureDeployment(input: SetupConfigurationInput): Promise<Response>;
  };
  const response = await owner.configureDeployment({
    body, requestUrl: c.req.url, submittedReasoningConfiguration,
  });
  // Cache state is isolate-local: the task resets its DO cache, and stream completion resets this Worker cache.
  return response.body ? new Response(response.body.pipeThrough(new TransformStream({
    flush() { resetSetupCache(); },
  })), { status: response.status, headers: response.headers }) : response;
});

export interface SetupConfigurationInput {
  body: z.infer<typeof ConfigureBodySchema>;
  requestUrl: string;
  submittedReasoningConfiguration?: ReasoningConfiguration;
}

/** Execute the existing setup task under its durable admission owner and authorized retry path. */
export function runSetupConfiguration(
  input: SetupConfigurationInput & { env: Env },
  lifetime: { waitUntil(task: Promise<unknown>): void; settled(successful: boolean, terminalFailure?: boolean): Promise<void> },
): Response {
  const { env, body, requestUrl, submittedReasoningConfiguration } = input;
  const { customDomain, allowedUsers, adminUsers, allowedOrigins, enterpriseAccessGroup, adminAccessGroup, dynamicRoutes, defaultRoute, routeContextWindows, routeReasoningProfiles, reasoningConfiguration, browserRenderToken, browserRenderAccountId, aigGatewayUrl, aigGatewayId, aigToken, githubProviderType, githubAppClientId, githubAppClientSecret, githubOauthClientId, githubOauthClientSecret, cloudflareOauthClientId, cloudflareOauthClientSecret, managedEnvironment, groupRouting, strictGatewayEgress, r2SseDisabled, downloadsDisabled, activeAgents } = body;
  const token = env.CLOUDFLARE_API_TOKEN;
  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();

  const send = (data: Record<string, unknown>) => {
    return writer.write(encoder.encode(JSON.stringify(data) + '\n'));
  };

  // The DO owns the task lifetime; disconnecting the reader cannot grant another task authority.
  let successful = false;
  let terminalFailure = false;
  // Promise.all rejects early. Keep ownership until every started sibling has
  // settled, but preserve the original failure rather than a later sibling's.
  const settleStarted = async <T>(operations: Promise<T>[]): Promise<T[]> => {
    try { return await Promise.all(operations); }
    catch (error) {
      await Promise.allSettled(operations);
      throw error;
    }
  };
  const task = (async () => {
    let steps: SetupStep[] = [];
    const lockKey = SETUP_KEYS.CONFIGURING;
    let lockAcquired = false;

    // Run a named step while keeping one ordered immutable status list for both
    // streamed transitions and the terminal summary.
    const runStep = async <T>(stepName: string, fn: (operationSteps: SetupStep[]) => Promise<T>): Promise<T> => {
      const running: SetupStep = { step: stepName, status: 'running' };
      steps = upsertStep(steps, running);
      await send(running);
      const operationSteps = steps.map((step) => ({ ...step }));
      try {
        const result = await fn(operationSteps);
        const success: SetupStep = { step: stepName, status: 'success' };
        steps = upsertStep(steps, success);
        await send(success);
        return result;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        const failure: SetupStep = { step: stepName, status: 'error', error: msg };
        steps = upsertStep(steps, failure);
        await send(failure);
        throw error;
      }
    };

    try {
      // Routine Environment changes use a separate best-effort pointer. Setup checks
      // it before full provisioning so both paths cannot intentionally overlap.
      const routinePointerRaw = await env.KV.get(ADMIN_CONFIGURATION_KEYS.ACTIVE_RUN);
      if (routinePointerRaw) {
        try {
          const routinePointer = JSON.parse(routinePointerRaw) as { runId?: string; expiresAt?: string };
          if (routinePointer.runId && routinePointer.expiresAt && Date.parse(routinePointer.expiresAt) > Date.now()) {
            // No provisioning started: a fresh admission may accept corrected input.
            terminalFailure = true;
            await send({ done: true, success: false, error: 'An Environment settings change is already in progress. Please wait and try again.' });
            return;
          }
        } catch { /* malformed or stale pointer does not block Setup */ }
      }

      // Compatibility/status pointer only. Durable DO admission owns exclusion.
      await env.KV.put(lockKey, String(Date.now()));
      lockAcquired = true;

      // Step 1: Get account ID
      const accountId = await runStep('get_account', (operationSteps) => handleGetAccount(token, operationSteps));
      const workerName = getWorkerNameFromHostname(requestUrl, env.CLOUDFLARE_WORKER_NAME);
      const administrationContext = {
        mode: resolveAdministrationMode(env),
        requestUrl: requestUrl,
        resultingRevision: 0,
      };

      // Step 2: Derive R2 S3 credentials
      const { accessKeyId: r2AccessKeyId, secretAccessKey: r2SecretAccessKey } =
        await runStep('derive_r2_credentials', (operationSteps) => handleDeriveR2Credentials(token, operationSteps));

      // Step 3: Set worker secrets
      await runStep('set_secrets', (operationSteps) =>
        handleSetSecrets(token, accountId, r2AccessKeyId, r2SecretAccessKey, requestUrl, operationSteps, workerName)
      );

      // Prime the candidate cache namespace before committing its selected trust
      // configuration. The derived credentials are passed directly because newly
      // written Worker secrets are not guaranteed to be visible in this request.
      if (managedEnvironment !== undefined) {
        await runStep('configure_managed_environment', async () => {
          await withSetupRetry(() => configureManagedEnvironment({
            env: env,
            accountId,
            workerName,
            endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
            r2Credentials: {
              R2_ACCESS_KEY_ID: r2AccessKeyId,
              R2_SECRET_ACCESS_KEY: r2SecretAccessKey,
            },
            request: managedEnvironment,
          }), 'managedEnvironment');
        });
      }

      // Normalize and deduplicate emails before any KV operations
      const normalizedAllowed = [...new Set(allowedUsers.map(e => e.trim().toLowerCase()))];
      const normalizedAdmins = [...new Set(adminUsers.map(e => e.trim().toLowerCase()))];

      // Setup configures deployment access policy; destructive user offboarding is
      // intentionally owned by an explicit user-removal workflow. A full configure
      // payload cannot prove that an absent enterprise Access-group/JIT user has
      // actually been removed, so it must never trigger credential or storage cleanup.

      // A configuration retry must not re-enroll an existing account, including
      // legacy records with no Guided Setup marker.
      const adminSet = new Set(normalizedAdmins);
      const isSaas = isSaasModeActive(env.SAAS_MODE);
      const userWrites = normalizedAllowed.map(async (email) => {
        const role = adminSet.has(email) ? 'admin' : 'user';
        const existing = await env.KV.get<Record<string, unknown>>(`user:${email}`, 'json');
        const base = {
          addedBy: 'setup', addedAt: typeof existing?.addedAt === 'string' ? existing.addedAt : new Date().toISOString(), role,
          onboardingComplete: existing === null ? false : existing.onboardingComplete,
        };
        if (isSaas) {
          const merged = { ...existing, ...base, accessTier: 'unlimited', subscriptionTier: 'unlimited' };
          return env.KV.put(`user:${email}`, JSON.stringify(merged));
        }
        // In non-SaaS mode, explicitly set tier for admins
        const entry = role === 'admin'
          ? { ...base, accessTier: 'advanced', subscriptionTier: 'unlimited' }
          : base;
        return env.KV.put(`user:${email}`, JSON.stringify(entry));
      });
      await settleStarted(userWrites);
      if (env.USAGE_DB) {
        await settleStarted(normalizedAllowed.map((email) =>
          reactivateUsageUser(env.USAGE_DB, email).catch((error) => {
            logger.warn('Historical usage reactivation will retry later', { error: toError(error).message });
          })));
      }

      // Auto-set advanced session mode for admin users so their first
      // session seeds advanced skills and agent rules.
      const adminPrefsWrites = normalizedAdmins.map(async (email) => {
        const bucketName = await resolveBucketName(env, email, workerName);
        const prefsKey = getPreferencesKey(bucketName);
        const existingPrefs = await env.KV.get(prefsKey, 'json');
        if (!existingPrefs) {
          await env.KV.put(prefsKey, JSON.stringify({ sessionMode: 'advanced' }));
        }
      });
      await settleStarted(adminPrefsWrites);

      // Step 4 & 5: Custom domain + CF Access
      await runStep('configure_custom_domain', (operationSteps) =>
        handleConfigureCustomDomain(token, accountId, customDomain, requestUrl, operationSteps, workerName)
      );
      // Issue #140: Skip CF Access provisioning when GitHub OIDC is configured.
      // In any session-OIDC mode (SaaS OR onboarding) the Worker handles auth
      // directly via the github-auth routes + requireIdentity middleware. Creating a
      // CF Access application on the same domain makes CF Access intercept every
      // request before the Worker runs — breaking the OIDC login flow AND 302-ing the
      // credential-less vault service-worker registration (REQ-VAULT-017), which fails
      // SilverBullet SW registration with "script resource is behind a redirect".
      // Mirror the runtime guard isSessionOidcMode (SaaS or onboarding) — NOT just
      // SaaS — so onboarding-mode GitHub-login deployments don't get a stray Access app.
      const useGithubOidc = isSessionOidcMode(env) && env.OAUTH_CLIENT_ID;
      if (useGithubOidc) {
        // No-op runStep keeps SSE progress events flowing (running → success)
        // so the wizard UI advances naturally. No CF Access resources are created.
        await runStep('create_access_app', async () => { /* skipped: GitHub OIDC handles auth */ });
      } else {
        await runStep('create_access_app', (operationSteps) =>
          handleCreateAccessApp(token, accountId, customDomain, allowedUsers, adminUsers, operationSteps, env.KV, workerName, isSaasModeActive(env.SAAS_MODE), isEnterpriseMode(env))
        );
      }

      const onboardingLandingActive = isOnboardingLandingPageActive(env.ONBOARDING_LANDING_PAGE);
      const saasMode = isSaasModeActive(env.SAAS_MODE);
      // Turnstile is needed for onboarding landing (waitlist) AND SaaS mode (access requests)
      if (onboardingLandingActive || saasMode) {
        await runStep('configure_turnstile', (operationSteps) =>
          handleConfigureTurnstile(token, accountId, customDomain, operationSteps, env.KV, workerName, requestUrl)
        );
      }
      await env.KV.put(SETUP_KEYS.ONBOARDING_LANDING_PAGE, onboardingLandingActive ? 'active' : 'inactive');

      // Store custom domain in KV (case-insensitive per RFC 4343)
      await env.KV.put(SETUP_KEYS.CUSTOM_DOMAIN, customDomain.toLowerCase());

      // Enterprise configuration. Each chunk persists through its own named runStep so
      // the "Configuring Codeflare" progress screen reflects what setup is actually doing
      // (REQ-ENTERPRISE-017, WS6) instead of hiding it inside set_secrets/finalize. All
      // writes are enterprise-gated, mirroring their KV readers; a step is emitted only
      // when its field(s) are present in the body, so non-enterprise and unrelated
      // reconfigures stay quiet.
      if (isEnterpriseMode(env)) {
        // Access groups that gate JIT provisioning (REQ-ENTERPRISE-010/014). Persisted
        // comma-joined (the format access.ts parseAccessGroups splits on); schema already
        // trimmed each name and forbade comma/newline. Cleared when the chip list is empty.
        if (enterpriseAccessGroup !== undefined || adminAccessGroup !== undefined) {
          await runStep('configure_access_groups', async () => executeConfigurationTask(env, 'configure_access_groups', {
            userAccessGroups: enterpriseAccessGroup ?? parseAccessGroups(await env.KV.get(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP)),
            adminAccessGroups: adminAccessGroup ?? parseAccessGroups(await env.KV.get(SETUP_KEYS.ENTERPRISE_ADMIN_ACCESS_GROUP)),
          }, administrationContext));
        }

        // Model routing: the gateway dynamic-route catalog + default route+reasoning
        // (Feature C) and the per-group routing map (REQ-ENTERPRISE-013). Stored as JSON;
        // group routing is cleared when empty.
        if (dynamicRoutes !== undefined || defaultRoute !== undefined || groupRouting !== undefined || routeContextWindows !== undefined || routeReasoningProfiles !== undefined || reasoningConfiguration !== undefined) {
          const storedRouteSettings = parseRouteSettings(await env.KV.get(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS, 'json') ?? {});
          let effectiveReasoningConfiguration = submittedReasoningConfiguration;
          if (!effectiveReasoningConfiguration) {
            const stored = await env.KV.get(SETUP_KEYS.REASONING_CONFIGURATION);
            if (stored) effectiveReasoningConfiguration = parseReasoningConfiguration(stored);
          }
          await runStep('configure_model_routing', async () => executeConfigurationTask(env, 'configure_model_routing', {
            dynamicRoutes: dynamicRoutes ?? await env.KV.get(SETUP_KEYS.DYNAMIC_ROUTES, 'json') ?? [],
            defaultRoute: defaultRoute !== undefined
              ? defaultRoute
              : await env.KV.get(SETUP_KEYS.DEFAULT_ROUTE, 'json'),
            routeContextWindows: routeContextWindows ?? storedRouteSettings.contextWindows,
            ...(effectiveReasoningConfiguration && { reasoningConfiguration: effectiveReasoningConfiguration }),
            groupRouting: groupRouting ?? await env.KV.get(SETUP_KEYS.GROUP_ROUTING, 'json') ?? {},
          }, administrationContext));
        }

        // REQ-ENTERPRISE-017: the customer's AI Gateway URL (non-secret, plain) + token
        // (encrypted at rest). No-clobber on blank — the wizard prefills the URL and sends
        // the token blank when unchanged (the stored token never round-trips to the client),
        // so a blank value means "keep what's stored", not "clear". The deploy secrets
        // (env.AIG_*) remain an optional fallback (getAigConfig resolves KV first, env second).
        if (aigGatewayUrl !== undefined || aigGatewayId !== undefined || aigToken !== undefined) {
          await runStep('configure_ai_gateway', async () => executeConfigurationTask(env, 'configure_ai_gateway', {
            gatewayUrl: aigGatewayUrl?.trim() || await env.KV.get(SETUP_KEYS.AIG_GATEWAY_URL) || env.AIG_GATEWAY_URL || '',
            gatewayId: aigGatewayId?.trim() || await env.KV.get(SETUP_KEYS.AIG_GATEWAY_ID) || env.AIG_GATEWAY_ID || '',
            replacementToken: aigToken ?? '',
          }, administrationContext));
        }

        // REQ-BROWSER-007: the admin-global Cloudflare Browser Rendering token (encrypted
        // at rest) + its account id, used by every enterprise session's browser-run. Both
        // no-clobber on blank (same masked-prefill contract as the AI Gateway token above);
        // the account id is non-secret. Mirrors the read in applyEnterpriseBrowserToken.
        if (browserRenderToken !== undefined || browserRenderAccountId !== undefined) {
          await runStep('configure_browser_rendering', () => executeConfigurationTask(env, 'configure_browser_rendering', {
            accountId: browserRenderAccountId ?? '',
            replacementToken: browserRenderToken ?? '',
          }, administrationContext));
        }

        // REQ-ENTERPRISE-016: the strict Gateway egress toggle. Always written explicitly
        // ('active'/'inactive', no delete-on-off) so it round-trips deterministically;
        // default OFF on an absent key. (Enabling while EGRESS is unbound was already
        // rejected pre-stream above.)
        if (strictGatewayEgress !== undefined) {
          await runStep('configure_strict_egress', () => executeConfigurationTask(env, 'configure_strict_egress', {
            strictGatewayEgress,
          }, administrationContext));
        }

        // REQ-ENTERPRISE-018: Governed Mode (R2 SSE-C disable) toggle. Always written
        // explicitly ('active'/'inactive', no delete-on-off) so it round-trips
        // deterministically; default OFF on an absent key. Each bucket is reconciled to
        // this policy losslessly on its next session start (ensureBucketAndSeed → migration).
        if (r2SseDisabled !== undefined) {
          await runStep('configure_r2_sse', () => executeConfigurationTask(env, 'configure_r2_sse', {
            governedMode: r2SseDisabled,
          }, administrationContext));
        }

        // View-only storage toggle. Written explicitly ('active'/'inactive', no
        // delete-on-off) so it round-trips deterministically; default OFF on absent.
        if (downloadsDisabled !== undefined) {
          await runStep('configure_downloads_disabled', () => executeConfigurationTask(env, 'configure_downloads_disabled', {
            viewOnlyStorage: downloadsDisabled,
          }, administrationContext));
        }

        // REQ-ENTERPRISE-025: the wizard-selected active coding agents. Canonicalized
        // before write (deduped, CONFIGURABLE_ENTERPRISE_AGENTS order) so the stored
        // value always round-trips byte-identical through readActiveAgents; the schema
        // already enforced non-empty + enterprise-capable entries. Absent ⇒ untouched.
        if (activeAgents !== undefined) {
          await runStep('configure_active_agents', () => executeConfigurationTask(env, 'configure_active_agents', {
            activeAgents,
          }, administrationContext));
        }
      }

      // REQ-GITHUB-008: persist the admin provider config (any mode — the Setup
      // wizard is admin-gated everywhere). Provider type + client ids are non-secret
      // (plain); client secrets are encrypted at rest. Every secret is no-clobber on
      // blank — the masked prefill sends them blank when unchanged, so a blank value
      // means "keep what's stored", not "clear". Covers the GitHub provider AND the
      // Connect-to-Cloudflare OAuth client. The no-ENCRYPTION_KEY case was rejected
      // pre-stream (fail closed); the cryptoKey guard below is defensive so a secret
      // is never written as plaintext even if the key somehow resolves null.
      if (githubProviderType || githubAppClientId || githubAppClientSecret || githubOauthClientId || githubOauthClientSecret) {
        await executeConfigurationTask(env, 'configure_github', {
          providerType: githubProviderType ?? await env.KV.get(SETUP_KEYS.GITHUB_PROVIDER_TYPE) ?? 'app',
          appClientId: githubAppClientId ?? await env.KV.get(SETUP_KEYS.GITHUB_APP_CLIENT_ID) ?? '',
          appReplacementSecret: githubAppClientSecret ?? '',
          oauthClientId: githubOauthClientId ?? await env.KV.get(SETUP_KEYS.GITHUB_OAUTH_CLIENT_ID) ?? '',
          oauthReplacementSecret: githubOauthClientSecret ?? '',
        }, administrationContext);
      }
      if (cloudflareOauthClientId || cloudflareOauthClientSecret) {
        await executeConfigurationTask(env, 'configure_cloudflare_connection', {
          clientId: cloudflareOauthClientId ?? await env.KV.get(SETUP_KEYS.CLOUDFLARE_OAUTH_CLIENT_ID) ?? '',
          replacementSecret: cloudflareOauthClientSecret ?? '',
        }, administrationContext);
      }

      // Build combined allowed origins list
      const combinedOrigins = new Set<string>(allowedOrigins || []);
      combinedOrigins.add(`.${customDomain.toLowerCase()}`);
      combinedOrigins.add('.workers.dev');
      await env.KV.put(SETUP_KEYS.ALLOWED_ORIGINS, JSON.stringify([...combinedOrigins]));

      // Final step: Mark setup as complete
      await runStep('finalize', async () => {
        if (await env.KV.get(ADMIN_CONFIGURATION_KEYS.REVISION) === null) {
          await env.KV.put(ADMIN_CONFIGURATION_KEYS.REVISION, '0');
        }
        await env.KV.put(SETUP_KEYS.ACCOUNT_ID, accountId);
        await env.KV.put(SETUP_KEYS.R2_ENDPOINT, `https://${accountId}.r2.cloudflarestorage.com`);
        await env.KV.put(SETUP_KEYS.COMPLETED_AT, new Date().toISOString());
        await env.KV.put(SETUP_KEYS.COMPLETE, 'true');
      });

      resetSetupCache();

      const url = new URL(requestUrl);
      const workersDevUrl = `https://${url.host}`;

      successful = true;
      await send({
        done: true,
        success: true,
        steps,
        workersDevUrl,
        customDomainUrl: `https://${customDomain}`,
      });
    } catch (error) {
      // SetupError also wraps transport failures; it is not evidence of a
      // definite rejection. Only the existing typed validation contract is.
      terminalFailure = error instanceof ValidationError;
      logger.error('Configuration error', toError(error));
      const msg = error instanceof Error ? error.message : 'Configuration failed';
      await send({ done: true, success: false, steps, error: msg });
    } finally {
      // Release configure lock
      if (lockAcquired) {
        await env.KV.delete(lockKey).catch(() => {});
      }
      try {
        await lifetime.settled(successful, terminalFailure);
      } finally {
        await writer.close().catch(() => {});
      }
    }
  })();
  lifetime.waitUntil(task);

  return new Response(readable, {
    headers: { 'Content-Type': 'application/x-ndjson' },
  });
}
export default app;
