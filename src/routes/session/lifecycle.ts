/**
 * Session lifecycle routes
 * Handles stop, status, and batch-status endpoints for session containers
 */
import { Hono } from 'hono';
import { getContainer } from '@cloudflare/containers';
import type { Env, UsageRecord, UserPreferences } from '../../types';
import { getMaxSessions, SESSION_ID_PATTERN } from '../../lib/constants';
import { AuthVariables } from '../../middleware/auth';
import { createRateLimiter } from '../../middleware/rate-limit';
import { getContainerId } from '../../lib/container-helpers';
import { getBucketOwnerStub } from '../../lib/access';
import { NotFoundError, ValidationError } from '../../lib/error-types';
import { fanOutBisyncTrigger } from '../../lib/sync-fanout';
import { restoreTargets } from '../../lib/clone-targets';
import { D1SessionRepository } from '../../lib/session-repository';
import { hasConfirmedRetrySnapshot, mergeNeedsRetry, shutdownProjection, terminalFenced } from '../../lib/session-shutdown';
import { maybeQueueShutdown } from './shutdown';
import type { SessionStopRequest } from '../../container/container-lifecycle';
import { getPreferencesKey, getTimekeeperKey, getUtcDateString, getUtcMonthString } from '../../lib/kv-keys';
import { PRESEED_CONTENT_HASH } from '../../lib/agent-seed.generated';
import { planRegimeReconcile, advanceMigration, getBucketStorageOwner } from '../../lib/r2-migration';
import { hasOwningSessionContainer } from '../../lib/session-helpers';
import { isSaasModeActive } from '../../lib/onboarding';
import { getTierConfig, getEffectiveTierForUser, isEnterpriseMode } from '../../lib/subscription';
import { getActiveManagedRelease, hasPendingManagedReconciliation } from '../../lib/managed-release-active';
import { resolveEffectiveSessionMode } from '../../lib/session-mode';
import { readManagedEnvironmentSnapshot } from '../../lib/remote-curation';
import { clearMatchingManagedReconcileProgress, readManagedReconcileProgress } from '../../lib/managed-reconcile-progress';
import { codingAgentProjectionIdentity } from '../../../scripts/ci/coding-agent-selection-core.mjs';

/**
 * Rate limiter for session stop
 * Limits to 10 stop requests per minute per user
 */
const sessionStopRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  keyPrefix: 'session-stop',
});

const sessionKillRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  keyPrefix: 'session-kill',
});

/**
 * Rate limiter for manual fan-out sync (REQ-STOR-015 AC4):
 * six requests per user per minute, using the same limiter pattern as stop/delete.
 */
const sessionsSyncRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 6,
  keyPrefix: 'sessions-sync',
});

const migrationRetryRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 6, keyPrefix: 'migration-retry' });

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();
/**
 * GET /api/sessions/batch-status
 * Get status for all sessions in a single call (eliminates N+1 on page load).
 * An old stopping row still owns its workload: a read cannot infer process exit.
 * Return the D1 lifecycle projection in one primary-consistent read.
 * Ancillary usage, storage, entitlement, release, and migration polling is owned
 * separately and is intentionally absent from this frequent endpoint.
 */
app.get('/batch-status', async (c) => {
  const ownerKey = c.get('bucketName');
  const repository = new D1SessionRepository(c.env.USAGE_DB);
  const sessions = await repository.listSessions(ownerKey);
  const statuses = Object.fromEntries(sessions.map((session) => [session.sessionId, {
    ...shutdownProjection(session),
    lifecycle: session.lifecycleState,
    generation: session.lifecycleGeneration,
    revision: session.responseRevision,
    piSurface: session.piSurface,
    effectivePiSurface: session.effectivePiSurface,
    lastActiveAt: session.lifecycleState === 'running'
      ? (session.transitionedAt && (!session.lastInputAt || session.lastInputAt < session.transitionedAt)
        ? session.transitionedAt : (session.lastInputAt ?? session.lastActiveAt))
      : session.lastActiveAt,
    lastStartedAt: session.lastStartedAt,
    restoreRepoCount: restoreTargets(session.clones, session.clone).length,
    transcriptBytes: session.transcriptBytes ?? null,
    editorReady: session.editorReady,
    editorReadyError: session.editorReadyError,
    unreachableIncidentId: session.unreachableIncidentId,
    unreachableDeadlineMs: session.unreachableDeadlineMs,
    metrics: {
      cpu: session.cpu,
      mem: session.memory,
      hdd: session.disk,
      syncStatus: session.syncStatus,
      updatedAt: session.metricsObservedAt,
    },
  }]));
  c.header('Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');
  return c.json({ statuses });
});

