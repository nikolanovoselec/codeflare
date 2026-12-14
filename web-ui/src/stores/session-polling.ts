import { batch, createSignal } from 'solid-js';
import * as api from '../api/client';
import { ApiError } from '../api/fetch-helper';
import { terminalStore } from './terminal';
import { logger } from '../lib/logger';
import { SESSION_POLL_STABLE_MS, SESSION_POLL_TRANSITION_MS } from '../lib/constants';
import { updateStatsFromBatch } from './storage';
import { setUsageState } from './session-usage';
import { applyOrderedProjection, isShutdownInProgress, SESSION_REMOVAL_MISSES, type BackendLifecycle } from '../lib/session-presentation';
import type { SessionWithStatus, SessionStatus, ShutdownPhase } from '../types';
// Type-only imports - erased at runtime, so they do NOT reintroduce the
// circular dependency that the registerPollingDeps DI pattern guards against.
import type { SessionState, SessionMetrics } from './session';
import type { ManagedReleaseProgress } from '../api/client';

/**
 * Session List Polling - extracted from session.ts (CF-013).
 *
 * Handles background batch-status polling:
 *  - Lightweight status refresh (no loading flicker)
 *  - Consecutive-miss tracking for stale session removal
 *  - Auth-expiry detection (401 → stop polling)
 *
 * Uses dependency injection (registerPollingDeps) to access the session
 * store's state/setState without circular imports.
 */

// ============================================================================
// Dependency injection
// ============================================================================

/** Minimal view of SessionState needed by polling logic */
interface PollingStateView {
  sessions: SessionWithStatus[];
  activeSessionId: string | null;
  sessionMetrics: Record<string, SessionMetrics>;
  memoryRetryAttempts?: SessionState['memoryRetryAttempts'];
  managedReleaseStatus: 'current' | 'upgrading' | 'update_pending' | null;
  bucketMigrating: boolean;
  bucketMigrationPending: boolean;
  bucketMigrationHaltedAt: string | null;
}

type StateGetter = () => PollingStateView;
type ProduceSetter = (fn: (s: SessionState) => void) => void;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RawSetter = (...args: any[]) => void;
type StatusUpdater = (id: string, status: SessionStatus, shutdownPhase?: ShutdownPhase) => void;
type ShutdownUpdater = (index: number, incoming: Awaited<ReturnType<typeof api.getBatchSessionStatus>>['statuses'][string]) => void;
type InitChecker = (id: string) => boolean;
type StopOwnerCheck = (id: string, incoming: { generation?: number; revision?: number }) => boolean;
type NegativeKvGuard = (id: string) => boolean;
type AuthExpiredSetter = (expired: boolean) => void;
type MetricsUpdater = (
  sessionMetrics: Record<string, SessionMetrics>,
  sessionId: string,
  metrics: NonNullable<Awaited<ReturnType<typeof api.getBatchSessionStatus>>['statuses'][string]['metrics']>,
  statusReadVersion: number,
  generation?: number,
) => void;

let getState: StateGetter;
let setStateProduce: ProduceSetter;
let setStateRaw: RawSetter;
let updateSessionStatusFn: StatusUpdater;
let applyShutdownFieldsFn: ShutdownUpdater;
let removeConfirmedSession: (id: string) => void;
let isSessionInitializingFn: InitChecker;
let hasCompletedReadyFn: InitChecker;
let isLocallyStoppingFn: StopOwnerCheck;
let shouldRetainNegativeKvFn: NegativeKvGuard;
let setAuthExpiredFn: AuthExpiredSetter;
let applyMetricsUpdateFn: MetricsUpdater;
let applyManagedReleaseBatchFn: (status: 'current' | 'upgrading' | 'update_pending' | undefined, needsUpgrade: boolean | undefined, progress?: ManagedReleaseProgress, target?: string) => void;

