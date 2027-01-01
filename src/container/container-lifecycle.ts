/**
 * container-lifecycle - Lifecycle hook logic for the Container DO.
 *
 * Extracted from index.ts (CF-012). Holds the bodies of onStart, collectMetrics,
 * destroy, onStop, and onError. The thin DO class in index.ts implements the
 * SDK-required method signatures and delegates to these functions, passing
 * itself (plus a small set of capability callbacks for stop/schedule/
 * deleteSchedules/super.destroy that are SDK-provided methods, not plain state).
 *
 * See the CONTAINER LIFECYCLE + KV STATUS CONTRACT block in index.ts for the
 * canonical description of when the SDK invokes each hook.
 */
import { createLogger } from '../lib/logger';
import { toErrorMessage } from '../lib/error-types';
import type { Env } from '../types';
import { D1SessionRepository, type D1Session } from '../lib/session-repository';
import { queuedStopTrigger, snapshotPattern, type SessionShutdown } from '../lib/session-shutdown';
import { fencePendingBoundaryStart } from '../routes/session/boundary-stop';
import { updateEnvVars, type ContainerHost } from './container-config';
import {
  collectMetrics as doCollectMetrics,
  openNotRunningConfirmation,
  captureMetricsExecution,
  raceBudget,
  type MetricsExecution,
  type MetricsPin,
  SHUTDOWN_REQUESTED_KEY,
  TRANSPORT_FAILURE_STREAK_KEY,
  TRANSPORT_RECOVERY_KEY,
  FINAL_SYNC_BUDGET_MS,
  FINAL_SYNC_AUDIT_KEY,
  CONTAINER_POLL_BUDGET_MS,
  drainAgentEventsBeforeStop,
  type MetricsState,
  type MetricsCallbacks,
} from './container-metrics';

import { discardReviewSessionHuman } from './review-session-human';
import { BROWSER_REFERENCE_KEY } from './container-browser';

const SESSION_ID_KEY = '_sessionId';
const logger = createLogger('container-lifecycle');

/**
 * SDK-provided method capabilities the lifecycle hooks need beyond plain state.
 * These are real methods on the Container superclass (stop/schedule/
 * deleteSchedules) or the superclass override (superDestroy), so they are
 * passed as callbacks rather than reached through the host's data fields.
 */
export interface LifecycleHost extends ContainerHost {
  /** Lifecycle-only mutable fields not already declared on ContainerHost. */
  containerStartedAt: number;
  lastSeenInputAt: number | null;
  _usageSeconds: number;
  _shutdownStartedAt: number;
  /** Last assigned generation observed by existing lifecycle reads; diagnostics only, never authority. */
  _observedLifecycleGeneration?: number | null;
  /** Invalidates an older graceful continuation when KILL or a fresh start wins. */
  _teardownEpoch?: number;
  /** Coalesces provider I/O only; D1 remains the termination authority. */
  _unreachableDestroy?: { generation: number; intentId: string; completion: Promise<void> };

  stop(signal: number | string): Promise<void>;
  schedule(delaySec: number, method: string, payload?: MetricsPin): Promise<unknown>;
  deleteSchedules(method: string): void;
  /** Calls super.destroy() on the DO class (SDK teardown). */
  superDestroy(): Promise<void>;
}

export interface LifecycleLogContext {
  sessionId: string | null;
  lifecycleGeneration: number | null;
  incidentId: string | null;
  terminationIntentId?: string;
  hermesWriter?: true;
  reason: 'user' | 'idle' | 'platform' | 'unknown' | 'recovery_expiry';
}

export interface SessionStopRequest {
  bucket: string;
  sessionId: string;
  generation: number;
  expectedLifecycleState?: D1Session['lifecycleState'];
}

// Non-secret lifecycle evidence, retained through graceful cleanup so a
// concurrent KILL can still prove which unfinished launch it may destroy.
export const SESSION_LAUNCH_GENERATION_KEY = 'sessionLaunchGeneration';

const OPERATIONAL_STORAGE_KEYS = [
  SESSION_ID_KEY, 'bucketName', 'workspaceSyncEnabled', 'syncPolicyMode', 'fastStartEnabled', 'strictGraphValidation',
  'tabConfig', 'sessionWorkspace', 'sleepAfter', TRANSPORT_FAILURE_STREAK_KEY,
  'containerAuthToken', 'vaultKey', 'review:session-human', 'review:session-principal',
  'review:boundary-input', 'review:push-evidence', 'review:pr-creation', BROWSER_REFERENCE_KEY,
];

function clearOperationalMemory(host: LifecycleHost): void {
  host._bucketName = null;
  host._syncPolicyMode = 'exclude';
  host._sessionId = null;
  host._r2AccessKeyId = null;
  host._r2SecretAccessKey = null;
  host._containerAuthToken = null;
  host._vaultKey = null;
  host._githubToken = null;
  host._cloudflareApiToken = null;
  host._cloudflareAccountId = null;
  host._cloudflareOauthAccountId = null;
  host._encryptionKey = null;
  host._remoteCurationActive = false;
  host._remoteCurationReleaseDigest = null;
  host._remoteCurationManifestDigest = null;
  host._sessionMode = 'default';
  host._strictGraphValidation = false;
  host._sessionWorkspace = 'terminal';
  host.envVars = {};
}

