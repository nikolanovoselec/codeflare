import { branding, WORDMARK } from '../lib/brand';
import { isPiWebSession } from '../lib/pi-web-session';
import { Component, Show, For, flush, onSettled, onCleanup, createSignal, createMemo, createEffect, createTrackedEffect, Switch, Match } from 'solid-js';
import PiWorkspaceMode, { type PiWorkspaceModeBinding } from './PiWorkspaceMode';
import ConnectCard from './github/ConnectCard';
import ClonePicker from './github/ClonePicker';
import '../styles/github-panel.css';
import { Portal, type JSX } from '@solidjs/web';
import { mdiCogOutline, mdiShieldAccount, mdiAccountOutline, mdiRocketLaunchOutline, mdiChartBar, mdiLogout, mdiFlipVertical, mdiReflectHorizontal, mdiGithub, mdiSourceRepository } from '@mdi/js';
import Icon from './Icon';
import IconButton from './ui/IconButton';
import type { MultiViewWorkspace, SessionWithStatus, AgentType, TabConfig, PiSurface } from '../types';
import { storageStore } from '../stores/storage';
import { recreateAgentConfigs } from '../api/storage';
import type { MigrationRetry } from './MigrationRetryNotice';
import { createStorageDownloadPolicy, downloadFile } from '../lib/download';
import { getGravatarUrl, gravatarExists } from '../lib/gravatar';
import SessionStatCard from './SessionStatCard';
import SessionContextMenu from './SessionContextMenu';
import StatCards from './StatCards';
import { StatCard, StatCardMetric } from './StatCard';
import StorageBrowser from './StorageBrowser';
import GitHubPanel from './github/GitHubPanel';
import FilePreview from './FilePreview';
import DownloadsDisabledPopup from './DownloadsDisabledPopup';
import CreateSessionDialog from './CreateSessionDialog';
import SessionLimitPopup from './SessionLimitPopup';
import ScrambleText from './ScrambleText';
import TipsRotator from './TipsRotator';
import DashboardGuide from './DashboardGuide';
import { dashboardTipsEnabled } from '../stores/preferences';
import { sessionStore, isAtUsageQuota } from '../stores/session';
import { terminalWorkspaceStore } from '../stores/terminal-workspace';
import { canOpenBrowserIde, fitRecentSessions, orderedSessionCards, isSessionCloneTarget, isShutdownInProgress, recoveryDeleteFence, sessionCardStatus } from '../lib/session-presentation';
import { createTerminalViewportClass } from '../lib/mobile';
import { measureHeaderActions, measureProfileMenu } from '../lib/header-fit';
import { githubStore } from '../stores/github';
import type { GithubRepo } from '../api/github';
import { formatRepoAge } from '../lib/format';
import { consumeGithubConnectReturn } from '../lib/github-connect-return';
import { getBrowserTimezone, syncBrowserTimezone } from '../lib/timezone-sync';
import { MULTIVIEW_ICON } from '../lib/terminal-config';
import UsageInlineBadge from './UsageInlineBadge';
import OperatorActivityButton from './OperatorActivityButton';
import '../styles/pi-web-chat.css';
import '../styles/dashboard.css';

interface DashboardProps {
  onStorageEntry?: () => Promise<boolean>;
  workspaceMode?: PiWorkspaceModeBinding;
  renderSessionVault?: (session: SessionWithStatus) => JSX.Element;
  launchingVibe?: boolean;
  migrationRetry: MigrationRetry;
  sessions: SessionWithStatus[];
  onCreateSession: (agentType?: AgentType, tabConfig?: TabConfig[], surface?: PiSurface, implicitAgent?: boolean, repo?: string) => void | Promise<void>;
  onStartSession: (id: string, surface?: PiSurface) => void;
  onOpenVscodeSession: (id: string) => void;
  onOpenSessionById: (id: string, surface?: PiSurface) => void;
  onOpenMultiView?: () => void;
  onStopSession: (id: string) => void;
  onDeleteSession: (id: string, discardMemory?: string) => void;
  viewState: 'dashboard' | 'expanding' | 'collapsing';
  userName?: string;
  onSettingsClick?: () => void;
  enterpriseMode?: boolean;
}