export function registerPollingDeps(deps: {
  getState: StateGetter;
  setStateProduce: ProduceSetter;
  setStateRaw: RawSetter;
  updateSessionStatus: StatusUpdater;
  applyShutdownFields: ShutdownUpdater;
  removeConfirmedSession: (id: string) => void;
  isSessionInitializing: InitChecker;
  hasCompletedReady: InitChecker;
  isLocallyStopping: StopOwnerCheck;
  shouldRetainNegativeKv: NegativeKvGuard;
  setAuthExpired: AuthExpiredSetter;
  applyMetricsUpdate: MetricsUpdater;
  applyManagedReleaseBatch: (status: 'current' | 'upgrading' | 'update_pending' | undefined, needsUpgrade: boolean | undefined, progress?: ManagedReleaseProgress, target?: string) => void;
}): void {
  getState = deps.getState;
  setStateProduce = deps.setStateProduce;
  setStateRaw = deps.setStateRaw;
  updateSessionStatusFn = deps.updateSessionStatus;
  applyShutdownFieldsFn = deps.applyShutdownFields;
  removeConfirmedSession = deps.removeConfirmedSession;
  isSessionInitializingFn = deps.isSessionInitializing;
  hasCompletedReadyFn = deps.hasCompletedReady;
  isLocallyStoppingFn = deps.isLocallyStopping;
  shouldRetainNegativeKvFn = deps.shouldRetainNegativeKv;
  setAuthExpiredFn = deps.setAuthExpired;
  applyMetricsUpdateFn = deps.applyMetricsUpdate;
  applyManagedReleaseBatchFn = deps.applyManagedReleaseBatch;
}

// ============================================================================
// Startup guard - protect recently-started sessions from delayed 'stopped'
// ============================================================================

/** Timestamp when each session first reached 'running' status. */
const sessionStartedAt = new Map<string, number>();

/** How long to protect a session from delayed 'stopped' after it starts running. */
const STARTUP_GUARD_MS = 3 * 60 * 1000; // 3 minutes

/** Record that a session started running (called from status update path). */
export function markSessionStarted(sessionId: string): void {
  if (!sessionStartedAt.has(sessionId)) {
    sessionStartedAt.set(sessionId, Date.now());
  }
}

/** Clear the startup guard for a session (called on dispose/manual stop). */
export function clearSessionStartedGuard(sessionId: string): void {
  sessionStartedAt.delete(sessionId);
}

/** Check if a session is within the startup protection window. */
export function isWithinStartupGuard(sessionId: string): boolean {
  const startedAt = sessionStartedAt.get(sessionId);
  if (!startedAt) return false;
  if (Date.now() - startedAt < STARTUP_GUARD_MS) return true;
  // Guard expired - clean up
  sessionStartedAt.delete(sessionId);
  return false;
}

/** Test-only: clear process-local startup guards between cases. */
export function resetStartupGuards(): void {
  sessionStartedAt.clear();
}

// ============================================================================
// Consecutive-miss tracking
// ============================================================================

export const sessionMissCounters = new Map<string, number>();
const acceptedDeletes = new Map<string, { generation?: number; revision?: number }>();

export function noteAcceptedDelete(id: string, generation: number | undefined, revision: number | undefined): void {
  acceptedDeletes.set(id, { generation, revision });
  sessionMissCounters.delete(id);
}

export function hasAcceptedDelete(session: SessionWithStatus): boolean {
  const accepted = acceptedDeletes.get(session.id);
  if (!accepted) return false;
  if (accepted.generation === session.generation) return true;
  acceptedDeletes.delete(session.id);
  return false;
}

/** A repeated pre-command row has not taken ownership of an accepted Delete. */
export function reconcileAcceptedDelete(id: string, incoming: { generation?: number; revision?: number }): void {
  const accepted = acceptedDeletes.get(id);
  if (!accepted || incoming.generation === undefined || incoming.revision === undefined) return;
  if (incoming.generation !== accepted.generation || incoming.revision > (accepted.revision ?? -1)) {
    clearAcceptedDelete(id);
  }
}

export function clearAcceptedDelete(id: string): void {
  acceptedDeletes.delete(id);
}

// ============================================================================
// Recursive poll handle
// ============================================================================

const SHUTDOWN_POLL_MS = 1_000;
let nextPollAt = 0;
let sessionListPollTimeout: ReturnType<typeof setTimeout> | null = null;
let pollingActive = false;
let sessionDropdownOpen = false;
let visibilityListenerInstalled = false;
let pollInFlight: Promise<void> | null = null;
let pollRevision = 0;
let catalogRevision = 0;
let availabilityReadVersion = 0;
const [sessionStatusUnavailable, setSessionStatusUnavailable] = createSignal(false);
// A successful batch confirms only the samples it actually supplied and we accepted.
const [completedStatusReadVersion, setCompletedStatusReadVersion] = createSignal(0);
export { sessionStatusUnavailable, completedStatusReadVersion };

/** Catalog and status reads share availability ordering, not lifecycle authority. */
export function beginSessionStatusRead() {
  const version = ++availabilityReadVersion;
  return {
    version,
    reportAvailability(unavailable: boolean): boolean {
      if (version !== availabilityReadVersion) return false;
      setSessionStatusUnavailable(unavailable);
      setCompletedStatusReadVersion(version);
      return true;
    },
  };
}

/** Page-local request ordering, not a cached session list. */
export function getSessionCatalogRevision(): number {
  return catalogRevision;
}

