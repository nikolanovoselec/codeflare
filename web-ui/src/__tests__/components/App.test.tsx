import { watchAppReady } from '../../lib/app-ready';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent, within } from '@solidjs/testing-library';
import { createSignal, Show } from 'solid-js';
import type { JSX } from '@solidjs/web';
import { ApiError } from '../../api/fetch-helper';
import type { DiagnosticHistory } from '../../api/operator-diagnostics-wire';

const getSetupStatusMock = vi.fn();
const getUserMock = vi.fn();
const getOnboardingConfigMock = vi.fn();
const getPortalsMock = vi.fn().mockResolvedValue([]);
const recoverPortalMock = vi.fn();
const listActivitiesMock = vi.fn().mockResolvedValue({ items: [], nextCursor: null, workingCount: 0, unreadCount: 0, latestSequence: 0 });
const activityDetailMock = vi.fn();
const diagnosticSummaryMock = vi.fn();
let acknowledgedSequence = 0;
vi.mock('../../api/operator-activities', async importOriginal => ({
  ...await importOriginal<typeof import('../../api/operator-activities')>(),
  listOperatorActivities: (...args: unknown[]) => listActivitiesMock(...args),
  getOperatorActivity: (...args: unknown[]) => activityDetailMock(...args),
  getOperatorActivityDiagnostics: (...args: unknown[]) => diagnosticSummaryMock(...args),
  getOperatorActivityDiagnosticHistory: async (activityId: string): Promise<DiagnosticHistory> => ({
    version: 2, activityId, capturedAt: 1791936000000, consistency: 'stable-binding',
    binding: { generation: 3, artifactDigest: 'a'.repeat(64), inputDigest: 'b'.repeat(64) },
    highWater: { events: 0, operations: 0 },
    health: { status: 'available', sdkImport: 'host-persisted', gaps: [] },
    retention: { epoch: 1, firstSequence: null, lastSequence: null,
      routineLimit: 1536, failureLimit: 64, terminalLimit: 64,
      evictedRoutine: 0, droppedFailure: 0, droppedTerminal: 0, oversized: 0, rejected: 0 },
    records: [], nextCursor: null, pageStatus: 'complete', retainedStatus: 'complete',
    sourceOrder: 'diagnostic-sequence-then-operation-storage-key',
  }),
  acknowledgeOperatorActivities: async (sequence: number) => { acknowledgedSequence = sequence; return { unreadCount: 0 }; },
}));
vi.mock('../../api/mcp-portals', () => ({
  getMcpPortalStatuses: (...args: unknown[]) => getPortalsMock(...args),
  recoverMcpPortal: (...args: unknown[]) => recoverPortalMock(...args),
  disconnectMcpPortal: vi.fn(),
  mcpPortalConnectUrl: (name: string) => `/auth/mcp/connect/${encodeURIComponent(name)}`,
}));

vi.mock('../../api/client', () => ({
  getSetupStatus: (...args: unknown[]) => getSetupStatusMock(...args),
  getUser: (...args: unknown[]) => getUserMock(...args),
  getOnboardingConfig: (...args: unknown[]) => getOnboardingConfigMock(...args),
}));

vi.mock('../../components/Layout', () => ({
  default: (props: { userName?: string; userRole?: string; enterpriseMode?: boolean; mcpReturnOutcome?: 'connected' | 'reconnect' }) => {
    const [settingsOpen, setSettingsOpen] = createSignal(false);
    return <div data-testid="layout">
      <span>{props.userName}</span><span>{props.userRole}</span>
      <OperatorActivityButton enabled={props.enterpriseMode === true} />
      <button onClick={() => setSettingsOpen(true)}>Open MCP Settings</button>
      <Show when={settingsOpen()}>
        <McpPortalsSection {...{ currentUserEmail: props.userName, isActive: true, returnOutcome: props.mcpReturnOutcome }} />
      </Show>
    </div>;
  },
}));