/** Complete an owner-authorized Stop without depending on operational DO keys. */
export async function stopSession(env: Env, input: SessionStopRequest, destroyContainer: (owned: D1Session) => Promise<void>, expectedIntent?: string): Promise<boolean> {
  const { bucket, sessionId, generation, expectedLifecycleState } = input;
  const repository = new D1SessionRepository(env.USAGE_DB);
  const current = await repository.getSession(bucket, sessionId);
  if (!current || current.lifecycleGeneration !== generation) throw new Error('Session stop generation changed');
  if (expectedLifecycleState && current.lifecycleState !== expectedLifecycleState) return false;
  if (current.lifecycleState === 'stopped') return true;

  let claimed = current.lifecycleState === 'stopping' ? current
    : await repository.claimStop(bucket, sessionId, expectedIntent ?? crypto.randomUUID(), new Date().toISOString(),
      generation, expectedLifecycleState);
  // A refused conditional claim must return to shutdown routing, not adopt a
  // Stop that may have been accepted after the legacy path was selected.
  if (!claimed && expectedLifecycleState) return false;
  claimed ??= await repository.getSession(bucket, sessionId);
  if (!claimed || claimed.lifecycleState !== 'stopping' || claimed.lifecycleGeneration !== generation
      || claimed.terminationGeneration !== generation || !claimed.terminationIntentId
      || (expectedIntent && claimed.terminationIntentId !== expectedIntent)) {
    throw new Error('Session stop ownership unavailable');
  }
  const intentId = claimed.terminationIntentId;
  await fencePendingBoundaryStart(env, repository, claimed);

  // Cancellation may yield to an observed exit or a newer lifecycle. Never
  // borrow its authority to destroy a replacement after that asynchronous fence.
  const owned = await repository.getSession(bucket, sessionId);
  if (owned?.lifecycleGeneration === generation && owned.lifecycleState === 'stopped') return true;
  if (!owned || owned.lifecycleGeneration !== generation || owned.lifecycleState !== 'stopping'
      || owned.terminationGeneration !== generation || owned.terminationIntentId !== intentId) {
    throw new Error('Session stop ownership changed');
  }
  await destroyContainer(owned);
  if (!await repository.confirmStopped(bucket, sessionId, generation, intentId, new Date().toISOString())) {
    const stopped = await repository.getSession(bucket, sessionId);
    if (stopped?.lifecycleGeneration !== generation || stopped.lifecycleState !== 'stopped') {
      throw new Error('Confirmed exit could not be persisted');
    }
    return true; // The already-observed exit owns the confirmation event.
  }
  logger.info('process_exit_confirmed', { sessionId, lifecycleGeneration: generation,
    incidentId: owned.unreachableIncidentId ?? null, terminationIntentId: intentId,
    reason: queuedStopTrigger(owned.shutdown, expectedIntent) ?? 'user' });
  return true;
}

/** Force destruction shares D1 ownership with Stop, but never its graceful I/O. */
export async function killSession(host: LifecycleHost, input: SessionStopRequest, quiesceStart?: () => Promise<void>): Promise<void> {
  await stopSession(host.env, input, async claimed => {
    if (quiesceStart) await quiesceStart();
    const epoch = host._teardownEpoch = (host._teardownEpoch ?? 0) + 1;
    const assertCurrent = () => {
      if (host._teardownEpoch !== epoch) throw new Error('KILL generation superseded');
    };
    const repository = new D1SessionRepository(host.env.USAGE_DB);
    const stillOwned = async (): Promise<boolean> => {
      assertCurrent();
      const current = await repository.getSession(input.bucket, input.sessionId);
      assertCurrent();
      if (!current || current.lifecycleGeneration !== input.generation) throw new Error('KILL generation changed');
      if (current.lifecycleState === 'stopped') return false; // Positive monitored exit already confirmed in D1.
      if (current.lifecycleState !== 'stopping' || current.terminationGeneration !== input.generation
        || current.terminationIntentId !== claimed.terminationIntentId) throw new Error('KILL ownership changed');
      return true;
    };
    host._shutdownStartedAt = Date.now();
    if (!await stillOwned()) return;
    await host.ctx.storage.put(SHUTDOWN_REQUESTED_KEY, host._shutdownStartedAt);
    if (!await stillOwned()) return;
    try { host.deleteSchedules('collectMetrics'); } catch { /* no schedule to retire */ }
    let cleanupAuthorized = true;
    try {
      await host.ctx.storage.transaction(async txn => {
        assertCurrent();
        const storedGeneration = await txn.get<number>('lifecycleGeneration');
        assertCurrent();
        if (storedGeneration !== undefined && storedGeneration !== input.generation) {
          const launchGeneration = await txn.get<number>(SESSION_LAUNCH_GENERATION_KEY);
          assertCurrent();
          if (!Number.isSafeInteger(storedGeneration) || storedGeneration >= input.generation || launchGeneration !== input.generation) {
            cleanupAuthorized = false;
            throw new Error('KILL operational generation changed');
          }
        }
        await txn.delete([...OPERATIONAL_STORAGE_KEYS, TRANSPORT_RECOVERY_KEY]);
        assertCurrent();
      });
    } finally {
      assertCurrent();
      if (cleanupAuthorized) clearOperationalMemory(host);
    }
    if (!await stillOwned()) return;
    // SDK 0.3.7 public destroy() awaits native SIGKILL; no running hint or
    // synthetic onStop callback is used as process-exit evidence.
    await host.superDestroy();
    assertCurrent();
  });
}

