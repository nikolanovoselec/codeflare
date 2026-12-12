/**
 * Container status routes
 * Handles GET /health, /startup-status
 */
import { Hono } from 'hono';
import { resolveSessionWorkspace, type Env, type PiSurface } from '../../types';
import { getContainerContext, safeCheckContainerHealth, forwardExisting, type HealthData } from '../../lib/container-helpers';
import { AuthVariables } from '../../middleware/auth';
import { ContainerError, toError, toErrorMessage } from '../../lib/error-types';
import {
  containerLogger,
  fetchWithTimeout,
} from './shared';
import { getContainerHealthCB, getContainerSessionsCB } from '../../lib/circuit-breakers';
import { D1SessionRepository } from '../../lib/session-repository';
import { terminalFenced } from '../../lib/session-shutdown';
import { isPiWebEligible } from '../../container/pi-web';

/** Copy cpu/mem/hdd metrics from health data into the response details object */
function populateMetrics(
  details: Record<string, unknown>,
  healthData: HealthData | null,
): void {
  if (healthData?.cpu !== undefined) details.cpu = healthData.cpu;
  if (healthData?.mem !== undefined) details.mem = healthData.mem;
  if (healthData?.hdd !== undefined) details.hdd = healthData.hdd;
}

type StartupStage = 'stopped' | 'starting' | 'syncing' | 'mounting' | 'verifying' | 'ready' | 'error';

interface StartupResponse {
  stage: StartupStage;
  generation?: number;
  progress: number;
  message: string;
  details: Record<string, unknown>;
  error?: string;
}

/** Build a "ready" stage response, accounting for sync status variations. */
function buildReadyResponse(
  response: StartupResponse,
  syncStatus: string,
  healthData: HealthData,
  containerStatus: string,
  terminalServerOk = true,
): StartupResponse {
  response.stage = 'ready';
  response.progress = 100;
  if (healthData.restoreWarning && syncStatus === 'success') {
    response.message = 'Container ready (workspace restore incomplete)';
  } else if (syncStatus === 'syncing') {
    response.message = 'Container ready (sync in progress)';
  } else if (syncStatus === 'success') {
    response.message = 'Container ready (R2 sync complete)';
  } else if (syncStatus === 'skipped') {
    const syncError = healthData.syncError || 'R2 credentials not configured';
    response.message = `Container ready (sync skipped: ${syncError})`;
    response.details.syncError = syncError;
  } else {
    response.message = 'Container ready';
    if (syncStatus === 'failed' && healthData.syncError) response.details.syncError = healthData.syncError;
  }
  response.details.containerStatus = containerStatus;
  response.details.syncStatus = syncStatus;
  response.details.healthServerOk = true;
  response.details.terminalServerOk = terminalServerOk;
  if (healthData.editorReady !== undefined) response.details.editorReady = healthData.editorReady;
  populateMetrics(response.details, healthData);
  return response;
}

/** Build a "syncing" stage response when initial sync is in progress. */
function buildSyncingResponse(
  response: StartupResponse,
  syncStatus: string,
  healthData: HealthData,
  containerStatus: string,
): StartupResponse {
  response.stage = 'syncing';
  response.progress = syncStatus === 'pending' ? 30 : 45;
  response.message = 'Syncing user data from R2...';
  response.details.containerStatus = containerStatus;
  response.details.syncStatus = syncStatus;
  response.details.healthServerOk = true;
  populateMetrics(response.details, healthData);
  return response;
}

/** Build an "error" stage response for failed sync. */
function buildSyncFailedResponse(
  response: StartupResponse,
  healthData: HealthData,
  containerStatus: string,
): StartupResponse {
  response.stage = 'error';
  response.progress = 0;
  response.message = healthData.syncError || 'R2 sync failed';
  response.error = healthData.syncError || 'R2 sync failed';
  response.details.containerStatus = containerStatus;
  response.details.syncStatus = 'failed';
  response.details.syncError = healthData.syncError;
  response.details.healthServerOk = true;
  return response;
}

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

/**
 * GET /api/container/health
 * Checks if the container is running and healthy
 */
