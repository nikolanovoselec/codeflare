import { preloadPiClient } from './preloadPiClient';
import { type Component, createSignal, createMemo, createEffect, createTrackedEffect, createRoot, flush, mapArray, onSettled, onCleanup, For, Show, runWithOwner, untrack, type Signal } from 'solid-js';
import Header from './Header';
import GuidedTourHost from './tours/GuidedTourHost';
import { OperatorTourContext } from './tours/OperatorTours';
import { createGuidedTours } from '../lib/guided-tours/controller';
import type { TourId } from '../lib/guided-tours/catalogue';
import { githubStore } from '../stores/github';
import TerminalArea from './TerminalArea';
import PiWebChat, { type ChatAttachmentBudget, type ChatConversationAction, type ChatPanelSize } from './PiWebChat';
import PiWebSwitchControls from './PiWebSwitchControls';
import ScrambleText from './ScrambleText';
import { createPiWebSurface, isPiWebSwitchPending } from '../hooks/usePiWebSurface';
import type { PiWebStatus } from '../api/pi-web';
import { canChoosePiSurface, isPiWebSession } from '../lib/pi-web-session';
import { createMigrationRetry, MigrationRetryNotice } from './MigrationRetryNotice';
import SettingsPanel from './SettingsPanel';
import StoragePanel from './StoragePanel';
import SplashCursor from './SplashCursor';
import '../styles/layout.css';
import '../styles/session-status-label.css';
import { sessionStore, isAtUsageQuota, getUsageWarningLevel, getDismissedQuotaLevel, setDismissedQuotaLevel } from '../stores/session';
import { isStartingChatClone } from '../stores/clone-attempts';
import { clearVibeStartWarning, getVibeStartWarning, withVibeStartWarning } from '../stores/vibe-start-warnings';
import { terminalStore, reconnectDisconnectedTerminals, reconnectOnVisibilityReturn, scheduleDisconnect, cancelScheduledDisconnect } from '../stores/terminal';
import { terminalWorkspaceStore } from '../stores/terminal-workspace';
import { forceResetKeyboardState, enableVirtualKeyboardOverlay, getKeyboardHeight, isMobile, isTouchDevice, isSamsungBrowser, cleanupDebugOverlay } from '../lib/mobile';
import { logger } from '../lib/logger';
import { loadSplashCursorEnabled, saveSplashCursorEnabled } from '../lib/settings';
import { resolveTerminalMode, type TileLayout, type AgentType, type TabConfig, type SessionWithStatus, type PiSurface, type VisibleTerminalPane } from '../types';
import { VIEW_TRANSITION_DURATION_MS, DASHBOARD_WS_DISCONNECT_DELAY_MS, SESSION_ID_RE } from '../lib/constants';
import { startVaultReadinessProbe, probeVaultReady } from '../lib/vault-readiness';
import { DEFAULT_VAULT_PREWARM_TIMEOUT_MS, startVaultPrewarm, type VaultPrewarmStatus } from '../lib/vault-prewarm';
import { checkVaultKeyRecoverable } from '../lib/vault-local-readiness';
import VaultButton, { type VaultButtonStatus } from './VaultButton';
import { requestBrowserStoragePersistence } from '../lib/browser-storage-persistence';
import { dashboardPath, parseSessionPath, sessionPath } from '../lib/session-path';
import { createBrowserIdeWindowOpener } from '../lib/browser-ide-window';
import { canOpenBrowserIde, isMountedLifecycle, isSessionCardVisible, isShutdownInProgress, isVibeSession, sessionCardStatus, usesCodeFrame } from '../lib/session-presentation';
import { SessionPresence, terminalIdForSession, type PresenceSource } from '../lib/session-presence';
import { cloudflareRetryMessage, parseCloudflareReturn, type CloudflareReturnOutcome } from '../lib/cloudflare-oauth-return';

type ViewState = 'dashboard' | 'expanding' | 'terminal' | 'collapsing';

const BROWSER_IDE_POPUP_BLOCKED_ERROR = 'Browser blocked the Browser IDE window. Allow pop-ups and try again.';
const BROWSER_IDE_INVALID_SESSION_ERROR = 'Browser IDE could not open because the session ID is invalid.';

export function clearPrewarmingVaultStatus(
  statuses: Record<string, VaultPrewarmStatus>,
  sessionId: string,
): Record<string, VaultPrewarmStatus> {
  if (statuses[sessionId] !== 'prewarming') return statuses;
  const next = { ...statuses };
  delete next[sessionId];
  return next;
}

function pruneNonRunningSessionState<T>(
  state: Record<string, T>,
  runningSessionIds: ReadonlySet<string>,
): Record<string, T> {
  const stoppedSessionIds = Object.keys(state).filter((sessionId) => !runningSessionIds.has(sessionId));
  if (stoppedSessionIds.length === 0) return state;
  const next = { ...state };
  for (const sessionId of stoppedSessionIds) delete next[sessionId];
  return next;
}

interface LayoutProps {
  onStorageEntry?: () => Promise<boolean>;
  userName?: string;
  userRole?: 'admin' | 'user';
  userSubscriptionTier?: import('../types').SubscriptionTier;
  onboardingActive?: boolean;
  enterpriseMode?: boolean;
  usageOpen?: boolean;
  mcpReturnOutcome?: import('../lib/mcp-portal-recovery').McpReturnOutcome;
}

/**
 * Main Layout component
 *
 * Structure:
 * +------------------------------------------------------------------+
 * | HEADER (48px)                                                     |
 * +------------------------------------------------------------------+
 * | MAIN CONTENT                                                      |
 * |                                                                   |
 * +------------------------------------------------------------------+
 */