/** Called when the container starts successfully. */
export async function onStart(host: LifecycleHost, expected?: MetricsPin, operatorStart = false): Promise<void> {
  const shutdownAtEntry = host._shutdownStartedAt;
  const epochAtEntry = host._teardownEpoch;
  const ownerKey = host._bucketName;
  const sessionId = host._sessionId;
  const runtime = host.ctx.container;
  const assertEntryCurrent = () => {
    if (host._teardownEpoch !== epochAtEntry || host.ctx.container !== runtime
      || host._bucketName !== ownerKey || host._sessionId !== sessionId) throw new Error('Container start superseded');
  };
  updateEnvVars(host);
  if (!ownerKey || !sessionId) throw new Error('Session identity unavailable on start');
  const repository = new D1SessionRepository(host.env.USAGE_DB);
  const session = await repository.getSession(ownerKey, sessionId);
  assertEntryCurrent();
  if (!session || (expected && (expected.ownerKey !== ownerKey || expected.sessionId !== sessionId
      || expected.generation !== session.lifecycleGeneration))
    || (session.lifecycleState !== 'starting' && session.lifecycleState !== 'running'
      && session.lifecycleState !== 'unreachable')) {
    throw new Error('D1 start generation unavailable');
  }

  const isFreshStart = session.lifecycleState === 'starting';
  if (isFreshStart && !expected && !operatorStart) throw new Error('D1 start claim required');
  if (isFreshStart) {
    const startEpoch = host._teardownEpoch = (host._teardownEpoch ?? 0) + 1;
    const assertStartCurrent = () => {
      if (host._teardownEpoch !== startEpoch || host.ctx.container !== runtime
        || host._bucketName !== ownerKey || host._sessionId !== sessionId) throw new Error('Container start superseded');
    };
    const startedAt = Date.now();
    // Retire old authority with the generation handoff even if exit cleanup
    // is delayed. Same-generation authority and newer executions remain intact.
    await host.ctx.storage.transaction(async txn => {
      const previous = await txn.get<number>('lifecycleGeneration');
      assertStartCurrent();
      if (previous !== undefined && (!Number.isSafeInteger(previous) || previous < 0
        || previous > session.lifecycleGeneration)) throw new Error('D1 start generation handoff unavailable');
      if (previous !== session.lifecycleGeneration) {
        await txn.delete(BROWSER_REFERENCE_KEY);
        await discardReviewSessionHuman({ ctx: { storage: txn } });
      }
      await txn.delete(SHUTDOWN_REQUESTED_KEY);
      await txn.delete([TRANSPORT_FAILURE_STREAK_KEY, TRANSPORT_RECOVERY_KEY]);
      await txn.put('lifecycleGeneration', session.lifecycleGeneration);
      await txn.delete(SESSION_LAUNCH_GENERATION_KEY);
      await txn.put('observationSequence', 0);
      await txn.put('containerStartedAt', startedAt);
      assertStartCurrent();
    });
    assertStartCurrent();
    host._observedLifecycleGeneration = session.lifecycleGeneration;
    host.containerStartedAt = startedAt;
    const observedAt = new Date().toISOString();
    if (!await repository.project(ownerKey, sessionId, session.lifecycleGeneration, 0, {
      lifecycleState: 'running', observedAt,
    })) throw new Error('D1 running projection rejected');
    assertStartCurrent();
    if (host._shutdownStartedAt === shutdownAtEntry) host._shutdownStartedAt = 0;
  } else {
    // The Containers SDK can replay onStart after the first hook projected the
    // generation. Only the same durable generation is a harmless replay.
    const persistedGeneration = await host.ctx.storage.get<number>('lifecycleGeneration');
    assertEntryCurrent();
    if (persistedGeneration !== session.lifecycleGeneration) {
      throw new Error('D1 start generation replay unavailable');
    }
    host._observedLifecycleGeneration = session.lifecycleGeneration;
    const persistedStartedAt = await host.ctx.storage.get<number>('containerStartedAt');
    assertEntryCurrent();
    host.containerStartedAt = typeof persistedStartedAt === 'number'
      && Number.isFinite(persistedStartedAt) && persistedStartedAt > 0
      ? persistedStartedAt
      : 0;
  }
  host.logger.info('Container started');
  // A replay preserves the existing schedule and ownership state. Only the
  // claimed fresh generation is allowed to arm normal metrics work.
  if (isFreshStart) {
    try { host.deleteSchedules('collectMetrics'); } catch { /* no-op if table empty */ }
    await host.schedule(60, 'collectMetrics', { ownerKey: session.ownerKey, sessionId: session.sessionId, generation: session.lifecycleGeneration });
  }
}

/** Recovery expiry has no reachable host to drain. It must not enter ordinary destroy(). */
async function terminateUnreachable(host: LifecycleHost, observed: D1Session, execution: MetricsExecution): Promise<boolean> {
  const { ownerKey, sessionId, generation, runtime } = execution;
  const incidentId = observed.unreachableIncidentId;
  const deadlineMs = observed.unreachableDeadlineMs;
  if (!incidentId || deadlineMs === undefined || !execution.isCurrent()) return false;
  const intentId = `unreachable-${generation}-${incidentId}`;
  const evidence = { sessionId, lifecycleGeneration: generation, incidentId, terminationIntentId: intentId };
  const repository = new D1SessionRepository(host.env.USAGE_DB);
  const bounded = async <T>(operation: Promise<T>): Promise<T> => {
    const result = await raceBudget(operation.then(value => ({ value })), CONTAINER_POLL_BUDGET_MS);
    if (result === null) throw new Error('Recovery termination operation deadline exceeded');
    if (!execution.isCurrent()) throw new Error('Recovery termination superseded');
    return result.value;
  };
  let automaticRetry = true;
  try {
    let claimed = observed;
    if (observed.lifecycleState === 'unreachable') {
      if (Date.now() < deadlineMs) return true;
      const result = await bounded(repository.claimUnreachableTermination(ownerKey, sessionId, generation,
        incidentId, deadlineMs, intentId, Date.now()));
      if (!result) return true;
      claimed = result;
      host.logger.info('termination_claimed', { ...evidence, reason: 'recovery_expiry' });
    }
    if (claimed.lifecycleState !== 'stopping' || claimed.terminationIntentId !== intentId
      || claimed.terminationGeneration !== generation) return false; // Ordinary Stop owns its own drain.
    // Durable attempt consumption, not a cached promise, retires automatic work
    // after failure/timeout and across coordinator reconstruction.
    if (claimed.lifecycleReason === 'recovery_force_started') return false;
    const claimedAt = Date.parse(claimed.terminationClaimedAt ?? '');
    if (!Number.isFinite(claimedAt)) throw new Error('Recovery termination claim time unavailable');
    await bounded(host.ctx.storage.transaction(async txn => {
      if (!execution.isCurrent() || await txn.get<number>('lifecycleGeneration') !== generation) {
        throw new Error('Recovery operational generation changed');
      }
      await txn.put(SHUTDOWN_REQUESTED_KEY, claimedAt);
    }));
    await bounded(fencePendingBoundaryStart(host.env, repository, claimed));
    const readOwned = async (): Promise<D1Session> => {
      const current = await bounded(repository.getSession(ownerKey, sessionId));
      if (!current || current.lifecycleState !== 'stopping' || current.lifecycleGeneration !== generation
        || current.terminationGeneration !== generation || current.terminationIntentId !== intentId
        || current.unreachableIncidentId !== incidentId || current.unreachableDeadlineMs !== deadlineMs
        || current.boundaryActivityId) throw new Error('Recovery termination ownership changed');
      return current;
    };
    if (Date.now() < claimedAt + 135_000) {
      const current = await readOwned();
      if (!current.terminationSignalAcceptedAt) {
        // No await from the final D1/local check to the synchronous native effect.
        // SDK 0.3.7 stop() skips this signal when its running hint is false.
        if (!execution.isCurrent()) return false;
        try { runtime.signal(15); }
        catch (error) { host.logger.error('signal_failed', undefined, { ...evidence, errorClass: 'signal_failed' }); throw error; }
        host.logger.info('signal_accepted', evidence);
        await bounded(repository.recordTerminationSignal(ownerKey, sessionId, generation, intentId,
          new Date(Date.now()).toISOString()));
      }
      return true; // Signal acceptance is not process-exit evidence.
    }
    await readOwned();
    if (!execution.isCurrent()) return false;
    // A missing acknowledgement must not authorize native I/O, even if the
    // write committed. Never reconcile this CAS into permission to dispatch.
    automaticRetry = false;
    if (!await bounded(repository.markRecoveryForceStarted(ownerKey, sessionId, generation, intentId, incidentId, deadlineMs))) return false;
    if (!execution.isCurrent()) return false;
    // Attach confirmation to the native promise itself, not the bounded await:
    // positive completion may arrive after this alarm has retired. The original
    // epoch/runtime plus D1 owner/generation/intent/incident fences still apply.
    const completion = runtime.destroy().then(async () => {
      await readOwned();
      if (!execution.isCurrent()) return;
      const confirmed = await bounded(repository.confirmStoppedOrObserved(ownerKey, sessionId, generation, intentId,
        new Date(Date.now()).toISOString()));
      if (!confirmed) throw new Error('Confirmed recovery exit could not be persisted');
      host.logger.info('process_exit_confirmed', { ...evidence, reason: 'recovery_expiry' });
    });
    host._unreachableDestroy = { generation, intentId, completion };
    void completion.catch(() => {
      host.logger.error('recovery_termination_failed: retry Stop or KILL', undefined, { ...evidence, errorClass: 'termination_failed' });
    });
    await bounded(completion);
    return false;
  } catch {
    // Privacy-safe and actionable. Provider, D1, or cancellation failure never
    // releases ownership; normal Retry Stop/KILL remains available.
    host.logger.error('recovery_termination_failed: retry Stop or KILL', undefined, { ...evidence, errorClass: 'termination_failed' });
    return automaticRetry && execution.isCurrent();
  }
}

