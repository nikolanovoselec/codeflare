import { Portal } from '@solidjs/web';
import { Component, Show, createMemo, createSignal, createEffect, onSettled, onCleanup } from 'solid-js';
import PiWorkspaceMode, { type PiWorkspaceModeBinding } from './PiWorkspaceMode';
import {
  mdiCogOutline,
  mdiShieldAccount,
  mdiAccountOutline,
  mdiRocketLaunchOutline,
  mdiChartBar,
  mdiLogout,
  mdiViewDashboardOutline,
  mdiFileCabinet,
  mdiMicrosoftVisualStudioCode,
  mdiOpenInNew,
  mdiClockTimeEightOutline,
} from '@mdi/js';
import Icon from './Icon';
import SessionSwitcher from './SessionSwitcher';
import VaultButton, { type VaultButtonStatus } from './VaultButton';
import { sessionStore } from '../stores/session';
import { getSleepTimerInfo } from '../lib/sleep-timer';
import UsageInlineBadge from './UsageInlineBadge';
import OperatorActivityButton from './OperatorActivityButton';

import { terminalStore } from '../stores/terminal';
import { getGravatarUrl, gravatarExists } from '../lib/gravatar';
import { isMobile, isTouchDevice } from '../lib/mobile';
import { measureHeaderActions, measureProfileMenu, type OverflowHeaderAction } from '../lib/header-fit';
import type { SessionWithStatus, AgentType, TabConfig } from '../types';
import type { VibeSessionLaunch } from './SessionDropdown';
import '../styles/header.css';

const editorLabel = 'Visual Studio Code';

interface HeaderProps {
  workspaceMode?: PiWorkspaceModeBinding;
  userName?: string;
  enterpriseMode?: boolean;
  onSettingsClick?: () => void;
  onStoragePanelToggle?: (button: HTMLButtonElement) => void;
  storageOpen?: boolean;
  onVaultOpen?: () => void;
  vaultReady?: boolean;
  vaultStatus?: VaultButtonStatus;
  onVscodeOpen?: () => void;
  onLogoClick?: () => void;
  sessions: SessionWithStatus[];
  activeSessionId: string | null;
  onSelectSession: (id: string) => void;
  onStopSession: (id: string) => void;
  onKillSession?: (id: string) => void;
  onDeleteSession: (id: string, discardMemory?: string) => void;
  onCreateSession: (name: string, agentType?: AgentType, tabConfig?: TabConfig[]) => void;
  vibeLaunch?: VibeSessionLaunch;
  disableMultiView?: boolean;
  onOpenMultiView?: () => void;
  onCloseMultiView?: () => void;
  // Note: logout goes through /auth/logout which routes to OIDC or CF Access as appropriate
}

/**
 * Header component - top bar with logo, session switcher and user menu
 *
 * Layout:
 * +-----------------------------------------------------------------------------------+
 * | [</>] [Session Switcher]          [Avatar] [Vault] [Storage] [Settings] [Dashboard] |
 * +-----------------------------------------------------------------------------------+
 */