app.get('/health', async (c) => {
  const reqLogger = containerLogger.child({ requestId: c.get('requestId') });

  try {
    const { containerId, container } = getContainerContext(c);

    const healthResult = await safeCheckContainerHealth(container, containerId, c.req.query('inventory') === 'defer');
    c.header('Cache-Control', 'no-store');

    if (!healthResult.healthy) {
      reqLogger.error('Container health check failed', new Error(healthResult.error || 'Unknown error'), { containerId });
      return c.json({
        success: false,
        containerId,
        error: healthResult.error || 'Container health check failed',
      }, 500);
    }

    return c.json({
      success: true,
      containerId,
      container: healthResult.data,
    });
  } catch (err) {
    throw new ContainerError('health', toErrorMessage(err));
  }
});

/**
 * GET /api/container/startup-status
 * Polling endpoint for container startup progress
 * Returns current initialization stage without blocking
 *
 * Stage progression:
 * 1. stopped (0%) - Container not running
 * 2. starting (10-20%) - Container state is running/healthy but services not ready
 * 3. syncing (30-45%) - Health server responding, R2 sync in progress
 * 4. verifying (80-85%) - Sync complete, terminal server starting
 * 5. mounting (90%) - Terminal server ready, PTY pre-warming in progress
 * 6. ready (100%) - All services ready
 */