vi.mock('../../components/setup/SetupWizard', () => ({
  default: () => <div data-testid="setup-wizard">setup</div>,
}));

vi.mock('../../components/OnboardingLanding', () => ({
  default: () => <div data-testid="onboarding-landing">onboarding</div>,
}));

vi.mock('../../components/admin/AdministrationLayout', () => ({
  default: (props: { children?: JSX.Element }) => <div data-testid="administration-shell">{props.children}</div>,
}));

vi.mock('../../components/admin/AdministrationOverview', () => ({
  default: () => <div data-testid="administration-overview" />,
}));

vi.mock('../../components/admin/EnvironmentIndex', () => ({
  default: () => <div data-testid="administration-environment" />,
  EnvironmentAreaDetail: () => <div data-testid="administration-environment-detail" />,
}));

vi.mock('../../components/admin/UsageRate', () => ({
  UsageRateProvider: (props: { children?: JSX.Element }) => <>{props.children}</>,
}));

vi.mock('../../components/admin/AnalyticsPage', () => ({
  default: () => <div data-testid="administration-analytics" />,
}));

vi.mock('../../components/OperatorManagement', () => ({
  default: (props: { canUse?: boolean }) => <div data-testid="operator-catalog">
    {props.canUse !== false && <a href="/operators?view=activity">My activity</a>}
  </div>,
}));

vi.mock('../../components/admin/ReportsPage', () => ({
  default: () => <div data-testid="administration-reports" />,
}));

vi.mock('../../components/admin/ActivityPage', () => ({
  default: () => <div data-testid="administration-activity" />,
}));

vi.mock('../../components/admin/UserManagement', () => ({
  default: () => <div data-testid="administration-users" />,
}));

vi.mock('../../components/admin/SubscriptionManagement', () => ({
  default: () => <div data-testid="administration-subscriptions" />,
}));

vi.mock('../../stores/session', () => ({
  sessionStore: {
    preferences: {},
    stopAllPolling: vi.fn(),
    setEnterpriseMode: vi.fn(),
    setSaasMode: vi.fn(),
    setAllowedAgents: vi.fn(),
  },
}));

vi.mock('../../stores/terminal', () => ({
  terminalStore: {
    disposeAll: vi.fn(),
  },
}));

import App from '../../App';
import OperatorActivityButton from '../../components/OperatorActivityButton';
import McpPortalsSection from '../../components/settings/McpPortalsSection';