export async function collectMetrics(host: LifecycleHost, delivered?: MetricsPin, captured?: MetricsExecution): Promise<void> {
  const epoch = host._teardownEpoch;
  const runtime = host.ctx.container;
  const assigned = captured ?? await captureMetricsExecution(host.ctx, delivered,
    () => host._teardownEpoch === epoch && host.ctx.container === runtime);
  if (!assigned || !assigned.isCurrent()) return;
  const execution: MetricsExecution = { ...assigned, isCurrent: () => assigned.isCurrent()
    && (!host._bucketName || host._bucketName === assigned.ownerKey)
    && (!host._sessionId || host._sessionId === assigned.sessionId) };
  const pin = { ownerKey: execution.ownerKey, sessionId: execution.sessionId, generation: execution.generation };
  const callbacks: MetricsCallbacks = {
    stop: async (signal: number | string) => {
      if (!execution.isCurrent()) return;
      if (execution.runtime.running) {
        await host.stop(signal as number);
      } else {
        // A responding host can outlive the SDK hint. Its idle/quota stop must
        // reach the native runtime, then retain the pinned reconciliation alarm.
        execution.runtime.signal(signal === 'SIGTERM' ? 15 : signal as number);
        if (execution.isCurrent()) {
          try { await callbacks.schedule(5, 'collectMetrics'); }
          catch (error) {
            host.logger.error('collectMetrics: required lifecycle alarm unavailable', undefined, {
              sessionId: execution.sessionId, lifecycleGeneration: execution.generation,
              incidentId: execution.incidentId ?? null, errorClass: 'schedule_failed',
            });
            throw error;
          }
        }
      }
    },
    schedule: async (delaySec: number, method: string) => {
      if (!execution.isCurrent()) return;
      // SDK schedules are one-shot rows on the existing alarm. Replace this
      // callback's rows so an SDK stop callback cannot duplicate the reaper.
      host.deleteSchedules(method);
      return await host.schedule(delaySec, method, pin);
    },
    idleTimeoutPref: host.idleTimeoutPref,
    setIdleTimeoutPref: (next: string) => { host.idleTimeoutPref = next; },
    terminateUnreachable: (session, current) => terminateUnreachable(host, session, current),
  };
  await doCollectMetrics(host as unknown as MetricsState, host.ctx, host.env, callbacks, execution);
}

// Durable audit of the final-sync outcome on teardown (#516). Persisted to DO
// storage (survives the destroy) AND logged, so a drain that is skipped or fails
// on a stop/delete is never silent. The collectMetrics drain callers keep using
// the plain best-effort drainFinalSync; only the teardown path audits.
type FinalSyncOutcome = 'completed' | 'incomplete' | 'errored' | 'not-applicable';
export type PriorFinalSave = boolean | 'unconfirmed' | 'not-applicable';
// Outcome plus the observable detail (HTTP status + the host's reason string) so
// a non-completed final sync is queryable post-mortem. The budget-inversion 504
// surfaces as { outcome:'incomplete', httpStatus:504, reason:'timeout' }.
type FinalSyncResult = { outcome: FinalSyncOutcome; httpStatus?: number; reason?: string };

