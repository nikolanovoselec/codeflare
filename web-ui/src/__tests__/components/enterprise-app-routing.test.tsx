/**
 * REQ-ENTERPRISE-008 AC4: a first-time (auto-provisioned) enterprise user is routed
 * to managed Guided Setup, never to /app/subscribe or the waitlist.
 *
 * App.tsx performs the first-login redirect imperatively via `window.location.href`.
 * We replace window.location with a stub whose `href` setter records the assignment
 * (no real navigation), so we can assert whether the onboarding redirect fired.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@solidjs/testing-library';

const getSetupStatusMock = vi.fn();
const getUserMock = vi.fn();
const getOnboardingConfigMock = vi.fn();
const getAuthStatusMock = vi.fn();
const { setAllowedAgentsSpy, setEnterpriseModeSpy } = vi.hoisted(() => ({
  setAllowedAgentsSpy: vi.fn(),
  setEnterpriseModeSpy: vi.fn(),
}));

vi.mock('../../api/client', () => ({
  getSetupStatus: (...args: unknown[]) => getSetupStatusMock(...args),
  getUser: (...args: unknown[]) => getUserMock(...args),
  getOnboardingConfig: (...args: unknown[]) => getOnboardingConfigMock(...args),
  getAuthStatus: (...args: unknown[]) => getAuthStatusMock(...args),
  getPreferences: vi.fn().mockResolvedValue({}),
  updatePreferences: vi.fn().mockResolvedValue({}),
  getR2Status: vi.fn().mockResolvedValue({ ready: false }),
  ensureR2Token: vi.fn().mockResolvedValue({ ready: false }),
}));

vi.mock('../../components/Layout', () => ({
  default: () => <div data-testid="layout">layout</div>,
}));

vi.mock('../../components/setup/SetupWizard', () => ({
  default: () => <div data-testid="setup-wizard">setup</div>,
}));

vi.mock('../../stores/session', () => ({
  sessionStore: {
    stopAllPolling: vi.fn(),
    setEnterpriseMode: setEnterpriseModeSpy,
    setSaasMode: vi.fn(),
    setAllowedAgents: setAllowedAgentsSpy,
  },
}));

vi.mock('../../stores/storage', () => ({
  storageStore: { setWorkerName: vi.fn(), setDownloadsDisabled: vi.fn() },
}));

vi.mock('../../stores/terminal', () => ({
  terminalStore: { disposeAll: vi.fn() },
  registerProcessNameCallback: vi.fn(),
}));

import App, { SubscribeGuard } from '../../App';

let originalLocation: Location;
let assignedHref: string | null;

beforeEach(() => {
  vi.clearAllMocks();
  assignedHref = null;
  originalLocation = window.location;
  // A stub location: reading reflects /app; assigning .href records the value
  // (no navigation) so we can observe the imperative redirect.
  const stub: Record<string, unknown> = {
    pathname: '/app', search: '', hash: '', origin: 'http://localhost',
    host: 'localhost', hostname: 'localhost', protocol: 'http:', port: '',
    assign: (v: string) => { assignedHref = v; },
    replace: (v: string) => { assignedHref = v; },
    reload: () => {},
    toString: () => 'http://localhost/app',
  };
  Object.defineProperty(stub, 'href', {
    get: () => 'http://localhost/app',
    set: (v: string) => { assignedHref = v; },
  });
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: stub });
  getSetupStatusMock.mockResolvedValue({ configured: true });
  getOnboardingConfigMock.mockResolvedValue({ active: false, turnstileSiteKey: null });
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: originalLocation });
  cleanup();
});

describe('REQ-AGENT-124: legacy profile agent fallback', () => {
  it.each([
    [true, ['copilot', 'pi', 'bash']],
    [false, ['antigravity', 'claude-code', 'codex', 'copilot', 'opencode', 'pi', 'bash']],
  ] as const)('hydrates a legacy profile without allowedAgents (enterprise=%s)', async (enterpriseMode, expected) => {
    getUserMock.mockResolvedValue({
      email: 'legacy@example.com', authenticated: true, bucketName: 'b', role: 'user',
      saasMode: false, enterpriseMode, onboardingComplete: true, accessTier: 'advanced',
    });

    // Keep App's existing route fixture, but publish its catalog into the real
    // session store instead of treating a setter invocation as hydration.
    const { sessionStore } = await vi.importActual<typeof import('../../stores/session')>('../../stores/session');
    sessionStore.setAllowedAgents(null);
    setAllowedAgentsSpy.mockImplementation(sessionStore.setAllowedAgents);
    try {
      render(() => <App />);
      await screen.findByTestId('layout');
      await waitFor(() => expect(sessionStore.allowedAgents).toEqual(expected));
    } finally {
      sessionStore.setAllowedAgents(null);
      sessionStore.stopAllPolling();
      setAllowedAgentsSpy.mockReset();
    }
  });
});

describe('REQ-ENTERPRISE-008 AC4: enterprise first-login routing', () => {
  it('opens managed Guided Setup for a new Enterprise account', async () => {
    getUserMock.mockResolvedValue({
      email: 'new@example.com', authenticated: true, bucketName: 'b', role: 'user',
      saasMode: true, enterpriseMode: true, onboardingComplete: false,
      subscriptionTier: 'unlimited', accessTier: 'advanced',
    });

    render(() => <App />);

    await waitFor(() => expect(assignedHref).toBe('/app/onboarding'));
    expect(screen.queryByTestId('layout')).toBeNull();
  });

  it('still redirects an un-onboarded non-enterprise SaaS user to /app/onboarding (AC6)', async () => {
    getUserMock.mockResolvedValue({
      email: 'saas@example.com', authenticated: true, bucketName: 'b', role: 'user',
      saasMode: true, enterpriseMode: false, onboardingComplete: false,
      subscriptionTier: 'advanced', accessTier: 'advanced',
    });

    render(() => <App />);

    await waitFor(() => expect(assignedHref).toBe('/app/onboarding'));
  });
});

describe('REQ-ENTERPRISE-002 AC2: subscribe route guard', () => {
  it.each(['pending', 'blocked'])('returns a %s non-SaaS applicant to the request page without an app loop', async subscriptionTier => {
    getAuthStatusMock.mockResolvedValue({ saasMode: false, subscriptionTier });
    render(() => <SubscribeGuard />);
    await waitFor(() => expect(assignedHref).toBe('/login?status=requested'));
  });

  it('redirects /app/subscribe to /app/ in a non-SaaS (enterprise) deployment, never rendering the checkout flow', async () => {
    // Enterprise deployments are not SaaS, so getAuthStatus reports saasMode:false;
    // SubscribeGuard must redirect to /app/ and keep its decision in the loading/
    // redirect state, so the SubscribePage tier-selection/checkout flow is never shown.
    getAuthStatusMock.mockResolvedValue({ saasMode: false });

    render(() => <SubscribeGuard />);

    await waitFor(() => expect(assignedHref).toBe('/app/'));
  });
});
