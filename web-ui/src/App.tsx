import { Component, createEffect, on, onMount, onCleanup, createSignal, Show, ErrorBoundary, lazy, type JSX } from 'solid-js';
import type { SubscriptionTier } from './types';
import { Router, Route, Navigate, useLocation, useNavigate } from '@solidjs/router';
import Layout from './components/Layout';
import SetupWizard from './components/setup/SetupWizard';
import { getUser, getSetupStatus, getAuthProviders, getOnboardingConfig, getAuthStatus } from './api/client';
import { ApiError, redirectExpiredSession } from './api/fetch-helper';
import { branding } from './lib/brand';
import { sessionStore } from './stores/session';
import { storageStore } from './stores/storage';
import { terminalStore } from './stores/terminal';
import { AGENT_OPTIONS, ENTERPRISE_AGENT_TYPES } from './lib/agent-catalog';
import { logger } from './lib/logger';
import { createMcpPortalRecovery, type McpReturnOutcome } from './lib/mcp-portal-recovery';
import { parseCloudflareReturn } from './lib/cloudflare-oauth-return';
import { parseGithubConnectReturn } from './lib/github-connect-return';
import './styles/app.css';

// Lazy-load the onboarding landing page (only needed when onboarding mode is active)
const OnboardingLanding = lazy(() => import('./components/OnboardingLanding'));
const LoginPage = lazy(() => import('./components/LoginPage'));
const SubscribePage = lazy(() => import('./components/SubscribePage'));
const UserManagement = lazy(() => import('./components/admin/UserManagement'));
const OnboardingPage = lazy(() => import('./components/OnboardingPage'));
const UsagePage = lazy(() => import('./components/UsagePage'));
const AdminSubscriptionManagement = lazy(() => import('./components/admin/SubscriptionManagement'));
const AdministrationLayout = lazy(() => import('./components/admin/AdministrationLayout'));
const AdministrationOverview = lazy(() => import('./components/admin/AdministrationOverview'));
const EnvironmentIndex = lazy(() => import('./components/admin/EnvironmentIndex'));
const EnvironmentAreaDetail = lazy(async () => ({ default: (await import('./components/admin/EnvironmentIndex')).EnvironmentAreaDetail }));
const AnalyticsShell = lazy(async () => ({ default: (await import('./components/admin/UsageRate')).UsageRateProvider }));
const AnalyticsPage = lazy(() => import('./components/admin/AnalyticsPage'));
const AnalyticsUserDetail = lazy(() => import('./components/admin/AnalyticsUserDetail'));
const ReportsPage = lazy(() => import('./components/admin/ReportsPage'));
const ActivityPage = lazy(() => import('./components/admin/ActivityPage'));
const OperatorManagement = lazy(() => import('./components/OperatorManagement'));

// Check setup status from API.
// Returns null when status cannot be determined (e.g. Access redirect/network error).
async function checkSetupStatus(): Promise<boolean | null> {
  try {
    const status = await getSetupStatus();
    return status.configured;
  } catch (err) {
    logger.error('Failed to check setup status:', err);
    // Unknown status should not force a /setup redirect.
    return null;
  }
}

// Keep a usable status for later client-side navigation and script-blocked loads.
const PendingPage: Component<{ label: string; 'data-testid'?: string }> = props => (
  <div class="app-loading" data-app-pending role="status" aria-label={props.label} data-testid={props['data-testid']}>
    <div class="app-loading-spinner" />
    <span>{props.label}</span>
  </div>
);

// Bridge a stale KV read after a confirmed save. This tab-local hint never
// bypasses authentication, approval or billing, and expires after propagation.
function recentlyCompleted(bucketName: string): boolean {
  try {
    const age = Date.now() - Number(sessionStorage.getItem(`guided-setup:${bucketName}`));
    return age >= 0 && age < 120_000;
  } catch {
    return false;
  }
}