app.get('/startup-status', async (c) => {
  const reqLogger = containerLogger.child({ requestId: c.get('requestId') });

  /** Default response values — used to initialize `response` and as a clean base in catch */
  const DEFAULTS = {
    stage: 'stopped' as const,
    progress: 0,
    message: 'Container not running',
    details: {
      bucketName: '',
      container: '',
      path: '/home/user/workspace',
      containerStatus: 'stopped',
      syncStatus: 'pending',
      healthServerOk: false,
      terminalServerOk: false,
    },
  };

  const response: {
    stage: StartupStage;
    generation?: number;
    revision?: number;
    progress: number;
    message: string;
    details: {
      bucketName: string;
      container: string;
      path: string;
      containerStatus?: string;
      syncStatus?: string;
      syncError?: string | null;
      restoreWarning?: string;
      effectivePiSurface?: PiSurface;
      healthServerOk?: boolean;
      terminalServerOk?: boolean;
      terminalStartupQuestion?: boolean;
      editorReady?: boolean;
      repositoryRestore?: HealthData['repositoryRestore'];
      repositoryRestoreRepos?: string[];
      cpu?: string;
      mem?: string;
      hdd?: string;
    };
    error?: string;
  } = {
    ...DEFAULTS,
    details: { ...DEFAULTS.details },
  };

  try {
    const { bucketName, sessionId, containerId, container } = getContainerContext(c);
    const repository = new D1SessionRepository(c.env.USAGE_DB);
    const session = await repository.getSession(bucketName, sessionId);
    const sessionWorkspace = resolveSessionWorkspace(session?.workspace);
    response.generation = session?.lifecycleGeneration;
    const ownsReady = async () => {
      if (session?.lifecycleState !== 'running' || terminalFenced(session.shutdown)) return undefined;
      const current = await repository.getSession(bucketName, sessionId);
      if (current?.lifecycleGeneration !== session.lifecycleGeneration
        || current.lifecycleState !== 'running' || current.terminationIntentId || terminalFenced(current.shutdown)) return undefined;
      return current;
    };
    const awaitStartClaim = () => c.json({ ...response, stage: 'starting' as const, progress: 20,
      message: 'Waiting for the current start...', details: { ...response.details, editorReady: false } });

    // Populate response details now that we have context
    response.details.bucketName = bucketName;
    response.details.container = `container-${containerId.substring(0, 24)}`;

    if (session?.lifecycleState === 'stopped') {
      return c.json({ ...response, confirmedStopped: true });
    }

    // Step 1: Check container state
    let containerState;
    try {
      containerState = await container.getState();
    } catch (_err) {
      // Container not available - stopped state
      return c.json(response);
    }

    // Container states: stopped, stopping, running, healthy, stopped_with_code
    // We consider 'running' OR 'healthy' as container being up
    const isContainerUp = containerState &&
      (containerState.status === 'running' || containerState.status === 'healthy');

    if (!isContainerUp) {
      // Container not running yet
      response.stage = 'starting';
      response.progress = 10;
      const status = containerState?.status || 'unknown';
      response.message = status === 'stopped' ? 'Container is starting...' : `Container is starting... (status: ${status})`;
      response.details.containerStatus = status;
      return c.json(response);
    }

    // Step 2: Check health server (port 8080) - now consolidated into terminal server
    // Returns sync status from /tmp/sync-status.json and system metrics (cpu/mem/hdd)
    const healthRequest = new Request('http://container/health?inventory=defer', { method: 'GET' });
    let healthRes: Response | null = null;
    try {
      healthRes = await fetchWithTimeout(() =>
        getContainerHealthCB(containerId).execute(() => forwardExisting(container, healthRequest))
      );
    } catch (err) {
      reqLogger.debug('Container health endpoint is not ready', { containerId, error: toErrorMessage(err) });
    }

    // Parse health data if available (includes sync status and system metrics)
    let healthData: HealthData = {};
    let healthServerOk = false;

    if (healthRes && healthRes.ok) {
      try {
        healthData = await healthRes.json() as typeof healthData;
        healthServerOk = true;
      } catch (_err) {
        // Failed to parse - continue without health data
      }
    }

    // If health server is not responding yet, we're still starting
    if (!healthServerOk) {
      response.stage = 'starting';
      response.progress = 20;
      response.message = 'Waiting for container services...';
      response.details.containerStatus = containerState?.status || 'running';
      response.details.healthServerOk = false;
      return c.json(response);
    }

    if (healthData.restoreWarning) response.details.restoreWarning = healthData.restoreWarning;

    if (healthData.startupPolicyError === 'failed' || healthData.startupPolicyError === 'timeout') {
      response.stage = 'error';
      response.message = healthData.startupPolicyError === 'failed'
        ? 'Managed file policy could not be verified.' : 'Managed file policy verification timed out.';
      response.error = response.message;
      return c.json(response);
    }
    if (healthData.repositoryRestore === 'pending' || healthData.repositoryRestore === 'restoring' || healthData.repositoryRestore === 'complete'
      || healthData.repositoryRestore === 'issues') {
      response.details.repositoryRestore = healthData.repositoryRestore;
      const repos = healthData.repositoryRestoreRepos;
      if (Array.isArray(repos) && repos.length > 0 && repos.length <= 21 && repos.every(repo =>
        typeof repo === 'string' && /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repo) && !/\/\.{1,2}$/.test(repo))) {
        response.details.repositoryRestoreRepos = repos;
      }
    }

    // Step 3: Check R2 sync status
    // syncStatus values: "pending", "syncing", "success", "failed", "skipped"
    const syncStatus = healthData.syncStatus || 'pending';

    if (sessionWorkspace === 'vscode') {
      const cStatus = containerState?.status || 'running';
      response.details.containerStatus = cStatus;
      response.details.syncStatus = syncStatus;
      response.details.healthServerOk = true;
      response.details.terminalServerOk = false;
      response.details.editorReady = healthData.editorReady === true;
      if (syncStatus === 'failed' && healthData.syncError) response.details.syncError = healthData.syncError;
      populateMetrics(response.details, healthData);

      if (!healthData.requiredRestoreVerified && (syncStatus === 'pending' || syncStatus === 'syncing')) {
        return c.json(buildSyncingResponse(response, syncStatus, healthData, cStatus));
      }
      if (!healthData.requiredRestoreVerified && syncStatus === 'failed') {
        return c.json(buildSyncFailedResponse(response, healthData, cStatus));
      }
      if (!session || !await ownsReady() || !await repository.updateReadiness(
        bucketName, sessionId, session.lifecycleGeneration,
        healthData.editorReady === true, healthData.editorReadyTimedOut === true, true,
      )) return awaitStartClaim();
      if (healthData.editorReady === true) {
        return c.json(buildReadyResponse(response, syncStatus, healthData, cStatus, false));
      }
      if (healthData.editorReadyTimedOut === true) {
        response.stage = 'error';
        response.progress = 0;
        response.message = 'VS Code did not become ready. Retry starting the session.';
        response.error = response.message;
        return c.json(response);
      }

      response.stage = 'mounting';
      response.progress = 90;
      response.message = 'Preparing VS Code...';
      return c.json(response);
    }

    // The Host can serve GET /sessions before it admits terminal connections.
    // Use its admission gate from /health; only older Hosts need the second probe.
    let terminalServerReady = healthData.terminalServiceReady === true;
    if (healthData.terminalServiceReady === undefined) {
      const sessionsRequest = new Request('http://container/sessions', { method: 'GET' });
      try {
        const sessionsRes = await fetchWithTimeout(() =>
          getContainerSessionsCB(containerId).execute(() => forwardExisting(container, sessionsRequest))
        );
        terminalServerReady = sessionsRes?.ok === true;
      } catch (err) {
        reqLogger.debug('Container sessions endpoint is not ready', { containerId, error: toErrorMessage(err) });
      }
    }

    // If terminal server is already responding, check if PTY pre-warming is complete.
    // Use !== false for backwards compat with old containers that don't report prewarmReady.
    const cStatus = containerState?.status || 'running';

    if (terminalServerReady) {
      // Vibe's browser attachment has its own writer/history readiness gate.
      // Once the restored Host is admitting requests, the parked Terminal's
      // first output is not a dependency of that attachment.
      const surface = session?.effectivePiSurface ?? session?.piSurface;
      const eligiblePi = session !== null && session !== undefined && isPiWebEligible(session);
      const chatCanAttach = eligiblePi && surface === 'chat'
        && healthData.terminalServiceReady === true && healthData.initFlagObserved === true
        && (healthData.requiredRestoreVerified || syncStatus === 'success' || syncStatus === 'skipped');
      // Older images do not report native readiness. A current Host's explicit
      // pending or wrong-generation result must not fall back to PTY output.
      const native = eligiblePi && surface !== 'chat' ? healthData.nativeTerminalStartup : undefined;
      const matchingNative = native && native.generation === session?.lifecycleGeneration ? native : undefined;
      if (matchingNative?.status === 'failed') {
        if (!await ownsReady()) return awaitStartClaim();
        response.stage = 'error';
        response.message = response.error = 'Pi did not become ready. Stop the session before starting it again.';
        return c.json(response);
      }
      if ((native ? matchingNative?.status === 'ready' : healthData.prewarmReady !== false) || chatCanAttach) {
        // A healthy port isn't evidence that it belongs to this Start claim.
        const confirmed = await ownsReady();
        if (!confirmed) return awaitStartClaim();
        response.revision = confirmed.responseRevision;
        response.details.effectivePiSurface = confirmed.effectivePiSurface;
        return c.json(buildReadyResponse(response, syncStatus, healthData, cStatus));
      }

      // Terminal server is up but PTY is still pre-warming
      response.stage = 'mounting';
      response.progress = 90;
      response.message = 'Preparing terminal...';
      if (matchingNative?.status === 'question' && await ownsReady()) response.details.terminalStartupQuestion = true;
      response.details.containerStatus = cStatus;
      response.details.syncStatus = syncStatus;
      if (syncStatus === 'failed' && healthData.syncError) response.details.syncError = healthData.syncError;
      response.details.healthServerOk = true;
      response.details.terminalServerOk = true;
      populateMetrics(response.details, healthData);
      return c.json(response);
    }

    // Terminal server NOT ready yet — this is a startup sequence.
    // After verified restore, ongoing saves do not decide terminal admission.
    if (!healthData.requiredRestoreVerified && (syncStatus === 'pending' || syncStatus === 'syncing')) {
      return c.json(buildSyncingResponse(response, syncStatus, healthData, cStatus));
    }

    if (!healthData.requiredRestoreVerified && syncStatus === 'failed') {
      return c.json(buildSyncFailedResponse(response, healthData, cStatus));
    }

    // Sync complete but terminal server not responding yet — still starting up
    response.stage = 'verifying';
    response.progress = 85;
    response.message = 'Verifying terminal sessions...';
    response.details.containerStatus = cStatus;
    response.details.syncStatus = syncStatus;
    if (syncStatus === 'failed' && healthData.syncError) response.details.syncError = healthData.syncError;
    response.details.healthServerOk = true;
    response.details.terminalServerOk = false;
    populateMetrics(response.details, healthData);
    return c.json(response);
  } catch (err) {
    reqLogger.error('Startup status error', toError(err));
    return c.json({
      ...DEFAULTS,
      details: { ...DEFAULTS.details },
      stage: 'error' as const,
      progress: 0,
      message: 'Container startup check failed',
      error: 'Container startup check failed',
    });
  }
});

export default app;