const Header: Component<HeaderProps> = (props) => {
  const [showUserMenu, setShowUserMenu] = createSignal(false);
  const [profileEmail, setProfileEmail] = createSignal<HTMLDivElement>();
  const [userMenuPos, setUserMenuPos] = createSignal({ top: 0, right: 0, sheet: false });
  const [headerEntryEnabled, setHeaderEntryEnabled] = createSignal(true);
  const profileSheetOpen = () => showUserMenu() && userMenuPos().sheet;
  const [gravatarOk, setGravatarOk] = createSignal(false);
  // Probe Gravatar existence once via fetch (no <img onError> console noise).
  createEffect(() => props.enterpriseMode ? undefined : props.userName, email => {
    if (!email) { setGravatarOk(false); return; }
    gravatarExists(email, 48).then(setGravatarOk);
  });
  const [showTimerDropdown, setShowTimerDropdown] = createSignal(false);
  let userMenuRef: HTMLDivElement | undefined;
  let userButtonRef: HTMLButtonElement | undefined;
  let profileSheetRef: HTMLDivElement | undefined;
  const dismissProfileSheet = () => {
    setShowUserMenu(false);
    userButtonRef?.focus();
  };
  createEffect(() => showUserMenu() ? profileEmail() : null, email => {
    if (email === null) return;
    const update = () => {
      const emailHeight = email?.parentElement
        ? email.offsetHeight + (Number.parseFloat(getComputedStyle(email.parentElement).rowGap) || 0) : 0;
      if (!userMenuRef) return;
      const position = measureProfileMenu(userMenuRef, emailHeight);
      if (!position.sheet && profileSheetRef?.contains(document.activeElement)) {
        dismissProfileSheet();
        return;
      }
      // A transformed header traps fixed descendants. Do not replay entry when the sheet closes.
      if (position.sheet) setHeaderEntryEnabled(false);
      setUserMenuPos(position);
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
  const [operatorProfileMount, setOperatorProfileMount] = createSignal<HTMLDivElement>();
  let timerMenuRef: HTMLDivElement | undefined;
  let headerRef!: HTMLElement;
  let actionsRef!: HTMLDivElement;
  const [overflow, setOverflow] = createSignal<OverflowHeaderAction[]>([]);
  const [headerFits, setHeaderFits] = createSignal(true);
  const inProfile = (action: OverflowHeaderAction) => overflow().includes(action);

  const measureHeader = () => {
    if (!isMobile() || !headerRef.clientWidth) {
      setOverflow(previous => previous.length ? [] : previous);
      setHeaderFits(true);
      return;
    }
    const eligible: OverflowHeaderAction[] = [];
    if (props.onVscodeOpen) eligible.push('vscode');
    if (sessionStore.enterpriseMode) eligible.push('operators');
    if (props.onVaultOpen) eligible.push('vault');
    const next = measureHeaderActions(headerRef, actionsRef, eligible);
    setOverflow(previous => previous.join() === next.overflow.join() ? previous : next.overflow);
    setHeaderFits(next.fits);
  };


  const activeSession = createMemo(() =>
    props.sessions.find(s => s.id === props.activeSessionId)
  );
  // Tick signal forces timer recomputation every 15s (Date.now() isn't reactive)
  const [timerTick, setTimerTick] = createSignal(0);
  onSettled(() => {
    const timerInterval = setInterval(() => setTimerTick(t => t + 1), 15_000);
    return () => clearInterval(timerInterval);
  });

  const timerInfo = createMemo(() => {
    timerTick(); // subscribe to tick for periodic recomputation
    const session = activeSession();
    if (!session || session.status !== 'running') return null;
    const lastActiveAt = session.lastStartedAt && (!session.lastActiveAt
      || Date.parse(session.lastActiveAt) < Date.parse(session.lastStartedAt))
      ? session.lastStartedAt : session.lastActiveAt;
    return getSleepTimerInfo(lastActiveAt, sessionStore.preferences.sleepAfter);
  });
  const handleClickOutside = (e: MouseEvent) => {
    if (showUserMenu() && !profileSheetOpen() && userMenuRef && !userMenuRef.contains(e.target as Node)) {
      setShowUserMenu(false);
    }
    if (showTimerDropdown() && timerMenuRef && !timerMenuRef.contains(e.target as Node)) {
      setShowTimerDropdown(false);
    }
  };

  onSettled(() => {
    document.addEventListener('mousedown', handleClickOutside);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measureHeader);
    observer?.observe(headerRef);
    observer?.observe(actionsRef);
    measureHeader();
    return () => {
      observer?.disconnect();
      document.removeEventListener('mousedown', handleClickOutside);
    };
  });

  const focusProfileSheet = (sheet: HTMLDivElement) => {
    queueMicrotask(() => {
      if (!sheet.isConnected || !profileSheetOpen()) return;
      for (const action of sheet.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)')) {
        if (action.tabIndex < 0 || action.closest('[hidden], [inert]')) continue;
        action.focus();
        if (document.activeElement === action) break;
      }
    });
  };

  const bindProfileSheet = () => {
    let sheet: HTMLDivElement;
    // The portaled Operators trigger bubbles through the sheet only in the native DOM.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      dismissProfileSheet();
    };
    onCleanup(() => {
      sheet.removeEventListener('keydown', onKeyDown);
      if (profileSheetRef === sheet) profileSheetRef = undefined;
    });
    return (element: HTMLDivElement) => {
      sheet = element;
      profileSheetRef = element;
      sheet.addEventListener('keydown', onKeyDown);
      focusProfileSheet(element);
    };
  };

  const bindProfileDiv = (set: typeof setProfileEmail) => {
    let element: HTMLDivElement;
    onSettled(() => {
      set(element);
      return () => { set(current => current === element ? undefined : current); };
    });
    return (node: HTMLDivElement) => { element = node; };
  };

  // Keep the existing account links delegated to the router in either placement.
  const profileMenu = (sheet = false) => (
    <div class={['header-user-dropdown header-user-dropdown--profile', { 'header-user-dropdown--sheet': sheet }]} data-testid="header-user-dropdown"
      ref={sheet ? bindProfileSheet() : undefined}
      style={{ '--profile-menu-top': `${userMenuPos().top}px`, '--profile-menu-right': `${userMenuPos().right}px` }}>
      <Show when={props.userName}>{email => (
        <div class="header-user-email" ref={bindProfileDiv(setProfileEmail)}><span title={email()}>{email()}</span></div>
      )}</Show>
      <div class="header-user-profile-actions" role="group" aria-label="Account actions">
        <Show when={inProfile('vscode') && props.onVscodeOpen}>{onOpen =>
          <button type="button" class="header-user-dropdown-item" onClick={() => { setShowUserMenu(false); onOpen()(); }}>
            <Icon path={mdiMicrosoftVisualStudioCode} size={20} /><span>{editorLabel}</span>
          </button>}
        </Show>
        <Show when={inProfile('operators')}><div ref={bindProfileDiv(setOperatorProfileMount)} /></Show>
        <Show when={inProfile('vault') && props.onVaultOpen}>{onOpen =>
          <VaultButton status={props.vaultStatus ?? (props.vaultReady ? 'ready' : 'prewarming')} onOpen={onOpen()} inProfile />}
        </Show>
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
  );

  return (
    <header ref={headerRef} class={['header', { 'animate-fadeInUp': headerEntryEnabled(), 'header-with-workspace-mode': !!props.workspaceMode }]} data-header-fits={headerFits() ? 'true' : 'false'}>
      <div class={{ 'header-navigation': !!props.workspaceMode, 'header-navigation--contents': !props.workspaceMode }}>
      {/* Logo */}
      <div
        class={[`header-logo ${props.onLogoClick ? 'header-logo--clickable' : ''}`, { 'session-switcher--mobile': isMobile() }]}
        data-tour={props.onLogoClick ? 'session-home' : undefined} data-testid="header-logo"
        onClick={() => props.onLogoClick?.()}
        role={props.onLogoClick ? 'button' : undefined}
        aria-label={props.onLogoClick ? 'Dashboard' : undefined}
        tabindex={props.onLogoClick ? 0 : undefined}
        onKeyDown={event => {
          if (!props.onLogoClick || event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return;
          event.preventDefault();
          props.onLogoClick();
        }}
      >
        <Icon path={mdiViewDashboardOutline} size={22} class="header-logo-icon" aria-hidden="true" />
      </div>

      {/* Session Switcher */}
      <SessionSwitcher
        sessions={props.sessions}
        activeSessionId={props.activeSessionId}
        onSelectSession={props.onSelectSession}
        onStopSession={props.onStopSession}
        onKillSession={props.onKillSession}
        onDeleteSession={props.onDeleteSession}
        onCreateSession={props.onCreateSession}
        vibeLaunch={props.vibeLaunch}
        disableMultiView={props.disableMultiView}
        onOpenMultiView={props.onOpenMultiView}
        onCloseMultiView={props.onCloseMultiView}
      />

      </div>

      {/* Spacer for flex layout */}
      <div class="header-spacer" />


      {/* Right side - User menu, settings, and dashboard */}
      <div class="header-actions" ref={actionsRef}>
        {/* Auth URL button (shown when auth URL detected in terminal) */}
        <Show when={!isTouchDevice() && terminalStore.authUrl}>
          <button
            type="button"
            class="header-auth-url-btn header-auth-url-bounce-in"
            onClick={() => {
              const url = terminalStore.authUrl;
              if (url) window.open(url, '_blank', 'noopener');
            }}
            title="Open auth URL"
          >
            <Icon path={mdiOpenInNew} size={16} />
            <span>Open URL</span>
          </button>
        </Show>

        {/* Sleep timer dropdown */}
        <Show when={timerInfo()}>
          {(info) => (
            <div class="header-timer-wrapper" ref={timerMenuRef}>
              <button
                type="button"
                class={[`header-timer-button header-timer-button--${info().severity}`, { 'session-switcher--mobile': isMobile() }]}
                data-tour="session-timer" data-testid="header-timer-button"
                title={info().bucket}
                onClick={() => setShowTimerDropdown(open => !open)}
              >
                <Icon path={mdiClockTimeEightOutline} size={20} />
              </button>
              <Show when={showTimerDropdown()}>
                <div class="header-timer-dropdown" data-testid="header-timer-dropdown">
                  <div class="header-timer-bucket">{info().bucket}</div>
                  <p class="header-timer-explanation">
                    When this timer expires, your session will stop. Tracks time since last terminal input and the session idle timeout. Configurable in settings.
                  </p>
                </div>
              </Show>
            </div>
          )}
        </Show>

        <Show when={props.workspaceMode}>{mode => <PiWorkspaceMode {...mode()} fitContainer />}</Show>
        {/* Usage and Guided Setup are available in every deployment mode. */}
        <div class="header-user-wrapper" ref={userMenuRef}>
          <button
            type="button"
            ref={userButtonRef}
            class="header-user-menu"
            data-tour-editor={inProfile('vscode') && props.onVscodeOpen ? props.activeSessionId ?? undefined : undefined}
            data-tour="session-profile" data-testid="header-user-menu"
            aria-label="User menu"
            aria-expanded={showUserMenu() ? 'true' : 'false'}
            title="User menu"
            onClick={() => setShowUserMenu(open => !open)}
          >
            <Show when={!props.enterpriseMode && props.userName && gravatarOk()} fallback={<Icon path={mdiShieldAccount} size={24} class="header-user-avatar" />}>
              <img
                src={getGravatarUrl(props.userName!, 48)}
                alt="Avatar"
                class="header-user-avatar-img"
                width={24} height={24}
              />
            </Show>
          </button>
          <Show when={showUserMenu()}>
            <Show when={profileSheetOpen()} fallback={profileMenu()}>
              <Portal>
                {/* Keep the sheet and its shield outside the workspace size container. */}
                <div class="header-profile-dismiss-surface" data-testid="header-profile-dismiss-surface"
                  aria-hidden="true" onClick={dismissProfileSheet} />
                {profileMenu(true)}
              </Portal>
            </Show>
          </Show>
        </div>

        {/* Vault button — opens the persistent SilverBullet vault in a new tab.
            Rendered only when the parent passes onVaultOpen (terminal-view +
            active advanced session present). The button remains disabled until
            browser-side prewarm has completed the real SilverBullet boot and
            object-index readiness, not just server reachability. */}
        <Show when={!inProfile('vault') && props.onVaultOpen}>
          {(onOpen) => <div data-overflow-action="vault">
            <VaultButton status={props.vaultStatus ?? (props.vaultReady ? 'ready' : 'prewarming')} onOpen={onOpen()} />
          </div>}
        </Show>

        {/* Browser IDE button — opens the per-session OpenVSCode editor in a new
            tab. Rendered only when the parent passes onVscodeOpen (terminal-view
            + active advanced running session), mirroring the vault gating. Each
            session's editor is isolated (REQ-IDE-001, REQ-IDE-002); no client-side
            readiness gate is needed — the host lazily starts the server and
            returns a warming state until it is up. */}
        <Show when={!inProfile('vscode') && props.onVscodeOpen}>
          {(onOpen) => (
            <button
              data-overflow-action="vscode" class="header-vscode-button"
              data-tour="editor" data-tour-editor={props.activeSessionId ?? undefined} data-testid="header-vscode-button"
              title={editorLabel} aria-label={editorLabel}
              type="button"
              onClick={onOpen()}
            >
              <Icon path={mdiMicrosoftVisualStudioCode} size={20} />
            </button>
          )}
        </Show>

        <Show when={sessionStore.enterpriseMode}>
          <div data-overflow-action="operators" hidden={inProfile('operators')}>
            <OperatorActivityButton enabled compact={isMobile()} inProfile={inProfile('operators')}
              profileMount={() => showUserMenu() ? operatorProfileMount() : undefined}
              onOpenFromProfile={() => setShowUserMenu(false)} returnFocus={() => userButtonRef?.focus()} />
          </div>
        </Show>

        {/* Storage button */}
        <button
          class="header-storage-button"
          data-tour="storage" data-testid="header-storage-button"
          title="Storage"
          type="button"
          aria-haspopup="dialog"
          aria-expanded={props.storageOpen ? 'true' : 'false'}
          onClick={event => props.onStoragePanelToggle?.(event.currentTarget)}
        >
          <Icon path={mdiFileCabinet} size={20} />
        </button>

        {/* Settings button */}
        <button
          class="header-settings-button"
          data-tour="session-settings" data-testid="header-settings-button"
          title="Settings"
          type="button"
          onClick={() => props.onSettingsClick?.()}
        >
          <Icon path={mdiCogOutline} size={20} class="settings-rotate" />
        </button>
      </div>
    </header>
  );
};

export default Header;
