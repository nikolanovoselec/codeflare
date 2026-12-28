import type { ActiveWorkspace, SessionWithStatus, ShutdownPhase, TerminalMode } from '../types';

export type BackendLifecycle = 'stopped' | 'starting' | 'running' | 'unreachable' | 'stopping';

export function isVibeSession(session: Pick<SessionWithStatus, 'workspace' | 'effectivePiSurface' | 'piSurface'>): boolean {
  return session.workspace !== 'vscode' && (session.effectivePiSurface ?? session.piSurface) === 'chat';
}

export function isCodeSession(session: Pick<SessionWithStatus, 'workspace' | 'effectivePiSurface' | 'piSurface'>): boolean {
  return session.workspace !== 'vscode' && !isVibeSession(session);
}

/** Opening a picker or having several tabs does not activate a grid. */
export function usesCodeFrame(view: {
  phone: boolean;
  kind: ActiveWorkspace['kind'];
  mode: TerminalMode;
  tiled: boolean;
}): boolean {
  return !view.phone && view.kind === 'session' && (view.mode === 'herdr' || !view.tiled);
}

/** Narrow cards grow when metrics stack or notices wrap. Measure the actual rows. */
export function fitRecentSessions(list: HTMLElement, panel?: HTMLElement): void {
  // Read the rendered layout so rotation and text scaling use the same breakpoint as CSS.
  const paired = list.children.length >= 4 && getComputedStyle(list).display === 'grid';
  const preview = list.children[paired ? 4 : 3];
  if (panel) {
    // Keep creation, MultiView and history in one scroll surface. The viewport
    // max-height from the positioner still wins when the keyboard is open.
    if (!preview) panel.style.removeProperty('--session-picker-height');
    else {
      const top = preview.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop;
      panel.style.setProperty('--session-picker-height', `${top + 42 + panel.clientTop}px`);
    }
    return;
  }
  if (!preview) {
    list.style.removeProperty('--session-preview-height');
    return;
  }
  const rows = preview.getBoundingClientRect().top - list.children[0]!.getBoundingClientRect().top;
  list.style.setProperty('--session-preview-height', `${rows + 42}px`);
}

export function isShutdownInProgress(phase: ShutdownPhase | undefined): boolean {
  return phase !== undefined && phase !== 'memory-not-merged';
}
export function recoveryDeleteFence(session: SessionWithStatus | undefined): string | undefined {
  if (session?.shutdownPhase === 'memory-not-merged' && sessionCardStatus(session) === 'stopped' && session.lifecycle === 'stopped'
    && session.generation !== undefined && session.revision !== undefined) {
    return `${session.generation}:${session.revision}`;
  }
}

export const SESSION_REMOVAL_MISSES = 3;

export function isSessionCardVisible(session: SessionWithStatus): boolean {
  return (session.cardMisses ?? 0) < SESSION_REMOVAL_MISSES;
}

export function sessionCardStatus(session: SessionWithStatus): SessionWithStatus['status'] {
  return session.status === 'running' && session.cardStoppedGeneration !== undefined
    && session.cardStoppedGeneration === session.generation && !isShutdownInProgress(session.shutdownPhase)
    ? 'stopped' : session.status;
}

/** Reopening a live workspace is safe; a stopped session or editor retry needs Start. */
export function seedBlocksResume(session: SessionWithStatus, seed: {
  preseedUpgrading: boolean; managedReleaseStatus: 'current' | 'upgrading' | 'update_pending' | null;
}): boolean {
  if (!seed.preseedUpgrading && seed.managedReleaseStatus !== 'upgrading' && seed.managedReleaseStatus !== 'update_pending') return false;
  const status = sessionCardStatus(session);
  return status === 'stopped' || (session.workspace === 'vscode' && (status === 'error' || session.editorReadyError === true));
}

/** Sort only the card views, never the underlying workspace or MultiView order. */
export function orderedSessionCards(sessions: readonly SessionWithStatus[]): SessionWithStatus[] {
  const timestamp = (value: string | undefined) => value ? Date.parse(value) : NaN;
  const started = (s: SessionWithStatus) => timestamp(s.lastStartedAt) || timestamp(s.createdAt) || 0;
  const activity = (s: SessionWithStatus) => {
    // While restarting, lastActiveAt can still be the previous stop.
    const lastActivity = timestamp(s.lastActiveAt) || timestamp(s.lastAccessedAt) || started(s);
    return Math.max(lastActivity, timestamp(s.lastStartedAt) || 0);
  };
  return sessions.filter(isSessionCardVisible).sort((a, b) => {
    const running = sessionCardStatus(a) === 'running';
    if (running !== (sessionCardStatus(b) === 'running')) return running ? -1 : 1;
    return (running ? started(a) - started(b) : activity(b) - activity(a)) || a.id.localeCompare(b.id);
  });
}