// REQ-SETUP-003: three deployment modes — App routes to the setup wizard when the
// deployment is not yet configured.
describe('App setup routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Start at /app for setup guard tests (/ is now the onboarding route)
    window.history.replaceState({}, '', '/app');
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    getUserMock.mockResolvedValue({
      email: 'user@example.com',
      authenticated: true,
      bucketName: 'test-bucket',
      role: 'user',
    });
    getOnboardingConfigMock.mockResolvedValue({ active: false, turnstileSiteKey: null });
  });

  afterEach(() => {
    cleanup();
  });

  it('REQ-AUTH-029: setup and account loading hand off without dismissing the boot screen', async () => {
    let configured!: (value: { configured: boolean }) => void;
    let authenticated!: (value: { email: string; authenticated: boolean }) => void;
    getSetupStatusMock.mockReturnValue(new Promise(resolve => { configured = resolve; }));
    getUserMock.mockReturnValue(new Promise(resolve => { authenticated = resolve; }));
    const { container } = render(() => <App />);
    let loading = true;
    const disconnect = watchAppReady(container, () => { loading = false; });
    try {
      configured({ configured: true });
      await screen.findByRole('status', { name: 'Loading...' });
      expect(loading).toBe(true);
      authenticated({ email: 'user@example.com', authenticated: true });
      await screen.findByTestId('layout');
      expect(loading).toBe(false);
    } finally {
      disconnect();
    }
  });

  it('redirects to /setup when setup is explicitly not configured', async () => {
    const entries = history.length;
    getSetupStatusMock.mockResolvedValue({ configured: false });

    render(() => <App />);

    await waitFor(() => {
      expect(window.location.pathname).toBe('/setup');
    });

    expect(screen.getByTestId('setup-wizard')).toBeInTheDocument();
    expect(history.length).toBe(entries);
  });

  it('ignores a setup response after leaving its guarded route', async () => {
    let complete!: (value: { configured: boolean }) => void;
    getSetupStatusMock.mockReturnValue(new Promise(resolve => { complete = resolve; }));
    render(() => <App />);
    await screen.findByRole('status', { name: 'Checking setup status...' });
    getOnboardingConfigMock.mockResolvedValue({ active: true });
    history.pushState({}, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
    await screen.findByTestId('onboarding-landing');
    complete({ configured: false });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(location.pathname).toBe('/');
    expect(screen.getByTestId('onboarding-landing')).toBeInTheDocument();
  });

  it('opens the authorized onboarding management page without changing deployment mode', async () => {
    history.replaceState({}, '', '/operators');
    getSetupStatusMock.mockResolvedValue({ configured: true });
    getUserMock.mockResolvedValue({ email: 'owner@example.test', role: 'user', enterpriseMode: false,
      onboardingActive: true, operatorsAvailable: false, operatorManagementEligible: true });
    render(() => <App />);
    expect(await screen.findByTestId('operator-catalog')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'My activity' })).not.toBeInTheDocument();
  });

  it('replaces a legacy Operators bookmark with the authorized catalog', async () => {
    history.replaceState({}, '', '/admin/operators');
    const entries = history.length;
    getSetupStatusMock.mockResolvedValue({ configured: true });
    getUserMock.mockResolvedValue({ email: 'admin@example.com', role: 'admin', enterpriseMode: true, operatorsAvailable: true, operatorManagementEligible: true });
    render(() => <App />);
    expect(await screen.findByTestId('operator-catalog')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'My activity' })).toBeVisible();
    expect(location.pathname).toBe('/operators');
    expect(history.length).toBe(entries);
  });

  it('does not redirect to /setup when setup status check fails', async () => {
    getSetupStatusMock.mockRejectedValue(new Error('access redirect'));

    render(() => <App />);

    await waitFor(() => {
      expect(window.location.pathname).toBe('/app');
    });

    await waitFor(() => {
      expect(screen.getByTestId('layout')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('setup-wizard')).not.toBeInTheDocument();
  });
});

describe('REQ-SETUP-019 AC1: exposes Administration routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    getSetupStatusMock.mockResolvedValue({ configured: true });
  });

  afterEach(() => {
    cleanup();
  });

  it.each([
    ['/admin', 'administration-overview'],
    ['/admin/environment', 'administration-environment'],
    ['/admin/environment/domain', 'administration-environment-detail'],
    ['/admin/analytics', 'administration-analytics'],
    ['/admin/reports', 'administration-reports'],
    ['/admin/activity', 'administration-activity'],
  ])('renders %s', async (path, testId) => {
    window.history.replaceState({}, '', path);
    render(() => <App />);
    expect(await screen.findByTestId(testId)).toBeInTheDocument();
  });

  it('does not expose an Administration configuration page', async () => {
    window.history.replaceState({}, '', '/admin/configuration');
    render(() => <App />);
    expect(await screen.findByTestId('layout')).toBeInTheDocument();
    expect(screen.queryByTestId('administration-shell')).not.toBeInTheDocument();
  });
});

describe('REQ-SETUP-019 AC3: embeds existing administration components', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    getSetupStatusMock.mockResolvedValue({ configured: true });
  });

  afterEach(() => {
    cleanup();
  });

  it.each([
    ['/admin/users', 'administration-users'],
    ['/admin/subscriptions', 'administration-subscriptions'],
  ])('renders the existing component at %s', async (path, testId) => {
    window.history.replaceState({}, '', path);
    render(() => <App />);
    expect(await screen.findByTestId(testId)).toBeInTheDocument();
  });
});