// Teardown-path variant of drainFinalSync that RETURNS the outcome so destroy()
// can audit it. Unlike drainFinalSync it does NOT self-guard on
// ctx.container.running: that flag reads transiently false on a DO wake /
// deploy-roll while the container is alive (#516), and skipping the drain there
// silently drops the last edits on stop/delete. Attempt the drain regardless; a
// genuinely-dead container makes port.fetch error/timeout, which is swallowed
// and reported as 'errored' (still best-effort, still bounded by budgetMs).
async function drainFinalSyncAudited(host: LifecycleHost, budgetMs: number, authToken: string | null): Promise<FinalSyncResult> {
  if (!authToken) return { outcome: 'errored', reason: 'missing-auth-token' };
  if (budgetMs <= 0) return { outcome: 'errored', reason: 'teardown-deadline-exhausted' };
  if (!host.ctx.container?.running) {
    // We still attempt: a not-running reading at the start is worth recording as
    // the likely transient the #516 fix exists to survive.
    host.logger.warn('Final sync attempted while container reads not-running (possible transient)', { budgetMs });
  }
  try {
    const port = host.ctx.container?.getTcpPort(8080);
    if (!port) return { outcome: 'errored', reason: 'no-container-port' };
    // The Authorization header is load-bearing: this raw port.fetch bypasses the
    // DO's public fetch override (the only place the auth header is injected),
    // and the in-container host 401s any /internal/* request without a Bearer
    // token (auth-check.ts exempts only /health and /activity). Without it every
    // teardown drain died at the auth gate in ~100ms - observed as 30 days of
    // outcome:incomplete httpStatus:401 audits with zero successes, i.e. the
    // actual bisync-on-delete data loss (the budget inversion fixed in #521 was
    // real but unreachable behind this 401).
    const res = await port.fetch('http://localhost/internal/final-sync', {
      method: 'POST',
      headers: { Authorization: `Bearer ${authToken}` },
      signal: AbortSignal.timeout(budgetMs),
    });
    // The host reports its own reason in the body ({ synced, reason }); capture
    // it for the audit so a 504/'timeout' or 'bisync-failed' is distinguishable.
    let reason: string | undefined;
    try {
      const candidate = ((await res.json()) as { reason?: unknown }).reason;
      // Preserve the host's existing outcome codes, never arbitrary response content.
      if (typeof candidate === 'string' && ['disk-space-blocked', 'daemon-not-running', 'bisync-failed', 'timeout', 'pi-shutdown-timeout', 'pi-shutdown-unconfirmed', 'pi-transcript-unconfirmed'].includes(candidate)) reason = candidate;
    } catch { /* body may be empty */ }
    return { outcome: res.ok ? 'completed' : 'incomplete', httpStatus: res.status, reason };
  } catch {
    return { outcome: 'errored', reason: 'final-sync-failed' };
  }
}

// Replace the silent swallow with a durable audit event (#516): persist the
// outcome under FINAL_SYNC_AUDIT_KEY (same durable store SHUTDOWN_REQUESTED_KEY
// uses, so it survives the destroy and is observable by a later incarnation /
// tests) and log it (info on success, warn otherwise).
async function recordFinalSyncAudit(host: LifecycleHost, result: FinalSyncResult, context: LifecycleLogContext): Promise<void> {
  // sessionId is captured by destroy() before the storage-clear nulls it, so a
  // non-completed final sync stays correlatable to the deleted session in logs.
  const event: {
    outcome: FinalSyncOutcome; at: number; running: boolean;
    sessionId?: string; lifecycleGeneration?: number; incidentId?: string | null;
    terminationIntentId?: string; httpStatus?: number; reason?: string; hermesWriter?: true;
  } = { outcome: result.outcome, at: Date.now(), running: host.ctx.container?.running ?? false };
  if (context.sessionId) event.sessionId = context.sessionId;
  if (context.lifecycleGeneration !== null) {
    event.lifecycleGeneration = context.lifecycleGeneration;
    event.incidentId = context.incidentId;
    if (context.terminationIntentId) event.terminationIntentId = context.terminationIntentId;
  }
  if (context.hermesWriter) event.hermesWriter = true;
  if (result.httpStatus !== undefined) event.httpStatus = result.httpStatus;
  if (result.reason) event.reason = result.reason;
  // The durable audit's reason remains an outcome code; the transition's reason is its initiator.
  const failed = result.outcome === 'incomplete' || result.outcome === 'errored';
  const transition = { ...event, ...context,
    ...(failed ? { errorClass: result.reason ?? 'final_sync_incomplete' } : {}) };
  if (!failed) {
    host.logger.info('Final sync audit (teardown)', transition);
  } else {
    host.logger.warn('Final sync did NOT complete on teardown', transition);
  }
  try { await host.ctx.storage.put(FINAL_SYNC_AUDIT_KEY, event); } catch { /* storage racing teardown */ }
}

/**
 * Override destroy to drain a final R2 bisync while the container is still
 * running, BEFORE signalling stop (REQ-SESSION-011) - the platform SIGKILLs the
 * container ~3s after stop, far short of a bisync, so the entrypoint trap that
 * used to run the final sync is now only a best-effort backstop. Storage
 * identifiers are cleared first so any onStop() racing the exit cannot
 * resurrect the KV entry (REQ-SESSION-009).
 */
