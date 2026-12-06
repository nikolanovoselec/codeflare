/**
 * Container lifecycle routes
 * Handles POST /start, /destroy
 */
import { Hono } from 'hono';
import { readSyncPolicyMode } from '../../lib/sync-policy';
import { getContainer } from '@cloudflare/containers';
import { z } from 'zod';
import type { Env, Session, UserPreferences, LlmKeys, ManagedResourcePolicy } from '../../types';
import { PiSurfaceSchema, resolveSessionWorkspace, resolveTerminalMode } from '../../types';
import { resolveEffectiveSessionMode } from '../../lib/session-mode';
import { getContainerContext, getSessionIdFromQuery, getContainerId } from '../../lib/container-helpers';
import { AuthVariables } from '../../middleware/auth';
import { createRateLimiter } from '../../middleware/rate-limit';
import { AppError, ContainerError, BucketMigratingError, ManagedEnvironmentUpdatePendingError, ValidationError, toError, toErrorMessage } from '../../lib/error-types';
import { isBucketMigrating } from '../../lib/r2-migration';
import { getEffectiveTier, isEnterpriseMode } from '../../lib/subscription';
import { CONTAINER_ID_DISPLAY_LENGTH, getMaxSessions } from '../../lib/constants';
import { getPreferencesKey, getLlmKeysKey } from '../../lib/kv-keys';
import { maybeQueueShutdown } from '../session/shutdown';
import { D1SessionRepository } from '../../lib/session-repository';
import type { SessionStopRequest } from '../../container/container-lifecycle';
import { getDefaultTabConfig } from '../../lib/agent-config';
import { buildCloneTargets } from '../../lib/clone-targets';
import { allowedAgents, installedAgents } from '../../lib/agent-allowlist';
import { parseJsonBody } from '../../lib/request-helpers';
import { isPiWebEligible } from '../../container/pi-web';
import { containerLogger } from './shared';
import type { Logger } from '../../lib/logger';
import { getAndDecrypt, getOrImportKey } from '../../lib/kv-crypto';
import { readCloudflareDeployKeys, readGithubDeployKeys } from '../../lib/deploy-credentials';
import { resolveEffectiveSleepAfter, validateSessionAndCheckLimits } from './lifecycle-validation';
import { setupR2Credentials, ensureBucketAndSeed, configureContainerDO } from './lifecycle-init';
import { resolveSessionAccessGroup, loadEnterpriseRouteConfig, requireOperatorHumanContext } from '../../lib/access';
import { applyEnterpriseBrowserToken } from '../../lib/browser-render-token';
import { applyCloudflareOAuthToken } from '../../lib/cloudflare-token';
import { CloudflareOauthAccountIdSchema } from '../../lib/container-config-schema';
import { getCachedActiveManagedRelease, hasPendingManagedReconciliation } from '../../lib/managed-release-active';
import { hasStrictGatewayEgress } from '../../lib/controller-egress';
import { createR2Client, getR2Url } from '../../lib/r2-client';
import { getSseHeaders } from '../../lib/r2-sse';
import { MANAGED_R2_POLICY_KEY, readVerifiedManagedR2Policy } from '../../lib/managed-r2-policy';
import { codingAgentProjectionIdentity } from '../../../scripts/ci/coding-agent-selection-core.mjs';

// Re-exported so existing importers (and the spec-anchored unit tests that
// import these from './lifecycle') keep resolving them after the CF-024b split
// into lifecycle-validation.ts and lifecycle-init.ts.
export { validateSessionAndCheckLimits } from './lifecycle-validation';
export { ensureBucketAndSeed, configureContainerDO } from './lifecycle-init';

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

async function runStartStage<T>(logger: Logger, stage: string, operation: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  logger.info('Container start stage started', { stage });
  try {
    const result = await operation();
    logger.info('Container start stage completed', { stage, durationMs: Date.now() - startedAt });
    return result;
  } catch (error) {
    logger.error('Container start stage failed', undefined, { stage, durationMs: Date.now() - startedAt, errorClass: 'start_failed' });
    throw error;
  }
}

/**
 * Start or restart the container based on current state.
 * If the container is already running with the correct bucket, returns immediately.
 * A cold launch requires the exact claim returned with configuration.
 */