/** Slower/event-driven owner for non-session dashboard state. */
app.get('/ancillary-status', async (c) => {
  const bucketName = c.get('bucketName');
  const user = c.get('user');
  let maxSessions = getMaxSessions(user.role, c.env);
  const storageStats = await c.env.KV.get(`storage-stats:${bucketName}`, 'json') as
    { totalFiles: number; totalFolders: number; totalSizeBytes: number } | null;

  let usage: { dailySeconds: number; monthlySeconds: number; monthlyQuotaSeconds: number | null; tier: string } | undefined;
  try {
    const tiers = await getTierConfig(c.env.KV);
    const entitlements = getEffectiveTierForUser(user, tiers, c.env);
    if (isSaasModeActive(c.env.SAAS_MODE)) maxSessions = entitlements.maxSessions;
    const record = await c.env.KV.get<UsageRecord>(getTimekeeperKey(bucketName), 'json');
    const now = new Date();
    usage = {
      dailySeconds: record?.today.date === getUtcDateString(now) ? record.today.seconds : 0,
      monthlySeconds: record?.thisMonth.month === getUtcMonthString(now) ? record.thisMonth.seconds : 0,
      monthlyQuotaSeconds: isSaasModeActive(c.env.SAAS_MODE) ? entitlements.monthlyQuotaSeconds : null,
      tier: entitlements.effectiveTier,
    };
  } catch { /* retain optional fields as unavailable */ }

  let preseedNeedsUpgrade: boolean | undefined;
  let preseedUpgradeTarget: string | undefined;
  let managedReleaseStatus: 'current' | 'upgrading' | 'update_pending' | undefined;
  let managedReleaseBlockedReason: 'runtime_incompatible' | undefined;
  let managedReleaseProgress: { phase: 'planning' | 'writing' | 'finalizing'; completed: number; total: number } | undefined;
  const prefs = await c.env.KV.get<UserPreferences>(getPreferencesKey(bucketName), 'json');
  const mode = await resolveEffectiveSessionMode(prefs ?? null, user, c.env);
  try {
    const projectionIdentity = codingAgentProjectionIdentity(c.env.CODING_AGENTS);
    const active = await getActiveManagedRelease(c.env);
    const applied = prefs?.managedEnvironmentApplied;
    const desiredPolicy = active?.resourcePolicy ?? 'mutable';
    const appliedPolicy = applied?.resourcePolicy ?? 'mutable';
    preseedUpgradeTarget = JSON.stringify([
      active ? 'managed' : 'baked', active?.digest ?? PRESEED_CONTENT_HASH,
      active?.pointer.sequence ?? null, mode, projectionIdentity, desiredPolicy,
    ]);
    const hasPendingTargets = hasPendingManagedReconciliation(prefs?.managedEnvironmentReconciliation);
    const managedMismatch = hasPendingTargets || (active
      ? applied?.digest !== active.digest
        || applied.mode !== mode
        || applied.sequence !== active.pointer.sequence
        || applied.projectionIdentity !== projectionIdentity
        || !/^[0-9a-f]{64}$/.test(applied.managedExtensionsDigest ?? '')
        || appliedPolicy !== desiredPolicy
        || (desiredPolicy !== 'mutable' && !/^[0-9a-f]{64}$/.test(applied.managedPathsDigest ?? ''))
        || (desiredPolicy === 'mutable' && applied.managedPathsDigest !== undefined)
      : applied !== undefined);
    const bakedMismatch = !active && (
      prefs?.lastPreseedHash !== PRESEED_CONTENT_HASH
      || prefs?.lastPreseedProjectionIdentity !== projectionIdentity
      || (isEnterpriseMode(c.env) && prefs?.sessionMode !== 'advanced')
    );
    const needsReconciliation = managedMismatch || bakedMismatch;
    const hasOwner = needsReconciliation ? await hasOwningSessionContainer(c.env, bucketName) : false;
    if (active || applied || hasPendingTargets) managedReleaseStatus = managedMismatch ? (hasOwner ? 'update_pending' : 'upgrading') : 'current';
    if (active) {
      const progress = await readManagedReconcileProgress(c.env.KV, bucketName);
      if (!managedMismatch && progress?.targetDigest === active.digest) {
        if (progress.phase === 'finalizing') {
          managedReleaseStatus = 'upgrading';
          managedReleaseProgress = { phase: progress.phase, completed: progress.completed, total: progress.total };
        }
        await clearMatchingManagedReconcileProgress(c.env.KV, bucketName, active.digest);
      } else if (managedReleaseStatus === 'upgrading' && progress?.targetDigest === active.digest) {
        managedReleaseProgress = { phase: progress.phase, completed: progress.completed, total: progress.total };
      }
    }
    preseedNeedsUpgrade = needsReconciliation && !hasOwner;
  } catch {
    managedReleaseStatus = 'update_pending';
    preseedNeedsUpgrade = false;
    // Discovery cannot reconcile an incompatible bundle. Project only the
    // locally evidenced reason, never infer compatibility from a lookup error.
    try {
      managedReleaseBlockedReason = (await readManagedEnvironmentSnapshot(c.env)).blockedReason;
    } catch { /* Unknown availability remains the generic fail-closed gate. */ }
  }

  const { state: regimeState, migrating: bucketMigrating, pending: bucketMigrationPending } = await planRegimeReconcile(
    c.env,
    bucketName,
    () => hasOwningSessionContainer(c.env, bucketName),
  );
  const migrationTotal = regimeState.total ?? 0;
  const bucketMigrationPercent = bucketMigrating && !regimeState.halted && migrationTotal > 0 && regimeState.processed != null
    ? Math.min(99, Math.max(0, Math.round((regimeState.processed / (2 * migrationTotal)) * 100)))
    : undefined;
  const bucketMigrationHaltedAt = bucketMigrating && regimeState.halted ? regimeState.updatedAt : undefined;
  if (bucketMigrating && !regimeState.halted) {
    try {
      c.executionCtx.waitUntil(advanceMigration(c.env, bucketName, {
        drainContainers: async () => {
          if (await hasOwningSessionContainer(c.env, bucketName)) throw new Error('Session workload owns the bucket');
        },
        hasHealthyContainer: () => hasOwningSessionContainer(c.env, bucketName),
      }));
    } catch { /* no execution context in direct unit requests */ }
  }

  c.header('Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');
  return c.json({
    maxSessions, usage,
    // Never forward the KV envelope: folder names belong only on the stats endpoint.
    storageStats: storageStats ? {
      totalFiles: storageStats.totalFiles,
      totalFolders: storageStats.totalFolders,
      totalSizeBytes: storageStats.totalSizeBytes,
    } : undefined,
    preseedNeedsUpgrade, preseedUpgradeTarget, managedReleaseStatus, managedReleaseProgress, managedReleaseBlockedReason,
    bucketMigrating, bucketMigrationPending, bucketMigrationPercent, bucketMigrationHaltedAt,
  });
});