const Dashboard: Component<DashboardProps> = (props) => {
  const showTips = () => dashboardTipsEnabled(sessionStore.preferences);
  const [collapseReady, setCollapseReady] = createSignal(false);
  const viewport = createTerminalViewportClass();
  const [panelFace, setPanelFace] = createSignal<'github' | 'storage'>('github');
  const vibe = () => props.workspaceMode?.value === 'chat';
  const [multiViewWorkspace, setMultiViewWorkspace] = createSignal<MultiViewWorkspace | null>(null);
  createTrackedEffect(() => {
    setMultiViewWorkspace(vibe() ? null : terminalWorkspaceStore.reconcileMultiView(props.sessions, viewport()));
  });
  const directPiLaunch = () => vibe() || (sessionStore.preferences.sessionMode === 'advanced'
    && sessionStore.preferences.defaultWorkspace === 'vscode' && sessionStore.allowedAgents?.includes('pi') === true);
  const [githubReturnError, setGithubReturnError] = createSignal<string | null>(null);
  const sessionCreateDisabled = () => props.launchingVibe || !sessionStore.r2Ready || isAtUsageQuota()
    || sessionStore.preseedUpgrading || (sessionStore.managedReleaseStatus === 'upgrading' && !sessionStore.preseedUpgradeFailed)
    || sessionStore.managedReleaseStatus === 'update_pending' || Boolean(migrationStatus());
  const repoActivity = (repo: GithubRepo) => {
    const pushed = repo.pushed_at ? Date.parse(repo.pushed_at) : NaN;
    return Number.isFinite(pushed) ? pushed : Date.parse(repo.updated_at);
  };
  const recentRepos = createMemo(() => githubStore.repos
    .map(repo => ({ repo, timestamp: repoActivity(repo) }))
    .filter(item => Number.isFinite(item.timestamp))
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, 3)
    // Key the controls by the original repositories, not fresh ranking objects.
    .map(item => item.repo));
  const offerClonePicker = () => !vibe() || sessionStore.sessions.some(session => isSessionCloneTarget(session) && isPiWebSession(session));
  const [repoClonePicker, setRepoClonePicker] = createSignal<{ repo: GithubRepo; anchor: HTMLButtonElement; vibeOnly: boolean }>();
  const [retryingRepos, setRetryingRepos] = createSignal(false);
  createEffect(() => githubStore.canRetryInitialRepos && !retryingRepos(), retry => {
    if (!retry) return;
    const timer = setTimeout(async () => {
      setRetryingRepos(true);
      try { await githubStore.retryInitialRepos(); }
      finally { setRetryingRepos(false); }
    }, 5000);
    return () => clearTimeout(timer);
  });
  const knownEmptyRepos = () => githubStore.page > 0 && !githubStore.loading && !githubStore.error
    && !githubStore.hasMore && githubStore.repos.length === 0;
  const credentialRejected = () => githubStore.repoErrorCode === 'GITHUB_CREDENTIAL_REJECTED';
  createTrackedEffect(() => {
    const selected = repoClonePicker();
    if (selected && (selected.vibeOnly !== vibe() || !githubStore.enabled || !githubStore.connected
      || credentialRejected() || githubStore.repoErrorCode === 'NOT_CONNECTED'
      || !recentRepos().includes(selected.repo) || !selected.anchor.isConnected)) {
      setRepoClonePicker(undefined);
    }
  });

  const effectiveFace = () => (githubStore.enabled ? panelFace() : 'storage');
  const [showCreateDialog, setShowCreateDialog] = createSignal(false);
  const [showLimitPopup, setShowLimitPopup] = createSignal(false);
  const [recreateLoading, setRecreateLoading] = createSignal(false);
  const [recreateError, setRecreateError] = createSignal<string | null>(null);
  const [recreateMessage, setRecreateMessage] = createSignal<string | null>(null);
  const migrationStatus = () => sessionStore.bucketMigrationHaltedAt ? 'Migration halted'
    : sessionStore.bucketMigrating
      ? (sessionStore.bucketMigrationPercent != null ? `Migrating ${sessionStore.bucketMigrationPercent}%` : 'Migrating')
      : null;
  createEffect(
    () => showCreateDialog() && (sessionCreateDisabled() || sessionStore.isAtSessionLimit() || sessionStore.preseedUpgradeFailed || directPiLaunch()),
    blocked => { if (blocked) setShowCreateDialog(false); },
  );
  const showUpgradeRecovery = () => sessionStore.preseedUpgradeFailed
    && !sessionStore.preseedUpgrading
    && !migrationStatus()
    && sessionStore.managedReleaseStatus !== 'update_pending';
  const recoveryAction = () => sessionStore.bucketMigrationHaltedAt ? 'migration' : showUpgradeRecovery() ? 'recreate' : undefined;
  const handleRecreate = async () => {
    if (recreateLoading() || sessionStore.preseedUpgrading || !showUpgradeRecovery()) return;
    setRecreateLoading(true);
    setRecreateError(null);
    setRecreateMessage(null);
    try {
      const result = await sessionStore.runPreseedUpdate(recreateAgentConfigs);
      const parts = [`Recreated ${result.written.length} agent config file(s).`];
      if (result.deleted && result.deleted.length > 0) parts.push(`Removed ${result.deleted.length} file(s) from previous mode.`);
      setRecreateMessage(parts.join(' '));
    } catch (error) {
      setRecreateError(error instanceof Error ? error.message : 'Failed to recreate agent configurations.');
    } finally {
      setRecreateLoading(false);
    }
  };
  const [showUserMenu, setShowUserMenu] = createSignal(false);
  const [gravatarOk, setGravatarOk] = createSignal(false);
  // Probe Gravatar existence once via fetch (no <img onError> console noise).
  createEffect(() => props.enterpriseMode ? undefined : props.userName, email => {
    if (!email) { setGravatarOk(false); return; }
    gravatarExists(email, 48).then(setGravatarOk);
  });
  const [profileEmail, setProfileEmail] = createSignal<HTMLDivElement>();
  // Register disposal on the conditional branch, not in the unowned ref callback.
  const bindDiv = (set: typeof setProfileEmail) => {
    let element: HTMLDivElement;
    onSettled(() => {
      set(element);
      return () => { set(current => current === element ? undefined : current); };
    });
    return (node: HTMLDivElement) => { element = node; };
  };
  const [userMenuPos, setUserMenuPos] = createSignal({ top: 0, right: 0, sheet: false });
  let userBtnRef: HTMLButtonElement | undefined;
  createEffect(() => showUserMenu() ? profileEmail() : null, email => {
    if (email === null) return;
    const update = () => {
      const emailHeight = email?.parentElement
        ? email.offsetHeight + (Number.parseFloat(getComputedStyle(email.parentElement).rowGap) || 0) : 0;
      if (userBtnRef) setUserMenuPos(measureProfileMenu(userBtnRef, emailHeight));
    };
    update();
    window.addEventListener('resize', update);
    const observer = email && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : undefined;
    if (email) observer?.observe(email);
    return () => {
      window.removeEventListener('resize', update);
      observer?.disconnect();
    };
  });
  let dashboardHeader!: HTMLDivElement;
  let headerActions!: HTMLDivElement;
  const [operatorInProfile, setOperatorInProfile] = createSignal(false);
  const [operatorProfileMount, setOperatorProfileMount] = createSignal<HTMLDivElement>();
  createEffect(() => props.workspaceMode && sessionStore.enterpriseMode, enabled => {
    if (!enabled || typeof ResizeObserver === 'undefined') {
      setOperatorInProfile(false);
      return;
    }
    const measure = () => {
      if (dashboardHeader.clientWidth > 0) {
        setOperatorInProfile(measureHeaderActions(dashboardHeader, headerActions, ['operators']).overflow.includes('operators'));
      }
    };
    const observer = new ResizeObserver(measure);
    observer.observe(dashboardHeader);
    observer.observe(headerActions);
    measure();
    return () => observer.disconnect();
  });

  const [newSessionBtnRef, setNewSessionBtnRef] = createSignal<HTMLButtonElement>();
  const visibleSessions = createMemo(() => orderedSessionCards(props.sessions));
  const [sessionList, setSessionList] = createSignal<HTMLDivElement>();
  const [sessionOverflow, setSessionOverflow] = createSignal(false);
  createEffect(() => [sessionList(), visibleSessions()] as const, ([list, sessions]) => {
    if (!list || !sessions.length) {
      setSessionOverflow(false);
      return;
    }
    const measure = () => {
      fitRecentSessions(list);
      setSessionOverflow(list.scrollHeight > list.clientHeight);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    for (const card of list.children) observer.observe(card);
    return () => observer.disconnect();
  });

  // Wait for a confirmed removal. A rejected delete or a change of focus is not a handoff.
  let pendingDelete: string | undefined;
  createEffect(visibleSessions, sessions => {
    if (!pendingDelete || sessions.some(session => session.id === pendingDelete)) return;
    pendingDelete = undefined;
    // Resolve against the live list after the confirmation portal and removed card are gone.
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active?.isConnected && active !== document.body) return;
      const target = sessionList()?.querySelector<HTMLButtonElement>('button:not([disabled])') ?? newSessionBtnRef();
      if (target?.isConnected && !target.disabled) target.focus();
    });
  });
  const managedUpgradePercent = createMemo(() => {
    if (sessionStore.managedReleaseStatus !== 'upgrading' || sessionStore.preseedUpgradeFailed || migrationStatus()) return undefined;
    const progress = sessionStore.managedReleaseProgress;
    if (!progress?.total) return '0%';
    return `${Math.min(100, Math.max(0, (progress.completed / progress.total) * 100))}%`;
  });
  const seedUpdateLabel = createMemo(() => {
    if (migrationStatus()) return undefined;
    if (sessionStore.managedReleaseStatus === 'update_pending') return 'Update pending';
    if (showUpgradeRecovery()) return 'Retry upgrade';
    if (sessionStore.managedReleaseStatus !== 'upgrading') return sessionStore.preseedUpgrading ? 'Updating' : undefined;
    const progress = sessionStore.managedReleaseProgress;
    if (progress?.phase === 'finalizing') return 'Finalizing';
    if (progress?.phase === 'writing') return `UPGRADING\n${progress.completed}/${progress.total}`;
    return 'Upgrading';
  });
  const managedUpgradeAriaLabel = createMemo(() => {
    if (sessionStore.managedReleaseStatus !== 'upgrading') return undefined;
    const progress = sessionStore.managedReleaseProgress;
    if (progress?.phase === 'finalizing') return 'Finalizing managed resources';
    if (progress?.phase === 'writing') return `Upgrading managed resources, ${progress.completed} of ${progress.total} complete`;
    return 'Upgrading managed resources';
  });
  const [menuState, setMenuState] = createSignal<{ isOpen: boolean; position: { x: number; y: number }; session: SessionWithStatus | null }>({
    isOpen: false,
    position: { x: 0, y: 0 },
    session: null,
  });
  const menuSession = createMemo(() => visibleSessions().find(session => session.id === menuState().session?.id));
  const recoveryDeleteToken = () => {
    const session = menuSession();
    const fence = recoveryDeleteFence(session);
    return fence && session && !sessionStore.isMemoryRetryPending(session.id) ? fence : undefined;
  };
  const menuStatus = () => { const session = menuSession(); return session && sessionCardStatus(session); };

  let githubFaceRef: HTMLDivElement | undefined;
  let storageFaceRef: HTMLDivElement | undefined;
  const flipBrowsers = () => viewport() === 'mobile';
  const flipTo = (face: 'github' | 'storage') => {
    const incoming = face === 'github' ? githubFaceRef : storageFaceRef;
    if (incoming?.hidden) {
      // Publish the tour's capture-phase reveal before reading the DOM. Restarting
      // a revealed face's animation would collapse its target during measurement.
      flush();
      if (incoming.hidden) incoming.removeAttribute('data-tour-revealed');
    }
    setPanelFace(face);
    if (!flipBrowsers()) return;
    onSettled(() => {
      if (vibe() || !flipBrowsers() || effectiveFace() !== face) return;
      const destination = face === 'github' ? githubFaceRef : storageFaceRef;
      destination?.querySelector<HTMLButtonElement>('.github-flip-btn, .panel-flip-back-btn')?.focus();
    });
  };

  const bindBrowserBand = () => {
    let band: HTMLDivElement | undefined;
    // Reveal for Back/Next without activating a control, transferring focus,
    // or measuring the zero-height first frame of the manual flip animation.
    const reveal = (event: Event) => {
      const face = event.target;
      if (!flipBrowsers() || !(face instanceof HTMLElement) || !face.hidden
        || (face !== githubFaceRef && face !== storageFaceRef)) return;
      face.setAttribute('data-tour-revealed', '');
      setPanelFace(face === githubFaceRef ? 'github' : 'storage');
    };

    // A phone can focus the flip button without synthesizing a click. Complete
    // a tap on release through the same click path used by keyboard and tours.
    let tap: { button: HTMLButtonElement; start: Touch } | undefined;
    const cancelTap = () => { tap = undefined; };
    const startTap = (event: TouchEvent) => {
      const button = event.target instanceof Element
        ? event.target.closest<HTMLButtonElement>('.github-flip-btn, .panel-flip-back-btn') : null;
      tap = button && event.touches.length === 1 ? { button, start: event.touches[0] } : undefined;
    };
    const withinTap = (point: Touch | undefined) => tap && point && point.identifier === tap.start.identifier
      && Math.hypot(point.clientX - tap.start.clientX, point.clientY - tap.start.clientY) <= 10;
    const moveTap = (event: TouchEvent) => {
      if (event.touches.length !== 1 || !withinTap(event.touches[0])) cancelTap();
    };
    const endTap = (event: TouchEvent) => {
      const button = withinTap(event.changedTouches[0]) && tap?.button;
      cancelTap();
      if (!button || event.touches.length || event.defaultPrevented || !event.cancelable
        || !flipBrowsers() || !band?.contains(button) || button.closest('[hidden]')) return;
      event.preventDefault(); // Suppress the compatibility click on the incoming face.
      button.click();
    };

    onCleanup(() => {
      if (!band) return;
      band.removeEventListener('tour-reveal', reveal);
      band.removeEventListener('touchstart', startTap);
      band.removeEventListener('touchmove', moveTap);
      band.removeEventListener('touchcancel', cancelTap);
      band.removeEventListener('touchend', endTap);
      if (!band.contains(document.activeElement)) return;
      queueMicrotask(() => {
        if (vibe() && document.activeElement === document.body) {
          dashboardHeader.querySelector<HTMLButtonElement>('[data-workspace-mode-focus]')?.focus();
        }
      });
    });
    return (element: HTMLDivElement) => {
      band = element;
      band.addEventListener('tour-reveal', reveal);
      band.addEventListener('touchstart', startTap, { passive: true });
      band.addEventListener('touchmove', moveTap, { passive: true });
      band.addEventListener('touchcancel', cancelTap);
      band.addEventListener('touchend', endTap, { passive: false });
    };
  };

  onSettled(() => {
    setGithubReturnError(consumeGithubConnectReturn());
    sessionStore.startR2Polling();

    // Both summaries and the optional Code browser share the current account and pages.
    void githubStore.loadStatus?.();

    // REQ-MEM-001 AC4: capture the browser's IANA timezone and sync it
    // to the user's preferences so the next session start propagates
    // USER_TIMEZONE into the container env. Best-effort; never blocks.
    if (typeof sessionStore.updatePreferences === 'function') {
      void syncBrowserTimezone({
        currentTimezone: sessionStore.preferences?.userTimezone,
        browserTimezone: getBrowserTimezone(),
        updatePreferences: sessionStore.updatePreferences,
      });
    }

    // User menu close is handled by the Portal overlay onClick — no document
    // mousedown listener needed. Document mousedown fires before click on mobile,
    // racing with button onClick and swallowing navigation events.
  });

  // Double requestAnimationFrame to ensure the browser has painted with --expanded
  // before removing the class, so the CSS transition actually fires.
  createEffect(() => props.viewState, state => {
    if (state === 'collapsing') {
      setCollapseReady(false);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setCollapseReady(true);
        });
      });
    }
  });

  const panelExpanded = createMemo(() => {
    if (props.viewState === 'expanding') return true;
    if (props.viewState === 'collapsing') return !collapseReady();
    return false;
  });

  const handleSessionSelect = (session: SessionWithStatus) => {
    if (isShutdownInProgress(session.shutdownPhase) || (session.shutdownPhase && sessionStore.isMemoryRetryPending(session.id))) return;
    if (session.workspace !== 'vscode') {
      props.onOpenSessionById(session.id);
      return;
    }
    const status = sessionCardStatus(session);
    if (status === 'stopped' || status === 'error' || session.editorReadyError === true) {
      props.onStartSession(session.id);
    } else if (canOpenBrowserIde(session)) {
      props.onOpenVscodeSession(session.id);
    }
  };

  const handlePreviewBack = () => {
    storageStore.closePreview();
  };

  const storageVisible = () => props.viewState === 'dashboard' && !vibe()
    && (!flipBrowsers() || effectiveFace() === 'storage');
  const storagePolicy = createStorageDownloadPolicy(() => props.onStorageEntry?.());
  createEffect(() => storageVisible() && sessionStore.r2Ready, storagePolicy.setActive);
  createEffect(() => props.viewState === 'dashboard' && sessionStore.r2Ready, (ready) => {
    // Ancillary status can supply counts without the bucket name or quota.
    const stats = storageStore.stats;
    if (ready && (!stats?.bucketName || stats.maxStorageBytes === undefined)) void storageStore.fetchStats();
  });
  onCleanup(() => storagePolicy.setActive(false));

  const handlePreviewDownload = async () => {
    const file = storageStore.previewFile;
    if (!file || !storageVisible()) return;
    const verified = storagePolicy.verify();
    if (verified !== true && !await verified) return;
    if (storageStore.previewFile !== file || !storageVisible()) return;
    // View-only storage: surface the friendly notice instead of a raw failure.
    if (storageStore.downloadsDisabled) {
      storageStore.showDownloadsNotice();
      return;
    }
    // Fetch-based (via the shared helper) so a stale flag + a server 403 still shows
    // the notice rather than a broken-looking download.
    if ((await downloadFile(file.key)) === 'blocked') storageStore.showDownloadsNotice();
  };

  const handleMenuClick = (e: MouseEvent, session: SessionWithStatus) => {
    setMenuState({ isOpen: true, position: { x: e.clientX, y: e.clientY }, session });
  };

  const handleMenuClose = () => {
    setMenuState({ isOpen: false, position: { x: 0, y: 0 }, session: null });
  };

  createEffect(() => menuState().isOpen && !menuSession(), stale => {
    if (stale) handleMenuClose();
  });

  return (
    <div class="dashboard-container" data-testid="dashboard">
      <div class="dashboard-panel-wrapper">
        <div class={['dashboard-panel-header', { 'header-with-workspace-mode': !!props.workspaceMode }]} ref={dashboardHeader}>
          <div data-tour="dashboard-home" class={['header-logo', { 'header-navigation': !!props.workspaceMode }]}>
            <Show when={branding().iconVersion} keyed>{version => (
              <img src={`/api/branding/icon/${version}`} width={22} height={22} alt="" class="header-logo-icon"
                onError={event => { event.currentTarget.hidden = true; }} />
            )}</Show>
            <ScrambleText text={branding().title || WORDMARK} class="header-logo-text header-logo-text--scramble" />
          </div>
          <div class="header-spacer" />
          <div class="header-actions" ref={headerActions}>
            <Show when={props.workspaceMode}>{mode => <PiWorkspaceMode {...mode()} fitContainer />}</Show>
            {/* Usage and Guided Setup are available in every deployment mode. */}
            <div class="header-user-wrapper">
              <button
                type="button"
                ref={userBtnRef}
                class="header-user-menu"
                data-tour="dashboard-profile" data-testid="header-user-menu"
                aria-label="User menu"
                title="User menu"
                onClick={() => setShowUserMenu(open => !open)}
              >
                <Show when={!props.enterpriseMode && props.userName && gravatarOk()} fallback={<Icon path={mdiShieldAccount} size={24} class="header-user-avatar" />}>
                  <img src={getGravatarUrl(props.userName!, 48)} alt="Avatar" class="header-user-avatar-img" width={24} height={24} />
                </Show>
              </button>
            </div>
            {/* Profile and Guided Setup use plain <a> tags — SolidJS Router's
                top-level DOM listener intercepts clicks for client-side navigation.
                Keep Usage mounted through bubbling before dismissing the portal.
                Logout uses window.location.href since it's a real server redirect. */}
            <Portal>
              <Show when={showUserMenu()}>
                <div class="header-user-dropdown-overlay" data-testid="header-user-dropdown-overlay"
                  onClick={event => { if (event.target === event.currentTarget) setShowUserMenu(false); }}>
                  <div
                    class={['header-user-dropdown header-user-dropdown--portal header-user-dropdown--profile', { 'header-user-dropdown--sheet': userMenuPos().sheet }]}
                    data-testid="header-user-dropdown"
                    style={!userMenuPos().sheet ? {
                      top: `${userMenuPos().top}px`, right: `${userMenuPos().right}px`,
                      '--profile-menu-top': `${userMenuPos().top}px`, '--profile-menu-right': `${userMenuPos().right}px`,
                    } : undefined}
                  >
                    <Show when={props.userName}>{email => (
                      <div class="header-user-email" ref={bindDiv(setProfileEmail)}><span title={email()}>{email()}</span></div>
                    )}</Show>
                    <div class="header-user-profile-actions" role="group" aria-label="Account actions">
                      <Show when={operatorInProfile()}><div ref={bindDiv(setOperatorProfileMount)} /></Show>
                      <Show when={sessionStore.saasMode}>
                        <a
                          href="/app/subscribe"
                          class="header-user-dropdown-item"
                          data-testid="header-user-dropdown-profile"
                        >
                          <Icon path={mdiAccountOutline} size={16} />
                          <span>Subscription</span>
                        </a>
                      </Show>
                      <a
                        href="/app/usage"
                        class="header-user-dropdown-item"
                        data-testid="header-user-dropdown-usage"
                        onClick={() => queueMicrotask(() => setShowUserMenu(false))}
                      >
                        <Icon path={mdiChartBar} size={16} />
                        <span>Usage</span>
                        <UsageInlineBadge />
                      </a>
                      <a
                        href="/app/onboarding"
                        class="header-user-dropdown-item"
                        data-testid="header-user-dropdown-onboarding"
                      >
                        <Icon path={mdiRocketLaunchOutline} size={16} />
                        <span>Guided Setup</span>
                      </a>
                      <Show when={!sessionStore.enterpriseMode}>
                        <button
                          type="button"
                          class="header-user-dropdown-item header-user-dropdown-item--danger"
                          data-testid="header-user-dropdown-logout"
                          onClick={() => { window.location.href = '/auth/logout'; }}
                        >
                          <Icon path={mdiLogout} size={16} />
                          <span>Logout</span>
                        </button>
                      </Show>
                    </div>
                  </div>
                </div>
              </Show>
            </Portal>
            {/* Dashboard: enterprise operator activity stays adjacent to account identity,
                before Settings (REQ-OPERATOR-040 AC1). The dashboard draws its own header,
                so Header.tsx's dashboard branch never renders here. */}
            <Show when={sessionStore.enterpriseMode}>
              <div data-overflow-action="operators" hidden={operatorInProfile()}>
                <OperatorActivityButton enabled compact={viewport() === 'mobile'} inProfile={operatorInProfile()}
                  profileMount={() => showUserMenu() ? operatorProfileMount() : undefined}
                  onOpenFromProfile={() => setShowUserMenu(false)} returnFocus={() => userBtnRef?.focus()} />
              </div>
            </Show>
            <button type="button" class="header-settings-button" data-tour="dashboard-settings" data-testid="dashboard-settings-button" title="Settings" onClick={() => props.onSettingsClick?.()}>
              <Icon path={mdiCogOutline} size={20} />
            </button>
          </div>
        </div>
        <div class={`dashboard-panel ${panelExpanded() ? 'dashboard-panel--expanded' : ''}`} data-testid="dashboard-floating-panel">
          <div class="dashboard-panel-body">
            <div class="dashboard-content">
              <div class="dashboard-shared" data-testid="dashboard-panel-left">
                <div class="dashboard-launch">
                  <Show when={showTips()}><TipsRotator /></Show>
                  <div class="dashboard-new-session-wrapper">
                    <Portal>
                      <CreateSessionDialog
                        isOpen={showCreateDialog() && !directPiLaunch()}
                        onClose={() => setShowCreateDialog(false)}
                        onSelect={(agentType, tabConfig) => {
                          setShowCreateDialog(false);
                          props.onCreateSession(agentType, tabConfig);
                        }}
                        anchorRef={newSessionBtnRef()}
                      />
                    </Portal>
                    <Portal>
                      <SessionLimitPopup
                        isOpen={showLimitPopup()}
                        onClose={() => setShowLimitPopup(false)}
                        sessionsRunning={sessionStore.sessions.filter(s => s.status === 'running' || s.status === 'initializing').length}
                        sessionsLimit={sessionStore.maxSessions}
                        anchorRef={newSessionBtnRef()}
                      />
                    </Portal>
                    <button
                      type="button"
                      ref={setNewSessionBtnRef}
                      class={`dashboard-new-session-btn ${!seedUpdateLabel() && sessionStore.isAtSessionLimit() ? 'dashboard-new-session-btn--limited' : ''}`}
                      data-tour={seedUpdateLabel() || migrationStatus() ? undefined : 'dashboard-create'} data-testid="dashboard-new-session"
                      data-launch={sessionStore.isAtSessionLimit() ? 'limit' : directPiLaunch() ? 'direct' : 'picker'}
                      data-seed-update={seedUpdateLabel() ? '' : undefined}
                      style={{ '--upgrade-progress': managedUpgradePercent() }}
                      disabled={sessionCreateDisabled()}
                      aria-label={migrationStatus() ?? (sessionStore.managedReleaseStatus === 'update_pending' ? 'Session environment update pending until session stops' : sessionStore.preseedUpgradeFailed && !sessionStore.preseedUpgrading ? 'Retry upgrade' : managedUpgradeAriaLabel() ?? (sessionStore.preseedUpgrading ? 'Updating session environment' : !sessionStore.r2Ready ? 'Waiting for storage setup' : isAtUsageQuota() ? 'Monthly compute quota exceeded' : sessionStore.isAtSessionLimit() ? 'Session limit reached' : 'Create new session'))}
                      onClick={async () => {
                        if (props.launchingVibe) return;
                        if (sessionStore.preseedUpgradeFailed) {
                          void sessionStore.retryPreseedUpgrade();
                          return;
                        }
                        if (sessionStore.isAtSessionLimit()) {
                          setShowLimitPopup(open => !open);
                        } else if (directPiLaunch()) {
                          setShowCreateDialog(false);
                          try { await props.onCreateSession('pi', undefined, vibe() ? 'chat' : undefined, true); }
                          catch { /* The session store already reports launch errors. */ }
                        } else {
                          setShowCreateDialog(open => !open);
                        }
                      }}
                    >
                      {migrationStatus() ?? seedUpdateLabel() ?? <span class="dashboard-new-session-label">+ New Session</span>}
                    </button>
                    <Show when={recoveryAction()} keyed>
                      {(action) => {
                        const migration = action === 'migration';
                        const label = migration ? 'Retry migration' : 'Recreate Agent Skills & Rules';
                        return (
                          <button
                            type="button"
                            class="dashboard-new-session-btn dashboard-recovery-btn"
                            aria-label={label}
                            title={label}
                            disabled={migration ? props.migrationRetry.disabled() : recreateLoading() || sessionStore.preseedUpgrading}
                            aria-busy={!migration ? undefined : props.migrationRetry.pending() ? 'true' : 'false'}
                            onClick={() => void (migration ? props.migrationRetry.submit() : handleRecreate())}
                          >
                            <Icon path={mdiReflectHorizontal} size={22} />
                          </button>
                        );
                      }}
                    </Show>
                    <Show when={multiViewWorkspace()}>
                      <button
                        type="button"
                        class="dashboard-multiview-action"
                        data-testid="dashboard-multiview-action"
                        data-tour="dashboard-multiview" aria-label="Open MultiView"
                        title="Open MultiView"
                        onClick={() => props.onOpenMultiView?.()}
                      >
                        <Icon path={MULTIVIEW_ICON} size={22} />
                      </button>
                    </Show>
                  </div>
                </div>

                <Show when={recreateError()}>
                  <p class="dashboard-recovery-message" role="alert">{recreateError()}</p>
                </Show>
                <Show when={recreateMessage()}>
                  <p class="dashboard-recovery-message" role="status">{recreateMessage()}</p>
                </Show>

                <Show when={sessionStore.statusUnavailable}>
                  <p class="dashboard-recovery-message dashboard-status-unavailable" role="status">
                    Session status unavailable. Displayed state may be outdated.
                  </p>
                </Show>

                <Show when={sessionStore.bucketMigrationPending}>
                  <div class="dashboard-migration-notice" role="status" data-testid="dashboard-migration-pending">
                    Storage update pending. Close your running sessions to apply it.
                  </div>
                </Show>

                <Show when={!githubStore.enabled && githubReturnError()}>{message => (
                  <div class="github-return-error" role="status">{message()}</div>
                )}</Show>
                <div class="dashboard-overview">
                  <Show when={visibleSessions().length}>
                    <section class="dashboard-sessions-section">
                      <div class="dashboard-session-heading">
                        <h2>Recent Sessions</h2>
                      </div>
                      <div class="dashboard-session-frame">
                        <Show when={showTips()}><DashboardGuide topic="sessions" /></Show>
                        <div ref={bindDiv(setSessionList)} class="dashboard-session-list" data-testid="dashboard-session-list"
                          role="region" aria-label="Recent Sessions" tabindex={sessionOverflow() ? 0 : undefined}>
                          <For each={visibleSessions()}>
                            {(session) => (
                              <SessionStatCard
                                session={session}
                                vaultAction={props.renderSessionVault?.(session)}
                                isActive={false}
                                onSelect={() => handleSessionSelect(session)}
                                onStop={() => props.onStopSession(session.id)}
                                onDelete={() => props.onDeleteSession(session.id)}
                                onMenuClick={handleMenuClick}
                              />
                            )}
                          </For>
                        </div>
                      </div>
                      <Portal>
                        <Show when={menuState().isOpen && menuSession()?.id} keyed>
                          {id => (
                            <SessionContextMenu
                              isOpen
                              position={menuState().position}
                              canStop={!isShutdownInProgress(menuSession()?.shutdownPhase)
                                && (['running', 'initializing', 'starting', 'unreachable', 'stopping'].includes(menuStatus() ?? '')
                                  || (menuSession()?.workspace === 'vscode' && menuStatus() === 'error'))}
                              canKill={isShutdownInProgress(menuSession()?.shutdownPhase)
                                || ['starting', 'running', 'unreachable', 'stopping'].includes(menuStatus() ?? '')}
                              onKill={() => { if (menuSession()?.id === id) void sessionStore.killSession(id); }}
                              stopLabel={menuStatus() === 'stopping' ? 'Retry Stop' : 'Stop'}
                              sessionName={menuSession()?.name ?? ''}
                              onStop={() => { if (menuSession()?.id === id) props.onStopSession(id); }}
                              canDelete={menuSession()?.shutdownPhase !== 'memory-not-merged' || !!recoveryDeleteToken()}
                              discardMemory={recoveryDeleteToken()}
                              onDelete={token => { if (menuSession()?.id === id) {
                                pendingDelete = id;
                                if (token) props.onDeleteSession(id, token); else props.onDeleteSession(id);
                              } }}
                              onRename={name => { if (menuSession()?.id === id) void sessionStore.renameSession(id, name); }}
                              onClose={handleMenuClose}
                            />
                          )}
                        </Show>
                      </Portal>
                    </section>
                  </Show>

                  <div class="dashboard-summaries">
                    <Show when={githubStore.enabled}>
                      <section class="dashboard-stats-section" data-tour="dashboard-github" aria-label="GitHub Latest">
                        <h2>GitHub Latest</h2>
                        <Show when={githubReturnError()}>{message => (
                          <div class="github-return-error" role="status">{message()}</div>
                        )}</Show>
                        <Show when={githubStore.connected && githubStore.repoErrorCode !== 'NOT_CONNECTED'} fallback={
                          <div class="stat-card">
                            <Show when={showTips()}><DashboardGuide topic="connect" /></Show>
                            <ConnectCard compact />
                          </div>
                        }>
                          <StatCard icon={mdiGithub} guide={showTips() && <DashboardGuide topic={credentialRejected() ? 'connect' : 'latest'} />} title={
                            <Show when={githubStore.login} fallback={<span class="stat-card__title type-section-header">GitHub</span>}>
                              {login => (
                                <a class="stat-card__title type-section-header dashboard-github-card__link"
                                  href={`https://github.com/${encodeURIComponent(login())}`} target="_blank" rel="noopener noreferrer">{login()}</a>
                              )}
                            </Show>
                          }>
                            <Switch fallback={<span class="type-hint" role="status">Loading repositories…</span>}>
                              <Match when={credentialRejected()}><ConnectCard compact reconnect /></Match>
                              <Match when={recentRepos().length}>
                                <div class="stat-card__metrics">
                                  <For each={recentRepos()}>{repo => (
                                    <StatCardMetric label={
                                      <a data-tour="latest-repo" class="stat-card__metric-label dashboard-github-card__repo" href={`https://github.com/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}`}
                                        target="_blank" rel="noopener noreferrer" aria-label={repo.full_name} title={repo.full_name}>
                                        <Icon path={mdiSourceRepository} size={12} aria-hidden="true" />
                                        <span>{repo.name}</span>
                                      </a>
                                    } value={
                                      <button type="button" class="stat-card__metric-value dashboard-github-card__age"
                                        data-tour={offerClonePicker() ? 'latest-clone' : 'latest-start'}
                                        title="Clone into a session" aria-label={`Clone into a session: ${repo.full_name}`}
                                        aria-haspopup={offerClonePicker() ? 'dialog' : undefined}
                                        aria-expanded={!offerClonePicker() ? undefined : repoClonePicker()?.repo.full_name === repo.full_name ? 'true' : 'false'}
                                        disabled={!offerClonePicker() && (sessionCreateDisabled() || sessionStore.preseedUpgradeFailed || sessionStore.isAtSessionLimit())}
                                        onClick={async event => {
                                          if (offerClonePicker()) {
                                            setRepoClonePicker({ repo, anchor: event.currentTarget, vibeOnly: vibe() });
                                            return;
                                          }
                                          try { await props.onCreateSession('pi', undefined, 'chat', true, repo.full_name); }
                                          catch { /* The session store reports launch errors. */ }
                                        }}>{formatRepoAge(new Date(repoActivity(repo)).toISOString(), 'compact')}</button>
                                    } />
                                  )}</For>
                                </div>
                              </Match>
                              <Match when={knownEmptyRepos()}>
                                <div class="dashboard-github-card__empty">
                                  <span>NOTHING TO SHOW.</span>
                                  <span>GO BUILD SOMETHING.</span>
                                </div>
                              </Match>
                              <Match when={githubStore.canRetryInitialRepos || retryingRepos()}>
                                <div class="dashboard-github-card__empty" role="status">
                                  <span>CONNECTION TO GITHUB</span>
                                  <span>FAILED. RETRYING.</span>
                                </div>
                              </Match>
                              <Match when={githubStore.error && !githubStore.loading}><ConnectCard compact reconnect /></Match>
                              <Match when={githubStore.repos.length && !githubStore.loading}>
                                <span class="type-hint">No dated repositories.</span>
                              </Match>
                            </Switch>
                            <Show when={repoClonePicker()} keyed>{({ repo, anchor, vibeOnly }) => (
                              <Portal>
                                <ClonePicker repo={repo} anchorRef={anchor} vibeOnly={vibeOnly} onClose={() => setRepoClonePicker(undefined)} />
                              </Portal>
                            )}</Show>
                          </StatCard>
                        </Show>
                      </section>
                    </Show>
                    <section class="dashboard-stats-section" data-tour="storage-usage">
                      <h2>Storage Usage</h2>
                      <StatCards stats={storageStore.stats} guide={showTips() && <DashboardGuide topic="usage" />} />
                    </section>
                  </div>
                </div>
              </div>

              <Show when={!vibe()}>
                <div class="dashboard-browsers" data-testid="dashboard-panel-right" ref={bindBrowserBand()}
                  data-layout={flipBrowsers() ? 'flip' : undefined}>
                  <Show when={githubStore.enabled}>
                    <div class="panel-flip-face panel-flip-face--github" ref={githubFaceRef}
                      onFocusIn={() => { if (!flipBrowsers() && githubStore.enabled) setPanelFace('github'); }}
                      data-active={String(effectiveFace() === 'github')} hidden={flipBrowsers() && effectiveFace() !== 'github'}>
                      <GitHubPanel connectReturnError={null}
                        guide={showTips() && <DashboardGuide topic={githubStore.connected && !credentialRejected() && githubStore.repoErrorCode !== 'NOT_CONNECTED' ? 'github' : 'connect'} />}
                        onFlip={flipBrowsers() ? () => flipTo('storage') : undefined} />
                    </div>
                  </Show>
                  <div class="panel-flip-face panel-flip-face--storage" ref={storageFaceRef}
                    onFocusIn={() => { if (!flipBrowsers() && githubStore.enabled) setPanelFace('storage'); }}
                    data-active={String(effectiveFace() === 'storage')} hidden={flipBrowsers() && effectiveFace() !== 'storage'}>
                    <div class="dashboard-browser-heading" data-testid="files-panel-header">
                      <h2 class="files-panel-title" data-testid="files-panel-title"
                        data-tour={sessionStore.r2Ready && !storageStore.previewFile ? 'storage-browser' : undefined}>Storage Browser</h2>
                      <Show when={flipBrowsers() && githubStore.enabled}>
                        <IconButton
                          icon={mdiFlipVertical}
                          label="Show GitHub"
                          onClick={() => flipTo('github')}
                          class="panel-flip-back-btn"
                          testId="storage-flip-btn"
                        />
                      </Show>
                    </div>
                    <Show when={sessionStore.r2Ready} fallback={
                      <div class="storage-skeleton" data-testid="storage-skeleton">
                        <div class="storage-skeleton-header">
                          <div class="storage-skeleton-breadcrumb storage-skeleton-bar" />
                          <div class="storage-skeleton-toolbar">
                            <div class="storage-skeleton-btn storage-skeleton-bar" />
                            <div class="storage-skeleton-btn storage-skeleton-bar" />
                            <div class="storage-skeleton-btn storage-skeleton-bar" />
                          </div>
                        </div>
                        <div class="storage-skeleton-rows">
                          <div class="storage-skeleton-row"><div class="storage-skeleton-icon storage-skeleton-bar" /><div class="storage-skeleton-name storage-skeleton-bar" /><div class="storage-skeleton-size storage-skeleton-bar" /></div>
                          <div class="storage-skeleton-row"><div class="storage-skeleton-icon storage-skeleton-bar" /><div class="storage-skeleton-name storage-skeleton-bar" style="width: 55%" /><div class="storage-skeleton-size storage-skeleton-bar" /></div>
                          <div class="storage-skeleton-row"><div class="storage-skeleton-icon storage-skeleton-bar" /><div class="storage-skeleton-name storage-skeleton-bar" style="width: 70%" /><div class="storage-skeleton-size storage-skeleton-bar" /></div>
                          <div class="storage-skeleton-row"><div class="storage-skeleton-icon storage-skeleton-bar" /><div class="storage-skeleton-name storage-skeleton-bar" style="width: 40%" /><div class="storage-skeleton-size storage-skeleton-bar" /></div>
                          <div class="storage-skeleton-row"><div class="storage-skeleton-icon storage-skeleton-bar" /><div class="storage-skeleton-name storage-skeleton-bar" style="width: 60%" /><div class="storage-skeleton-size storage-skeleton-bar" /></div>
                          <div class="storage-skeleton-row"><div class="storage-skeleton-icon storage-skeleton-bar" /><div class="storage-skeleton-name storage-skeleton-bar" style="width: 48%" /><div class="storage-skeleton-size storage-skeleton-bar" /></div>
                        </div>
                        <div class="storage-skeleton-message">Setting up your storage...</div>
                      </div>
                    }>
                      <StorageBrowser guide={showTips() && <DashboardGuide topic="storage" />} verifyPolicy={storagePolicy.verify} active={storageVisible()} hidden={!!storageStore.previewFile} />
                      <Show when={storageStore.previewFile}>
                        <FilePreview file={storageStore.previewFile} onBack={handlePreviewBack} onDownload={handlePreviewDownload} downloadsDisabled={storageStore.downloadsDisabled} />
                      </Show>
                    </Show>
                    <DownloadsDisabledPopup />
                  </div>
                </div>
              </Show>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Dashboard;