export function canOpenBrowserIde(session: SessionWithStatus): boolean {
  const status = sessionCardStatus(session);
  return session.workspace === 'vscode' && session.editorReady === true && !session.editorReadyError
    && !isShutdownInProgress(session.shutdownPhase) && (status === 'running' || status === 'unreachable');
}

/** Live clone destinations exclude rows retained only for local workspace ownership. */
export function isSessionCloneTarget(session: SessionWithStatus): boolean {
  return isSessionCardVisible(session) && sessionCardStatus(session) === 'running'
    && session.lifecycle !== 'stopping' && !session.shutdownPhase;
}

export interface OrderedProjection {
  lifecycle: BackendLifecycle;
  generation?: number;
  revision?: number;
  editorReady?: boolean;
  incidentDeadlineMs?: number;
  [key: string]: unknown;
}

export interface TerminalPresentation {
  lifecycle: BackendLifecycle;
  label: string;
  color: 'green' | 'blue' | 'yellow' | 'gray';
  mounted: boolean;
  dispose: boolean;
  deadlineExpired?: boolean;
  persistedState?: never;
}

export function terminalPresentation(projection: OrderedProjection, local: { terminalConnected: boolean; nowMs?: number }): TerminalPresentation {
  if (projection.lifecycle === 'running') {
    return { lifecycle: projection.lifecycle, label: local.terminalConnected ? 'ACTIVE' : 'IDLE', color: local.terminalConnected ? 'green' : 'blue', mounted: true, dispose: false };
  }
  if (projection.lifecycle === 'starting' || projection.lifecycle === 'unreachable' || projection.lifecycle === 'stopping') {
    return {
      lifecycle: projection.lifecycle,
      label: projection.lifecycle === 'starting' ? 'STARTING' : projection.lifecycle === 'unreachable' ? 'UNREACHABLE' : 'STOPPING',
      color: 'yellow', mounted: true, dispose: false,
      deadlineExpired: projection.incidentDeadlineMs !== undefined && local.nowMs !== undefined && local.nowMs >= projection.incidentDeadlineMs,
    };
  }
  return { lifecycle: projection.lifecycle, label: projection.lifecycle.toUpperCase(), color: 'gray', mounted: false, dispose: true };
}

const terminalVariants = { green: 'success', blue: 'idle', yellow: 'warning', gray: 'default' } as const;

/** Resolve the dot and its accessible name together. Shutdown has its own live subtitle. */
export function sessionCardIndicator(session: SessionWithStatus, connected: () => boolean) {
  if (session.shutdownPhase) {
    return { label: undefined, variant: isShutdownInProgress(session.shutdownPhase) ? 'warning' : 'error' };
  }
  const status = sessionCardStatus(session);
  if (session.workspace === 'vscode') {
    const label = `Session ${status}`;
    if (status === 'error' || session.editorReadyError) return { label, variant: 'error' };
    if (status === 'running' || status === 'unreachable') return { label, variant: session.editorReady ? 'success' : 'default' };
    return { label, variant: status === 'stopped' ? 'default' : 'warning' };
  }
  if (status === 'error' || status === 'initializing') {
    return { label: status.toUpperCase(), variant: status === 'error' ? 'error' : 'warning' };
  }
  const { label, color } = terminalPresentation({ lifecycle: status }, { terminalConnected: status === 'running' && connected() });
  return { label, variant: terminalVariants[color] };
}

export function vscodePresentation(projection: OrderedProjection, local: { transportReachable: boolean }) {
  const stopped = projection.lifecycle === 'stopped';
  return {
    indicator: projection.lifecycle === 'starting' ? 'yellow' : stopped ? 'gray' : 'green',
    mounted: !stopped,
    connectivityNotice: { visible: projection.lifecycle === 'unreachable' || !local.transportReachable, role: 'status' },
  };
}

export function applyOrderedProjection(current: OrderedProjection, incoming: OrderedProjection): OrderedProjection {
  if (current.generation !== undefined && incoming.generation !== undefined) {
    if (incoming.generation < current.generation) return current;
    if (incoming.generation === current.generation
      && current.revision !== undefined
      && incoming.revision !== undefined
      && incoming.revision < current.revision) return current;
  }
  return incoming;
}

/** Lifecycle states whose workspace remains mounted and selectable. */
export function isMountedLifecycle(lifecycle: BackendLifecycle): boolean {
  return lifecycle !== 'stopped';
}

export function applyStatusFailure<T extends OrderedProjection>(current: T, _error: unknown): T & { mounted: true; statusUnavailable: true } {
  return { ...current, mounted: true, statusUnavailable: true };
}