describe('App onboarding routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState({}, '', '/');
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    getUserMock.mockRejectedValue(new Error('Not authenticated'));
    getOnboardingConfigMock.mockResolvedValue({ active: true, turnstileSiteKey: 'test-key' });
  });

  afterEach(() => {
    cleanup();
  });

  it.each([
    ['select-account', '?cloudflare=select-account'],
    ['error', '?cloudflare=error'],
    ['no-accounts', '?cloudflare=no-accounts'],
    ['account-not-allowed', '?cloudflare=account-not-allowed'],
    ['invalid-scope', '?cloudflare=invalid-scope'],
    ['expired', '?cloudflare=expired'],
    ['unavailable', '?cloudflare=unavailable'],
    ['provider-unavailable', '?cloudflare=provider-unavailable'],
    ['denied', '?cloudflare=denied'],
    ['unknown', ''],
    ['toString', ''],
  ])('preserves only recognized Cloudflare returns when redirecting to Guided Setup (%s)', async (outcome, query) => {
    getSetupStatusMock.mockResolvedValue({ configured: true });
    getUserMock.mockResolvedValue({ email: 'owner@example.com', authenticated: true, role: 'user',
      saasMode: true, onboardingComplete: false });
    window.history.replaceState({}, '', `/app/?cloudflare=${outcome}&unrelated=discard`);
    const location = window.location;
    const destinations: string[] = [];
    Object.defineProperty(window, 'location', { configurable: true, value: {
      get href() { return location.href; },
      set href(target: string) { destinations.push(target); },
      get pathname() { return location.pathname; }, get search() { return location.search; },
      get hash() { return location.hash; }, get origin() { return location.origin; },
      toString: () => location.href,
    } });
    try {
      render(() => <App />);
      await waitFor(() => expect(destinations).toEqual([`/app/onboarding${query}`]));
    } finally {
      cleanup();
      Object.defineProperty(window, 'location', { configurable: true, value: location });
    }
  });

  it('renders OnboardingLanding at / route', async () => {
    render(() => <App />);

    await waitFor(() => {
      expect(screen.getByTestId('onboarding-landing')).toBeInTheDocument();
    });
  });
});