export async function destroy(host: LifecycleHost, context?: LifecycleLogContext,
  onNativeExit?: () => Promise<void>, quiesceStart?: () => Promise<void>, finalSave: PriorFinalSave = false, finalEventsAttempted = false,
  beforeNativeStop?: (authToken: string) => Promise<void>): Promise<void> {
  const diagnostic: LifecycleLogContext = context ? { ...context } : {
    sessionId: host._sessionId, lifecycleGeneration: host._observedLifecycleGeneration ?? null, incidentId: null, reason: 'unknown',
  };
  const epoch = host._teardownEpoch = (host._teardownEpoch ?? 0) + 1;
  const assertCurrent = () => {
    if (host._teardownEpoch !== epoch) throw new Error('Graceful teardown superseded');
  };
  const hardKillMs = 135_000;
  host._shutdownStartedAt = Date.now();
  const start = host._shutdownStartedAt;
  const withinDeadline = async <T>(operation: () => Promise<T>): Promise<T> => {
    assertCurrent();
    const remaining = hardKillMs - (Date.now() - start);
    if (remaining <= 0) throw new Error('teardown deadline exceeded');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        operation(),
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(new Error('teardown deadline exceeded')), remaining);
        }),
      ]);
      assertCurrent();
      return result;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
  // Finish cancelling startup inside the existing teardown deadline, before
  // removing credentials or concluding that native destruction is sufficient.
  if (quiesceStart) await withinDeadline(quiesceStart);
  // Fence protected admissions before any teardown I/O yields. Cleanup failures
  // do not prevent the existing bounded final sync and guaranteed stop path.
  try { await withinDeadline(() => host.ctx.storage.put(SHUTDOWN_REQUESTED_KEY, start)); }
  catch { host.logger.warn('Shutdown fence could not be persisted', { ...diagnostic, errorClass: 'shutdown_fence_failed' }); }
  try { await withinDeadline(() => discardReviewSessionHuman(host as unknown as Parameters<typeof discardReviewSessionHuman>[0])); }
  catch { host.logger.warn('Review authority cleanup failed', { ...diagnostic, errorClass: 'review_cleanup_failed' }); }
  try { await withinDeadline(() => host.ctx.storage.delete(['review:boundary-input', 'review:push-evidence', 'review:pr-creation'])); }
  catch { host.logger.warn('Boundary input cleanup failed', { ...diagnostic, errorClass: 'boundary_cleanup_failed' }); }
  host.logger.info('Destroying container, clearing operational storage');
  // Capture the session id BEFORE the storage-clear below nulls host._sessionId,
  // so the final-sync audit (recorded after the drain) stays correlatable.
  // diagnostic retains the original identity before operational memory is cleared.
  // Capture the container auth token BEFORE the clear deletes it from storage
  // and nulls the in-memory copy: the final-sync drain runs AFTER the clear and
  // must authenticate against the in-container host or it 401s and the session
  // deletes with the last edits unsynced. Storage fallback covers a DO that was
  // re-created for this delete and never hydrated the in-memory field.
  let auditAuthToken: string | null = host._containerAuthToken;
  if (!auditAuthToken) {
    try { auditAuthToken = (await withinDeadline(() => host.ctx.storage.get<string>('containerAuthToken'))) ?? null; } catch { auditAuthToken = null; }
  }
  // Persist the deliberate-stop marker and drop the metrics alarm BEFORE
  // clearing identifiers. If a DO eviction interrupts this teardown, the
  // reconstructed instance (which resets in-memory fields to 0) still reads the
  // persisted marker, so the surviving collectMetrics alarm cannot self-heal a
  // session the user is deliberately stopping back to running (REQ-SESSION-018
  // AC4). onStart() clears the marker on the next fresh start.
  // The durable shutdown fence was persisted before the first teardown await.

  // REQ-SESSION-027 AC1: give pending away notifications one final,
  // independently bounded delivery attempt before final sync or destructive
  // storage cleanup. The captured Bearer token avoids re-reading credentials
  // after teardown has started deleting them. Failure is best-effort and cannot
  // suppress the later sync, cleanup, or stop.
  try {
    if (!finalEventsAttempted) await withinDeadline(() => drainAgentEventsBeforeStop(
      host,
      host.ctx,
      host.env,
      Math.max(0, Math.min(CONTAINER_POLL_BUDGET_MS, hardKillMs - (Date.now() - start))),
      auditAuthToken,
    ));
  } catch {
    host.logger.warn('Final agent event drain exceeded teardown deadline', { ...diagnostic, errorClass: 'final_event_drain_failed' });
  }

  // Lifecycle remains stopping until destroy() returns confirmed process-exit evidence.
  // The Stop owner persists its captured generation-bound termination intent.
  assertCurrent();
  try { host.deleteSchedules('collectMetrics'); } catch { /* no-op if table empty */ }
  // Recovery residue must not survive teardown even when another operational
  // key deletion fails below.
  try { await withinDeadline(() => host.ctx.storage.delete(TRANSPORT_RECOVERY_KEY)); } catch { /* best-effort */ }
  let operationalCleanupFailed = false;
  try {
    await withinDeadline(() => Promise.all(OPERATIONAL_STORAGE_KEYS.map(key => host.ctx.storage.delete(key))));
    assertCurrent();
    host.logger.info('Operational storage cleared');
  } catch {
    operationalCleanupFailed = true;
    host.logger.error('Failed to clear storage', undefined, { ...diagnostic, errorClass: 'operational_cleanup_failed' });
  } finally {
    // Revocation is independent of persistent cleanup. Keep the shutdown fence,
    // lifecycle generation and D1 termination intent for an authorized retry.
    assertCurrent();
    clearOperationalMemory(host);
  }

  // REQ-SESSION-011 + #516: ALWAYS attempt the final drain on a deliberate
  // stop/delete, even when ctx.container.running reads transiently false (a DO
  // wake / deploy-roll can report false while the container is alive; no
  // duration of such readings certifies exit). Skipping the
  // drain on that transient silently lost the last edits on delete (#516). The
  // drain is best-effort and bounded; a genuinely-dead container errors out fast
  // and is swallowed. The teardown clock starts here so the 135s hard force-kill
  // ceiling spans the whole drain-then-stop sequence: 120s sync budget + 15s for
  // the actual stop. The old design relied on the entrypoint's SIGTERM trap to
  // run the final bisync, but the platform kills the container ~3s after SIGTERM
  // - far short of a bisync that can take up to ~2min under the 15-min cadence
  // (AD56) - so the trap was cut off and the last edits never reached R2 (data
  // loss on stop/delete). Syncing here removes the kill-grace dependency; the
  // trap remains a best-effort backstop. See AD57.
  const warnThresholdMs = 110_000;
  const pollMs = 250;
  let warned = false;

  // Authoritative final sync (bounded). Best-effort: the drain swallows
  // failure/timeout so we always fall through to stop. Emit a durable audit
  // event recording the outcome so a skipped/failed final sync on delete is
  // never silent (#516).
  let syncResult: FinalSyncResult = finalSave === 'unconfirmed'
    ? { outcome: 'incomplete', reason: 'final-save-unconfirmed' }
    : { outcome: finalSave === 'not-applicable' ? 'not-applicable' : 'completed' };
  try {
    if (finalSave === false) syncResult = await withinDeadline(() => drainFinalSyncAudited(
      host,
      Math.max(1, Math.min(FINAL_SYNC_BUDGET_MS, hardKillMs - (Date.now() - start))),
      auditAuthToken,
    ));
  } catch {
    syncResult = { outcome: 'errored', reason: 'teardown-deadline-exhausted' };
  }
  try {
    await withinDeadline(() => recordFinalSyncAudit(host, syncResult, diagnostic));
  } catch {
    host.logger.warn('Final sync audit exceeded teardown deadline', { ...diagnostic, errorClass: 'final_sync_audit_failed' });
  }

  if (auditAuthToken && beforeNativeStop) {
    const token = auditAuthToken;
    try { await withinDeadline(() => beforeNativeStop(token)); }
    catch { host.logger.warn('Could not record final Pi mode before Stop', { ...diagnostic }); }
  }
  assertCurrent();
  if (host.ctx.container?.running) {
    try {
      await withinDeadline(() => host.stop('SIGTERM'));
      while (host.ctx.container?.running && Date.now() - start < hardKillMs) {
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        assertCurrent();
        if (!warned && Date.now() - start >= warnThresholdMs) {
          warned = true;
          host.logger.warn('Shutdown approaching budget ceiling', {
            elapsedMs: Date.now() - start,
            budgetMs: hardKillMs,
            warnThresholdMs,
          });
        }
      }
      const elapsed = Date.now() - start;
      if (host.ctx.container?.running) {
        host.logger.warn('Graceful shutdown timeout, escalating to SIGKILL', { timeoutMs: hardKillMs, elapsed });
      } else {
        host.logger.info('Graceful shutdown complete', { elapsed });
      }
    } catch {
      host.logger.warn('Graceful shutdown failed, falling back to SIGKILL', { ...diagnostic, errorClass: 'graceful_stop_failed' });
    }
  }

  // Dispatch the SDK's force-destroy even when earlier stages consumed the
  // entire budget. When time remains, bound the await to that same deadline;
  // when it does not, observe the promise in the background so a later provider
  // rejection is handled, then reject the teardown as unconfirmed.
  assertCurrent();
  // Positive completion remains useful after the caller's shared deadline.
  // The Stop owner durably records it before using existing reconciliation;
  // neither the deadline nor a native rejection is exit evidence.
  const superDestroyPromise = host.superDestroy().then(async () => {
    if (Date.now() - start >= hardKillMs) await onNativeExit?.();
  });
  const remaining = hardKillMs - (Date.now() - start);
  if (remaining <= 0) {
    void superDestroyPromise.catch(() => {
      host.logger.warn('Forced destroy failed after teardown deadline', { ...diagnostic, errorClass: 'native_destroy_failed' });
    });
    const deadlineError = new Error('teardown deadline exceeded');
    host.logger.warn('Forced destroy failed or exceeded teardown deadline', { ...diagnostic, errorClass: 'teardown_deadline_exceeded' });
    throw deadlineError;
  }
  try {
    await withinDeadline(() => superDestroyPromise);
  } catch (err) {
    host.logger.warn('Forced destroy failed or exceeded teardown deadline', { ...diagnostic, errorClass: 'native_destroy_failed' });
    throw err;
  }
  if (operationalCleanupFailed) throw new Error('Operational storage cleanup incomplete');
}