app.post('/migration/retry', migrationRetryRateLimiter, async (c) => {
  const data: unknown = await c.req.json().catch(() => null);
  const haltedAt = data && typeof data === 'object' && 'haltedAt' in data ? data.haltedAt : null;
  if (typeof haltedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(haltedAt)) {
    throw new ValidationError('Refresh the dashboard before retrying migration.');
  }
  const bucket = c.get('bucketName');
  return getBucketStorageOwner(c.env, bucket).retryBucketMigration(bucket, haltedAt);
});

/**
 * POST /api/sessions/sync
 *
 * User-driven Sync now (REQ-STOR-015 AC1/AC7). The helper enumerates
 * the authenticated owner's workload-owning sessions and returns per-session
 * trigger results. R2 uploads do not call this route or trigger fan-out.
 */
app.post('/sync', sessionsSyncRateLimiter, async (c) => {
  const bucketName = c.get('bucketName');
  const results = await fanOutBisyncTrigger(c.env, bucketName, 'manual');
  return c.json({ sessions: results, count: results.length });
});

/**
 * POST /api/sessions/:id/stop
 * Stop a session and destroy its container.
 * Use DELETE to remove a confirmed-stopped session from D1.
 */
app.post('/:id/stop', sessionStopRateLimiter, async (c) => {
  const bucketName = c.get('bucketName');
  const sessionId = c.req.param('id');
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new ValidationError('Invalid sessionId format');
  }
  const repository = new D1SessionRepository(c.env.USAGE_DB);
  const existing = await repository.getSession(bucketName, sessionId);
  if (!existing) throw new NotFoundError('Session not found');
  if (existing.lifecycleState === 'stopped') return c.json({ success: true, stopped: true, id: sessionId });
  const queued = await maybeQueueShutdown(c.env, existing, false);
  if (queued) return queued;
  // Authorize/read here, but let the DO claim and finish the entire Stop.
  // Caller loss before acceptance must not leave a Worker-owned stopping row.
  const containerId = getContainerId(bucketName, sessionId);
  const container = getContainer(c.env.CONTAINER, containerId) as unknown as {
    stopSession(input: SessionStopRequest): Promise<void>;
  };
  await container.stopSession({ bucket: bucketName, sessionId, generation: existing.lifecycleGeneration });

  return c.json({ success: true, stopped: true, id: sessionId });
});