/** An accepted catalog mutation supersedes older batch absence evidence. */
export function invalidateSessionStatusReads(): void {
  catalogRevision++;
}

// ============================================================================
// refreshSessionStatuses
// ============================================================================

const ANCILLARY_CHECK_INTERVAL_MS = 5 * 60 * 1000;
let lastAncillaryCheckAt = 0;
let ancillaryCheckInFlight: Promise<void> | null = null;

/** Test-only: clear the ancillary probe window and in-flight request. */
export function resetManagedCheckState(): void {
  lastAncillaryCheckAt = 0;
  ancillaryCheckInFlight = null;
}

export function refreshSessionAncillaryStatus({ afterCurrent = false } = {}): Promise<void> {
  if (ancillaryCheckInFlight) {
    if (!afterCurrent) return ancillaryCheckInFlight;
    // A read started before retry settled cannot confirm its outcome.
    return ancillaryCheckInFlight.catch(() => undefined).then(() => refreshSessionAncillaryStatus());
  }
  ancillaryCheckInFlight = api.getSessionAncillaryStatus().then((response) => {
    lastAncillaryCheckAt = Date.now();
    setStateRaw('maxSessions', response.maxSessions);
    if (response.storageStats) updateStatsFromBatch(response.storageStats);
    if (response.usage) setUsageState(response.usage.monthlySeconds, response.usage.monthlyQuotaSeconds);
    if (response.managedReleaseStatus === undefined) {
      setStateRaw('managedReleaseStatus', null);
      setStateRaw('managedReleaseProgress', null);
    }
    setStateRaw('managedReleaseBlockedReason', response.managedReleaseStatus === 'update_pending'
      ? response.managedReleaseBlockedReason ?? null : null);
    applyManagedReleaseBatchFn(response.managedReleaseStatus, response.preseedNeedsUpgrade, response.managedReleaseProgress, response.preseedUpgradeTarget);
    setStateRaw('bucketMigrating', response.bucketMigrating === true);
    setStateRaw('bucketMigrationPending', response.bucketMigrationPending === true);
    setStateRaw('bucketMigrationHaltedAt', response.bucketMigrationHaltedAt ?? null);
    setStateRaw('bucketMigrationPercent', response.bucketMigrationPercent ?? null);
  }).finally(() => { ancillaryCheckInFlight = null; });
  return ancillaryCheckInFlight;
}

/**
 * Lightweight status refresh - only fetches batch-status and updates
 * existing session statuses in-place. Does NOT replace the sessions
 * array or set loading state, so the dashboard doesn't flicker.
 * Storage stats are refreshed separately through the ancillary endpoint.
 */
export function refreshSessionStatuses(forceManagedReleaseCheck = false): Promise<void> {
  if (pollInFlight) {
    if (pollRevision !== catalogRevision) return pollInFlight.then(() => refreshSessionStatuses(forceManagedReleaseCheck));
    if (forceManagedReleaseCheck) void refreshSessionAncillaryStatus().catch(() => undefined);
    return pollInFlight;
  }
  pollRevision = catalogRevision;
  pollInFlight = refreshSessionStatusesOnce(forceManagedReleaseCheck).finally(() => { pollInFlight = null; });
  return pollInFlight;
}