/**
 * Positive low-level monitor completion for the process captured at attachment.
 * Its generation is captured before awaiting the monitor; an old completion
 * cannot stop a newer execution. SDK callbacks and flags never call this path.
 */
export async function confirmMonitoredExit(
  ctx: DurableObjectState,
  env: Env,
  ownerKey: string,
  sessionId: string,
  generation: number,
  reason: 'platform' | 'unknown' | 'idle' | 'user' = 'unknown',
  onObservation?: (incidentId: string | null, current: D1Session) => void,
  expectedIntentId?: string,
  onHermesInterrupted?: (wasQueued: boolean) => void,
): Promise<boolean> {
  const repository = new D1SessionRepository(env.USAGE_DB);
  const current = await repository.getSession(ownerKey, sessionId);
  if (!current || current.lifecycleGeneration !== generation || current.lifecycleState === 'stopped') return false;
  if (expectedIntentId !== undefined && (current.lifecycleState !== 'stopping'
      || current.terminationGeneration !== generation || current.terminationIntentId !== expectedIntentId)) return false;
  onObservation?.(current.unreachableIncidentId ?? null, current);
  const monitorIntent = `monitored-exit-${generation}`;
  const intentId = current.lifecycleState === 'stopping' ? current.terminationIntentId : monitorIntent;
  if (!intentId) return false;
  if (current.lifecycleState !== 'stopping') {
    const claimed = await repository.claimStop(ownerKey, sessionId, intentId, new Date().toISOString(), generation);
    if (!claimed) return false;
  }
  // A pending boundary start must be cancelled before exit releases ownership.
  const stopping = await repository.getSession(ownerKey, sessionId);
  if (!stopping || stopping.lifecycleGeneration !== generation || stopping.terminationIntentId !== intentId) return false;
  await fencePendingBoundaryStart(env, repository, stopping);
  const job = stopping.shutdown;
  // Only a monitor-owned exit before ordinary teardown or completed consolidation
  // can introduce recovery. Preserve a claimed Stop/Delete and its normal settlement.
  const interrupted = onHermesInterrupted && intentId === monitorIntent
    && (!job || ['queued', 'retry-save', 'saving', 'save-failed', 'recovering-save', 'consolidating', 'finishing-pending'].includes(job.phase));
  const snapshotId = snapshotPattern.test(job?.snapshotId ?? '') ? job?.snapshotId : undefined;
  const recovery: SessionShutdown | undefined = interrupted ? {
    intent: job?.intent ?? monitorIntent, phase: 'memory-not-merged', delete: false,
    mergeDiagnostic: job?.mergeDiagnostic ?? 'shutdown:interrupted',
    ...(job?.mergeFailure && { mergeFailure: job.mergeFailure }),
    ...(job?.idle && { idle: true as const }),
    ...(snapshotId && { snapshotId }),
    ...(job?.sourceGeneration !== undefined && { sourceGeneration: job.sourceGeneration }),
    ...(job?.snapshotUnavailable && { snapshotUnavailable: true }),
    ...(job?.finalSaveConfirmed !== undefined && { finalSaveConfirmed: job.finalSaveConfirmed }),
  } : undefined;
  const confirmed = await repository.confirmStopped(ownerKey, sessionId, generation, intentId, new Date().toISOString(),
    recovery && { expected: job, next: recovery });
  if (confirmed) {
    if (recovery) onHermesInterrupted?.(!!job);
    // A matching Stop intent identifies who requested it, not why the process exited.
    const stopTrigger = (reason === 'platform' || reason === 'unknown') && stopping.terminationGeneration === generation
      ? queuedStopTrigger(stopping.shutdown, intentId) : undefined;
    logger.info('process_exit_confirmed', { sessionId, lifecycleGeneration: generation,
      incidentId: current.unreachableIncidentId ?? null, terminationIntentId: intentId, reason,
      ...(stopTrigger && { stopTrigger }) });
    try {
      // A replacement may claim a new generation while the exit callback
      // completes. Never fence or discard authority belonging to the replacement.
      await ctx.storage.transaction(async (txn) => {
        if (await txn.get<number>('lifecycleGeneration') === generation) {
          await txn.put(SHUTDOWN_REQUESTED_KEY, Date.now());
        }
      });
      // Cleanup rollback must not roll back the already-committed shutdown fence.
      await ctx.storage.transaction(async (txn) => {
        if (await txn.get<number>('lifecycleGeneration') === generation) {
          await discardReviewSessionHuman({ ctx: { storage: txn } });
        }
      });
    } catch { /* D1 exit confirmation, not best-effort coordinator cleanup, owns authority */ }
  }
  return confirmed;
}

