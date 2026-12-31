import type { JSX } from '@solidjs/web';
import { Component, createSignal, createEffect, Show, onSettled, untrack } from 'solid-js';
import {
  mdiClose,
  mdiCogOutline,
  mdiChevronDown,
  mdiViewDashboardOutline,
} from '@mdi/js';
import Icon from './Icon';
import { loadSettings, saveSettings, defaultSettings } from '../lib/settings';
import type { GuidedTours } from '../lib/guided-tours/controller';
import type { Settings } from '../lib/settings';
import { isTouchDevice, isVibeTouchTablet } from '../lib/mobile';
import { sessionStore } from '../stores/session';
import { dashboardTipsEnabled, tipsBusy } from '../stores/preferences';
import { recreateGettingStartedDocs, recreateAgentConfigs } from '../api/storage';
import { getUser } from '../api/client';
import type { SessionMode, SessionWorkspace } from '../types';
import { DEFAULT_IDLE_TIMEOUT } from '../lib/sleep-timer';
import AppearanceSection, { type SplashCursorPreference } from './settings/AppearanceSection';
import GuidedToursSection from './settings/GuidedToursSection';
import SessionSection from './settings/SessionSection';
import DeployKeysSection from './settings/DeployKeysSection';
import McpPortalsSection from './settings/McpPortalsSection';
import AdminActionButton from './settings/AdminActionButton';
import {
  agentNotificationPermission,
  agentNotificationsAvailable,
  agentNotificationsEnabled,
  setAgentNotificationsEnabled,
} from '../lib/agent-notifications';
import type { AgentNotificationEnablement } from '../lib/agent-notifications';
import type { CloudflareReturnOutcome } from '../lib/cloudflare-oauth-return';
// SubscriptionManagement moved to standalone admin page at /admin/subscriptions
import '../styles/settings-panel.css';

interface SettingsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  tours?: GuidedTours;
  currentUserEmail?: string;
  mcpReturnOutcome?: import('../lib/mcp-portal-recovery').McpReturnOutcome;
  cloudflareReturn?: CloudflareReturnOutcome;
  splashCursorPreference?: SplashCursorPreference;
  onVibeEnterChange?: (enabled: boolean | undefined) => void;
  onFullScreenChange?: (enabled: boolean) => void;
  currentUserRole?: 'admin' | 'user';
  enterpriseMode?: boolean;
}

type AccordionGroup = 'appearance' | 'session' | 'deploy' | 'mcp' | 'admin' | 'tours';

interface AccordionSectionProps {
  group: AccordionGroup;
  title: string;
  subtitle: string;
  isOpen: boolean;
  onToggle: () => void;
  children: JSX.Element;
}

/*
 * AccordionSection — single-open accordion pattern
 *
 * - Only one group is expanded at a time; clicking a collapsed header opens it
 *   and closes the current one. Clicking the open header is a no-op.
 * - Opens to Appearance by default, or Integrations after a Cloudflare return.
 * - ARIA follows the WAI-ARIA Accordion Pattern: h3 wraps button (not vice
 *   versa), button has aria-expanded & aria-controls, content region has
 *   role="region" and aria-labelledby.
 * - Collapse animation uses CSS grid-template-rows (0fr → 1fr, 250ms).
 *   The inner wrapper uses visibility: hidden (delayed) to prevent keyboard
 *   focus from reaching collapsed content.
 */