const Layout: Component<LayoutProps> = (props) => {
  const openBrowserIdeWindow = createBrowserIdeWindowOpener();
  const [tourRouteReady, setTourRouteReady] = createSignal(false);
  const [editorTourSession, setEditorTourSession] = createSignal<string | undefined>(undefined, { equals: false });
  const usageWarning = () => getUsageWarningLevel();
  const [terminalError, setTerminalError] = createSignal<string | null>(null);
  const activeVibeStartError = () => {
    const session = sessionStore.getActiveSession();
    return session ? getVibeStartWarning(session.id) : undefined;
  };
  const startWithVibeWarning = (id: string, surface?: PiSurface, freshChat = false, warn = surface === 'chat') => {
    const start = () => freshChat ? sessionStore.startSession(id, 'chat', true)
      : surface ? sessionStore.startSession(id, surface) : sessionStore.startSession(id);
    return warn ? withVibeStartWarning(id, start, () => sessionStore.error) : start();
  };
  const migrationRetry = createMigrationRetry();
  const [isSettingsOpen, setIsSettingsOpen] = createSignal(false);
  const [vibeEnterSends, setVibeEnterSends] = createSignal<boolean | undefined>(undefined);
  const [fullScreenSessions, setFullScreenSessions] = createSignal(false);
  const [splashCursorEnabled, setSplashCursorEnabled] = createSignal(loadSplashCursorEnabled());
  const splashCursorPreference = {
    enabled: splashCursorEnabled,
    setEnabled(enabled: boolean) {
      saveSplashCursorEnabled(enabled);
      setSplashCursorEnabled(enabled);
    },
  };
  const [cloudflareReturn, setCloudflareReturn] = createSignal<CloudflareReturnOutcome>();
  let workspaceRef!: HTMLDivElement;
  const [storageAnchor, setStorageAnchor] = createSignal<HTMLButtonElement>();
  const [showTilingOverlay, setShowTilingOverlay] = createSignal(false);
  const [viewState, setViewState] = createSignal<ViewState>('dashboard');
  const [startupSurface, setStartupSurface] = createSignal<{ id: string; surface: PiSurface; stoppedGeneration?: number }>();
  const piSurfaceAllowed = () => sessionStore.allowedAgents?.includes('pi') ?? true;
  const selectStartupSurface = (session: SessionWithStatus, requestedSurface?: PiSurface) => {
    // Picker visibility limits choices, not the Host default for an existing Classic Pi workspace.
    const surface = requestedSurface ?? (isPiWebSession(session) && piSurfaceAllowed() ? 'terminal' : undefined);
    const selection = surface ? { id: session.id, surface, stoppedGeneration: sessionCardStatus(session) === 'stopped' ? session.generation : undefined } : undefined;
    setStartupSurface(selection);
    if (selection?.surface === 'chat' && !document.hidden) void preloadPiClient();
    return () => setStartupSurface(current => current === selection ? undefined : current);
  };
  type ChatFrame = {
    scope: ReturnType<typeof createPiWebSurface>; id: string; generation: number; url: string; requestId?: string;
    connection: Signal<boolean>;
  };
  type RetainedChat = { frame: ChatFrame; status: PiWebStatus };
  type FreshChatStart = NonNullable<typeof sessionStore.freshChatStart>;
  let pageHiddenChatStart: FreshChatStart | undefined;
  const [retainedChats, setRetainedChats] = createSignal<RetainedChat[]>([]);
  const interruptedChat = new Map<string, { generation: number; requestId: string; submitting?: ChatFrame['scope'] }>();
  const matchesInterruptedChat = (id: string, generation: number, status: PiWebStatus) => {
    const interrupted = interruptedChat.get(id);
    return interrupted?.generation === generation && interrupted.requestId === status.requestId
      && status.target === 'chat' && (isPiWebSwitchPending(status) || status.phase === 'complete');
  };
  // Recovery belongs to the running identity, not its observer or iframe.
  const chatRecovery = new Map<string, { generation: number; writers: Map<string, { attempts: number; denied: boolean }>;
    frames: Map<string, ChatAttachmentBudget> }>();
  const recoveryFor = (id: string, generation: number) => {
    const previous = chatRecovery.get(id);
    if (previous?.generation === generation) return previous;
    const next = { generation, writers: new Map<string, { attempts: number; denied: boolean }>(),
      frames: new Map<string, ChatAttachmentBudget>() };
    chatRecovery.set(id, next);
    return next;
  };
  const forgetChat = (id: string) => {
    interruptedChat.delete(id);
    chatRecovery.delete(id);
    setRetainedChats(entries => entries.filter(entry => entry.frame.id !== id));
  };
  type RetainedTerminal = { pane: VisibleTerminalPane; generation: number; awaitingKillExit: boolean };
  const [retainedTerminal, setRetainedTerminal] = createSignal<RetainedTerminal>();
  // Stop/delete can follow parking in the same event, before the next render.
  let parkedTerminal: RetainedTerminal | undefined;
  const clearRetainedTerminal = () => {
    const pane = parkedTerminal?.pane;
    if (!pane) return;
    terminalStore.setParked(pane.sessionId, pane.terminalId, false);
    parkedTerminal = undefined;
    setRetainedTerminal(undefined);
  };
  // A logout navigation can place this document in the browser's back/forward cache.
  // Do not carry parked surfaces into that cached document.
  const discardParkedSurfaces = () => {
    pageHiddenChatStart = sessionStore.freshChatStart;
    interruptedChat.clear();
    setRetainedChats([]);
    clearRetainedTerminal();
  };
  onSettled(() => {
    window.addEventListener('pagehide', discardParkedSurfaces);
    return () => {
      window.removeEventListener('pagehide', discardParkedSurfaces);
      clearRetainedTerminal();
    };
  });
  const showTerminal = createMemo(() => viewState() === 'terminal' || viewState() === 'expanding');
  // Samsung temporarily deactivates the terminal on resume. This is not a
  // navigation: keep the header anchor and the same Storage listing mounted.
  const [resettingBehindStorage, setResettingBehindStorage] = createSignal(false);
  let resumeTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelResume = () => {
    clearTimeout(resumeTimer);
    resumeTimer = undefined;
    setResettingBehindStorage(false);
  };
  onCleanup(() => clearTimeout(resumeTimer));
  const showDashboard = createMemo(() => !resettingBehindStorage() && (viewState() === 'dashboard' || viewState() === 'collapsing'));

  // Storage belongs to the session header, including when Back opens Dashboard.
  createEffect(showDashboard, dashboard => {
    if (dashboard) setStorageAnchor(undefined);
  });

  // A Ready receipt keeps the local row running through Open, even when
  // the ordered catalog has already retired that launch. Never attach its
  // startup screen to a replacement generation or restart it on a 409.
  const retiredChatStart = createMemo(() => {
    const session = showTerminal() && sessionStore.getActiveSession();
    if (!session || !isPiWebSession(session) || !sessionStore.isSessionInitializing(session.id)) return;
    const progress = sessionStore.getInitProgressForSession(session.id);
    const ready = progress?.readyGeneration;
    const requested = startupSurface();
    const surface = progress?.effectivePiSurface ?? (requested?.id === session.id ? requested.surface : session.piSurface);
    if (surface !== 'chat' || ready === undefined || session.generation === undefined) return;
    if (session.generation > ready || (session.generation === ready && sessionCardStatus(session) === 'stopped')) return session.id;
  });

  const piWebSession = () => {
    if (retiredChatStart()) return undefined;
    if (!piSurfaceAllowed()) return undefined;
    if (!showTerminal()) {
      const terminal = retainedTerminal();
      const entries = retainedChats();
      const retained = terminal ? { id: terminal.pane.sessionId, generation: terminal.generation } : entries[entries.length - 1]?.frame;
      return retained && sessionStore.sessions.find(session => session.id === retained.id && session.generation === retained.generation
        && session.status === 'running' && session.lifecycle !== 'stopping' && isPiWebSession(session));
    }
    const session = sessionStore.getActiveSession();
    const startup = startupSurface();
    if (startup?.id === session?.id && startup?.stoppedGeneration !== undefined
      && (session?.generation ?? 0) <= startup.stoppedGeneration) return undefined;
    if (terminalWorkspaceStore.getActiveWorkspace().kind !== 'multiview'
      && session && SESSION_ID_RE.test(session.id) && isPiWebSession(session) && session.lifecycle !== 'stopping'
      && (session.status === 'running' || session.status === 'unreachable' || session.status === 'starting'
        || (session.status === 'initializing' && session.lifecycle !== 'stopped'))) return session;
    return undefined;
  };
  // Track identity independently of metrics, PTY readiness and D1 revision churn.
  const piWebSid = createMemo(() => piWebSession()?.id);
  const piWebGeneration = createMemo(() => piWebSession()?.generation);
  // A parked Chat keeps its read-only status observer until evicted. Retaining
  // the observer avoids reapplying the Dashboard's default surface on return.
  type PiObserver = { id: string; generation: number; scope: ChatFrame['scope']; dispose: () => void; frame?: ChatFrame };
  const observers = new Map<string, PiObserver>();
  const startupSubmissions = new Map<ChatFrame['scope'], { id: string; generation: number }>();
  // Single view, the retained frame and a grid slot share one read-only
  // observer per generation. Merely opening a grid never calls select().
  function observePi(id: string, generation: number) {
    const key = `${id}:${generation}`;
    const existing = observers.get(key);
    if (existing) return existing;
    return runWithOwner(null, () => createRoot(dispose => {
      const observer = createPiWebSurface(id, generation, requestId => {
        const record = chatRecovery.get(id);
        const retry = record?.generation === generation ? record.writers.get(requestId) : undefined;
        if (retry) retry.denied = true;
      }, () => {
        if (sessionStore.getInitProgressForSession(id)?.readyGeneration === generation) {
          void sessionStore.refreshSessionStatuses();
        }
      });
      const entry: PiObserver = { id, generation, scope: observer, dispose };
      observers.set(key, entry);
      return entry;
    }));
  }
  const activePi = createMemo(() => {
    const id = piWebSid();
    const generation = piWebGeneration();
    return id && generation && generation > 0 ? observePi(id, generation) : undefined;
  });
  const submittingInterruptedChat = (active: PiObserver) => {
    const interrupted = interruptedChat.get(active.id);
    return interrupted?.generation === active.generation && interrupted.submitting === active.scope && active.scope.mutation();
  };
  createEffect(() => showTerminal() ? activePi() : undefined, active => {
    // The pending command kept this observer alive across navigation, so
    // returning won't trigger its initial read. Recheck without resubmitting.
    if (active && submittingInterruptedChat(active)) void active.scope.refresh();
  });
  const attachmentFor = (owner: PiObserver, status: PiWebStatus): ChatFrame | undefined => {
    if (!status.chatUrl || !(status.surface === 'chat' || status.target === 'chat' && status.phase === 'opening')) return;
    const requestId = status.target === 'chat' && (status.phase === 'opening' || status.phase === 'complete')
      ? status.requestId : undefined;
    if (owner.frame?.url !== status.chatUrl || requestId && requestId !== owner.frame.requestId) {
      owner.frame = { scope: owner.scope, id: owner.id, generation: owner.generation, url: status.chatUrl,
        requestId, connection: createSignal(false) };
    }
    return owner.frame;
  };
  type PiSlot = { pane: VisibleTerminalPane; index: number; owner?: PiObserver; blocked: boolean };
  const multiViewPi = createMemo(() => {
    const members = new Map<string, PiSlot>();
    if (!showTerminal() || terminalWorkspaceStore.getActiveWorkspace().kind !== 'multiview') return members;
    terminalWorkspaceStore.getVisiblePanes().forEach((pane, index) => {
      const session = sessionStore.sessions.find(row => row.id === pane.sessionId);
      if (!session || !isPiWebSession(session)) return;
      const blocked = !piSurfaceAllowed();
      if (blocked && !isVibeSession(session)) return;
      const owner = !blocked && SESSION_ID_RE.test(session.id) && session.generation && session.generation > 0
        && session.lifecycle !== 'stopping' && session.lifecycle !== 'stopped' && session.status !== 'stopping'
        ? observePi(session.id, session.generation) : undefined;
      members.set(session.id, { pane, index, owner, blocked });
    });
    return members;
  });
  // A stale catalog choice cannot grant PTY ownership. Reserve the slot
  // until the host confirms Code or supplies the generation-bound Chat URL.
  type GridChat = { pane: VisibleTerminalPane; index: number; frame?: ChatFrame; status?: PiWebStatus; message: string };
  const multiViewChats = createMemo(() => {
    const chats = new Map<string, GridChat>();
    for (const [id, { pane, index, owner, blocked }] of multiViewPi()) {
      const status = owner?.scope.status();
      if (status?.surface === 'terminal') continue;
      const frame = owner && status ? attachmentFor(owner, status) : undefined;
      const message = blocked ? 'Vibe is unavailable under the current workspace policy.'
        : owner?.scope.showUnavailable() || status?.phase === 'uncertain' || status?.phase === 'failed'
          ? 'The Pi surface could not be confirmed.' : 'Preparing session…';
      chats.set(id, { pane, index, frame, status, message });
    }
    return chats;
  });
  const piWeb = () => activePi()?.scope;
  const piWebStatus = () => piWeb()?.status();
  createTrackedEffect(() => {
    const entries = retainedChats();
    const sessions = sessionStore.sessions;
    for (const [id, { generation }] of chatRecovery) {
      if (!sessions.some(session => session.id === id && session.generation === generation)) chatRecovery.delete(id);
    }
    for (const [id, { generation }] of interruptedChat) {
      if (!sessions.some(session => session.id === id && session.generation === generation
        && session.status === 'running' && session.lifecycle !== 'stopping')) interruptedChat.delete(id);
    }
    const active = showTerminal() ? sessionStore.getActiveSession() : undefined;
    const valid = entries.filter(({ frame }) => {
      const status = frame.scope.status();
      return status?.surface === 'chat' && status.chatUrl === frame.url
        && (!status.requestId || status.target !== 'chat' || status.requestId === frame.requestId)
        && sessions.some(session => session.id === frame.id && session.generation === frame.generation
          && session.status === 'running' && session.lifecycle !== 'stopping' && isPiWebSession(session));
    });
    const keep = active && !valid.some(({ frame }) => frame.id === active.id && frame.generation === active.generation)
      ? valid.slice(-1) : valid;
    if (keep.length !== entries.length) setRetainedChats(keep);
  });
  createTrackedEffect(() => {
    const keep = new Set(retainedChats().map(entry => entry.frame.scope));
    const active = piWeb();
    if (active) keep.add(active);
    for (const { owner } of multiViewPi().values()) if (owner) keep.add(owner.scope);
    for (const [id, entry] of interruptedChat) {
      const submitting = entry.submitting;
      if (!submitting) continue;
      // Keep only the outstanding network command alive across navigation.
      // Once settled, only the request identity is needed for late publication.
      if (submitting.rejectedSwitchId() === entry.requestId) interruptedChat.delete(id);
      else if (submitting.mutation()) keep.add(submitting);
      else entry.submitting = undefined;
    }
    for (const scope of startupSubmissions.keys()) {
      if (scope.mutation()) keep.add(scope);
      else startupSubmissions.delete(scope);
    }
    for (const [key, owner] of observers) {
      if (!keep.has(owner.scope)) { owner.dispose(); observers.delete(key); }
    }
  });
  onCleanup(() => { for (const owner of observers.values()) owner.dispose(); observers.clear(); });
  const rememberOpenChat = (returningTo?: string) => {
    const grid = multiViewChats();
    if (grid.size) {
      // Outside MultiView the ordinary two-frame retention limit applies.
      // Keep the destination and the focused draft ahead of other members.
      const entries: RetainedChat[] = [];
      for (const { frame, status } of grid.values()) {
        if (frame && status?.surface === 'chat' && !sessionStore.isSessionInitializing(frame.id)) entries.push({ frame, status });
      }
      const focused = [...grid.values()].find(slot => slot.pane.id === terminalWorkspaceStore.getFocusedPaneId());
      const priority = (entry: RetainedChat) => entry.frame.id === returningTo ? 2 : Number(entry.frame === focused?.frame);
      if (entries.length) setRetainedChats(entries.sort((a, b) => priority(a) - priority(b)).slice(-2));
      return;
    }
    const session = piWebSession();
    if (!showTerminal() || session?.status !== 'running' || !session.generation) return;
    const reported = piWebStatus();
    const displayed = displayedPi().surface;
    if (displayed === 'terminal') {
      const scope = piWeb();
      const submitted = scope?.submittedSwitch();
      const requestId = submitted?.target === 'chat' ? submitted.requestId
        : reported?.target === 'chat' && (isPiWebSwitchPending(reported) || reported.phase === 'complete')
          ? reported.requestId : undefined;
      if (requestId) interruptedChat.set(session.id, {
        generation: session.generation, requestId,
        submitting: submitted?.requestId === requestId ? scope : undefined,
      });
    }
    const { frame, status } = shownChatStatus();
    if (displayed === 'chat' && frame && status?.surface === 'chat' && reported?.surface === 'chat'
      && !sessionStore.isSessionInitializing(session.id)) {
      setRetainedChats(entries => [...entries.filter(entry => entry.frame.id !== frame.id), { frame, status }].slice(-2));
    }
  };
  const parkedTerminalPane = createMemo(() => {
    const retained = retainedTerminal();
    if (!retained) return;
    const session = sessionStore.sessions.find(row => row.id === retained.pane.sessionId);
    if (!session || session.generation !== retained.generation) return;
    // Kill publishes local stopping intent before the request settles. Keep
    // the connected pane parked until the ordered catalog confirms exit.
    if (retained.awaitingKillExit) return session.status !== 'stopped' ? retained.pane : undefined;
    if (session.status !== 'running' || session.lifecycle === 'stopping'
      || (isPiWebSession(session) && piWebStatus()?.surface !== 'terminal')) return;
    return retained.pane;
  });
  createEffect(() => !showTerminal() && retainedTerminal() && !parkedTerminalPane(), expired => {
    if (expired) clearRetainedTerminal();
  });
  const rememberOpenTerminal = (awaitingKillExit = false) => {
    const session = sessionStore.getActiveSession();
    const workspace = terminalWorkspaceStore.getActiveWorkspace();
    if (!showTerminal() || workspace.kind !== 'session' || !session?.generation || sessionStore.isSessionInitializing(session.id)
      || (resolveTerminalMode(session.terminalMode) !== 'herdr' && sessionStore.getTilingForSession(session.id)?.enabled)) return;
    if (awaitingKillExit) {
      if (!['running', 'unreachable', 'stopping'].includes(session.status) || showPiWebPanel()) return;
    } else if (session.status !== 'running' || session.lifecycle === 'stopping'
      || (isPiWebSession(session) && piWebStatus()?.surface !== 'terminal')) return;
    const pane = terminalWorkspaceStore.getVisiblePanes().find(row => row.source === 'session' && row.sessionId === session.id);
    if (!pane || terminalStore.getConnectionState(pane.sessionId, pane.terminalId) !== 'connected') return;
    terminalStore.setParked(pane.sessionId, pane.terminalId, true);
    parkedTerminal = { pane, generation: session.generation, awaitingKillExit };
    setRetainedTerminal(parkedTerminal);
  };
  const piWebSwitchingTarget = () => piWeb()?.switchingTarget();
  const modeAvailable = () => canChoosePiSurface(sessionStore.preferences, sessionStore.allowedAgents);
  const selectedStartupSurface = () => {
    const selection = startupSurface();
    return selection?.id === sessionStore.activeSessionId ? selection?.surface : undefined;
  };
  const awaitingChatStart = () => selectedStartupSurface() === 'chat';
  const expectedPiSurface = () => selectedStartupSurface() ?? piWebSession()?.effectivePiSurface ?? piWebSession()?.piSurface;

  const tiledSlotCount = (layout: TileLayout) => {
    if (layout === '4-grid') return 4;
    if (layout === '3-split') return 3;
    return layout === '2-split' ? 2 : 1;
  };

  const renderedClassicTabIds = (session: Pick<SessionWithStatus, 'id' | 'terminalMode'>) => {
    if (resolveTerminalMode(session.terminalMode) !== 'classic') return;
    const terminals = sessionStore.getTerminalsForSession(session.id);
    const tiling = sessionStore.getTilingForSession(session.id);
    if (!terminals || !tiling?.enabled) return;
    const ids = new Set(terminals.tabs.map(tab => tab.id));
    return (sessionStore.getTabOrder(session.id) ?? []).filter(id => ids.has(id)).slice(0, tiledSlotCount(tiling.layout));
  };

  const [chatLoad, setChatLoad] = createSignal<{ frame: ChatFrame; focusPrompt?: () => void }>();
  const [exhaustedChatFrame, setExhaustedChatFrame] = createSignal<ChatFrame>();
  const chatLoadFor = (requestId?: string) => {
    const load = chatLoad();
    return !!load && load.frame.scope === piWeb()
      && (requestId === undefined || load.frame.requestId === requestId);
  };
  const codeAttachment = createMemo<{ scope: ReturnType<typeof piWeb>; requestId: string; terminalId: string } | undefined>(previous => {
    const scope = piWeb();
    const session = piWebSession();
    const status = scope?.status();
    if (!session || status?.phase !== 'complete' || status.target !== 'terminal' || status.surface !== 'terminal' || !status.requestId) return;
    const selected = terminalIdForSession(session);
    const rendered = renderedClassicTabIds(session);
    const terminalId = rendered ? (rendered.includes(selected) ? selected : rendered[0]) : selected;
    if (!terminalId) return;
    return previous?.scope === scope && previous?.requestId === status.requestId && previous.terminalId === terminalId
      ? previous : { scope, requestId: status.requestId, terminalId };
  });
  const [attachedCode, setAttachedCode] = createSignal<NonNullable<ReturnType<typeof codeAttachment>>>();
  const preserveModeFocusOnAttach = () => {
    const attached = attachedCode();
    // The terminal autofocus effect can run more than once for this handoff.
    return !!attached && attached.scope === piWeb() && attached.requestId === piWebStatus()?.requestId
      && !!document.activeElement?.closest('[data-workspace-mode-focus]');
  };
  const prepareCodeAttachment = createMemo(() => {
    const attempt = codeAttachment();
    return attempt && {
      terminalId: attempt.terminalId,
      onAttached: () => {
        if (codeAttachment() !== attempt) return;
        const session = piWebSession();
        if (session && terminalIdForSession(session) !== attempt.terminalId) handleTileClick(attempt.terminalId);
        setAttachedCode(attempt);
      },
    };
  });
  // Rendering and writer admission are separate: keep the previous view until
  // the confirmed destination has finished preparing its browser attachment.
  const displayedPi = createMemo<{ scope: ReturnType<typeof piWeb>; surface?: PiSurface }>(previous => {
    const scope = piWeb();
    const status = scope?.status();
    const active = activePi();
    const resumePreparingChat = active && status && matchesInterruptedChat(active.id, active.generation, status);
    const last = (previous?.scope === scope ? previous?.surface : undefined)
      ?? (resumePreparingChat ? 'terminal' : undefined);
    if (!scope || !status) return { scope, surface: last };
    if (isPiWebSwitchPending(status) && last) return { scope, surface: last };
    if (status.phase === 'complete' && status.requestId && last && status.surface && last !== status.surface) {
      const exhausted = exhaustedChatFrame();
      const canReveal = status.surface === 'chat'
        ? chatLoadFor(status.requestId) || (exhausted?.scope === scope && exhausted.requestId === status.requestId
          && exhausted.url === status.chatUrl)
        : attachedCode() !== undefined && attachedCode() === codeAttachment();
      if (!canReveal) return { scope, surface: last };
    }
    return { scope, surface: status.surface ?? undefined };
  });
  const handoffTarget = () => {
    const status = piWebStatus();
    const shown = displayedPi().surface;
    if (!shown || status?.phase === 'failed' || status?.phase === 'uncertain') return undefined;
    return piWebSwitchingTarget() ?? (isPiWebSwitchPending(status) ? status?.target :
      status?.phase === 'complete' && status.surface !== shown ? status.surface ?? undefined : undefined);
  };
  const switchLoadingWord = () => {
    const target = handoffTarget();
    // Conversation selection isn't a surface switch. A native question must
    // remain interactive while the destination is still opening.
    if (!showTerminal() || !target || target === displayedPi().surface || piWebStatus()?.startupQuestion) return;
    return target === 'chat' ? 'VIBES' : 'TERMINAL';
  };
  const prepareNativeTerminal = () => (handoffTarget() === 'terminal' && piWebStatus()?.surface === 'terminal')
    || (handoffTarget() === 'chat' && displayedPi().surface === 'terminal' && !!piWebStatus()?.startupQuestion);
  const preparePiWebPanel = () => handoffTarget() === 'chat';
  // Keep conditional expressions out of JSX prop getters: a terminal may read
  // them from a leaf effect where the compiler cannot create a branch memo.
  const terminalConnect = () => handoffTarget() ? piWebStatus()?.surface === 'terminal' : undefined;
  const pendingCodeAttachment = () => prepareNativeTerminal() ? prepareCodeAttachment() : undefined;
  const [conversationChange, setConversationChange] = createSignal<{ frame: ChatFrame; action: ChatConversationAction; status: PiWebStatus }>();
  const shownChatStatus = createMemo<{ frame?: ChatFrame; status?: NonNullable<ReturnType<typeof piWebStatus>> }>(previous => {
    const active = activePi();
    const scope = active?.scope;
    const status = piWebStatus();
    const original = conversationChange();
    if (original && original.frame.scope === scope && status?.chatUrl === original.frame.url && isPiWebSwitchPending(status)) {
      return { frame: original.frame, status };
    }
    const frame = active && status && attachmentFor(active, status);
    if (frame) return { frame, status };
    if (previous?.frame?.scope === scope && displayedPi().surface === 'chat'
      && (handoffTarget() === 'terminal' || conversationChange()?.frame.scope === scope && isPiWebSwitchPending(status))) {
      return { frame: previous?.frame, status: previous?.status };
    }
    return {};
  });
  const questionConversationFrame = createMemo<ChatFrame | undefined>(previous => {
    const selected = shownChatStatus().frame;
    return conversationChange() && (piWebStatus()?.startupQuestion || previous === selected) ? selected : undefined;
  });
  const chatFrames = createMemo(() => {
    const active = shownChatStatus().frame;
    const grid = multiViewChats();
    const parked = retainedChats().map(entry => entry.frame).filter(frame => frame.scope !== active?.scope && !grid.has(frame.id));
    // Retain insertion-independent DOM order so changing selection never moves an iframe.
    const outgoing = conversationChange()?.frame;
    const displayed = active ? [...parked.slice(-1), active] : parked;
    for (const { frame } of grid.values()) if (frame) displayed.push(frame);
    if (active && outgoing && outgoing.scope === active.scope && outgoing !== active) displayed.splice(displayed.indexOf(active), 0, outgoing);
    return displayed.sort((a, b) => a.id.localeCompare(b.id) || a.generation - b.generation);
  });
  const reportChatLoad = (frame: ChatFrame, ready: boolean, focusPrompt?: () => void) => {
    if (shownChatStatus().frame !== frame) return;
    if (ready) {
      if (interruptedChat.get(frame.id)?.requestId === frame.requestId) interruptedChat.delete(frame.id);
      setExhaustedChatFrame(previous => previous === frame ? undefined : previous);
    }
    setChatLoad(previous => ready ? { frame, focusPrompt } : previous?.frame === frame ? undefined : previous);
  };
  createEffect(() => {
    const change = conversationChange();
    if (!change) return;
    const status = piWebStatus();
    const selected = shownChatStatus().frame;
    if (change.frame.scope !== piWeb()
      || (status?.requestId !== change.status.requestId && (status?.phase === 'failed' || status?.phase === 'uncertain' || status?.phase === 'cancelled'))
      || (selected && selected.url !== change.frame.url && (chatLoad()?.frame === selected || exhaustedChatFrame() === selected))) {
      return change;
    }
  }, completed => {
    if (completed) setConversationChange(current => current === completed ? undefined : current);
  });
  const chatOpenReady = () => !!chatLoad() && chatLoad()?.frame === shownChatStatus().frame
    && piWebStatus()?.surface === 'chat' && !piWebStatus()?.startupQuestion;
  const freshChatOpen = createMemo<{ start: FreshChatStart; frame?: ChatFrame; blocked: boolean } | undefined>(previous => {
    const start = sessionStore.freshChatStart;
    if (!start) return;
    const prior = previous?.start === start ? previous : undefined;
    if (prior?.blocked) return prior;
    const selected = shownChatStatus().frame;
    const frame = selected?.id === start.id && selected.generation === start.generation ? selected : undefined;
    const active = activePi();
    const ownScope = active?.id === start.id && active.generation === start.generation;
    const status = ownScope ? piWebStatus() : undefined;
    // Pin the first attachment of this launch, not a later replacement, retry or handoff.
    const blocked = !!((prior?.frame && prior.frame !== frame) || (ownScope && (status?.startupQuestion
      || piWebSwitchingTarget() || status?.surface === 'terminal'
      || (status && status.phase !== 'opening' && status.phase !== 'complete' && status.phase !== 'active'))));
    return { start, frame, blocked };
  });
  const unavailableVibe = () => {
    const session = sessionStore.getActiveSession();
    return !piSurfaceAllowed() && isPiWebSession(session)
      && session?.effectivePiSurface === 'chat'
      && session.status === 'running' && (session.lifecycle === undefined || session.lifecycle === 'running');
  };
  const showPiWebPanel = createMemo(() => {
    if (unavailableVibe()) return true;
    const status = piWebStatus();
    const displayed = displayedPi().surface;
    if (displayed) return displayed === 'chat' || !!status?.startupQuestion;
    // A boot response without a writer or a Chat target is not a Vibe handoff.
    if (expectedPiSurface() === 'terminal' && status?.target !== 'chat') return false;
    if (status) return status.surface !== 'terminal' && !(status.phase === 'failed' && status.target === 'terminal' && status.surface === null);
    return expectedPiSurface() === 'chat' || (!!piWeb() && piWebSession()?.status === 'running'
      && (!piWeb()?.unavailable() || !!piWeb()?.mutation() || !!piWeb()?.canRetry()));
  });
  createEffect(() => {
    const opening = selectedStartupSurface();
    const id = piWebSid();
    if (opening && piWebStatus()?.surface && (!id || !sessionStore.isSessionInitializing(id))) {
      return startupSurface();
    }
  }, completed => {
    if (completed) setStartupSurface(current => current === completed ? undefined : current);
  });
  const [chatPanelSizes, setChatPanelSizes] = createSignal(new Map<ChatFrame, ChatPanelSize>());
  const activeChatPanelSize = () => {
    const frame = shownChatStatus().frame;
    return frame && chatPanelSizes().get(frame);
  };
  const reportChatPanelSize = (frame: ChatFrame, size?: ChatPanelSize) => setChatPanelSizes(current => {
    if (!size && !current.has(frame)) return current;
    const next = new Map(current);
    if (size) next.set(frame, size);
    else next.delete(frame);
    return next;
  });
  const showOpenChatPanel = createMemo(() => {
    const id = piWebSid();
    return !!id && showTerminal() && showPiWebPanel() && displayedPi().surface === 'chat'
      && !!shownChatStatus().frame && !sessionStore.isSessionInitializing(id);
  });
  const activeChatCompactHeight = () => showOpenChatPanel() ? activeChatPanelSize()?.compactHeight : undefined;
  const fullScreenWorkspace = () => showTerminal() && !isMobile() && fullScreenSessions();
  // Share the populated Chat frame, never a retained conversation's compact height.
  const framedWorkspace = createMemo(() => {
    if (fullScreenWorkspace()) return false;
    if (showOpenChatPanel()) return true;
    if (!showTerminal()) return false;
    const session = sessionStore.getActiveSession();
    if (showPiWebPanel()) {
      return !isMobile() && !!session && (awaitingChatStart() || sessionStore.isSessionInitializing(session.id));
    }
    return !!session && usesCodeFrame({
      phone: isMobile(), kind: terminalWorkspaceStore.getActiveWorkspace().kind,
      mode: resolveTerminalMode(session.terminalMode), tiled: !!sessionStore.getTilingForSession(session.id)?.enabled,
    });
  });
  const presenceSource = (session: SessionWithStatus): PresenceSource => {
    if (!isPiWebSession(session)) return 'terminal';
    const tile = multiViewChats().get(session.id);
    if (tile) return tile.status?.surface === 'chat' && tile.frame?.connection[0]() ? 'chat-connected' : 'chat-disconnected';
    if (multiViewPi().has(session.id)) return 'terminal';
    if (showTerminal() && sessionStore.activeSessionId === session.id) {
      const status = piWebStatus();
      if (!showPiWebPanel() && status?.surface !== 'chat') return 'terminal';
      const frame = shownChatStatus().frame;
      if (!showOpenChatPanel() || handoffTarget() || conversationChange() || status?.surface !== 'chat'
        || frame?.id !== session.id || frame.generation !== session.generation) return 'chat-disconnected';
      const [connected] = frame.connection;
      return connected() ? 'chat-connected' : 'chat-disconnected';
    }
    if (parkedTerminalPane()?.sessionId === session.id) return 'terminal';
    const parkedChat = retainedChats().some(({ frame }) => frame.id === session.id && frame.generation === session.generation);
    return parkedChat || isVibeSession(session) ? 'chat-disconnected' : 'terminal';
  };
  const [chatKeyboardFit, setChatKeyboardFit] = createSignal<{ frame: ChatFrame; inset: number }>();
  // Only the visible surface owns the inset. A parked Chat must not size Code.
  const workspaceKeyboardInset = createMemo(() => {
    if (!showTerminal()) return 0;
    if (!showPiWebPanel()) return isTouchDevice() ? getKeyboardHeight() : 0;
    const fit = chatKeyboardFit();
    return fit && showOpenChatPanel() && fit.frame === shownChatStatus().frame ? fit.inset : 0;
  });
  const piWebProblem = () => piWebStatus()?.recovery === 'reopen-session'
    ? 'Stop and reopen the session to continue.'
    : piWeb()?.mutationError()
      ?? (piWeb()?.showUnavailable() && (piWebStatus() || awaitingChatStart()) ? 'Could not read the current Pi surface.' : undefined);
  const retryPiConversation = () => {
    const handoff = piWeb();
    const state = handoff?.status();
    if (!modeAvailable() || state?.phase !== 'failed' || state.target !== 'chat'
      || !handoff?.canRetry()) return undefined;
    return () => { if (modeAvailable() && piWeb() === handoff) handoff.retry(); };
  };
  // A failed Chat start with no remaining writer can retry its original
  // request. Surface-switch recovery belongs to the Host.
  const retryableChatStart = () => {
    const id = piWebSid();
    const status = piWebStatus();
    return showTerminal() && awaitingChatStart() && !!id && sessionStore.isSessionInitializing(id)
      && status?.phase === 'failed' && status.target === 'chat' && status.surface === null
      && !!status.requestId && !status.recovery;
  };
  const [chatForeground, setChatForeground] = createSignal(!document.hidden);
  createEffect(() => {
    const active = activePi();
    const handoff = active?.scope;
    const status = handoff?.status();
    const requestId = status?.requestId;
    if (!active || !handoff || !requestId || !retryableChatStart() || !handoff.canRetryFailedStartup(requestId) || !chatForeground()) return;
    return { active, handoff, status, requestId };
  }, failed => {
    if (!failed) return;
    const { active, handoff, status, requestId } = failed;
    const { writers } = recoveryFor(active.id, active.generation);
    const record = writers.get(requestId) ?? { attempts: 0, denied: false };
    if (record.attempts >= 2 || record.denied) return;
    const retry = setTimeout(() => {
      if (document.hidden || record.denied || !retryableChatStart() || piWeb() !== handoff || handoff.status() !== status
        || !handoff.canRetryFailedStartup(requestId)) return;
      record.attempts++;
      writers.set(requestId, record);
      startupSubmissions.set(handoff, active);
      handoff.retry();
    }, 1000 * (record.attempts + 1));
    return () => clearTimeout(retry);
  });
  const saveMode = (target: PiSurface) => {
    if (modeAvailable()) void sessionStore.updatePreferences({ defaultPiSurface: target });
  };
  const canSwitchMode = () => {
    const session = piWebSession();
    if (session?.status !== 'running' || !piWebStatus()?.surface) return false;
    const interrupted = interruptedChat.get(session.id);
    const submitting = interrupted && interrupted.generation === session.generation && interrupted.submitting?.mutation();
    return !submitting && !handoffTarget() && !isPiWebSwitchPending(piWebStatus()) && !piWeb()?.mutation() && !retryPiConversation();
  };
  const dashboardWorkspaceMode = () => modeAvailable()
    ? { value: sessionStore.preferences.defaultPiSurface ?? 'terminal' as const, onSelect: saveMode }
    : undefined;
  const modePendingTarget = () => {
    const active = activePi();
    const status = piWebStatus();
    // A pending target keeps the dropdown inspectable. On return, local
    // intent alone must not reopen it before the Host reports the switch.
    if (active && status?.surface === 'terminal' && submittingInterruptedChat(active)
      && !matchesInterruptedChat(active.id, active.generation, status)) return undefined;
    return handoffTarget();
  };
  const sessionWorkspaceMode = () => modeAvailable() && piWebSession()
    ? { value: displayedPi().surface ?? expectedPiSurface() ?? 'terminal' as const,
      pendingTarget: modePendingTarget(),
      disabled: !canSwitchMode(), onSelect: (target: PiSurface) => {
        if (!modeAvailable() || !canSwitchMode()) return;
        piWeb()?.select(target);
        saveMode(target);
      } }
    : undefined;

  let viewTransitionTimer: ReturnType<typeof setTimeout> | undefined;

  const clearViewTransitionTimer = () => {
    if (viewTransitionTimer) {
      clearTimeout(viewTransitionTimer);
      viewTransitionTimer = undefined;
    }
  };
  onCleanup(clearViewTransitionTimer);

  // Vault readiness: ground-truth probe via the server. We can't trust
  // session status flags here — the SilverBullet supervisor starts late in
  // entrypoint.sh (well after ptyActive flips), so a session-level "ready"
  // signal would lie. probeVaultReady() polls `GET /api/vault/:sid/status`,
  // which runs the SB-reachability check server-side and returns 200 +
  // { vaultReady }; it reports ready only when SB is actually serving, with
  // none of the 502 / timeout-abort console noise the old HEAD-the-proxy
  // probe produced while SB warmed up. Keyed per session so a switch resets it.
  //
  // Lifecycle: warm-up probes every WARMUP_INTERVAL_MS forever until the
  // first success (REQ-VAULT-018 AC2). After first success we switch to a
  // steady re-probe to catch SB crashing mid-session (container still
  // "running", proxy returns 502); a failed re-probe clears the latch so
  // the button disables itself and the warmup chain restarts.
  const WARMUP_INTERVAL_MS = 5000;
  const STEADY_INTERVAL_MS = 60000; // post-ready slow re-probe cadence
  const VAULT_KEY_POLL_INTERVAL_MS = 2000; // cadence for re-checking key recoverability while preparing
  const [vaultReadyBySession, setVaultReadyBySession] = createSignal<Record<string, boolean>>({});
  const [vaultPrewarmBySession, setVaultPrewarmBySession] = createSignal<Record<string, VaultPrewarmStatus>>({});
  const [vaultPrewarmRetryBySession, setVaultPrewarmRetryBySession] = createSignal<Record<string, number>>({});
  // Click-guard open intent (REQ-VAULT-018 / REQ-VAULT-022): 'preparing' = key not yet
  // recoverable (button breathes accent), 'armed' = key recoverable (button
  // breathes green, next click opens). Absent = no pending open.
  const [vaultOpenIntentBySession, setVaultOpenIntentBySession] = createSignal<Record<string, 'preparing' | 'armed'>>({});
  const [vaultPersistenceRequestedBySession, setVaultPersistenceRequestedBySession] = createSignal<Record<string, boolean>>({});
  // SilverBullet only runs in advanced mode. Keep the mode gate stable across
  // unrelated preference updates so card controls retain focus and tooltips.
  const advancedVaultMode = createMemo(() => sessionStore.preferences.sessionMode === 'advanced');
  const activeRunningSid = createMemo<string | null>(() => {
    const sid = sessionStore.activeSessionId;
    if (!sid || !advancedVaultMode()) return null;
    const session = sessionStore.sessions.find(candidate => candidate.id === sid);
    return session?.status === 'running' ? sid : null;
  });
  const showsDashboardVault = (session: SessionWithStatus) =>
    session.workspace === 'vscode' && advancedVaultMode();
  const runningVaultCard = (session: SessionWithStatus) => isSessionCardVisible(session)
    && sessionCardStatus(session) === 'running' && !session.shutdownPhase;
  const dashboardVaultSids = createMemo(() => showDashboard()
    ? sessionStore.sessions.filter(session => runningVaultCard(session) && showsDashboardVault(session)).map(session => session.id)
    : []);

  // In-memory Vault state belongs to the running session, not to whichever view
  // happens to be active. Dashboard navigation and mobile visibility recovery can
  // temporarily clear activeSessionId while the container keeps running; preserve
  // those latches so returning opens immediately. Session status is authoritative:
  // once a session is absent or no longer running, discard all transient Vault state
  // so a later restart under the same id derives readiness from scratch.
  createEffect(() => new Set(
    sessionStore.sessions
      .filter((session) => session.status === 'running')
      .map((session) => session.id),
  ), runningSessionIds => {
    setVaultReadyBySession((prev) => pruneNonRunningSessionState(prev, runningSessionIds));
    setVaultPrewarmBySession((prev) => pruneNonRunningSessionState(prev, runningSessionIds));
    setVaultPrewarmRetryBySession((prev) => pruneNonRunningSessionState(prev, runningSessionIds));
    setVaultOpenIntentBySession((prev) => pruneNonRunningSessionState(prev, runningSessionIds));
    setVaultPersistenceRequestedBySession((prev) => pruneNonRunningSessionState(prev, runningSessionIds));
  });

  // Key the probes by session ID, so card updates and metrics polling do not
  // restart any existing readiness chain.
  mapArray(() => {
    const active = activeRunningSid();
    const cards = dashboardVaultSids();
    return active && !cards.includes(active) ? [active, ...cards] : cards;
  }, (sid) => {
    onSettled(() => startVaultReadinessProbe({
      probe: () => probeVaultReady(sid),
      setLatch: () => setVaultReadyBySession((prev) => {
        if (prev[sid] === true) return prev;
        return { ...prev, [sid]: true };
      }),
      clearLatch: () => {
        setVaultReadyBySession((prev) => {
          if (prev[sid] !== true) return prev;
          const next = { ...prev };
          delete next[sid];
          return next;
        });
        setVaultPrewarmBySession((prev) => {
          if (!prev[sid]) return prev;
          const next = { ...prev };
          delete next[sid];
          return next;
        });
        setVaultPrewarmRetryBySession((prev) => {
          if (prev[sid] === undefined) return prev;
          const next = { ...prev };
          delete next[sid];
          return next;
        });
        clearVaultOpenIntent(sid);
      },
      initiallyReady: () => untrack(vaultReadyBySession)[sid] === true,
      warmupIntervalMs: WARMUP_INTERVAL_MS,
      steadyIntervalMs: STEADY_INTERVAL_MS,
    }));
  });

  // Best-effort, once per session: ask the browser to keep the Vault cache from
  // being evicted. Triggered on the first prewarm (click 1), not on idle mount.
  const requestVaultStoragePersistenceOnce = (sid: string) => {
    if (untrack(vaultPersistenceRequestedBySession)[sid] === true) return;
    setVaultPersistenceRequestedBySession((prev) => ({ ...prev, [sid]: true }));
    void requestBrowserStoragePersistence().then((result) => {
      if (result.supported && result.granted === false) {
        logger.warn('browser denied persistent storage for Vault cache', { sid });
      }
    }).catch((err) => logger.warn('browser storage persistence check failed', {
      sid,
      error: err instanceof Error ? err.message : String(err),
    }));
  };

  // The bucket-stable route shares a routing cookie. Run one preparation at a
  // time; clicks on other cards keep their own pending intent without replacing it.
  const vaultWorkSid = createMemo(() => {
    const active = activeRunningSid();
    if (active) return active;
    const cards = dashboardVaultSids();
    if (!cards.length) return undefined;
    const intent = vaultOpenIntentBySession();
    const ready = vaultReadyBySession();
    const prewarm = vaultPrewarmBySession();
    const requested = Object.keys(intent).filter(sid => cards.includes(sid) && intent[sid] === 'preparing' && ready[sid]);
    return requested.find(sid => prewarm[sid] === 'prewarming' || prewarm[sid] === 'ready')
      ?? requested.find(sid => prewarm[sid] !== 'error' && prewarm[sid] !== 'timeout');
  });
  const vaultWorkReady = createMemo(() => vaultReadyBySession()[vaultWorkSid() ?? ''] === true);
  const vaultWorkIntent = createMemo(() => vaultOpenIntentBySession()[vaultWorkSid() ?? '']);
  const vaultWorkRetry = createMemo(() => vaultPrewarmRetryBySession()[vaultWorkSid() ?? '']);
  const vaultWorkHasProof = createMemo(() => vaultPrewarmBySession()[vaultWorkSid() ?? ''] === 'ready');
  const anotherVaultPreparing = (sid: string) => {
    const owner = vaultWorkSid();
    if (!owner || owner === sid || !vaultWorkReady() || vaultWorkIntent() !== 'preparing') return false;
    const status = vaultPrewarmBySession()[owner];
    return status !== 'error' && status !== 'timeout';
  };

  // On-demand only (REQ-VAULT-018 / REQ-VAULT-020). A retry or a change in
  // visible workspace tears down the previous iframe before mounting another.
  createEffect(() => {
    const sid = vaultWorkSid();
    if (!sid || !vaultWorkReady() || vaultWorkIntent() !== 'preparing') return;
    return { sid, retry: vaultWorkRetry() };
  }, work => {
    if (!work) return;
    const { sid } = work;
    const current = vaultPrewarmBySession()[sid];
    if (current === 'ready' || current === 'prewarming') return;

    setVaultPrewarmBySession((prev) => ({ ...prev, [sid]: 'prewarming' }));
    requestVaultStoragePersistenceOnce(sid);

    const handle = startVaultPrewarm({
      sessionId: sid,
      timeoutMs: DEFAULT_VAULT_PREWARM_TIMEOUT_MS,
      onReady: () => setVaultPrewarmBySession((prev) => ({ ...prev, [sid]: 'ready' })),
      onError: (status) => setVaultPrewarmBySession((prev) => ({ ...prev, [sid]: status })),
    });
    return () => {
      handle?.cancel();
      setVaultPrewarmBySession((prev) => clearPrewarmingVaultStatus(prev, sid));
    };
  });

  // Button lifecycle: idle (SB server not ready) -> available (neutral; server
  // ready, click 1 to prepare) -> preparing (accent breathe, indexing on demand)
  // -> armed (GREEN). Once the vault is ready the button is green and STAYS green
  // for the rest of the session; a warm/returning session shows green immediately
  // and opens on a single click. Green is deliberately NOT gated on any open/settle
  // latch: the mobile standalone PWA reloads on return from the vault tab, so any
  // settle-on-return state diverged per-platform and caused the green-forever
  // (mobile) vs never-green (desktop) bugs. "Ready = green, always" has no
  // reload-dependent state, so mobile / tablet / desktop behave identically.
  const vaultButtonStatus = (sid: string | null): VaultButtonStatus => {
    if (!sid || vaultReadyBySession()[sid] !== true) return 'idle';
    const intent = vaultOpenIntentBySession()[sid];
    if (intent === 'armed') return 'armed';
    const pw = vaultPrewarmBySession()[sid];
    if (intent === 'preparing') {
      if (pw === 'error') return 'error';
      if (pw === 'timeout') return 'timeout';
      return 'preparing';
    }
    // No open-intent: green (and openable on a single click) once the vault is
    // ready in this dashboard lifetime, including return from the Vault tab.
    if (pw === 'ready') return 'armed';
    return 'available';
  };

  const headerVaultStatus = createMemo(() => vaultButtonStatus(sessionStore.activeSessionId));

  const clearVaultOpenIntent = (sid: string) =>
    setVaultOpenIntentBySession((prev) => {
      if (prev[sid] === undefined) return prev;
      const next = { ...prev };
      delete next[sid];
      return next;
    });

  const openVaultTab = (sid: string) => {
    // Clear the open-intent so the button falls back to the steady green "ready"
    // state (pw === 'ready') after opening, rather than any transient armed-intent.
    clearVaultOpenIntent(sid);
    // Open via the bootstrap-hop, NOT the bare shell: the hop posts the AES key to
    // the SW and waits for activation before redirecting to the editor, so the
    // first open never races the SW's single-shot __cfRecover. The bare-shell open
    // carried the bootstrap cookie, skipped the hop, and (when the key had been
    // flushed after prewarm) lost that race -> auth-error -> top-level /.auth 403 (#3).
    window.open(`/api/vault/${sid}/.codeflare-bootstrap`, '_blank', 'noopener');
  };

  type ReadinessNotification = { generation: number; pending?: ReturnType<typeof setTimeout>; abort: AbortController;
    recover?: () => void; resume?: () => void };
  const readinessNotifications = new Map<string, ReadinessNotification>();
  const clearReadinessNotification = (id: string) => {
    const request = readinessNotifications.get(id);
    if (!request) return;
    clearTimeout(request.pending);
    request.abort.abort();
    readinessNotifications.delete(id);
  };
  onCleanup(() => { for (const id of readinessNotifications.keys()) clearReadinessNotification(id); });
  const editorOpenReady = (session: SessionWithStatus) => canOpenBrowserIde(session) && isSessionCardVisible(session);
  const workspaceReadyForGeneration = (id: string, generation: number) => {
    const session = sessionStore.sessions.find(item => item.id === id);
    if (session?.generation !== generation || isShutdownInProgress(session.shutdownPhase)) return false;
    if (session.workspace === 'vscode') return editorOpenReady(session);
    if (session.status !== 'running') return false;
    // Dismissing an already-ready overlay (including via Open) is not lost readiness.
    if (!sessionStore.isSessionInitializing(id)) return true;
    if (sessionStore.getInitProgressForSession(id)?.stage !== 'ready') return false;
    return piWebSid() !== id || !awaitingChatStart() || chatOpenReady();
  };
  // Track nested store writes and snapshot values, not the live row proxies.
  const readinessStates = () => new Map(sessionStore.sessions.map(session =>
    [session.id, { generation: session.generation, status: session.status, workspace: session.workspace,
      editorReady: editorOpenReady(session) }] as const));
  createEffect(readinessStates, (sessions, previous) => {
    for (const [id, request] of readinessNotifications) {
      const current = sessions.get(id);
      if (!current || current.generation !== request.generation) { clearReadinessNotification(id); continue; }
      if (current.workspace !== 'vscode') {
        if (!workspaceReadyForGeneration(id, request.generation)) clearReadinessNotification(id);
        continue;
      }
      const before = previous?.get(id);
      if (current.status === 'running' && before?.status === 'unreachable' && before.generation === request.generation) {
        request.recover?.();
      }
      if (current.editorReady) request.resume?.();
      else {
        // Pause only the scheduled retry. An in-flight response can still record admission.
        clearTimeout(request.pending);
        request.pending = undefined;
      }
    }
  });
  const publishReadyWorkspace = (id: string) => {
    const generation = sessionStore.sessions.find(item => item.id === id)?.generation;
    if (!SESSION_ID_RE.test(id) || !generation || !Number.isSafeInteger(generation) || generation < 1 || !workspaceReadyForGeneration(id, generation)) return;
    if (readinessNotifications.get(id)?.generation === generation) return;
    clearReadinessNotification(id);
    const request: ReadinessNotification = { generation, abort: new AbortController() };
    readinessNotifications.set(id, request);
    let exhausted = false;
    let recovered = false;
    const activeAndReady = () => !request.abort.signal.aborted && workspaceReadyForGeneration(id, generation);
    const queueAttempt = (attempt: number, delay: number) => {
      request.resume = () => {
        if (request.pending !== undefined || !activeAndReady()) return;
        request.pending = setTimeout(() => {
          request.pending = undefined;
          if (!activeAndReady()) return;
          request.resume = undefined;
          void deliver(attempt);
        }, delay);
      };
      request.resume();
    };
    const retryAfterRecovery = () => {
      if (!exhausted || !recovered || request.abort.signal.aborted) return;
      recovered = false;
      exhausted = false;
      queueAttempt(0, 0);
    };
    request.recover = () => {
      request.recover = undefined; // Only one recovery window per readiness delivery.
      recovered = true;
      retryAfterRecovery();
    };
    const deliver = async (attempt: number) => {
      if (!activeAndReady()) return;
      try {
        const response = await fetch(`/api/sessions/${id}/workspace-ready?generation=${generation}`, {
          method: 'POST', credentials: 'same-origin', redirect: 'manual', keepalive: true,
          headers: { 'X-Requested-With': 'XMLHttpRequest' }, signal: request.abort.signal,
        });
        if (response.status !== 409 && response.status !== 429 && response.status < 500) {
          request.recover = undefined;
          return;
        }
      } catch { /* Retry a transient transport failure without involving Open. */ }
      if (request.abort.signal.aborted) return;
      if (attempt < 3) queueAttempt(attempt + 1, 1000 * (2 ** attempt));
      else {
        exhausted = true;
        retryAfterRecovery();
      }
    };
    void deliver(0);
  };

  const readyEditorGenerations = createMemo(() => sessionStore.sessions
    .filter(editorOpenReady)
    .map(session => `${session.id}:${session.generation}`).sort().join(','));
  createEffect(readyEditorGenerations, (ready, previous) => {
    const alreadyReady = new Set(previous?.split(','));
    for (const key of ready.split(',')) {
      if (key && !alreadyReady.has(key)) publishReadyWorkspace(key.split(':', 1)[0]);
    }
  });

  // Keep browser opening synchronous and isolated behind one explicit gesture
  // seam. Startup, selection, readiness, and routing never call this.
  const openVscodeSession = (sessionId: string) => {
    const session = piWebSession();
    const status = piWebStatus();
    const surface = status?.surface;
    const intent = session?.id === sessionId && session.status === 'running' && session.generation
      && status && surface && ['active', 'complete', 'cancelled', 'failed'].includes(status.phase)
      ? { surface, generation: session.generation } : undefined;
    const result = openBrowserIdeWindow(sessionId, intent);
    if (result === 'blocked') {
      setTerminalError(BROWSER_IDE_POPUP_BLOCKED_ERROR);
    } else if (result === 'invalid-session') {
      setTerminalError(BROWSER_IDE_INVALID_SESSION_ERROR);
    } else {
      // Guide only after a successful explicit launch, never on startup or a blocked popup.
      setEditorTourSession(sessionId);
      setTerminalError((error) => (
        error === BROWSER_IDE_POPUP_BLOCKED_ERROR || error === BROWSER_IDE_INVALID_SESSION_ERROR
          ? null
          : error
      ));
    }
  };

  const handleVaultOpen = (sid: string | null) => {
    if (!sid || untrack(vaultReadyBySession)[sid] !== true) return;
    const intent = untrack(vaultOpenIntentBySession)[sid];
    // Mid-prepare clicks are no-ops while work is active. A visible timeout or
    // error retries only on the user's next click; there is no hidden retry loop.
    if (intent === 'preparing') {
      const status = untrack(vaultPrewarmBySession)[sid];
      if (status === 'timeout' || status === 'error') {
        setVaultPrewarmBySession((prev) => ({ ...prev, [sid]: 'idle' }));
        setVaultPrewarmRetryBySession((prev) => ({ ...prev, [sid]: (prev[sid] ?? 0) + 1 }));
      }
      return;
    }
    // Green == ready == open. Both the cold-path armed intent (click 2 after a fresh
    // prewarm) and a steady pw==='ready' after returning from the Vault tab in this
    // dashboard lifetime open immediately via the bootstrap-hop. The hop
    // re-posts the AES key to the service worker and waits for activation before
    // redirecting to the editor, and the worker no longer flushes the key mid-transition
    // (REQ-VAULT-024 AC4), so opening directly never races a wiped key into a `.auth`
    // bounce. Opening synchronously inside the click gesture also avoids the pop-up
    // blocker. (Previously the pw==='ready' branch re-verified local readiness + key
    // recoverability and, on a false-negative, dropped into a full ~10s on-demand
    // re-prewarm — making every in-session reopen of the green button "re-index" before
    // opening even though the persisted store was healthy: REQ-VAULT-022 AC1.)
    if (intent === 'armed' || untrack(vaultPrewarmBySession)[sid] === 'ready') {
      openVaultTab(sid);
      return;
    }
    // Click 1 (available): start the on-demand prewarm; the button breathes accent
    // and shows the focus-loss warning until indexing completes.
    setVaultOpenIntentBySession((prev) => ({ ...prev, [sid]: 'preparing' }));
  };

  const renderDashboardVault = (session: SessionWithStatus) => {
    if (!showsDashboardVault(session)) return;
    const status = () => runningVaultCard(session) ? vaultButtonStatus(session.id) : 'idle';
    const waitingForOtherVault = () => status() === 'armed' && anotherVaultPreparing(session.id);
    return <VaultButton
      status={status()}
      hideTooltip
      waitingForOtherVault={waitingForOtherVault()}
      onOpen={() => { if (runningVaultCard(session) && !waitingForOtherVault()) handleVaultOpen(session.id); }}
    />;
  };

  // Once the prewarm proof lands, poll for key recoverability before arming.
  createEffect(() => {
    const sid = vaultWorkSid();
    return sid && vaultWorkIntent() === 'preparing' && vaultWorkHasProof() ? sid : undefined;
  }, sid => {
    if (!sid) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (cancelled) return;
      const ready = await checkVaultKeyRecoverable(sid);
      if (cancelled) return;
      if (ready) {
        setVaultOpenIntentBySession((prev) => (prev[sid] === 'preparing' ? { ...prev, [sid]: 'armed' } : prev));
        return;
      }
      timer = setTimeout(() => void tick(), VAULT_KEY_POLL_INTERVAL_MS);
    };
    const deadline = setTimeout(() => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      setVaultPrewarmBySession((prev) => ({ ...prev, [sid]: 'timeout' }));
    }, DEFAULT_VAULT_PREWARM_TIMEOUT_MS);
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(deadline);
      if (timer) clearTimeout(timer);
    };
  });

  createEffect(() => props.userName, user => { void sessionStore.loadPreferences(user); });

  // Load the authenticated user's sessions before resolving a deep link. The
  // store is the ownership boundary: a syntactically valid ID is not selectable
  // until it appears in this loaded list.
  onSettled(() => {
    if (window.location.pathname === dashboardPath()) {
      const query = new URLSearchParams(window.location.search);
      const outcome = parseCloudflareReturn(query.get('cloudflare'));
      if (outcome) {
        query.delete('cloudflare');
        const rest = query.toString();
        window.history.replaceState(window.history.state, '', `${dashboardPath()}${rest ? `?${rest}` : ''}${window.location.hash}`);
        setCloudflareReturn(outcome);
        if (outcome === 'select-account') setIsSettingsOpen(true);
      }
    }

    let disposed = false;
    let routeReady = false;
    const handlePopState = () => {
      if (routeReady) {
        cancelResume();
        reconcileLocation(true);
      }
    };
    window.addEventListener('popstate', handlePopState);

    void Promise.resolve(sessionStore.loadSessions()).then(() => {
      if (disposed) return;
      routeReady = true;
      reconcileLocation(false);
      setTourRouteReady(true);
    });

    return () => {
      disposed = true;
      window.removeEventListener('popstate', handlePopState);
    };
  });

  // Poll session statuses (metrics, status changes) regardless of view state
  // so dashboard cards always show fresh CPU/mem/HDD when the user returns.
  // refreshSessionStatuses() updates in-place and won't trigger viewState flips.
  onSettled(() => {
    sessionStore.startSessionListPolling();
    return () => sessionStore.stopSessionListPolling();
  });

  const visibleTerminalKeys = createMemo<string[]>(previous => {
    const activeWorkspace = terminalWorkspaceStore.getActiveWorkspace();
    const sessionId = activeWorkspace && activeWorkspace.kind === 'session' ? activeWorkspace.sessionId : null;
    const session = sessionId ? sessionStore.sessions.find((candidate) => candidate.id === sessionId) : null;
    const rendered = session && renderedClassicTabIds(session);
    if (rendered) return rendered.map(id => `${sessionId}:${id}`);
    const keys = terminalWorkspaceStore.getVisiblePanes().filter(pane => !multiViewChats().has(pane.sessionId))
      .map(pane => `${pane.sessionId}:${pane.terminalId}`);
    // Status polls and focus changes do not constitute a reconnect request.
    return previous?.length === keys.length && keys.every((key, index) => key === previous[index]) ? previous : keys;
  });

  // Refresh session state when the tab returns from the background
  const handleVisibilityChange = () => {
    setChatForeground(!document.hidden);
    if (!document.hidden) {
      sessionStore.refreshSessionStatuses?.();
    }
  };
  onSettled(() => {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      cleanupDebugOverlay();
    };
  });

  // On Dashboard the one parked socket is exempt from the disconnect timer.
  // On foreground return, lift that guard before reconnecting any dropped socket.
  createTrackedEffect(() => {
    const foreground = showTerminal();
    if (foreground) untrack(clearRetainedTerminal);
    if (foreground && prepareCodeAttachment() && prepareNativeTerminal()) {
      cancelScheduledDisconnect();
    } else if (!foreground || showPiWebPanel()) {
      scheduleDisconnect(DASHBOARD_WS_DISCONNECT_DELAY_MS);
    } else {
      cancelScheduledDisconnect();
      reconnectDisconnectedTerminals(undefined, visibleTerminalKeys());
    }
  });

  // Reconnect stale WebSockets when the browser tab regains focus.
  // Without this, returning after ~5 min finds exhausted retry loops and
  // a stuck "Reconnecting..." overlay that only clears on full page refresh.
  onSettled(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible' || !showTerminal()) return;
      const preparing = prepareNativeTerminal() && codeAttachment();
      if (preparing && showPiWebPanel()) {
        reconnectOnVisibilityReturn(undefined, [`${piWebSid()}:${preparing.terminalId}`]);
        return;
      }
      if (!showPiWebPanel()) {
        forceResetKeyboardState();

        if (isSamsungBrowser) {
          // Samsung: bounce through dashboard to fully reset keyboard state.
          // Samsung's VirtualKeyboard API returns stale cached values on resume
          // and no combination of signal resets fixes it reliably. The only path
          // that always works is deactivate→reactivate, which triggers the full
          // Terminal keyboard lifecycle cleanup and re-init.
          const sessionId = untrack(() => sessionStore.activeSessionId);
          if (sessionId) {
            setResettingBehindStorage(!!storageAnchor());
            sessionStore.setActiveSession(null);
            setViewState('dashboard');
            resumeTimer = setTimeout(() => {
              resumeTimer = undefined;
              if (sessionStore.activeSessionId || viewState() !== 'dashboard') {
                setResettingBehindStorage(false);
                return;
              }
              sessionStore.setActiveSession(sessionId);
              setViewState('terminal');
              setResettingBehindStorage(false);
              // Reconnect only the panes mounted by the restored workspace.
              flush();
              setTimeout(() => terminalStore.triggerLayoutResize(), 50);
              reconnectOnVisibilityReturn(undefined, visibleTerminalKeys());
            }, 50);
            return;
          }
        }

        setTimeout(() => {
          if (viewState() !== 'dashboard' && !showPiWebPanel()) enableVirtualKeyboardOverlay();
        }, 300);
        reconnectOnVisibilityReturn(undefined, visibleTerminalKeys());
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  });

  let chatCloneRoute: string | undefined;

  // Sync viewState with terminal-owned session state. Missing workspace fields
  // are historical Terminal sessions; only explicit `vscode` stays dashboard-owned.
  createTrackedEffect(() => {
    const session = sessionStore.getActiveSession();
    const hasActiveTerminal = session
      && session.workspace !== 'vscode'
      && (session.status === 'initializing' || sessionStore.isSessionInitializing(session.id)
        || (session.status !== 'error' && isMountedLifecycle(session.status as 'stopped' | 'starting' | 'running' | 'unreachable' | 'stopping')));
    const hasActiveMultiView = terminalWorkspaceStore.getActiveWorkspace().kind === 'multiview';
    if (chatCloneRoute && (session?.id !== chatCloneRoute || session.status === 'running')) chatCloneRoute = undefined;

    if ((hasActiveTerminal || hasActiveMultiView) && viewState() === 'dashboard') {
      if (session && hasActiveTerminal && !hasActiveMultiView && isStartingChatClone(session.id)) {
        untrack(() => openSessionWorkspace(session.id));
        return;
      }
      setViewState('terminal');
      setTimeout(() => terminalStore.triggerLayoutResize(), 50);
    } else if (!hasActiveTerminal && !hasActiveMultiView && viewState() === 'terminal') {
      if (chatCloneRoute && parseSessionPath(window.location.pathname) === chatCloneRoute) {
        writeHistoryPath(dashboardPath(), 'replace');
        setStartupSurface(undefined);
      }
      chatCloneRoute = undefined;
      terminalWorkspaceStore.setDashboardWorkspace();
      setViewState('dashboard');
    }
  });

  // Handlers
  const enterTerminalView = () => {
    clearViewTransitionTimer();
    setViewState('expanding');
    viewTransitionTimer = setTimeout(() => {
      viewTransitionTimer = undefined;
      setViewState('terminal');
      terminalStore.triggerLayoutResize();
    }, VIEW_TRANSITION_DURATION_MS);
  };

  const writeHistoryPath = (pathname: string, mode: 'push' | 'replace') => {
    if (window.location.pathname === pathname && !window.location.search && !window.location.hash) return;
    if (mode === 'replace') {
      window.history.replaceState(null, '', pathname);
    } else {
      window.history.pushState(null, '', pathname);
    }
  };

  const writeSessionHistoryPath = (id: string, mode: 'push' | 'replace') => {
    try {
      writeHistoryPath(sessionPath(id), mode);
    } catch {
      // A malformed store entry can remain usable through existing workspace
      // controls, but it must never become a canonical deep link.
    }
  };

  const keepDashboardOwnership = (historyMode?: 'push' | 'replace', awaitingKillExit = false) => {
    rememberOpenChat();
    rememberOpenTerminal(awaitingKillExit);
    setViewState('dashboard');
    terminalWorkspaceStore.setDashboardWorkspace();
    setShowTilingOverlay(false);
    clearViewTransitionTimer();
    sessionStore.setActiveSession(null);
    if (historyMode) writeHistoryPath(dashboardPath(), historyMode);
  };

  createEffect(() => props.usageOpen, open => {
    if (open) keepDashboardOwnership();
  });

  createEffect(retiredChatStart, id => {
    if (!id) return;
    keepDashboardOwnership(parseSessionPath(window.location.pathname) === id ? 'replace' : undefined);
    setStartupSurface(undefined);
    sessionStore.dismissInitProgressForSession(id);
  });

  const shutdownBlocksSelection = (session: SessionWithStatus) => isShutdownInProgress(session.shutdownPhase)
    || (session.shutdownPhase !== undefined && sessionStore.isMemoryRetryPending(session.id));

  const savedStartSurface = (session: SessionWithStatus) =>
    isPiWebSession(session) && piSurfaceAllowed() ? session.piSurface : undefined;

  const openSessionWorkspace = (
    id: string,
    options: { shouldStart?: boolean; updateHistory?: boolean; explicitVscodeOpen?: boolean } = {},
  ) => {
    const session = sessionStore.sessions.find((candidate) => candidate.id === id);
    if (!session) return;
    const { shouldStart = false, updateHistory = true, explicitVscodeOpen = false } = options;
    if (shouldStart && shutdownBlocksSelection(session)) return;
    if (shouldStart) clearVibeStartWarning(id);
    if (!explicitVscodeOpen && session.workspace !== 'vscode') {
      rememberOpenChat(id);
      if (shouldStart) forgetChat(id);
    }
    if (id !== parkedTerminal?.pane.sessionId || shouldStart || explicitVscodeOpen) clearRetainedTerminal();

    if (explicitVscodeOpen) {
      openVscodeSession(id);
      return;
    }

    if (session.workspace === 'vscode') {
      keepDashboardOwnership(updateHistory ? 'push' : undefined);
      if (shouldStart) void sessionStore.startSession(id).catch(() => {});
      return;
    }

    const surface = shouldStart ? savedStartSurface(session) : undefined;
    if (!shouldStart && isStartingChatClone(id)) {
      if (session.status !== 'running') chatCloneRoute = id;
      selectStartupSurface(session, 'chat');
    } else if (!shouldStart && startupSurface()?.id !== id) {
      setStartupSurface(undefined);
    }
    const clearStartup = shouldStart ? selectStartupSurface(session, surface) : undefined;
    const parkedPane = parkedTerminal?.pane.sessionId === id ? parkedTerminalPane() : undefined;
    const terminalId = shouldStart ? '1' : parkedPane?.terminalId ?? terminalIdForSession(session);
    sessionStore.setActiveSession(id);
    terminalWorkspaceStore.setSingleSessionWorkspace(id, terminalId, session);
    enterTerminalView();
    // Retirement may replace this selection as soon as the batch flushes.
    if (updateHistory) writeSessionHistoryPath(id, 'push');
    if (shouldStart) {
      void startWithVibeWarning(id, surface)
        .then(outcome => { if (outcome === 'cancelled') clearStartup?.(); }, () => clearStartup?.());
    }
  };

  const handleVscodeOpen = () => {
    const session = sessionStore.getActiveSession();
    if (!session) return;
    openSessionWorkspace(session.id, { explicitVscodeOpen: true, updateHistory: false });
  };

  const handleSelectSession = (id: string) => {
    const session = sessionStore.sessions.find((s) => s.id === id);
    if (!session || shutdownBlocksSelection(session)) return;
    const status = sessionCardStatus(session);
    if (status === 'stopped') {
      // A stopped workspace needs a full Start to restore saved files.
      openSessionWorkspace(id, { shouldStart: true });
    } else if (status === 'initializing' || (status !== 'error' && isMountedLifecycle(status))) {
      openSessionWorkspace(id);
    }
  };

  const handleStartSession = async (id: string) => {
    const session = sessionStore.sessions.find((candidate) => candidate.id === id);
    if (!session || shutdownBlocksSelection(session)) return;
    clearVibeStartWarning(id);
    const surface = savedStartSurface(session);
    const clearStartup = selectStartupSurface(session, surface);

    if (session.workspace === 'vscode') {
      keepDashboardOwnership('push');
    } else {
      sessionStore.setActiveSession(id);
      terminalWorkspaceStore.setSingleSessionWorkspace(id, '1', session);
      enterTerminalView();
      writeSessionHistoryPath(id, 'push');
    }
    try {
      const outcome = await startWithVibeWarning(id, surface);
      if (outcome === 'cancelled') clearStartup();
    } catch (err) {
      clearStartup();
      logger.error('Failed to start session:', err);
    }
  };

  const returnFromDropdown = (id: string, awaitingKillExit = false) => {
    const active = sessionStore.activeSessionId === id;
    keepDashboardOwnership('replace', awaitingKillExit);
    // Commit the dropdown dismissals and Dashboard together before the store sees the command.
    if (active) flush();
  };

  const handleStopSession = async (id: string) => {
    forgetChat(id);
    if (parkedTerminal?.pane.sessionId === id) clearRetainedTerminal();
    const stop = sessionStore.stopSession(id);
    setStartupSurface(current => current?.id === id ? undefined : current);
    await stop;
  };

  const handleDeleteSession = async (id: string, discardMemory?: string) => {
    if (discardMemory !== undefined) {
      await sessionStore.deleteSession(id, discardMemory);
      return;
    }
    forgetChat(id);
    if (parkedTerminal?.pane.sessionId === id) clearRetainedTerminal();
    const deletion = sessionStore.deleteSession(id);
    setStartupSurface(current => current?.id === id ? undefined : current);
    await deletion;
  };

  const [launchingVibe, setLaunchingVibe] = createSignal(false);
  let vibeLaunchInFlight = false;
  const createAndStartSession = async (name: string, agentType?: AgentType, tabConfig?: TabConfig[], selectedSurface?: PiSurface,
    implicitAgent = false, repo?: string, warnOnStartError = false) => {
    const surface = modeAvailable() ? selectedSurface : undefined;
    if (repo && surface !== 'chat') return;
    const session = surface
      ? await sessionStore.createSession(name, agentType, tabConfig, repo ? { repo } : undefined, surface)
      : await sessionStore.createSession(name, agentType, tabConfig);
    if (!session) return;
    const eligible = modeAvailable() && isPiWebSession(session);
    const initialSurface = session.piSurface ?? (eligible ? surface ?? sessionStore.preferences.defaultPiSurface : undefined);
    const clearStartup = selectStartupSurface(session, initialSurface);

    if (session.workspace === 'vscode') {
      keepDashboardOwnership('push');
    } else {
      sessionStore.setActiveSession(session.id);
      terminalWorkspaceStore.setSingleSessionWorkspace(session.id, terminalIdForSession(session), session);
      enterTerminalView();
      writeSessionHistoryPath(session.id, 'push');
    }
    // Update preferences with last-used agent type
    if (agentType && !implicitAgent) {
      sessionStore.updatePreferences({ lastAgentType: agentType });
    }
    try {
      const freshChat = initialSurface === 'chat' && session.generation === 0;
      const outcome = await startWithVibeWarning(session.id, initialSurface, freshChat, warnOnStartError);
      if (outcome === 'cancelled') clearStartup();
    } catch (error) {
      clearStartup();
      if (!warnOnStartError) throw error;
    }
  };

  const handleCreateSession: typeof createAndStartSession = async (name, agent, tabs, surface, implicitAgent, repo, warnOnStartError) => {
    if (implicitAgent && vibeLaunchInFlight) return;
    if (implicitAgent) {
      vibeLaunchInFlight = true;
      setLaunchingVibe(true);
    }
    try { await createAndStartSession(name, agent, tabs, surface, implicitAgent, repo, warnOnStartError); }
    finally {
      if (implicitAgent) {
        vibeLaunchInFlight = false;
        setLaunchingVibe(false);
      }
    }
  };

  const vibeMode = () => (showDashboard() ? dashboardWorkspaceMode()?.value
    : sessionWorkspaceMode()?.value) === 'chat';
  const createVibeSessionFromMenu = (name: string) => {
    void handleCreateSession(name, 'pi', undefined, 'chat', true, undefined, true);
  };
  const handleOpenMultiView = () => {
    if (isMobile()) return;
    rememberOpenChat();
    if (!terminalWorkspaceStore.openMultiView(
      sessionStore.sessions,
      (sessionId) => sessionStore.getTerminalsForSession(sessionId)?.activeTabId || '1',
    )) return;
    setShowTilingOverlay(false);
    sessionStore.setActiveSession(null);
    enterTerminalView();
  };

  const handleCloseMultiView = () => {
    rememberOpenChat();
    terminalWorkspaceStore.closeMultiView();
    setShowTilingOverlay(false);
    clearViewTransitionTimer();
    sessionStore.setActiveSession(null);
    setViewState('dashboard');
  };

  // OPEN releases the display and focus gate without replacing the attachment.
  const handleOpenSessionById = (sessionId: string) => {
    sessionStore.dismissInitProgressForSession(sessionId);
  };
  const handleChatStartupOpen = (id: string, phoneTap: boolean) => {
    const startup = freshChatOpen();
    const frame = shownChatStatus().frame;
    const status = piWebStatus();
    const loaded = chatLoad();
    const focus = phoneTap && startup && !startup.blocked && startup.start !== pageHiddenChatStart
      && startup.frame === frame && frame?.id === id && !!frame.requestId
      && status?.phase === 'complete' && status.requestId === frame.requestId && status.target === 'chat'
      && status.surface === 'chat' && !status.startupQuestion
      && !piWeb()?.unavailable()
      && sessionStore.getActiveSession()?.status === 'running' && sessionStore.getInitProgressForSession(id)?.stage === 'ready'
      && loaded?.frame === frame ? loaded.focusPrompt : undefined;
    handleOpenSessionById(id);
    // Remove inert before focusing, without leaving the trusted Open click stack.
    if (focus) {
      flush();
      if (shownChatStatus().frame === frame) focus();
    }
  };

  const _handleReconnect = (sessionId: string, terminalId: string = '1') => {
    terminalStore.reconnect(sessionId, terminalId, setTerminalError);
  };

  const setDashboardWorkspaceFromLocation = () => {
    keepDashboardOwnership();
  };

  const reconcileLocation = (fromHistory: boolean) => {
    const path = window.location.pathname;
    if (path === '/app/usage' || path === '/app/usage/') return;
    const hasExactUrl = !window.location.search && !window.location.hash;
    if (hasExactUrl && window.location.pathname === dashboardPath()) {
      if (fromHistory) setDashboardWorkspaceFromLocation();
      return;
    }

    const requestedSessionId = hasExactUrl
      ? parseSessionPath(window.location.pathname)
      : undefined;
    const requestedSession = requestedSessionId
      ? sessionStore.sessions.find((session) => session.id === requestedSessionId)
      : undefined;

    if (requestedSessionId && requestedSession) {
      if (requestedSession.workspace === 'vscode') {
        keepDashboardOwnership();
        writeHistoryPath(dashboardPath(), 'replace');
      } else if (requestedSession.status === 'initializing'
        || (requestedSession.status !== 'error' && isMountedLifecycle(requestedSession.status as 'stopped' | 'starting' | 'running' | 'unreachable' | 'stopping'))) {
        openSessionWorkspace(requestedSessionId, { updateHistory: false });
      } else {
        // A canonical link may identify a session that stopped after the
        // notification was sent. Keep the trusted selection without waking it.
        clearViewTransitionTimer();
        sessionStore.setActiveSession(requestedSessionId);
        terminalWorkspaceStore.setSingleSessionWorkspace(
          requestedSessionId,
          terminalIdForSession(requestedSession),
          requestedSession,
        );
        setViewState('dashboard');
      }
      return;
    }

    setDashboardWorkspaceFromLocation();
    writeHistoryPath(dashboardPath(), 'replace');
  };

  const handleOpenDashboard = () => {
    rememberOpenChat();
    rememberOpenTerminal();
    setViewState('collapsing');
    terminalWorkspaceStore.setDashboardWorkspace();
    setShowTilingOverlay(false);
    clearViewTransitionTimer();
    sessionStore.setActiveSession(null);
    writeHistoryPath(dashboardPath(), 'push');
    viewTransitionTimer = setTimeout(() => {
      viewTransitionTimer = undefined;
      setViewState('dashboard');
    }, VIEW_TRANSITION_DURATION_MS);
  };

  const handleSettingsClick = () => {
    setStorageAnchor(undefined);
    setIsSettingsOpen(true);
  };

  const handleSettingsClose = () => {
    setIsSettingsOpen(false);
    setCloudflareReturn(undefined);
  };

  const handleStoragePanelToggle = (button: HTMLButtonElement) => {
    handleSettingsClose();
    setStorageAnchor(current => current ? undefined : button);
  };

  const handleStoragePanelClose = () => {
    setStorageAnchor(undefined);
  };

  // Tiling handlers
  const handleTilingButtonClick = () => {
    setShowTilingOverlay(open => !open);
  };

  const handleSelectTilingLayout = (layout: TileLayout) => {
    const sessionId = sessionStore.activeSessionId;
    if (sessionId) {
      sessionStore.setTilingLayout(sessionId, layout);
    }
    setShowTilingOverlay(false);
  };

  const handleCloseTilingOverlay = () => {
    setShowTilingOverlay(false);
  };

  const handleTileClick = (tabId: string) => {
    const sessionId = sessionStore.activeSessionId;
    if (sessionId) {
      sessionStore.setActiveTerminalTab(sessionId, tabId);
    }
  };

  const handleDismissError = () => {
    const id = sessionStore.activeSessionId;
    if (id && activeVibeStartError()) {
      clearVibeStartWarning(id);
      return;
    }
    sessionStore.clearError();
    setTerminalError(null);
  };

  const [codeNoticeAnchor, setCodeNoticeAnchor] = createSignal<HTMLDivElement>();
  const [chatNoticeAnchor, setChatNoticeAnchor] = createSignal<HTMLDivElement>();
  const repositoryRestoreNotices = (
    <section class="repository-restore-notices" aria-label="Activity notifications">
      <MigrationRetryNotice retry={migrationRetry} />
      <For each={Object.keys(sessionStore.repositoryRestoreNotices ?? {})}>{id => {
        const notice = () => sessionStore.repositoryRestoreNotices[id];
        const status = () => notice()?.status;
        const name = () => sessionStore.sessions.find(session => session.id === id)?.name;
        return (
          <Show when={status() && name()}>
            <div class="repository-restore-notice">
              <div role="status" aria-atomic="true">
                <strong>{notice()?.repo
                  ? status() === 'restoring' ? 'Cloning repository…'
                    : notice()?.outcome === 'exists' ? 'Repository folder already exists'
                    : notice()?.outcome === 'tracking-unconfirmed' ? 'Repository cloned; automatic restore not confirmed'
                    : status() === 'complete' ? 'Repository cloned' : 'Repository clone failed'
                  : status() === 'restoring' ? 'Restoring repositories…'
                    : status() === 'complete' ? 'Repositories restored' : 'Some repositories weren’t restored'}</strong>
                <Show when={!notice()?.repo && notice()?.repos?.length} fallback={<div class="repository-restore-notice__session">{name()}</div>}>
                  <ul class="repository-restore-notice__repos repository-restore-notice__session" role="list" aria-label="Repositories" tabindex={0}>
                    <For each={notice()?.repos}>{repo => <li>{repo}</li>}</For>
                  </ul>
                </Show>
                <Show when={notice()?.repo}>{repo => <div class="repository-restore-notice__session">{repo()}</div>}</Show>
              </div>
              <button type="button" aria-label={notice()?.repo ? 'Dismiss repository clone notification' : 'Dismiss repository restore notification'}
                onClick={() => sessionStore.dismissRepositoryRestore(id)}>
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="m6 6 12 12M18 6 6 18" />
                </svg>
              </button>
            </div>
          </Show>
        );
      }}</For>
    </section>
  ) as HTMLElement;
  createEffect(() => showOpenChatPanel() ? chatNoticeAnchor() : codeNoticeAnchor(), anchor => {
    // Move the existing live region so a surface switch does not remount its notices.
    if (anchor && repositoryRestoreNotices.parentNode !== anchor) anchor.appendChild(repositoryRestoreNotices);
  });

  const tours = createGuidedTours(() => props.userName, () => ({
    demo: props.onboardingActive === true && !props.enterpriseMode && !sessionStore.saasMode
      && (!showTerminal() || isPiWebSession(sessionStore.getActiveSession())),
    pi: piSurfaceAllowed(), github: githubStore.enabled,
    vscode: sessionStore.preferences.sessionMode === 'advanced', operators: sessionStore.operatorsAvailable,
  }));
  const tourSurface = createMemo<TourId | undefined>(() => {
    if (!tourRouteReady() || props.usageOpen || sessionStore.authExpired) return;
    if (isSettingsOpen()) return cloudflareReturn() ? undefined : 'settings';
    if (tours.operatorOpen()) return 'operator-runs';
    if (storageAnchor()) return 'storage';
    if (viewState() === 'dashboard') return 'dashboard';
    const session = sessionStore.getActiveSession();
    if (viewState() !== 'terminal' || session?.status !== 'running' || sessionStore.isSessionInitializing(session.id)
      || handoffTarget() || conversationChange() || switchLoadingWord() || piWebStatus()?.startupQuestion) return;
    if (showOpenChatPanel()) return 'vibe';
    if (!showPiWebPanel()) return 'code';
  });

  return (
    <div class="layout">
      <GuidedTourHost tours={tours} surface={tourSurface()} editorSession={editorTourSession()}
        blocked={showTilingOverlay() || !!terminalError() || !!sessionStore.error || !!activeVibeStartError()} />
      {/* SplashCursor - layout-level so it covers header + content */}
      <Show when={splashCursorEnabled()}><SplashCursor /></Show>

      {/* Auth expiry banner — shown when background polling detects expired session */}
      <Show when={sessionStore.authExpired}>
        <div class="layout-auth-banner" data-testid="auth-expired-banner">
          <span>Session expired. Please re-authenticate to continue.</span>
          <button type="button" onClick={() => window.location.reload()}>
            Refresh
          </button>
        </div>
      </Show>

      <Show when={!isSettingsOpen() && cloudflareRetryMessage(cloudflareReturn())}>
        {message => (
          <div class="layout-auth-banner layout-cloudflare-return">
            <div role="alert"><strong>Cloudflare Connect failed.</strong> {message()}</div>
            <div class="layout-cloudflare-return__actions">
              <button type="button" onClick={handleSettingsClick}>Open Integrations</button>
              <button type="button" aria-label="Dismiss Cloudflare connection failure"
                onClick={() => setCloudflareReturn(undefined)}>Dismiss</button>
            </div>
          </div>
        )}
      </Show>

      {/* Usage quota banners — dismissal persists per UTC month via localStorage. Implements REQ-SUB-018.
          REQ-ENTERPRISE-008 AC4: monthly compute quotas + the "Upgrade" CTA are a SaaS-billing concept,
          so the banners render only in SaaS mode — hidden in enterprise, onboarding, and default alike. */}
      <Show when={sessionStore.saasMode && usageWarning() === '80' && getDismissedQuotaLevel() == null}>
        <div class="layout-auth-banner layout-usage-warning" data-testid="usage-warning-80">
          <span>You've used 80% of your monthly compute quota. <a href="/app/subscribe">Upgrade plan</a></span>
          <button type="button" class="layout-banner-dismiss" aria-label="Dismiss" onClick={() => setDismissedQuotaLevel('80')}>&times;</button>
        </div>
      </Show>
      <Show when={sessionStore.saasMode && usageWarning() === '95' && getDismissedQuotaLevel() !== '95'}>
        <div class="layout-auth-banner layout-usage-critical" data-testid="usage-warning-95">
          <span>You've used 95% of your monthly compute quota. <a href="/app/subscribe">Upgrade now</a></span>
          <button type="button" class="layout-banner-dismiss" aria-label="Dismiss" onClick={() => setDismissedQuotaLevel('95')}>&times;</button>
        </div>
      </Show>
      <Show when={sessionStore.saasMode && usageWarning() === '100'}>
        <div class="layout-auth-banner layout-usage-exceeded" data-testid="usage-warning-100">
          <span>Monthly compute quota exceeded. Sessions cannot start until quota resets. <a href="/app/subscribe">Upgrade plan</a></span>
        </div>
      </Show>

      <OperatorTourContext value={tours}>
      <SessionPresence value={presenceSource}>
      <div class={['layout-workspace', {
        'layout-workspace--framed': framedWorkspace(),
        'layout-workspace--full': fullScreenWorkspace(),
        'layout-workspace--chat': showOpenChatPanel(),
      }]}
        data-workspace-keyboard={workspaceKeyboardInset() > 0 ? 'open' : undefined}
        data-chat-compact={activeChatCompactHeight() === undefined ? undefined : ''}
        style={{ '--workspace-keyboard-inset': `${workspaceKeyboardInset()}px`,
          '--chat-compact-height': activeChatCompactHeight() === undefined ? undefined : `${activeChatCompactHeight()}px` }}
        role={showOpenChatPanel() ? 'group' : undefined} aria-label={showOpenChatPanel() ? 'Vibe Chat' : undefined}>
        {/* Header - only shown when not on dashboard */}
        <Show when={!showDashboard()}>
          <Header
            userName={props.userName}
            enterpriseMode={props.enterpriseMode}
            onSettingsClick={handleSettingsClick}
            onStoragePanelToggle={handleStoragePanelToggle}
            storageOpen={!!storageAnchor()}
            onVaultOpen={sessionStore.activeSessionId && advancedVaultMode()
              ? () => handleVaultOpen(sessionStore.activeSessionId)
              : undefined}
            onVscodeOpen={sessionStore.activeSessionId
              && sessionStore.preferences.sessionMode === 'advanced'
              && sessionStore.getActiveSession()?.status === 'running'
              ? handleVscodeOpen
              : undefined}
            workspaceMode={sessionWorkspaceMode()}
            vaultReady={headerVaultStatus() === 'armed'}
            vaultStatus={headerVaultStatus()}
            onLogoClick={showDashboard() ? undefined : handleOpenDashboard}
            sessions={sessionStore.sessions}
            activeSessionId={sessionStore.activeSessionId}
            onSelectSession={handleSelectSession}
            onStopSession={id => { returnFromDropdown(id); void handleStopSession(id); }}
            onKillSession={id => {
              if (sessionStore.activeSessionId === id) returnFromDropdown(id, true);
              void sessionStore.killSession(id);
            }}
            onDeleteSession={(id, discardMemory) => {
              if (discardMemory === undefined || sessionStore.activeSessionId === id) returnFromDropdown(id);
              void handleDeleteSession(id, discardMemory);
            }}
            onCreateSession={handleCreateSession}
            vibeLaunch={vibeMode() ? {
              disabled: launchingVibe() || !sessionStore.r2Ready || isAtUsageQuota() || sessionStore.isAtSessionLimit()
                || sessionStore.bucketMigrating || !!sessionStore.bucketMigrationHaltedAt,
              create: createVibeSessionFromMenu,
            } : undefined}
            onOpenMultiView={handleOpenMultiView}
            onCloseMultiView={handleCloseMultiView}
          />
        </Show>

        <Show when={showOpenChatPanel()}>
          <div class="repository-restore-anchor repository-restore-anchor--chat" ref={setChatNoticeAnchor} />
        </Show>

        {/* Middle section - main content */}
        <div ref={workspaceRef} class={['layout-middle', { 'layout-middle--chat-expanding': !!activeChatPanelSize()?.expanding }]}>
          <p class="pi-web-conversation-announcement" role="status">{conversationChange()?.action === 'new'
            ? 'Creating conversation…' : conversationChange()?.action === 'select' ? 'Opening conversation…' : ''}</p>
          {/* Main content */}
          <TerminalArea
            workspaceMode={dashboardWorkspaceMode()}
            renderSessionVault={renderDashboardVault}
            launchingVibe={launchingVibe()}
            migrationRetry={migrationRetry}
            repositoryRestoreNotices={
              <div class="repository-restore-anchor" ref={setCodeNoticeAnchor} />
            }
            showTerminal={showTerminal()}
            resettingBehindStorage={resettingBehindStorage()}
            showPiWebPanel={showPiWebPanel()}
            preparePiWebPanel={preparePiWebPanel()}
            prepareNativeTerminal={prepareNativeTerminal()}
            codeAttachment={pendingCodeAttachment()}
            preserveDomFocus={preserveModeFocusOnAttach}
            handoffPending={!!handoffTarget()}
            switchShadeVisible={!!switchLoadingWord()}
            piWebTerminalConnect={terminalConnect()}
            piWebOpenReady={chatOpenReady()}
            onOpenChatStartup={handleChatStartupOpen}
            piWebShowDuringStartup={!!piWebStatus()?.startupQuestion
              || (piWebStatus()?.phase === 'failed' && !retryableChatStart()) || piWebStatus()?.phase === 'uncertain'}
            multiViewChats={multiViewChats()}
            retainPiWebPanel={retainedChats().length > 0 || multiViewChats().size > 0}
            parkedTerminalPane={!showTerminal() ? parkedTerminalPane() : undefined}
            piWebTerminalStatus={
              <PiWebSwitchControls progressInMenu={modeAvailable()} phase={piWebStatus()?.phase} surface={piWebStatus()?.surface} target={piWebSwitchingTarget() ?? piWebStatus()?.target}
                switching={!!piWebSwitchingTarget()}
                problem={piWebProblem()}
                onRetry={retryPiConversation()} />
            }
            piWebPanel={
              <>
              <Show when={!shownChatStatus().frame && showTerminal() && (showPiWebPanel() || preparePiWebPanel())}>
                <div class="pi-web-chat">
                  <Show when={!retryableChatStart()}>
                    <PiWebSwitchControls progressInMenu={modeAvailable()} phase={piWebStatus()?.phase} surface={piWebStatus()?.surface} target={piWebSwitchingTarget() ?? piWebStatus()?.target}
                      switching={!!piWebSwitchingTarget()} problem={piWebProblem()}
                      onRetry={retryPiConversation()} />
                  </Show>
                  <Show when={!piWebStatus() && !piWebProblem() && unavailableVibe()}>
                    <div class="pi-web-chat__space"><p role="status">Vibe is unavailable under the current workspace policy.</p></div>
                  </Show>
                </div>
              </Show>
              <For each={chatFrames()}>{frame => {
                const [, setConnected] = frame.connection;
                const selected = () => shownChatStatus().frame === frame;
                const tile = () => {
                  const slot = multiViewChats().get(frame.id);
                  return slot?.frame === frame ? slot : undefined;
                };
                const focused = () => !!tile() && tile()?.pane.id === terminalWorkspaceStore.getFocusedPaneId();
                const activate = () => {
                  const slot = tile();
                  if (slot && !focused()) terminalWorkspaceStore.setFocusedPane(slot.pane.id);
                };
                const selectedOpen = () => selected() && showOpenChatPanel();
                const recoveryEnabled = () => (selected() || !!tile()) && showTerminal();
                const prepareChatStart = () => recoveryEnabled() && awaitingChatStart() && frame.id === sessionStore.activeSessionId
                  && sessionStore.getInitProgressForSession(frame.id)?.readyGeneration === frame.generation;
                const outgoing = () => conversationChange()?.frame;
                const transferring = () => outgoing()?.scope === frame.scope && outgoing() !== shownChatStatus().frame;
                const showOutgoing = () => transferring() && outgoing() === frame && !questionConversationFrame();
                const preloading = () => transferring() && selected() && questionConversationFrame() !== frame;
                const { frames } = recoveryFor(frame.id, frame.generation);
                const attachment = frame.url.split('?', 1)[0];
                const retryBudget = frames.get(attachment) ?? { attempts: 0 };
                frames.set(attachment, retryBudget);
                const parked = untrack(() => retainedChats().find(entry => entry.frame === frame)?.status ?? tile()?.status ?? shownChatStatus().status!);
                const frameStatus = () => selected() ? shownChatStatus().status! : showOutgoing() ? conversationChange()!.status : tile()?.status ?? parked;
                const conversationAction = () => (selected() || showOutgoing()) && conversationChange()?.frame.scope === frame.scope
                  ? conversationChange()?.action : undefined;
                const switchingTarget = () => selected() ? piWebSwitchingTarget() : undefined;
                return <div class={['pi-web-chat', { 'layout-hidden-handoff-pane': preloading(), 'pi-web-chat--active': selected() && !preloading(),
                  'tiled-terminal-slot': !!tile(), 'tiled-terminal-slot--active': focused() }]}
                  data-slot={tile()?.index} onPointerDown={activate}
                  style={{ display: selected() || showOutgoing() || tile() ? undefined : 'none', order: tile()?.index.toString(), visibility: preloading() ? 'hidden' : undefined }}
                  inert={preloading() || showOutgoing()}>
                  <PiWebChat sessionId={frame.id} generation={frame.generation} status={frameStatus()}
                    onActivate={activate} vibeEnterSends={selectedOpen() || tile() ? vibeEnterSends() : undefined}
                    progressInMenu={modeAvailable()} onRetry={selected() ? retryPiConversation() : undefined}
                    conversationAction={conversationAction()}
                    onConversationChange={(action, phase) => {
                      if (tile() && phase === 'accepted') void frame.scope.refresh();
                      if (!selected() || frame.scope !== piWeb()) return;
                      if (phase === 'start') setConversationChange({ frame, action, status: shownChatStatus().status! });
                      else if (phase === 'rejected' || phase === 'unchanged') setConversationChange(change => change?.frame === frame ? undefined : change);
                      else if (phase === 'accepted') void frame.scope.refresh();
                    }}
                    onPanelSize={size => reportChatPanelSize(frame, size)}
                    fitTabletKeyboard={selectedOpen()}
                    onKeyboardInset={inset => { if (selected()) setChatKeyboardFit(inset > 0 ? { frame, inset } : undefined); }}
                    prepareChatStart={prepareChatStart()}
                    recoveryEnabled={recoveryEnabled()} retryBudget={retryBudget}
                    onConnectionChange={setConnected}
                    onStartupReady={(ready, focus) => reportChatLoad(frame, ready, focus)}
                    onFrameExhausted={() => { if (selected()) setExhaustedChatFrame(frame); }}
                    problem={selected() ? piWebProblem() : tile() && frame.scope.showUnavailable() ? 'Could not read the current Pi surface.' : undefined}
                    switchingTarget={switchingTarget()} />
                </div>;
              }}</For>
              </>
            }
            showTilingOverlay={showTilingOverlay()}
            onTilingButtonClick={handleTilingButtonClick}
            onSelectTilingLayout={handleSelectTilingLayout}
            onCloseTilingOverlay={handleCloseTilingOverlay}
            onTileClick={handleTileClick}
            onOpenSessionById={handleOpenSessionById}
            onWorkspaceReady={publishReadyWorkspace}
            onOpenMultiView={handleOpenMultiView}
            onDashboardSessionSelect={handleSelectSession}
            onCreateSession={handleCreateSession}
            onStartSession={handleStartSession}
            onOpenVscodeSession={openVscodeSession}
            onStopSession={handleStopSession}
            onDeleteSession={handleDeleteSession}
            onTerminalError={setTerminalError}
            error={activeVibeStartError() || sessionStore.error || terminalError()}
            onStorageEntry={props.onStorageEntry}
            onDismissError={handleDismissError}
            viewState={viewState()}
            userName={props.userName}
            onSettingsClick={handleSettingsClick}
            enterpriseMode={props.enterpriseMode}
          />
          <Show when={switchLoadingWord()}>{word => (
            <div class="layout-switch-shade session-status-label" role="status" aria-live="off" aria-label={`LOADING ${word()}`}>
              <span class="session-status-label__word" aria-hidden="true"><ScrambleText text="LOADING" skipInitialHold /></span>
              <span class="session-status-label__word" aria-hidden="true"><ScrambleText text={word()} skipInitialHold /></span>
            </div>
          )}</Show>
        </div>
      </div>
      </SessionPresence>
      </OperatorTourContext>

      {/* Settings Panel - slides in from right */}
      <SettingsPanel tours={tours} onFullScreenChange={setFullScreenSessions} onVibeEnterChange={setVibeEnterSends} isOpen={isSettingsOpen()} onClose={handleSettingsClose} currentUserEmail={props.userName} currentUserRole={props.userRole} enterpriseMode={props.enterpriseMode} mcpReturnOutcome={props.mcpReturnOutcome} cloudflareReturn={cloudflareReturn()} splashCursorPreference={splashCursorPreference} />

      {/* Standalone Storage stays outside the clipped workspace */}
      <StoragePanel isOpen={!!storageAnchor()} anchorRef={storageAnchor()} workspaceRef={workspaceRef}
        onClose={handleStoragePanelClose} onStorageEntry={props.onStorageEntry} />

    </div>
  );
};

export default Layout;