/** An SDK onStop can be synthetic after DO reconstruction; it is not exit proof. */
export async function onStop(host: LifecycleHost): Promise<void> {
  const shutdownElapsedMs = host._shutdownStartedAt > 0 ? Date.now() - host._shutdownStartedAt : null;
  host.logger.info('Container SDK stop observed (exit unverified)', { shutdownElapsedMs });
  const epoch = host._teardownEpoch;
  const execution = await captureMetricsExecution(host.ctx, undefined, () => host._teardownEpoch === epoch);
  if (!execution || !execution.isCurrent()) return;
  let shutdownRequested: unknown;
  try { shutdownRequested = await host.ctx.storage.get(SHUTDOWN_REQUESTED_KEY); } catch { return; }
  let current: D1Session | null = null;
  try { current = await raceBudget(new D1SessionRepository(host.env.USAGE_DB)
    .getSession(execution.ownerKey, execution.sessionId), CONTAINER_POLL_BUDGET_MS); }
  catch { /* D1 uncertainty retains ownership and the existing retry cadence. */ }
  if (!execution.isCurrent() || (current && current.lifecycleGeneration !== execution.generation)) return;
  const automaticStop = current?.lifecycleState === 'stopping' && current.unreachableIncidentId
    && current.terminationIntentId === `unreachable-${execution.generation}-${current.unreachableIncidentId}`;
  if (current?.lifecycleState === 'stopped' || current?.lifecycleReason === 'recovery_force_started'
    || (typeof shutdownRequested === 'number' && current && !automaticStop)) {
    try { host.deleteSchedules('collectMetrics'); } catch { /* no schedule to retire */ }
    return;
  }
  // A synthetic SDK callback after SIGTERM cannot retire the recovery reaper.
  try {
    host.deleteSchedules('collectMetrics');
    await host.schedule(automaticStop ? 5 : 60, 'collectMetrics', {
      ownerKey: execution.ownerKey, sessionId: execution.sessionId, generation: execution.generation,
    });
  } catch (error) {
    host.logger.error('Container stop retry alarm unavailable', undefined, { sessionId: execution.sessionId,
      lifecycleGeneration: execution.generation, incidentId: current?.unreachableIncidentId ?? null, errorClass: 'schedule_failed' });
    throw error;
  }
}

/** Called when the container encounters an error. */
export async function onError(host: LifecycleHost, error: unknown): Promise<void> {
  // The raw message remains local for existing retry timing, never serialized with its stack/content.
  const errorMessage = toErrorMessage(error);
  const logError = (execution?: MetricsExecution | null) => host.logger.error('Container error', undefined, {
    sessionId: execution?.sessionId ?? host._sessionId, lifecycleGeneration: execution?.generation ?? null,
    incidentId: null, reason: 'unknown', errorClass: 'sdk_error',
  });

  // A rejected SDK monitor is not a host observation or an exit. Re-arm the
  // same pinned no-start probe; only its complete failure may open D1 unreachable.
  let execution: MetricsExecution | null;
  const epoch = host._teardownEpoch;
  try {
    if (typeof await host.ctx.storage.get(SHUTDOWN_REQUESTED_KEY) === 'number') { logError(); return; }
    execution = await captureMetricsExecution(host.ctx, undefined, () => host._teardownEpoch === epoch);
  } catch { logError(); return; }
  logError(execution);
  if (!execution || !execution.isCurrent()) return;
  if (!execution.runtime.running) await openNotRunningConfirmation(host.ctx);
  const delay = errorMessage.toLowerCase().includes('network connection lost') ? 5 : 60;
  try {
    host.deleteSchedules('collectMetrics');
    await host.schedule(delay, 'collectMetrics', { ownerKey: execution.ownerKey,
      sessionId: execution.sessionId, generation: execution.generation });
  } catch (scheduleError) {
    host.logger.error('Container error retry alarm unavailable', undefined, {
      sessionId: execution.sessionId, lifecycleGeneration: execution.generation,
      incidentId: null, errorClass: 'schedule_failed',
    });
    throw scheduleError;
  }
}