// Main app content after setup check
const AppContent: Component = () => {
  const location = useLocation();
  const usageOpen = () => location.pathname === '/app/usage' || location.pathname === '/app/usage/';
  const [userName, setUserName] = createSignal<string | undefined>();
  const [userRole, setUserRole] = createSignal<'admin' | 'user' | undefined>();
  const [userSubscriptionTier, setUserSubscriptionTier] = createSignal<SubscriptionTier | undefined>();
  const [onboardingActive, setOnboardingActive] = createSignal<boolean | undefined>();
  const [enterpriseMode, setEnterpriseMode] = createSignal<boolean | undefined>();
  const [loading, setLoading] = createSignal(true);
  const [authError, setAuthError] = createSignal<{ kind: 'access' | 'service'; message: string } | null>(null);
  const [redirecting, setRedirecting] = createSignal(false);
  const [openingSetup, setOpeningSetup] = createSignal(false);
  let initialAuthSettled = false;
  let resumeCheckInFlight = false;
  let wasHidden = document.visibilityState === 'hidden';
  let disposed = false;
  const [mcpReturnOutcome, setMcpReturnOutcome] = createSignal<McpReturnOutcome | undefined>(undefined, { equals: false });
  let recoveryOwner: string | undefined;
  let portalRecovery: ReturnType<typeof createMcpPortalRecovery> | undefined;

  const markAuthRedirect = (err: unknown): boolean => {
    if (err instanceof ApiError && (err.authRedirect || err.status === 401)) {
      if (!err.authRedirect) redirectExpiredSession();
      setRedirecting(true);
      portalRecovery?.dispose();
      return true;
    }
    return false;
  };

  const recoverPortals = (owner: string) => {
    if (disposed || redirecting()) return;
    if (!portalRecovery || owner !== recoveryOwner) {
      portalRecovery?.dispose();
      if (owner !== recoveryOwner) setMcpReturnOutcome(undefined);
      recoveryOwner = owner;
      portalRecovery = createMcpPortalRecovery(owner, url => window.location.assign(url), markAuthRedirect, setMcpReturnOutcome);
    }
    void portalRecovery.check();
  };

  let profileInFlight: ReturnType<typeof getUser> | undefined;
  const loadProfile = () => profileInFlight ??= getUser().finally(() => { profileInFlight = undefined; });
  const refreshStoragePolicy = async (): Promise<boolean> => {
    if (disposed || redirecting()) return false;
    if (enterpriseMode() !== true) return true;
    try {
      const user = await loadProfile();
      if (disposed || redirecting() || user.email !== userName()) return false;
      storageStore.setDownloadsDisabled(user.downloadsDisabled === true);
      return true;
    } catch (err) {
      if (!disposed && !redirecting()) markAuthRedirect(err);
      return false;
    }
  };

  const revalidateAuthAfterResume = async () => {
    if (!initialAuthSettled || resumeCheckInFlight || redirecting() || disposed) return;
    resumeCheckInFlight = true;
    portalRecovery?.dispose();
    portalRecovery = undefined;
    try {
      const user = await loadProfile();
      if (disposed || redirecting()) return;
      if (user.email !== userName()) {
        // Layout remounts cannot fence module-global session/storage/workspace
        // caches. Retire the old shell before a full document reinitialization;
        // never publish B into a runtime that still contains A's cached state.
        setRedirecting(true);
        sessionStore.stopAllPolling();
        terminalStore.disposeAll();
        window.location.assign('/app/');
        return;
      }
      storageStore.setDownloadsDisabled(user.downloadsDisabled === true);
      recoverPortals(user.email);
    } catch (err) {
      markAuthRedirect(err);
    } finally {
      resumeCheckInFlight = false;
    }
  };

  const handleVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      portalRecovery?.dispose();
      portalRecovery = undefined;
      wasHidden = true;
      return;
    }
    if (!wasHidden) return;
    wasHidden = false;
    void revalidateAuthAfterResume();
  };

  const handlePageShow = (event: PageTransitionEvent) => {
    if (event.persisted) void revalidateAuthAfterResume();
  };

  onMount(async () => {
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', handlePageShow);

    try {
      const user = await loadProfile();
      if (disposed) return;
      setUserName(user.email);
      setUserRole(user.role);
      setUserSubscriptionTier(user.subscriptionTier);
      setOnboardingActive(user.onboardingActive);
      setEnterpriseMode(user.enterpriseMode);
      sessionStore.setEnterpriseMode(user.enterpriseMode === true);
      sessionStore.setSaasMode(user.saasMode === true);
      sessionStore.setAllowedAgents(user.allowedAgents
        ?? (user.enterpriseMode ? ENTERPRISE_AGENT_TYPES : AGENT_OPTIONS.map((agent) => agent.type)));
      if (user.workerName) storageStore.setWorkerName(user.workerName);
      storageStore.setDownloadsDisabled(user.downloadsDisabled === true);

      const saas = user.saasMode && !user.enterpriseMode;
      const tier = user.subscriptionTier ?? user.accessTier;
      const inactive = tier === 'pending' || tier === 'blocked';
      if (saas && inactive) {
        setOpeningSetup(true);
        window.location.href = '/app/subscribe';
        return;
      }
      const firstLogin = saas ? !user.onboardingComplete : user.onboardingComplete === false;
      if (firstLogin && (!inactive || user.enterpriseMode) && !recentlyCompleted(user.bucketName)) {
        setOpeningSetup(true);
        const params = new URLSearchParams(window.location.search);
        const cloudflare = parseCloudflareReturn(params.get('cloudflare'));
        const github = parseGithubConnectReturn(params.get('github'));
        const outcomes = new URLSearchParams();
        if (cloudflare) outcomes.set('cloudflare', cloudflare);
        if (github) outcomes.set('github', github);
        window.location.href = outcomes.size ? `/app/onboarding?${outcomes}` : '/app/onboarding';
        return;
      }
      recoverPortals(user.email);
    } catch (err) {
      logger.warn('Failed to get user info:', err);
      // The subscription guard resolves the correct destination for inactive accounts.
      if (err instanceof ApiError && err.status === 403) {
        try {
          const parsed = typeof err.body === 'string' ? JSON.parse(err.body) : err.body;
          const code = parsed && typeof parsed === 'object' && 'code' in parsed ? (parsed as { code: string }).code : null;
          if (code === 'PENDING' || code === 'BLOCKED') {
            setOpeningSetup(true);
            window.location.href = '/app/subscribe';
            return;
          }
        } catch {
          // Failed to parse body — fall through to generic error
        }
      }
      // REQ-AUTH-022 AC2: an expired-session 401 already triggered a redirect in
      // fetch-helper (location.replace). Show a calm "redirecting" state, not the
      // generic auth-error page; the promise settled so the loading shell clears
      // (no white page) and `finally` runs setLoading(false).
      if (markAuthRedirect(err)) return;
      if (import.meta.env.DEV) {
        setUserName('dev@localhost');
        setUserRole('admin');
      } else {
        setAuthError(err instanceof ApiError && err.status === 403
          ? { kind: 'access', message: 'You do not have permission to access this application.' }
          : { kind: 'service', message: 'Your account could not be loaded. Please try again.' });
      }
    } finally {
      initialAuthSettled = true;
      setLoading(false);
    }
  });

  onCleanup(() => {
    disposed = true;
    portalRecovery?.dispose();
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('pageshow', handlePageShow);
    sessionStore.stopAllPolling();
    terminalStore.disposeAll();
  });

  return (
    <Show
      when={!loading() && !openingSetup()}
      fallback={<PendingPage label="Loading..." />}
    >
      <Show
        when={!redirecting()}
        fallback={<PendingPage label="Signing you back in…" data-testid="auth-redirecting" />}
      >
        <Show
          when={!authError()}
          fallback={
            <div class="app-auth-error" role="alert" data-testid={`bootstrap-${authError()?.kind}-error`}>
              <h1>{authError()?.kind === 'access' ? 'Access denied' : 'Unable to load account'}</h1>
              <p>{authError()?.message}</p>
              <button type="button" onClick={() => window.location.reload()}>Retry</button>
            </div>
          }
        >
          <div style={{ display: usageOpen() ? 'none' : 'contents' }} inert={usageOpen()}>
            <Layout userName={userName()} userRole={userRole()} userSubscriptionTier={userSubscriptionTier()} onboardingActive={onboardingActive()} enterpriseMode={enterpriseMode()} mcpReturnOutcome={mcpReturnOutcome()} usageOpen={usageOpen()} onStorageEntry={refreshStoragePolicy} />
          </div>
          <Show when={usageOpen()}><UsagePage /></Show>
        </Show>
      </Show>
    </Show>
  );
};