async function refreshSessionStatusesOnce(forceManagedReleaseCheck: boolean): Promise<void> {
  const requestedCatalogRevision = catalogRevision;
  const { version, reportAvailability } = beginSessionStatusRead();
  try {
    const state = getState();
    const batchResponse = await api.getBatchSessionStatus();
    const batchStatuses = batchResponse.statuses;
    const ancillaryDue = forceManagedReleaseCheck
      || state.managedReleaseStatus === 'upgrading'
      || state.managedReleaseStatus === 'update_pending'
      || state.bucketMigrating
      || state.bucketMigrationPending
      || Date.now() - lastAncillaryCheckAt >= ANCILLARY_CHECK_INTERVAL_MS;
    if (ancillaryDue) void refreshSessionAncillaryStatus().catch(() => undefined);
    if (requestedCatalogRevision !== catalogRevision) return;
    reportAvailability(false);

    // Consecutive-miss tracking: only remove sessions after SESSION_REMOVAL_MISSES misses.
    // A completed Ready may still retain workspace ownership. Count its
    // omissions separately so hiding its card cannot accelerate disposal.
    const removedIds: string[] = [];
    for (const [index, session] of state.sessions.entries()) {
      if (!batchStatuses[session.id]) {
        const retainWorkspace = !session.pendingDelete && !hasAcceptedDelete(session) && shouldRetainNegativeKvFn(session.id);
        if (retainWorkspace) {
          sessionMissCounters.delete(session.id);
          if (hasCompletedReadyFn(session.id) && (session.cardMisses ?? 0) < SESSION_REMOVAL_MISSES) {
            setStateRaw('sessions', index, 'cardMisses', (session.cardMisses ?? 0) + 1);
          }
          continue;
        }
        const count = (sessionMissCounters.get(session.id) || 0) + 1;
        sessionMissCounters.set(session.id, count);
        if (count >= SESSION_REMOVAL_MISSES) removedIds.push(session.id);
      } else {
        sessionMissCounters.delete(session.id);
      }
    }
    if (removedIds.length > 0) {
      invalidateSessionStatusReads();
      for (const id of removedIds) removeConfirmedSession(id);
    }
    for (const session of getState().sessions) {
      const remote = batchStatuses[session.id];
      if (!remote) continue;

      const currentProjection = {
        lifecycle: (session.lifecycle ?? (session.status === 'error' ? 'running' : session.status)) as BackendLifecycle,
        generation: session.generation,
        revision: session.revision,
      };
      const incomingProjection = {
        lifecycle: remote.status as BackendLifecycle,
        generation: remote.generation,
        revision: remote.revision,
      };
      const ordered = applyOrderedProjection(currentProjection, incomingProjection);
      if (ordered !== incomingProjection) continue;

      // Propagate durable fields from batch-status. Terminal connectivity is
      // device-local and is never overwritten by a backend projection.
      const idx = getState().sessions.findIndex(s => s.id === session.id);
      if (idx !== -1) {
        if (session.cardMisses) setStateRaw('sessions', idx, 'cardMisses', undefined);
        if (remote.piSurface !== undefined) setStateRaw('sessions', idx, 'piSurface', remote.piSurface);
        if (remote.lastActiveAt) setStateRaw('sessions', idx, 'lastActiveAt', remote.lastActiveAt);
        if (remote.lastStartedAt) setStateRaw('sessions', idx, 'lastStartedAt', remote.lastStartedAt);
        if (remote.restoreRepoCount !== undefined) setStateRaw('sessions', idx, 'restoreRepoCount', remote.restoreRepoCount);
        if (remote.transcriptBytes !== undefined) setStateRaw('sessions', idx, 'transcriptBytes', remote.transcriptBytes ?? undefined);
        setStateRaw('sessions', idx, 'startupStage', remote.startupStage);
        if (remote.editorReady !== undefined) setStateRaw('sessions', idx, 'editorReady', remote.editorReady);
        setStateRaw('sessions', idx, 'editorReadyError', remote.editorReadyError === true);
      }

      if (remote.metrics) {
        setStateProduce((s: SessionState) => {
          applyMetricsUpdateFn(s.sessionMetrics, session.id, remote.metrics!, version, remote.generation);
        });
      }

      // Guard 1: Only the local Stop poll owns termination; persisted stopping
      // can accept a newer D1 stopped projection.
      if (isLocallyStoppingFn(session.id, remote)) continue;

      // Keep startup's local presentation, but record accepted D1 authority so
      // a delayed Ready cannot override a stop or a replacement already seen.
      if (session.status === 'initializing' || isSessionInitializingFn(session.id)) {
        if (remote.generation !== undefined && remote.revision !== undefined) {
          batch(() => {
            setStateRaw('sessions', idx, { lifecycle: remote.lifecycle ?? remote.status,
              generation: remote.generation, revision: remote.revision, effectivePiSurface: remote.effectivePiSurface });
            applyShutdownFieldsFn(idx, remote);
          });
        }
        continue;
      }

      // Legacy unordered negatives cannot override local transport ownership.
      // After the startup guard, an accepted generation/revision-fenced D1
      // stop must not be vetoed by a lingering socket/retry loop.
      if (remote.status === 'stopped' && session.status !== 'stopping'
        && (remote.generation === undefined || remote.revision === undefined
          || (isWithinStartupGuard(session.id) && !isShutdownInProgress(session.shutdownPhase)
            && remote.shutdownPhase !== 'memory-not-merged'))
        && shouldRetainNegativeKvFn(session.id)) continue;

      // Apply the ordered D1 lifecycle projection. Transport ownership remains
      // local, so uncertainty never disposes mounted terminal/editor state.
      const statusChanged = remote.status !== session.status;
      const settlingStop = remote.status === 'stopped' && !isShutdownInProgress(remote.shutdownPhase)
        && (statusChanged || isShutdownInProgress(session.shutdownPhase));
      batch(() => {
        if (statusChanged) updateSessionStatusFn(session.id, remote.status, remote.shutdownPhase);
        setStateRaw('sessions', idx, 'lifecycle', remote.lifecycle ?? remote.status);
        if (remote.generation !== undefined) {
          setStateRaw('sessions', idx, { generation: remote.generation, effectivePiSurface: remote.effectivePiSurface });
        }
        if (remote.revision !== undefined) setStateRaw('sessions', idx, 'revision', remote.revision);
        if (remote.unreachableDeadlineMs !== undefined) setStateRaw('sessions', idx, 'unreachableDeadlineMs', remote.unreachableDeadlineMs);
        applyShutdownFieldsFn(idx, remote);
        if (settlingStop) terminalStore.disposeSession(session.id);
      });
    }
  } catch (err) {
    // Detect auth expiry: the API helper has started top-level sign-in; stop
    // polling and retain the banner only as a fallback while navigation proceeds.
    if (err instanceof ApiError && err.status === 401) {
      logger.warn('[SessionStore] Auth expired - stopping background polling');
      setAuthExpiredFn(true);
      stopSessionListPolling();
      return;
    }
    // A failed read says nothing about workload state. Superseded reads also
    // cannot replace the availability of the latest catalog/status request.
    if (requestedCatalogRevision === catalogRevision) reportAvailability(true);
  }
}