const AccordionSection: Component<AccordionSectionProps> = (props) => {
  const headerId = () => `accordion-header-${props.group}`;
  const panelId = () => `accordion-panel-${props.group}`;

  let panel!: HTMLDivElement;
  onSettled(() => {
    const reveal = () => {
      props.onToggle();
      // Finish only the two accordion transitions before measuring a
      // destination. Never click a header or activate a setting.
      queueMicrotask(() => {
        for (const body of panel.closest('.settings-content')?.querySelectorAll('.accordion-body') ?? []) {
          for (const transition of body.getAnimations?.() ?? []) {
            if ('transitionProperty' in transition && transition.transitionProperty === 'grid-template-rows') transition.finish();
          }
        }
      });
    };
    panel.addEventListener('tour-reveal', reveal);
    return () => panel.removeEventListener('tour-reveal', reveal);
  });

  return (
    <div class="settings-group">
      <h3 class="settings-group-heading">
        <button
          type="button"
          class="accordion-header"
          aria-expanded={props.isOpen ? 'true' : 'false'}
          aria-controls={panelId()}
          id={headerId()}
          data-testid={headerId()}
          data-tour={`settings-${props.group}`}
          onClick={() => props.onToggle()}
        >
          <span class={`accordion-chevron ${props.isOpen ? 'accordion-chevron--open' : ''}`}>
            <Icon path={mdiChevronDown} size={20} />
          </span>
          <span class="accordion-header-text">
            <span class="settings-group-title type-group-header">{props.title}</span>
            <Show when={!props.isOpen}>
              <span class="accordion-subtitle type-hint" data-testid={`accordion-subtitle-${props.group}`}>
                {props.subtitle}
              </span>
            </Show>
          </span>
        </button>
      </h3>
      <div
        class={`accordion-body ${props.isOpen ? 'accordion-body--open' : ''}`}
        id={panelId()}
        ref={panel}
        data-testid={panelId()}
        role="region"
        aria-labelledby={headerId()}
        aria-hidden={props.isOpen ? 'false' : 'true'}
      >
        <div class="accordion-body-inner">
          {props.children}
        </div>
      </div>
    </div>
  );
};

const ACCORDION_SUBTITLES: Record<AccordionGroup, string> = {
  appearance: 'Tips & display preferences',
  session: 'Startup behavior & workspace sync',
  deploy: 'Connect Cloudflare for resource management & deploys',
  mcp: 'Connect portals & manage tool access',
  admin: 'Environment, analytics & initialization',
  tours: 'Guided Setup, automatic tours & progress',
};