// Router wrapper that checks setup status
const SetupGuard: Component<{ children: JSX.Element }> = (props) => {
  const [setupRequired, setSetupRequired] = createSignal<boolean | null>(null);
  const navigate = useNavigate();

  onMount(async () => {
    const configured = await checkSetupStatus();

    // Unknown status (commonly unauthenticated Access redirect). Do not
    // treat this as "setup required" to avoid false redirects to /setup.
    if (configured === null) {
      setSetupRequired(false);
      return;
    }

    setSetupRequired(!configured);

    // If setup is required and we're not on /setup, navigate there
    if (!configured && window.location.pathname !== '/setup') {
      navigate('/setup', { replace: true });
    }
  });

  return (
    <Show
      when={setupRequired() !== null}
      fallback={<PendingPage label="Checking setup status..." />}
    >
      <Show when={!setupRequired()} fallback={<Navigate href="/setup" />}>
        {props.children}
      </Show>
    </Show>
  );
};

/**
 * Root page component — decides which landing to show based on deployment mode.
 * SaaS mode (providers configured) → LoginPage
 * Onboarding mode (onboarding active) → OnboardingLanding
 * Default → redirect to /app/
 */
const RootPage: Component = () => {
  const [mode, setMode] = createSignal<'loading' | 'login' | 'onboarding' | 'redirect'>('loading');

  onMount(async () => {
    // Check if SaaS mode is active (providers endpoint is public)
    try {
      const { providers } = await getAuthProviders();
      if (providers.length > 0) {
        setMode('login');
        return;
      }
    } catch {
      // providers endpoint failed — not in SaaS mode or backend issue
    }

    // Check if onboarding mode is active
    try {
      const config = await getOnboardingConfig();
      if (config.active) {
        setMode('onboarding');
        return;
      }
    } catch {
      // onboarding config failed — default mode
    }

    // Default mode — redirect to /app/
    setMode('redirect');
    window.location.href = '/app/';
  });

  return (
    <Show when={mode() !== 'loading'} fallback={<PendingPage label="Loading..." />}>
      <Show when={mode() === 'login'}>
        <LoginPage />
      </Show>
      <Show when={mode() === 'onboarding'}>
        <OnboardingLanding />
      </Show>
      <Show when={mode() === 'redirect'}>
        <PendingPage label="Redirecting…" data-testid="root-redirecting" />
      </Show>
    </Show>
  );
};