export async function startOrRestartContainer(params: {
  container: {
    getState: () => Promise<{ status: string }>;
    startSession: (input: SessionStopRequest) => Promise<void>;
  };
  needsBucketUpdate: boolean;
  sessionData: Session;
  env: Env;
  shortContainerId: string;
  logger: Logger;
  waitUntil: (p: Promise<void>) => void;
  bindHuman?: (lifecycleGeneration: number) => Promise<void>;
  expectedLifecycleGeneration: number;
  claimedGeneration?: number;
}): Promise<{ status: string; generation: number; containerState?: string }> {
  const { container, needsBucketUpdate, sessionData, env, shortContainerId,
    logger, waitUntil, bindHuman, expectedLifecycleGeneration, claimedGeneration } = params;
  if (claimedGeneration === undefined) {
    let currentState;
    try { currentState = await container.getState(); }
    catch { throw new Error('Container exit is not confirmed for Start'); }
    if (currentState.status !== 'running' && currentState.status !== 'healthy') {
      throw new Error('Container exit is not confirmed for Start');
    }
    const current = await new D1SessionRepository(env.USAGE_DB).getSession(sessionData.userId, sessionData.id);
    if (needsBucketUpdate || !current || current.lifecycleGeneration !== expectedLifecycleGeneration
      || (current.lifecycleState !== 'running' && current.lifecycleState !== 'unreachable')
      || current.terminationIntentId) throw new Error('Session lifecycle moved or Start was not claimed');
    await bindHuman?.(current.lifecycleGeneration);
    return { status: 'already_running', generation: current.lifecycleGeneration, containerState: currentState.status };
  }
  if (claimedGeneration !== expectedLifecycleGeneration + 1) throw new Error('Session lifecycle moved');

  // Kick off container start in background (non-blocking)
  waitUntil(
    (async () => {
      try {
        await container.startSession({ bucket: sessionData.userId, sessionId: sessionData.id, generation: claimedGeneration });
        // onStart has confirmed the new lifecycle and cleared its old shutdown
        // marker; only then may the parent attach current human authority.
        await bindHuman?.(claimedGeneration);
        logger.info('Container started and ports ready', { containerId: shortContainerId });
      } catch {
        logger.error('Failed to start container', undefined, { containerId: shortContainerId, errorClass: 'start_failed' });
        // Start failure is not confirmed process exit. Leave the generation in
        // starting for bounded lifecycle reconciliation rather than inventing stopped.
      }
    })()
  );

  return { status: 'starting', generation: claimedGeneration };
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
const StartBody = z.object({ surface: PiSurfaceSchema.optional() });

/**
 * Rate limiter for container start endpoint
 * Limits to 5 start requests per minute per user
 */
const containerStartRateLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  maxRequests: 5,
  keyPrefix: 'container-start',
});

/**
 * POST /api/container/start
 * Kicks off container start and returns immediately (non-blocking)
 * Use GET /api/container/startup-status to poll for readiness
 */