describe('REQ-AGENT-226 AC6: authenticated app portal recovery', () => {
  let visibility: DocumentVisibilityState;
  let originalVisibility: PropertyDescriptor | undefined;
  let originalLocation: Location;
  let providerNavigation: string[];
  const owner = { email: 'owner@example.com', authenticated: true, role: 'user' };
  const providerUrl = 'https://portal.example/authorize?state=synthetic-owner-state';
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  }
  function changeVisibility(value: DocumentVisibilityState) {
    visibility = value;
    document.dispatchEvent(new Event('visibilitychange'));
  }
  beforeEach(() => {
    vi.clearAllMocks();
    // Clearing call history leaves unconsumed mockImplementationOnce responses queued.
    // Each mounted owner lifetime must start with its own authentication/resources.
    for (const mock of [getSetupStatusMock, getUserMock, getPortalsMock, recoverPortalMock,
      listActivitiesMock, activityDetailMock, diagnosticSummaryMock]) mock.mockReset();
    listActivitiesMock.mockResolvedValue({ items: [], nextCursor: null, workingCount: 0, unreadCount: 0, latestSequence: 0 });
    acknowledgedSequence = 0;
    window.history.replaceState({}, '', '/app/session/abcdef0123456789');
    sessionStorage.clear();
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    getSetupStatusMock.mockResolvedValue({ configured: true });
    getUserMock.mockResolvedValue({ email: 'owner@example.com', authenticated: true, role: 'user' });
    getPortalsMock.mockResolvedValue([{ name: 'alpha', url: 'https://alpha.example/mcp', connected: true }]);
    recoverPortalMock.mockResolvedValue({ state: 'unavailable' });
    visibility = 'visible';
    originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    originalLocation = window.location;
    providerNavigation = [];
    Object.defineProperty(window, 'location', { configurable: true, value: {
      get href() { return originalLocation.href; }, get pathname() { return originalLocation.pathname; },
      get search() { return originalLocation.search; }, get hash() { return originalLocation.hash; },
      get origin() { return originalLocation.origin; },
      assign: (url: string) => { providerNavigation.push(url); }, replace: () => {}, reload: () => {},
      toString: () => originalLocation.href,
    } });
  });
  afterEach(() => {
    cleanup();
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    if (originalVisibility) Object.defineProperty(document, 'visibilityState', originalVisibility);
    else Reflect.deleteProperty(document, 'visibilityState');
    getPortalsMock.mockResolvedValue([]); sessionStorage.clear();
  });

  it('silently renews the owner grant with Settings closed and keeps the active session', async () => {
    let grantReady = false;
    recoverPortalMock.mockImplementation(async () => { grantReady = true; return { state: 'ready' }; });
    render(() => <App />);
    expect(await screen.findByTestId('layout')).toBeInTheDocument();
    await waitFor(() => expect(grantReady).toBe(true));
    expect(window.location.pathname).toBe('/app/session/abcdef0123456789');
    expect(screen.queryByText('Authentication Error')).not.toBeInTheDocument();
  });

  it.each(['reconnect', 'connected'] as const)(
    'REQ-AGENT-226 AC3/6 / REQ-AGENT-228 AC4: %s survives pre-mount URL cleanup into owner Settings without an authorization loop', async returned => {
      const portalKey = 'alpha\nhttps://alpha.example/mcp';
      sessionStorage.setItem('codeflare-mcp-recovery', JSON.stringify({
        owner: owner.email, attempted: [portalKey], pending: portalKey,
        returnPath: '/app/session/abcdef0123456789',
      }));
      window.history.replaceState({}, '', `/app/?mcp=${returned}`);
      // Keep the failed grant unavailable, but allow the server's genuine ready
      // outcome to clear its guard only in the successful branch.
      recoverPortalMock.mockImplementation(async (_name: string, authorize: boolean) => returned === 'connected'
        ? { state: 'ready' }
        : authorize ? { state: 'authorization', url: providerUrl } : { state: 'unavailable' });
      getPortalsMock.mockResolvedValue([{ name: 'alpha', url: 'https://alpha.example/mcp', connected: false }]);
      const mounted = render(() => <App />);
      await screen.findByTestId('layout');
      expect(window.location.pathname).toBe('/app/session/abcdef0123456789');
      expect(window.location.search).toBe('');
      await fireEvent.click(screen.getByRole('button', { name: 'Open MCP Settings' }));
      if (returned === 'reconnect') {
        expect(await screen.findByRole('alert')).toHaveTextContent('Portal authorization could not be completed');
      } else {
        expect(await screen.findByText('Authorization response received.')).toBeVisible();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      }
      expect(await screen.findByRole('button', { name: 'Connect Model Context Protocol portal alpha' })).toBeEnabled();
      expect(screen.queryByText('Connected', { exact: true })).not.toBeInTheDocument();
      expect(providerNavigation).toEqual([]);
      mounted.unmount();
      render(() => <App />);
      await screen.findByTestId('layout');
      const resumed = new Event('pageshow');
      Object.defineProperty(resumed, 'persisted', { value: true });
      window.dispatchEvent(resumed);
      await Promise.resolve(); await Promise.resolve();
      expect(providerNavigation).toEqual([]);
      expect(window.location.pathname).toBe('/app/session/abcdef0123456789');
      await fireEvent.click(screen.getByRole('button', { name: 'Open MCP Settings' }));
      if (returned === 'reconnect') expect(await screen.findByRole('alert')).toHaveTextContent('Portal authorization could not be completed');
      else expect(await screen.findByText('Authorization response received.')).toBeVisible();
    });

  it('REQ-AGENT-226 AC6 / REQ-AGENT-228 AC4: another owner cannot inherit the previous owner callback outcome or return path', async () => {
    sessionStorage.setItem('codeflare-mcp-recovery', JSON.stringify({
      owner: owner.email, attempted: ['alpha\nhttps://alpha.example/mcp'],
      returnPath: '/app/session/abcdef0123456789', outcome: 'reconnect',
    }));
    window.history.replaceState({}, '', '/app/');
    getUserMock.mockResolvedValue({ ...owner, email: 'bob@example.com' });
    getPortalsMock.mockResolvedValue([{ name: 'bob-portal', url: 'https://bob.example/mcp', connected: false }]);
    recoverPortalMock.mockResolvedValue({ state: 'ineligible' });
    render(() => <App />);
    await screen.findByTestId('layout');
    await fireEvent.click(screen.getByRole('button', { name: 'Open MCP Settings' }));
    expect(await screen.findByRole('button', { name: 'Connect Model Context Protocol portal bob-portal' })).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(window.location.pathname).toBe('/app/');
    expect(providerNavigation).toEqual([]);
  });

  it('does not renew portal grants when browser owner authentication fails', async () => {
    let grantReady = false;
    getUserMock.mockRejectedValue(new Error('not authenticated'));
    recoverPortalMock.mockImplementation(async () => { grantReady = true; return { state: 'ready' }; });
    render(() => <App />);
    await screen.findByTestId('layout'); // Existing DEV auth fallback does not confer owner authority.
    expect(grantReady).toBe(false);
  });

  it.each(['rejected', 'changed-owner'] as const)(
    'discards an old recovery response while resume owner authentication is pending (%s)', async outcome => {
      const recovery = deferred<{ state: 'authorization'; url: string }>();
      const authentication = deferred<typeof owner>();
      let oldRequestPending = true;
      let requestEntered = false;
      let currentOwnerRecovered = false;
      recoverPortalMock.mockImplementation(async () => {
        if (oldRequestPending) {
          oldRequestPending = false; requestEntered = true;
          return recovery.promise;
        }
        currentOwnerRecovered = true;
        return { state: 'ready' };
      });
      render(() => <App />);
      await screen.findByTestId('layout');
      await waitFor(() => expect(requestEntered).toBe(true));
      changeVisibility('hidden');
      getUserMock.mockImplementationOnce(() => authentication.promise);
      changeVisibility('visible');
      recovery.resolve({ state: 'authorization', url: providerUrl });
      await recovery.promise;
      await Promise.resolve();
      expect(providerNavigation).toEqual([]);
      expect(currentOwnerRecovered).toBe(false);
      if (outcome === 'rejected') {
        authentication.reject(new ApiError('Owner session expired', 401, 'Unauthorized'));
        await screen.findByTestId('auth-redirecting');
      } else {
        authentication.resolve({ ...owner, email: 'other-owner@example.com' });
        await waitFor(() => expect(providerNavigation).toEqual(['/app/']));
        expect(currentOwnerRecovered).toBe(false);
      }
      expect(providerNavigation).toEqual(outcome === 'changed-owner' ? ['/app/'] : []);
    });

  // REQ-OPERATOR-217 AC1–2: exercise the real mounted App authentication resume,
  // real activity resources and diagnostic lifetime, not a test-only owner prop.
  const activity = (name: string) => ({ activityId: `${name}-run`, operatorId: 'dispatcher', operatorName: `${name} private run`,
    context: `${name}/private`, executionStatus: 'completed', cleanupStatus: 'released', collectionStatus: 'consumed',
    attention: false, sessionId: null, source: null, updatedAt: new Date().toISOString() });
  const page = (name: string, unreadCount = 0) => ({ items: [activity(name)], nextCursor: null,
    workingCount: 0, unreadCount, latestSequence: 73 });
  const snapshot = () => ({ capturedAt: 1791936000000, capture: 'enabled', fence: null,
    binding: { generation: 3, artifactDigest: 'a'.repeat(64), inputDigest: 'b'.repeat(64) },
    health: { status: 'available', sdkImport: 'host-persisted', gaps: [] },
    retention: { epoch: 1, evictedRoutine: 0, droppedFailure: 0, droppedTerminal: 0, oversized: 0, rejected: 0 },
    provenance: { hostRevision: 'A-private-revision' }, capabilities: [], sdkBinding: { status: 'unavailable' },
    diagnosis: { state: 'observed-failure', code: 'tool-failed', nextCheck: 'inspect-failure', lastConfirmedId: null, failedId: null } });
  const resumeFromBack = () => {
    const event = new Event('pageshow'); Object.defineProperty(event, 'persisted', { value: true }); window.dispatchEvent(event);
  };
  async function openActivity() {
    await fireEvent.click(screen.getByRole('button', { name: 'Operator activity' }));
    await screen.findByRole('button', { name: 'View A-run' });
  }
  async function mountOwnerActivity() {
    getUserMock.mockResolvedValue({ ...owner, enterpriseMode: true });
    listActivitiesMock.mockResolvedValue(page('A'));
    activityDetailMock.mockResolvedValue({ ...activity('A'), result: null });
    diagnosticSummaryMock.mockResolvedValue(snapshot());
    render(() => <App />);
    await screen.findByTestId('layout');
    await openActivity();
  }
  async function openOwnerEvidence() {
    await fireEvent.click(screen.getByRole('button', { name: 'View A-run' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'View diagnostics' }));
    const diagnostics = within(await screen.findByRole('region', { name: 'Activity Diagnostics' }));
    await fireEvent.click(await diagnostics.findByRole('button', { name: 'Technical details' }));
    expect(await diagnostics.findByText('Evidence summary')).toBeVisible();
    expect(diagnostics.getByText('A-private-revision')).toBeInTheDocument();
  }
  async function switchToB() {
    listActivitiesMock.mockResolvedValue(page('B'));
    getUserMock.mockResolvedValue({ ...owner, email: 'B@example.com', role: 'admin', enterpriseMode: true });
    resumeFromBack();
    await waitFor(() => expect(providerNavigation).toEqual(['/app/']));
    expect(screen.queryByTestId('layout')).not.toBeInTheDocument();
    expect(screen.queryByText('B@example.com')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('A private run')).not.toBeInTheDocument();
  }

  it('REQ-OPERATOR-033 AC5/7: visibility resume retires A diagnostics before full owner reinitialization', async () => {
    await mountOwnerActivity();
    await openOwnerEvidence();
    const authentication = deferred<typeof owner & { enterpriseMode: boolean }>();
    changeVisibility('hidden');
    getUserMock.mockImplementationOnce(() => authentication.promise);
    changeVisibility('visible');
    listActivitiesMock.mockResolvedValue(page('B'));
    authentication.resolve({ ...owner, email: 'B@example.com', enterpriseMode: true });
    await waitFor(() => expect(providerNavigation).toEqual(['/app/']));
    expect(screen.queryByText('Evidence summary')).not.toBeInTheDocument();
    expect(screen.queryByText('A-private-revision')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByTestId('layout')).not.toBeInTheDocument();
    expect(screen.queryByText('B@example.com')).not.toBeInTheDocument();
  });

  it.each(['detail', 'diagnostics'] as const)('REQ-OPERATOR-033 AC5: persisted pageshow discards a late A %s response', async view => {
    await mountOwnerActivity();
    const lateDetail = deferred<ReturnType<typeof activity> & { result: null }>();
    const lateSnapshot = deferred<ReturnType<typeof snapshot>>();
    if (view === 'detail') activityDetailMock.mockImplementationOnce(() => lateDetail.promise);
    else diagnosticSummaryMock.mockImplementationOnce(() => lateSnapshot.promise);
    await fireEvent.click(screen.getByRole('button', { name: 'View A-run' }));
    if (view === 'diagnostics') {
      await fireEvent.click(await screen.findByRole('button', { name: 'View diagnostics' }));
      await screen.findByText('Loading diagnostics…');
    } else await screen.findByText('Loading activity detail…');
    await switchToB();
    lateDetail.resolve({ ...activity('A'), result: null }); lateSnapshot.resolve(snapshot());
    await Promise.all([lateDetail.promise, lateSnapshot.promise]);
    expect(screen.queryByTestId('layout')).not.toBeInTheDocument();
    expect(screen.queryByText('Evidence summary')).not.toBeInTheDocument();
    expect(screen.queryByText('A private run')).not.toBeInTheDocument();
    expect(screen.queryByText('A-private-revision')).not.toBeInTheDocument();
  });

  it('REQ-OPERATOR-033 AC5: late A opening list cannot repopulate B or acknowledge A sequence as B', async () => {
    await mountOwnerActivity();
    await fireEvent.click(screen.getByRole('button', { name: 'Close operators' }));
    const lateList = deferred<ReturnType<typeof page>>();
    listActivitiesMock.mockImplementationOnce(() => lateList.promise);
    acknowledgedSequence = 0;
    await fireEvent.click(screen.getByRole('button', { name: 'Operator activity' }));
    await switchToB();
    lateList.resolve(page('A', 1)); await lateList.promise;
    await Promise.resolve(); await Promise.resolve();
    expect(screen.queryByTestId('layout')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View A-run' })).not.toBeInTheDocument();
    expect(acknowledgedSequence).toBe(0); // No cross-owner read-marker mutation.
  });

  it('REQ-OPERATOR-033 AC7: same-owner resume retains the opened diagnostic snapshot without background refresh', async () => {
    await mountOwnerActivity();
    await openOwnerEvidence();
    const layout = screen.getByTestId('layout');
    listActivitiesMock.mockResolvedValue(page('unexpected-refresh'));
    diagnosticSummaryMock.mockRejectedValue(new ApiError('Forbidden', 403, 'Forbidden'));
    const authentication = deferred<typeof owner & { enterpriseMode: boolean }>();
    getUserMock.mockImplementationOnce(() => authentication.promise);
    resumeFromBack(); authentication.resolve({ ...owner, enterpriseMode: true });
    await authentication.promise; await Promise.resolve();
    expect(screen.getByTestId('layout')).toBe(layout);
    expect(screen.getByText('Evidence summary')).toBeVisible();
    expect(screen.getByText('A-private-revision')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide diagnostics' })).toBeVisible();
    expect(screen.queryByText(/access or permission could not be confirmed/)).not.toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to activities' }));
    expect(screen.getByRole('button', { name: 'View A-run' })).toBeVisible();
  });

  it('resumes recovery on authenticated BFCache Back without remounting or repeating authorization', async () => {
    getPortalsMock.mockResolvedValue([
      { name: 'alpha', url: 'https://alpha.example/mcp', connected: true },
      { name: 'beta', url: 'https://beta.example/mcp', connected: true },
    ]);
    let betaRecovered = false;
    recoverPortalMock.mockImplementation(async (name: string, authorize: boolean) => {
      if (name === 'alpha') return authorize ? { state: 'authorization', url: providerUrl } : { state: 'unavailable' };
      betaRecovered = true;
      return { state: 'ready' };
    });
    render(() => <App />);
    const layout = await screen.findByTestId('layout');
    await waitFor(() => expect(providerNavigation).toEqual([providerUrl]));
    expect(betaRecovered).toBe(false);
    const back = new Event('pageshow');
    Object.defineProperty(back, 'persisted', { value: true });
    window.dispatchEvent(back);
    await waitFor(() => expect(betaRecovered).toBe(true));
    expect(screen.getByTestId('layout')).toBe(layout);
    expect(providerNavigation).toEqual([providerUrl]);
  });

});