/**
 * Subscribe-route guard. Subscriptions and plans exist only in SaaS mode, so
 * Checkout is SaaS-only. Do not send an inactive applicant back through
 * /app/ → entitlement rejection → /app/subscribe indefinitely.
 */
export const SubscribeGuard: Component = () => {
  const [decision, setDecision] = createSignal<'loading' | 'subscribe' | 'redirect'>('loading');

  onMount(async () => {
    try {
      const status = await getAuthStatus();
      if (status.saasMode !== true) {
        setDecision('redirect');
        const tier = status.subscriptionTier ?? status.accessTier;
        window.location.href = tier === 'pending' || tier === 'blocked' ? '/login?status=requested' : '/app/';
        return;
      }
    } catch {
      // Status unavailable — redirect rather than show a SaaS-only page in a
      // non-SaaS deployment.
      setDecision('redirect');
      window.location.href = '/app/';
      return;
    }
    setDecision('subscribe');
  });

  return (
    <Show when={decision() === 'subscribe'} fallback={<PendingPage label="Loading..." />}>
      <SubscribePage />
    </Show>
  );
};

const AdministrationShell: Component<{ children?: JSX.Element }> = (props) => {
  // Administration does not mount Layout, including when a policy is re-enabled here.
  createEffect(on(() => branding().allowPersonalOverrides, enabled => {
    if (enabled) void sessionStore.loadPreferences();
  }));
  return <SetupGuard><AdministrationLayout>{props.children}</AdministrationLayout></SetupGuard>;
};