app.post('/start', containerStartRateLimiter, async (c) => {
  const reqLogger = containerLogger.child({ requestId: c.get('requestId') });
  try {
    const bucketName = c.get('bucketName');
    const sessionId = getSessionIdFromQuery(c);
    // The transport can expose an empty Start body as a non-null stream.
    // Hono caches the bytes for JSON parsing when a body is present.
    const startBody = await c.req.arrayBuffer().catch(() => {
      throw new ValidationError('Invalid JSON body');
    });
    const requestedSurface = startBody.byteLength === 0 ? undefined : (await parseJsonBody(c, StartBody)).surface;
    const user = c.get('user');
    const preferencesKey = getPreferencesKey(bucketName);
    const preferences = await runStartStage(
      reqLogger,
      'preferences',
      async () => await c.env.KV.get<UserPreferences>(preferencesKey, 'json') || {},
    );
    const sessionMode = await runStartStage(
      reqLogger,
      'session_mode',
      () => resolveEffectiveSessionMode(preferences, user, c.env),
    );
    const projectionIdentity = codingAgentProjectionIdentity(c.env.CODING_AGENTS);
    let remoteCurationActive = false;
    let remoteCurationReleaseDigest: string | undefined;
    let remoteCurationManifestDigest: string | undefined;
    let managedResourcePolicy: ManagedResourcePolicy = 'mutable';
    let managedResourcePathsDigest: string | undefined;
    try {
      const activeManagedRelease = await runStartStage(
        reqLogger,
        'managed_release_snapshot',
        () => getCachedActiveManagedRelease(c.env),
      );
      const applied = preferences.managedEnvironmentApplied;
      const desiredPolicy = activeManagedRelease?.resourcePolicy ?? 'mutable';
      const appliedPolicy = applied?.resourcePolicy ?? 'mutable';
      const hasInterruptedTargets = hasPendingManagedReconciliation(
        preferences.managedEnvironmentReconciliation,
      );
      const mismatch = hasInterruptedTargets || (activeManagedRelease
        ? applied?.digest !== activeManagedRelease.digest
          || applied.mode !== sessionMode
          || applied.sequence !== activeManagedRelease.pointer.sequence
          || applied.projectionIdentity !== projectionIdentity
          || !/^[0-9a-f]{64}$/.test(applied.managedExtensionsDigest ?? '')
          || appliedPolicy !== desiredPolicy
          || (desiredPolicy !== 'mutable' && !/^[0-9a-f]{64}$/.test(applied.managedPathsDigest ?? ''))
          || (desiredPolicy === 'mutable' && applied.managedPathsDigest !== undefined)
        : applied !== undefined);
      if (mismatch) throw new ManagedEnvironmentUpdatePendingError();
      remoteCurationActive = activeManagedRelease !== null;
      remoteCurationReleaseDigest = activeManagedRelease?.digest;
      remoteCurationManifestDigest = applied?.managedExtensionsDigest;
      managedResourcePolicy = desiredPolicy;
      managedResourcePathsDigest = desiredPolicy === 'mutable' ? undefined : applied?.managedPathsDigest;
    } catch (error) {
      if (error instanceof ManagedEnvironmentUpdatePendingError) throw error;
      // A transient persisted-snapshot read failure may continue only from a
      // previously applied verified release. A fresh bucket has no trustworthy
      // managed state and must remain behind the same typed update gate.
      if (
        hasPendingManagedReconciliation(preferences.managedEnvironmentReconciliation)
        || !preferences.managedEnvironmentApplied
        || preferences.managedEnvironmentApplied.mode !== sessionMode
        || preferences.managedEnvironmentApplied.projectionIdentity !== projectionIdentity
        || !/^[0-9a-f]{64}$/.test(preferences.managedEnvironmentApplied.managedExtensionsDigest ?? '')
      ) {
        throw new ManagedEnvironmentUpdatePendingError();
      }
      const fallbackPolicy = preferences.managedEnvironmentApplied.resourcePolicy ?? 'mutable';
      if (fallbackPolicy !== 'mutable') throw new ManagedEnvironmentUpdatePendingError();
      remoteCurationActive = true;
      remoteCurationReleaseDigest = preferences.managedEnvironmentApplied.digest;
      remoteCurationManifestDigest = preferences.managedEnvironmentApplied.managedExtensionsDigest;
    }

    if (managedResourcePolicy !== 'mutable') {
      const protectedAdmissionReady = isEnterpriseMode(c.env)
        && c.env.EGRESS !== undefined
        && await runStartStage(reqLogger, 'strict_egress_policy', () => hasStrictGatewayEgress(c.env));
      if (!protectedAdmissionReady) throw new ManagedEnvironmentUpdatePendingError();
    }

    // REQ-ENTERPRISE-020: refuse to start a container while the bucket is migrating its
    // encryption regime. A container bakes the bucket's SSE-C regime at boot and its rclone
    // daemon writes R2 directly; starting one mid-flip would write the wrong regime. 409
    // until the migration verifies + flips status back to ready (reuses the Upgrading UX).
    if (await runStartStage(reqLogger, 'migration_gate', () => isBucketMigrating(c.env, bucketName))) {
      throw new BucketMigratingError();
    }

    const maxSessions = getMaxSessions(user.role, c.env);

    // Step 1: Validate session and check limits (including usage quota)
    const sessionData = await runStartStage(reqLogger, 'session_validation', () => validateSessionAndCheckLimits({
      env: c.env,
      bucketName,
      sessionId,
      maxSessions,
      subscriptionTier: user.subscriptionTier,
      accessTier: user.accessTier,
      billingStatus: user.billingStatus,
      billingPeriodEnd: user.billingPeriodEnd,
    }));
    const sessionAgent = sessionData.agentType ?? 'claude-code';
    if (!installedAgents(c.env).includes(sessionAgent)) {
      throw new ValidationError(`Agent type '${sessionAgent}' is not available in this deployment`);
    }
    const eligible = !sessionData.boundaryActivityId && isPiWebEligible(sessionData)
      && (await allowedAgents(c.env)).includes('pi');
    if (requestedSurface && !eligible) throw new ValidationError('Surface selection requires a Classic Pi Terminal workspace');
    const surface = eligible ? sessionData.piSurface ?? 'terminal' : undefined;

    const containerId = getContainerId(bucketName, sessionId);
    const shortContainerId = containerId.substring(0, CONTAINER_ID_DISPLAY_LENGTH);
    const workspaceSyncEnabled = preferences.workspaceSyncEnabled === true;
    const syncPolicyMode = await readSyncPolicyMode(c.env.KV);
    const fastStartEnabled = preferences.fastStartEnabled !== false;
    const effectiveTier = getEffectiveTier(user.subscriptionTier, user.accessTier, user.billingStatus, user.billingPeriodEnd, c.env);
    const sleepAfter = resolveEffectiveSleepAfter(preferences.sleepAfter);
    // context-mode preseed plugin: hard-gated to the unlimited (Custom) tier
    // in Pro session mode. Any other combination strips the context-mode
    // subtree from the R2 seed before bisync touches the bucket, so the
    // plugin folder simply never appears in the user's ~/.claude/plugins/.
    const contextModeEnabled = effectiveTier === 'unlimited' && sessionMode === 'advanced';

    // Read LLM API keys and deploy credentials (if any) to inject into container env vars
    const cryptoKey = await runStartStage(reqLogger, 'credential_key', () => getOrImportKey(c.env));
    const enterprise = isEnterpriseMode(c.env);
    const [llmKeys, githubKeys, cloudflareKeys] = await runStartStage(reqLogger, 'credentials', () => Promise.all([
      getAndDecrypt<LlmKeys>(c.env.KV, getLlmKeysKey(bucketName), cryptoKey),
      readGithubDeployKeys(c.env, bucketName, cryptoKey).catch(error => {
        if (enterprise) throw error;
        reqLogger.warn('GitHub credential unavailable at startup');
        return null;
      }),
      readCloudflareDeployKeys(c.env, bucketName, cryptoKey),
    ]));
    const deployKeys = githubKeys || cloudflareKeys ? { ...githubKeys, ...cloudflareKeys } : null;
    const resolveGithubOAuthOnStart = !enterprise && githubKeys?.githubTokenSource === 'oauth'
      && typeof githubKeys.githubTokenExpiresAt === 'number';

    // REQ-AGENT-240 AC1: capture only the original owner's selected OAuth account,
    // before the independent Browser Run projection replaces the effective fields.
    // This is advisory startup metadata, not a token refresh or authorization check.
    const selectedOauthAccount = CloudflareOauthAccountIdSchema.safeParse(deployKeys?.cloudflareAccountId);
    const cloudflareOauthAccountId = deployKeys?.cloudflareTokenSource === 'oauth'
      && typeof deployKeys.cloudflareApiToken === 'string' && deployKeys.cloudflareApiToken.length > 0
      && selectedOauthAccount.success ? selectedOauthAccount.data ?? null : null;

    // REQ-BROWSER-007: in enterprise the per-user Push & Deploy accordion is hidden,
    // so the Cloudflare Browser Rendering token + account that browser-run needs come
    // from the admin-global Setup value rather than per-user deploy-keys. No-op in
    // every other mode (returns deployKeys unchanged).
    let effectiveDeployKeys = await runStartStage(
      reqLogger,
      'enterprise_browser_token',
      () => applyEnterpriseBrowserToken(c.env, deployKeys, cryptoKey),
    );

    // Refresh an expiring Connect-to-Cloudflare OAuth token before injection so the
    // container always receives a currently-valid CLOUDFLARE_API_TOKEN (no-op for a
    // pasted PAT or the enterprise browser token; fails closed if un-refreshable).
    effectiveDeployKeys = await runStartStage(
      reqLogger,
      'cloudflare_oauth_token',
      () => applyCloudflareOAuthToken(c.env, effectiveDeployKeys, bucketName),
    );

    // Step 2: Ensure R2 bucket exists and seed if new
    const { r2Config, r2SseDisabled } = await runStartStage(reqLogger, 'bucket_seed', () => ensureBucketAndSeed({
      env: c.env,
      bucketName,
      sessionMode,
      contextModeEnabled,
      codingAgents: c.env.CODING_AGENTS,
      logger: reqLogger,
    }));

    // Step 3: Get scoped R2 credentials
    const scopedCreds = await runStartStage(
      reqLogger,
      'scoped_r2_credentials',
      () => setupR2Credentials(c.env, user.email, r2Config.accountId, bucketName, reqLogger, cryptoKey),
    );

    if (managedResourcePolicy !== 'mutable') {
      try {
        await runStartStage(reqLogger, 'managed_resource_policy', () => readVerifiedManagedR2Policy({
          fetchPolicyObject: () => createR2Client({
            R2_ACCESS_KEY_ID: scopedCreds.accessKeyId,
            R2_SECRET_ACCESS_KEY: scopedCreds.secretAccessKey,
          }).fetch(getR2Url(r2Config.endpoint, bucketName, MANAGED_R2_POLICY_KEY), {
            method: 'GET',
            headers: getSseHeaders(c.env, r2SseDisabled),
          }),
          releaseDigest: remoteCurationReleaseDigest!,
          pathsDigest: managedResourcePathsDigest!,
          expectedPolicy: managedResourcePolicy,
          bypassMemoryCache: true,
        }));
      } catch {
        throw new ManagedEnvironmentUpdatePendingError();
      }
    }

    // Get container instance
    const container = getContainer(c.env.CONTAINER, containerId);

    // Resolve immutable terminal ownership and its outer tab configuration.
    const terminalMode = resolveTerminalMode(sessionData.terminalMode);
    const tabConfig = sessionData.tabConfig
      || getDefaultTabConfig(sessionData.agentType || 'claude-code', terminalMode);

    // Enterprise-mode LLM routing (REQ-ENTERPRISE-004/005) needs NO per-session
    // injection here: the container DO wires outbound-HTTPS interception in
    // onStart (container/index.ts), and buildEnvVars emits ENTERPRISE_MODE
    // straight from the Worker deploy var. The gateway URL/token live only in
    // the LlmInterceptor's env - they never reach the container.

    // Enterprise per-group attribution: resolve the user's matched Access groups
    // ONCE here (session start), not per request, and forward them to the DO so the
    // LlmInterceptor stamps one cf-aig-metadata tag per group. Empty when
    // non-enterprise, no groups are configured, or the user matches none.
    // REQ-ENTERPRISE-004 (revised).
    const userGroups = await resolveSessionAccessGroup(c.req.raw, c.env); // string[] (empty when none)

    // Enterprise dynamic-route config: read the catalog + resolved default
    // route:reasoning ONCE here (buildEnvVars is sync and cannot await KV) and
    // forward it to the DO so buildEnvVars emits ENTERPRISE_ROUTE_CATALOG /
    // ENTERPRISE_DEFAULT_ROUTE / ENTERPRISE_DEFAULT_REASONING for entrypoint.sh.
    // Empty when non-enterprise. REQ-ENTERPRISE-005 (revised).
    const routeConfig = await loadEnterpriseRouteConfig(c.env, userGroups);

    // Step 4: Configure the container DO
    const { needsBucketUpdate, claimedGeneration } = await configureContainerDO({
      generation: sessionData.lifecycleGeneration,
      container,
      containerId,
      bucketName,
      sessionId,
      userEmail: user.email,
      userGroups,
      routeCatalog: routeConfig.routeCatalog,
      allowPersonalPiProviders: routeConfig.allowPersonalPiProviders === true,
      piDefaultSource: routeConfig.piDefaultSource ?? 'managed',
      defaultRoute: routeConfig.defaultRoute,
      defaultReasoning: routeConfig.defaultReasoning,
      routeContextWindows: routeConfig.routeContextWindows,
      routeReasoningLevels: routeConfig.routeReasoningLevels,
      modelDisplayNames: routeConfig.modelDisplayNames,
      promptCacheTargets: routeConfig.promptCacheTargets ?? [],
      scopedCreds,
      r2Config,
      tabConfig,
      terminalMode,
      workspaceSyncEnabled,
      syncPolicyMode,
      fastStartEnabled,
      sessionMode,
      sessionWorkspace: resolveSessionWorkspace(sessionData.workspace),
      surface,
      sleepAfter,
      encryptionKey: c.env.ENCRYPTION_KEY,
      // REQ-ENTERPRISE-018: this bucket's resolved Governed Mode regime (post-migration).
      r2SseDisabled,
      remoteCurationActive,
      remoteCurationReleaseDigest,
      remoteCurationManifestDigest,
      managedResourcePolicy,
      managedResourcePathsDigest,
      llmKeys: llmKeys ?? undefined,
      deployKeys: effectiveDeployKeys ?? undefined,
      resolveGithubOAuthOnStart,
      cloudflareOauthAccountId,
      // REQ-MEM-001 AC4: forward the browser's IANA timezone (captured
      // on createSession) into the container so capture filenames reflect
      // the user's wall-clock instead of UTC.
      userTimezone: preferences.userTimezone,
      // REQ-GITHUB-004: forward the clone directive recorded on the session.
      // entrypoint.sh clones on each fresh workspace start and skips collisions.
      gitCloneRepo: sessionData.clone?.repo,
      gitCloneRef: sessionData.clone?.ref,
      // REQ-GITHUB-015 AC4: restore every repository tracked for this session,
      // the session's own repository first.
      gitCloneTargets: buildCloneTargets(sessionData.clones, sessionData.clone),
      logger: reqLogger,
    });

    // Operator authority is separate from bucket/session ownership and never enters
    // the container configuration, env vars, or the GitHub credential placeholder.
    let reviewHuman: Awaited<ReturnType<typeof requireOperatorHumanContext>> | null = null;
    if (isEnterpriseMode(c.env)) {
      try { reviewHuman = await requireOperatorHumanContext(c.req.raw, c.env, user.email); }
      catch { /* Missing or stale human authority leaves ordinary Git available. */ }
    }

    // Step 5: Start or restart the container
    const result = await startOrRestartContainer({
      expectedLifecycleGeneration: sessionData.lifecycleGeneration,
      claimedGeneration,
      ...(isEnterpriseMode(c.env) ? { bindHuman: (generation: number) => (container as unknown as {
          bindReviewHuman: (value: typeof reviewHuman & { bucket: string; sessionId: string;
            generation: number } | null, expected: { bucket: string; sessionId: string; generation: number; email: string }) => Promise<void>;
        }).bindReviewHuman(reviewHuman ? { bucket: bucketName, sessionId, generation, ...reviewHuman } : null,
          { bucket: bucketName, sessionId, generation, email: user.email }) } : {}),
      container: container as typeof container & { startSession(input: SessionStopRequest): Promise<void> },
      needsBucketUpdate,
      sessionData,
      env: c.env,
      shortContainerId,
      logger: reqLogger,
      waitUntil: (p) => c.executionCtx.waitUntil(p),
    });

    if (result.status === 'already_running') {
      return c.json({
        success: true,
        containerId: shortContainerId,
        status: 'already_running',
        generation: result.generation,
        containerState: result.containerState,
      });
    }

    return c.json({
      success: true,
      containerId: shortContainerId,
      status: 'starting',
      generation: result.generation,
      message: 'Container start initiated. Poll /api/container/startup-status for progress.',
    });
  } catch (error) {
    reqLogger.error('Container start error', undefined, { errorClass: 'start_failed' });
    if (error instanceof AppError) {
      throw error;
    }
    throw new ContainerError('start');
  }
});