/** Readiness only notifies the existing owner; it never starts a container. */
app.post('/:id/workspace-ready', async (c) => {
  const url = new URL(c.req.url);
  if (c.req.header('Origin') !== url.origin) return c.body(null, 403);
  const id = c.req.param('id');
  const generation = Number(url.searchParams.get('generation'));
  if (!SESSION_ID_PATTERN.test(id) || !Number.isSafeInteger(generation) || generation < 1
    || url.search !== `?generation=${generation}`) return c.body(null, 400);
  const bucket = c.get('bucketName');
  const session = await new D1SessionRepository(c.env.USAGE_DB).getSession(bucket, id);
  if (!session) return c.body(null, 404);
  if (session.lifecycleGeneration !== generation || session.lifecycleState !== 'running'
    || session.terminationIntentId || session.boundaryActivityId || terminalFenced(session.shutdown)) return c.body(null, 409);
  const container = getContainer(c.env.CONTAINER, getContainerId(bucket, id)) as unknown as {
    publishWorkspaceGraphs(ref: SessionStopRequest): Promise<Response>;
  };
  return container.publishWorkspaceGraphs({ bucket, sessionId: id, generation });
});

/** KILL is a separate DO-owned force-destroy lane, never a join of Stop. */
app.post('/:id/kill', sessionKillRateLimiter, async (c) => {
  const bucket = c.get('bucketName');
  const sessionId = c.req.param('id');
  if (!SESSION_ID_PATTERN.test(sessionId)) throw new ValidationError('Invalid sessionId format');
  const session = await new D1SessionRepository(c.env.USAGE_DB).getSession(bucket, sessionId);
  if (!session) throw new NotFoundError('Session not found');
  if (session.lifecycleState === 'stopped' && (!session.shutdown
    || ['merged', 'memory-not-merged', 'uncertain'].includes(session.shutdown.phase))) {
    return c.json({ success: true, stopped: true, id: sessionId });
  }
  const addressed = getContainer(c.env.CONTAINER, getContainerId(bucket, sessionId)) as unknown as {
    killSession(input: SessionStopRequest): Promise<void>;
  };
  await addressed.killSession({ bucket, sessionId, generation: session.lifecycleGeneration });
  return c.json({ success: true, stopped: true, id: sessionId });
});

app.post('/:id/retry-memory-consolidation', sessionStopRateLimiter, async (c) => {
  const id = c.req.param('id');
  if (!SESSION_ID_PATTERN.test(id)) throw new ValidationError('Invalid sessionId format');
  const repository = new D1SessionRepository(c.env.USAGE_DB);
  const session = await repository.getSession(c.get('bucketName'), id);
  if (!session) throw new NotFoundError('Session not found');
  if (session.lifecycleState === 'stopped' && session.shutdown?.phase === 'uncertain') {
    await getBucketStorageOwner(c.env, session.ownerKey).wakeHermesShutdownQueue(session.ownerKey);
    return c.json({ error: 'Previous publication is being checked; no new merge was started' }, 409);
  }
  if (session.lifecycleState !== 'stopped' || !session.shutdown || (!mergeNeedsRetry(session.shutdown)
      && !(session.shutdown.phase === 'queued' && session.shutdown.sourceGeneration !== undefined))) {
    return c.json({ error: 'Headless memory consolidation is not available for this session' }, 409);
  }
  if (!await getBucketOwnerStub(c.env, session.ownerKey).hermesStoreRetained(session.ownerKey, id)) {
    if (!session.shutdown.snapshotUnavailable && mergeNeedsRetry(session.shutdown)) {
      await repository.updateShutdown(session, { ...session.shutdown, snapshotUnavailable: true });
    }
    return c.json({ error: 'Saved memory is no longer available for consolidation' }, 409);
  }
  if (!hasConfirmedRetrySnapshot(session.shutdown)) {
    return c.json({ error: 'No confirmed checkpoint is available for Retry. Resume the session instead.' }, 409);
  }
  const accepted = await getBucketStorageOwner(c.env, session.ownerKey).enqueueHermesShutdown({
    bucket: session.ownerKey, sessionId: id, generation: session.lifecycleGeneration, delete: session.shutdown.delete, retry: true,
  });
  if (!accepted.accepted) return c.json({ error: 'Memory consolidation is no longer pending' }, 409);
  return c.json({ success: true, id, ...accepted.projection }, 202);
});

/**
 * GET /api/sessions/:id/status
 * Get session and container status
 */
app.get('/:id/status', async (c) => {
  const bucketName = c.get('bucketName');
  const sessionId = c.req.param('id');
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new ValidationError('Invalid sessionId format');
  }
  const session = await new D1SessionRepository(c.env.USAGE_DB).getSession(bucketName, sessionId);
  if (!session) throw new NotFoundError('Session not found');
  const { shutdown: _shutdown, mergedSnapshotId: _mergedSnapshotId, ...publicSession } = session;
  const projection = shutdownProjection(session);
  return c.json({
    session: publicSession,
    containerStatus: projection.status,
    ...projection,
    ptyActive: false,
    ptyInfo: null,
  }, 200, { 'Cache-Control': 'no-store' });
});

export default app;