const SettingsPanel: Component<SettingsPanelProps> = (props) => {
  const [settings, setSettings] = createSignal<Settings>(defaultSettings);
  const [recreateDocsLoading, setRecreateDocsLoading] = createSignal(false);
  const [recreateDocsMessage, setRecreateDocsMessage] = createSignal<string | null>(null);
  const [recreateDocsError, setRecreateDocsError] = createSignal<string | null>(null);
  const [recreateAgentLoading, setRecreateAgentLoading] = createSignal(false);
  const [recreateAgentMessage, setRecreateAgentMessage] = createSignal<string | null>(null);
  const [recreateAgentError, setRecreateAgentError] = createSignal<string | null>(null);
  const [openGroup, setOpenGroup] = createSignal<AccordionGroup>('appearance');
  const [notificationPermission, setNotificationPermission] = createSignal<AgentNotificationEnablement>('default');
  const [notificationAvailable, setNotificationAvailable] = createSignal(false);
  const [notificationEnabled, setNotificationEnabled] = createSignal(false);
  const [notificationPending, setNotificationPending] = createSignal<'enable' | 'disable' | null>(null);
  const [notificationError, setNotificationError] = createSignal<string | null>(null);
  let notificationRevision = 0;

  const [liveAllowedModes, setLiveAllowedModes] = createSignal<SessionMode[] | undefined>();

  // Refresh on opening or owner/deployment changes. A closed/replaced read may
  // not restore stale availability after a newer read or owner has taken over.
  createEffect(
    () => [props.isOpen, props.currentUserEmail, sessionStore.saasMode] as const,
    ([isOpen, owner, saasMode], previous) => {
      let current = true;
      setLiveAllowedModes(undefined);
      if (!isOpen) {
        // Do not briefly reactivate the previous MCP section on the next open.
        setOpenGroup('appearance');
        return;
      }
      if (!previous?.[0]) setOpenGroup(props.cloudflareReturn ? 'deploy' : 'appearance');
      getUser().then((user) => {
        if (!current || !props.isOpen || props.currentUserEmail !== owner
          || sessionStore.saasMode !== saasMode || (owner && user.email !== owner)) return;
        setUserHasSubscribed(user.hasSubscribed === true);
        setLiveSubscribedMode(user.subscribedMode ?? 'default');
        setLiveAllowedModes(user.allowedModes);
      }).catch(() => {
        // Missing/failed SaaS availability remains disabled until a fresh read.
      });
      return () => { current = false; };
    }
  );

  const handleAccordionClick = (group: AccordionGroup) => {
    if (openGroup() !== group) setOpenGroup(group);
  };

  const isAdmin = () => props.currentUserRole === 'admin';
  // Preserve legacy metadata/preference behavior outside SaaS.
  const [liveSubscribedMode, setLiveSubscribedMode] = createSignal<'default' | 'advanced'>(
    untrack(() => sessionStore.preferences.sessionMode ?? 'default')
  );
  const canUseAdvanced = () => {
    // Admin always has access
    if (isAdmin()) return true;
    // REQ-SUB-014: SaaS presentation follows canonical server availability,
    // never stale subscribedMode or a saved Advanced preference while loading.
    if (sessionStore.saasMode) return liveAllowedModes()?.includes('advanced') === true;
    return liveSubscribedMode() === 'advanced';
  };
  const workspaceSyncEnabled = () => sessionStore.preferences.workspaceSyncEnabled === true;
  const fastStartEnabled = () => sessionStore.preferences.fastStartEnabled !== false;
  const strictGraphValidation = () => sessionStore.preferences.strictGraphValidation === true;
  const herdrEnabled = () => sessionStore.preferences.herdrEnabled === true;
  const currentSessionMode = () => sessionStore.preferences.sessionMode ?? 'default';
  const defaultWorkspace = () => sessionStore.preferences.defaultWorkspace ?? 'terminal';
  const sleepAfter = () => sessionStore.preferences.sleepAfter ?? DEFAULT_IDLE_TIMEOUT;
  const [userHasSubscribed, setUserHasSubscribed] = createSignal(false);
  const canChangeSleepAfter = () => isAdmin() || userHasSubscribed();

  const fullScreenSessions = () => settings().fullScreenSessions === true;
  createEffect(fullScreenSessions, enabled => { props.onFullScreenChange?.(enabled); });
  const showButtonLabels = () => settings().showButtonLabels !== false;
  const showTips = () => dashboardTipsEnabled(sessionStore.preferences);
  const [tipsError, setTipsError] = createSignal(false);
  const toggleTips = async () => {
    if (tipsBusy()) return;
    setTipsError(false);
    try { await sessionStore.updatePreferences({ showTips: !showTips() }); }
    catch { setTipsError(true); }
  };
  const samsungAddressBarTop = () => settings().samsungAddressBarTop !== false;
  const clipboardAccess = () => settings().clipboardAccess === true;
  const vibeEnterSends = () => isTouchDevice() || isVibeTouchTablet() ? settings().vibeEnterSends === true : undefined;
  createEffect(
    () => [props.onVibeEnterChange, vibeEnterSends()] as const,
    ([notify, enabled]) => { notify?.(enabled); },
  );

  // Load settings on mount
  onSettled(() => {
    const loaded = loadSettings();
    setSettings(loaded);
    setNotificationPermission(agentNotificationPermission());
    const revision = notificationRevision;
    void agentNotificationsAvailable().then(async (available) => {
      if (notificationRevision !== revision) return;
      setNotificationAvailable(available);
      if (!available) return;
      const enabled = await agentNotificationsEnabled();
      if (notificationRevision === revision) setNotificationEnabled(enabled);
    });
  });

  // Save settings whenever they change (deferred to skip initial mount)
  createEffect(settings, saveSettings, { defer: true });

  const updateSetting = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setSettings((prev) => ({ ...prev, [key]: value }));
  };

  let closeButton!: HTMLButtonElement;
  createEffect(() => props.isOpen, open => {
    if (!open) return;
    const opener = document.activeElement;
    closeButton.focus({ preventScroll: true });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  });

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && props.isOpen) {
      props.onClose();
    }
  };

  // Handle backdrop click
  const handleBackdropClick = () => {
    props.onClose();
  };

  const handleWorkspaceSyncToggle = () => {
    void sessionStore.updatePreferences({ workspaceSyncEnabled: !workspaceSyncEnabled() });
  };

  const handleFastStartToggle = () => {
    void sessionStore.updatePreferences({ fastStartEnabled: !fastStartEnabled() });
  };

  const handleHerdrToggle = () => {
    void sessionStore.updatePreferences({ herdrEnabled: !herdrEnabled() });
  };

  // Implements REQ-AGENT-005
  const handleSessionModeChange = async (mode: 'default' | 'advanced') => {
    if (mode === currentSessionMode() || sessionStore.preseedUpgrading) return;
    try {
      await sessionStore.runPreseedUpdate(() => sessionStore.updatePreferences(mode === 'default'
        ? { sessionMode: mode, defaultWorkspace: 'terminal' }
        : { sessionMode: mode }));
      // Show feedback — auto-reconcile runs server-side as part of the PATCH
      if (currentSessionMode() === mode) {
        setRecreateAgentMessage(`Agent skills updated for ${mode === 'advanced' ? 'Pro' : 'Standard'} mode. Takes effect in new sessions.`);
      }
    } catch {
      // updatePreferences handles its own errors
    }
  };

  const handleDefaultWorkspaceChange = (workspace: SessionWorkspace) => {
    if (workspace === defaultWorkspace()) return;
    void sessionStore.updatePreferences({ defaultWorkspace: workspace });
  };

  const handleSleepAfterChange = (value: string) => {
    if (value === sleepAfter()) return;
    void sessionStore.updatePreferences({ sleepAfter: value as import('../types').SleepAfterOption });
  };

  const handleAgentNotificationsToggle = async () => {
    if (notificationPending()) return;
    const enabled = !notificationEnabled();
    notificationRevision += 1;
    setNotificationPending(enabled ? 'enable' : 'disable');
    setNotificationError(null);
    try {
      const state = await setAgentNotificationsEnabled(enabled);
      if (state === 'on' || state === 'off') {
        setNotificationEnabled(state === 'on');
      } else if (state === 'unavailable') {
        setNotificationError(`Could not ${enabled ? 'enable' : 'disable'} notifications. Try again.`);
      }
      // A failed operation is not evidence that this browser is unsupported.
      setNotificationPermission(state === 'denied' ? 'denied' : agentNotificationPermission());
    } catch {
      setNotificationError(`Could not ${enabled ? 'enable' : 'disable'} notifications. Try again.`);
    } finally {
      setNotificationPending(null);
    }
  };

  const handleRecreateDocs = async () => {
    if (recreateDocsLoading()) return;

    setRecreateDocsLoading(true);
    setRecreateDocsMessage(null);
    setRecreateDocsError(null);

    try {
      const result = await recreateGettingStartedDocs();
      setRecreateDocsMessage(
        `Recreated ${result.written.length} getting-started file(s) in your R2 root.`
      );
    } catch (error) {
      setRecreateDocsError(
        error instanceof Error
          ? error.message
          : 'Failed to recreate getting-started documentation.'
      );
    } finally {
      setRecreateDocsLoading(false);
    }
  };

  const handleRecreateAgentConfigs = async () => {
    if (recreateAgentLoading() || sessionStore.preseedUpgrading) return;

    setRecreateAgentLoading(true);
    setRecreateAgentMessage(null);
    setRecreateAgentError(null);

    try {
      const result = await sessionStore.runPreseedUpdate(recreateAgentConfigs);
      const parts = [`Recreated ${result.written.length} agent config file(s).`];
      if (result.deleted && result.deleted.length > 0) {
        parts.push(`Removed ${result.deleted.length} file(s) from previous mode.`);
      }
      setRecreateAgentMessage(parts.join(' '));
    } catch (error) {
      setRecreateAgentError(
        error instanceof Error
          ? error.message
          : 'Failed to recreate agent configurations.'
      );
    } finally {
      setRecreateAgentLoading(false);
    }
  };

  return (
    <>
      {/* Backdrop */}
      <div
        class={`settings-backdrop ${props.isOpen ? 'open' : ''}`}
        onClick={handleBackdropClick}
        data-testid="settings-backdrop"
      />

      {/* Panel */}
      <aside
        class={`settings-panel ${props.isOpen ? 'open' : ''}`}
        data-testid="settings-panel"
        role="dialog"
        onKeyDown={handleKeyDown}
        aria-label="Settings"
        aria-hidden={props.isOpen ? 'false' : 'true'}
        inert={!props.isOpen}
      >
        {/* Header */}
        <header class="settings-header">
          <h2 class="settings-title">Settings</h2>
          <button
            type="button"
            class="settings-close-button settings-action"
            onClick={() => props.onClose()}
            ref={closeButton}
            aria-label="Close settings"
            title="Close settings"
            data-testid="settings-close-button"
          >
            <Icon path={mdiClose} size={20} />
          </button>
        </header>

        {/* Content */}
        <div class="settings-content">
          {/* ── Appearance ── */}
          <AccordionSection
            group="appearance"
            title="Appearance"
            subtitle={ACCORDION_SUBTITLES.appearance}
            isOpen={openGroup() === 'appearance'}
            onToggle={() => handleAccordionClick('appearance')}
          >
            <AppearanceSection
              saveAppearance={appearance => sessionStore.updatePreferences({ appearance })}
              showTips={showTips}
              toggleTips={() => void toggleTips()}
              tipsBusy={tipsBusy}
              tipsError={tipsError}
              splashCursorPreference={props.splashCursorPreference}
              fullScreenSessions={fullScreenSessions}
              showButtonLabels={showButtonLabels}
              samsungAddressBarTop={samsungAddressBarTop}
              updateSetting={updateSetting}
            />
          </AccordionSection>

          {/* ── Session Defaults ── */}
          <AccordionSection
            group="session"
            title="Session Defaults"
            subtitle={ACCORDION_SUBTITLES.session}
            isOpen={openGroup() === 'session'}
            onToggle={() => handleAccordionClick('session')}
          >
            <SessionSection
              enterpriseMode={() => props.enterpriseMode === true}
              saasMode={() => sessionStore.saasMode}
              currentSessionMode={currentSessionMode}
              defaultWorkspace={defaultWorkspace}
              canUseAdvanced={canUseAdvanced}
              fastStartEnabled={fastStartEnabled}
              strictGraphValidation={strictGraphValidation}
              onStrictGraphToggle={() => void sessionStore.updatePreferences({ strictGraphValidation: !strictGraphValidation() })}
              herdrEnabled={herdrEnabled}
              workspaceSyncEnabled={workspaceSyncEnabled}
              clipboardAccess={clipboardAccess}
              vibeEnterSends={vibeEnterSends()}
              notificationPermission={notificationPermission}
              notificationAvailable={notificationAvailable}
              notificationEnabled={notificationEnabled}
              notificationPending={notificationPending}
              notificationError={notificationError}
              sleepAfter={sleepAfter}
              canChangeSleepAfter={canChangeSleepAfter}
              recreateDocsLoading={recreateDocsLoading}
              recreateDocsMessage={recreateDocsMessage}
              recreateDocsError={recreateDocsError}
              recreateAgentLoading={recreateAgentLoading}
              seedUpdateActive={() => sessionStore.preseedUpgrading}
              recreateAgentMessage={recreateAgentMessage}
              recreateAgentError={recreateAgentError}
              onSessionModeChange={handleSessionModeChange}
              onDefaultWorkspaceChange={handleDefaultWorkspaceChange}
              onFastStartToggle={handleFastStartToggle}
              onHerdrToggle={handleHerdrToggle}
              onWorkspaceSyncToggle={handleWorkspaceSyncToggle}
              onEnableAgentNotifications={() => { void handleAgentNotificationsToggle(); }}
              onSleepAfterChange={handleSleepAfterChange}
              onRecreateDocs={() => { void handleRecreateDocs(); }}
              onRecreateAgentConfigs={() => { void handleRecreateAgentConfigs(); }}
              updateSetting={updateSetting}
            />
          </AccordionSection>

          {/* User-owned integrations are separate from administrator Browser Run credentials. */}
          <AccordionSection
            group="deploy"
            title="Integrations"
            subtitle={ACCORDION_SUBTITLES.deploy}
            isOpen={openGroup() === 'deploy'}
            onToggle={() => handleAccordionClick('deploy')}
          >
            <DeployKeysSection accountSelectionReturn={props.cloudflareReturn === 'select-account'} />
          </AccordionSection>

          <AccordionSection
            group="mcp"
            title="Model Context Protocol"
            subtitle={ACCORDION_SUBTITLES.mcp}
            isOpen={openGroup() === 'mcp'}
            onToggle={() => handleAccordionClick('mcp')}
          >
            <McpPortalsSection currentUserEmail={props.currentUserEmail}
              isActive={props.isOpen && openGroup() === 'mcp'} returnOutcome={props.mcpReturnOutcome} />
          </AccordionSection>

          <AccordionSection
            group="tours"
            title="Guided Tours"
            subtitle={ACCORDION_SUBTITLES.tours}
            isOpen={openGroup() === 'tours'}
            onToggle={() => handleAccordionClick('tours')}
          >
            <GuidedToursSection tours={props.tours} onClose={props.onClose}
              isActive={props.isOpen && openGroup() === 'tours'} />
          </AccordionSection>

          {/* ── Administration (admin only) ── */}
          <Show when={isAdmin()}>
            <AccordionSection
              group="admin"
              title="Administration"
              subtitle={ACCORDION_SUBTITLES.admin}
              isOpen={openGroup() === 'admin'}
              onToggle={() => handleAccordionClick('admin')}
            >
              <section class="settings-section">
                <div class="settings-section-header">
                  <Icon path={mdiCogOutline} size={16} />
                  <h3 class="settings-section-title type-section-header">Administration &amp; Analytics</h3>
                </div>
                <p class="settings-hint type-hint" style={{ "margin-bottom": "var(--space-2)" }}>
                  Manage your environment, review usage or revisit initialization.
                </p>
                <div class="settings-admin-actions" data-testid="settings-administration-actions">
                  <AdminActionButton
                    icon={mdiViewDashboardOutline}
                    label="Open Administration"
                    href="/admin"
                  />
                </div>
                <span class="settings-hint type-hint" data-testid="settings-r2-warning">
                  If you rotate your Cloudflare API token, redeploy with the new token, then use Initialization in Administration.
                </span>
              </section>
              {/* REQ-ENTERPRISE-008 AC1: subscription-tier config is a SaaS-billing
                  surface, so it renders only in SaaS mode (hidden in enterprise,
                  onboarding, and default deployments alike). */}
              <Show when={sessionStore.saasMode}>
                <section class="settings-section">
                  <div class="settings-section-header">
                    <Icon path={mdiCogOutline} size={16} />
                    <h3 class="settings-section-title type-section-header">Subscription Tiers</h3>
                  </div>
                  <p class="settings-hint type-hint" style={{ "margin-bottom": "var(--space-2)" }}>
                    Configure monthly hours, pricing, trial periods, and session modes for each tier.
                  </p>
                  <div class="settings-admin-actions">
                    <AdminActionButton
                      icon={mdiCogOutline}
                      label="Manage Subscriptions"
                      navigation
                      onClick={() => { window.location.href = '/admin/subscriptions'; }}
                    />
                  </div>
                </section>
              </Show>
            </AccordionSection>
          </Show>
        </div>
      </aside>
    </>
  );
};

export default SettingsPanel;