/**
 * POST /api/container/destroy
 * Stop and destroy the captured execution, retaining the session for restart.
 */
app.post('/destroy', async (c) => {
  const reqLogger = containerLogger.child({ requestId: c.get('requestId') });

  try {
    const { containerId, container } = getContainerContext(c);

    const bucketName = c.get('bucketName');
    const sessionId = getSessionIdFromQuery(c);
    const repository = new D1SessionRepository(c.env.USAGE_DB);
    const session = await repository.getSession(bucketName, sessionId);
    if (!session) throw new Error('Session lifecycle unavailable for Destroy');
    if (session.lifecycleState !== 'stopped') {
      const queued = await maybeQueueShutdown(c.env, session, false);
      if (queued) return queued;
      const stub = container as typeof container & { stopSession(input: SessionStopRequest): Promise<void> };
      await stub.stopSession({ bucket: bucketName, sessionId, generation: session.lifecycleGeneration });
    }

    reqLogger.info('Container destroyed', { containerId });

    // Don't call getState() after destroy() - it resurrects the DO (gotcha #6)
    return c.json({ success: true, message: 'Container destroyed' });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    const err = toError(error);
    if (err.message.includes('not found') || err.message.includes('does not exist')) {
      reqLogger.debug('Container not found during destroy', { error: err.message });
    } else {
      reqLogger.error('Container destroy error', err);
    }
    throw new ContainerError('destroy', toErrorMessage(error));
  }
});

// REMOVED: destroy-by-name and nuke-all endpoints
// These endpoints CREATED zombies instead of destroying them!
// Reason: idFromName() + get() + any method CREATES a DO if it doesn't exist.
// The only way to delete DOs is to delete the entire class via migration.

export default app;