// ============================================================================
// start / stop polling
// ============================================================================

function transitioning(): boolean {
  const state = getState();
  return sessionDropdownOpen || state.sessions.some((session) => session.status === 'initializing' || session.status === 'starting'
    || session.status === 'unreachable' || session.status === 'stopping' || isShutdownInProgress(session.shutdownPhase)
    || (hasAcceptedDelete(session) && !sessionStatusUnavailable()))
    || state.managedReleaseStatus === 'upgrading'
    || state.bucketMigrating
    || state.bucketMigrationPending;
}

function clearPollTimeout(): void {
  if (sessionListPollTimeout !== null) {
    clearTimeout(sessionListPollTimeout);
    sessionListPollTimeout = null;
  }
}

function pollWithoutOverlap(): Promise<void> {
  return refreshSessionStatuses();
}

function scheduleNextPoll(): void {
  clearPollTimeout();
  if (!pollingActive || document.visibilityState === 'hidden') return;
  const state = getState();
  const observingShutdown = state.sessions.some(session => isShutdownInProgress(session.shutdownPhase)
    || !!state.memoryRetryAttempts?.[session.id]);
  const delay = observingShutdown ? SHUTDOWN_POLL_MS : transitioning() ? SESSION_POLL_TRANSITION_MS : SESSION_POLL_STABLE_MS;
  nextPollAt = performance.now() + delay;
  sessionListPollTimeout = setTimeout(async () => {
    sessionListPollTimeout = null;
    if (!pollingActive || document.visibilityState === 'hidden') return;
    await pollWithoutOverlap();
    scheduleNextPoll();
  }, delay);
}

/** A local Retry needs fast observation even before its acknowledgement arrives. */
export function rescheduleShutdownPolling(): void {
  // If a read owns the cadence, let its settlement choose the next delay.
  if (sessionListPollTimeout !== null && nextPollAt > performance.now() + SHUTDOWN_POLL_MS) scheduleNextPoll();
}

/** Replace the idle timer with a fresh read ordered after the command. */
export function refreshAfterShutdownAccepted(): void {
  invalidateSessionStatusReads();
  clearPollTimeout();
  if (!pollingActive || document.visibilityState === 'hidden') return;
  void refreshSessionStatuses().then(scheduleNextPoll);
}

function handlePollingVisibilityChange(): void {
  clearPollTimeout();
  if (!pollingActive || document.visibilityState === 'hidden') return;
  void pollWithoutOverlap().then(scheduleNextPoll);
}

/** An open session list observes other runtimes, which can shut down between idle reads. */
export function setSessionDropdownPolling(open: boolean): void {
  if (open === sessionDropdownOpen) return;
  sessionDropdownOpen = open;
  if (open) handlePollingVisibilityChange();
  else scheduleNextPoll();
}

export function startSessionListPolling(): void {
  if (pollingActive) return;
  pollingActive = true;
  if (!visibilityListenerInstalled) {
    document.addEventListener('visibilitychange', handlePollingVisibilityChange);
    visibilityListenerInstalled = true;
  }
  scheduleNextPoll();
}

export function stopSessionListPolling(): void {
  pollingActive = false;
  clearPollTimeout();
  if (visibilityListenerInstalled) {
    document.removeEventListener('visibilitychange', handlePollingVisibilityChange);
    visibilityListenerInstalled = false;
  }
}