const AdministrationUsers: Component = () => (
  <UserManagement onBack={() => { window.location.href = '/admin'; }} />
);

const AdministrationSubscriptions: Component = () => (
  <AdminSubscriptionManagement onBack={() => { window.location.href = '/admin'; }} />
);

const OperatorManagementRoute: Component = () => {
  const [user, setUser] = createSignal<{ email: string; role?: 'admin' | 'user' }>();
  const [loadError, setLoadError] = createSignal(false);
  const load = async () => {
    setLoadError(false);
    try {
      const current = await getUser();
      if (current.enterpriseMode !== true || (current.role !== 'admin' && current.operatorManagementEligible !== true)) {
        window.location.href = '/app/';
        return;
      }
      setUser({ email: current.email, role: current.role });
    } catch (error) {
      if (error instanceof ApiError && (error.authRedirect || error.status === 401)) {
        if (!error.authRedirect) redirectExpiredSession();
        return;
      }
      setLoadError(true);
    }
  };
  onMount(() => { void load(); });
  return (
    <Show when={!loadError()} fallback={
      <div class="app-auth-error"><h1>Operator Management unavailable</h1><p>We could not load your access.</p>
        <button type="button" onClick={() => { void load(); }}>Retry</button></div>
    }>
      <Show when={user()} fallback={<PendingPage label="Loading operators..." />}>
        {(current) => <Show when={current().role === 'admin'}
          fallback={<OperatorManagement userEmail={current().email} />}>
          <AdministrationLayout><OperatorManagement userEmail={current().email} isAdmin /></AdministrationLayout>
        </Show>}
      </Show>
    </Show>
  );
};

const App: Component = () => {
  return (
    <ErrorBoundary
      fallback={(err) => {
        logger.error('App crashed during bootstrap/render:', err);
        return (
          <div class="app-auth-error" data-testid="app-error-boundary">
            <h1>Something went wrong</h1>
            <p>Reloading the app…</p>
            <button type="button" onClick={() => window.location.reload()}>Reload</button>
          </div>
        );
      }}
    >
    <Router>
      <Route path="/setup" component={SetupWizard} />
      <Route path="/" component={RootPage} />
      <Route path="/login" component={LoginPage} />
      <Route path="/app/subscribe" component={SubscribeGuard} />
      <Route path="/app/onboarding" component={OnboardingPage} />
      <Route path="/operators" component={() => <SetupGuard><OperatorManagementRoute /></SetupGuard>} />
      <Route path="/admin/operators" component={() => <Navigate href="/operators" />} />
      <Route path="/admin" component={AdministrationShell}>
        <Route path="/" component={AdministrationOverview} />
        <Route path="/environment" component={EnvironmentIndex} />
        <Route path="/environment/:section" component={EnvironmentAreaDetail} />
        <Route path="/users" component={AdministrationUsers} />
        <Route path="/subscriptions" component={AdministrationSubscriptions} />
        <Route path="/analytics" component={AnalyticsShell}>
          <Route path="/" component={AnalyticsPage} />
          <Route path="/users/:userKey" component={AnalyticsUserDetail} />
        </Route>
        <Route path="/reports" component={ReportsPage} />
        <Route path="/activity" component={ActivityPage} />
      </Route>
      <Route
        path="/*"
        component={() => (
          <SetupGuard>
            <AppContent />
          </SetupGuard>
        )}
      />
    </Router>
    </ErrorBoundary>
  );
};

export default App;
