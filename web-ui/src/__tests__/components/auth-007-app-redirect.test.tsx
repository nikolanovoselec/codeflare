/**
 * REQ-AUTH-007 AC3 + AC5: the SaaS-mode frontend first-login redirects, performed
 * imperatively by App.tsx via `window.location.href`.
 *
 *  - AC3: a `pending`-tier user is redirected to the subscription page (/app/subscribe).
 *  - AC5: a first-time active user (onboardingComplete !== true) is redirected to the
 *         guided onboarding flow (/app/onboarding).
 *
 * Mirrors the established App-redirect harness in enterprise-app-routing.test.tsx:
 * window.location is replaced with a stub whose `href` setter records the assigned
 * value (no real navigation) so the imperative redirect target is observable.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@solidjs/testing-library';

const getSetupStatusMock = vi.fn();
const getUserMock = vi.fn();
const getOnboardingConfigMock = vi.fn();

vi.mock('../../api/client', () => ({
  getSetupStatus: (...args: unknown[]) => getSetupStatusMock(...args),
  getUser: (...args: unknown[]) => getUserMock(...args),
  getOnboardingConfig: (...args: unknown[]) => getOnboardingConfigMock(...args),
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
    setEnterpriseMode: vi.fn(),
    setSaasMode: vi.fn(),
    setAllowedAgents: vi.fn(),
  },
}));

vi.mock('../../stores/storage', () => ({
  storageStore: { setWorkerName: vi.fn(), setDownloadsDisabled: vi.fn() },
}));

vi.mock('../../stores/terminal', () => ({
  terminalStore: { disposeAll: vi.fn() },
}));

import App from '../../App';

let originalLocation: Location;
let assignedHref: string | null;

beforeEach(() => {
  vi.clearAllMocks();
  assignedHref = null;
  originalLocation = window.location;
  // Stub location: reading reflects /app; assigning .href records the value
  // (no navigation) so the imperative redirect target can be asserted.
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

describe('REQ-AUTH-007 AC3: pending user redirected to subscribe', () => {
  it('redirects a pending SaaS user to /app/subscribe', async () => {
    getUserMock.mockResolvedValue({
      email: 'pending@example.com', authenticated: true, bucketName: 'b', role: 'user',
      saasMode: true, enterpriseMode: false, onboardingComplete: true,
      subscriptionTier: 'pending', accessTier: 'pending',
    });

    render(() => <App />);

    await waitFor(() => expect(assignedHref).toBe('/app/subscribe'));
  });

  it('falls back to accessTier when subscriptionTier is absent (effectiveTier pending → subscribe)', async () => {
    getUserMock.mockResolvedValue({
      email: 'pending2@example.com', authenticated: true, bucketName: 'b', role: 'user',
      saasMode: true, enterpriseMode: false, onboardingComplete: true,
      accessTier: 'pending',
    });

    render(() => <App />);

    await waitFor(() => expect(assignedHref).toBe('/app/subscribe'));
  });

  it('does not redirect a pending user to subscribe outside SaaS mode', async () => {
    getUserMock.mockResolvedValue({
      email: 'pending3@example.com', authenticated: true, bucketName: 'b', role: 'user',
      saasMode: false, enterpriseMode: false, onboardingComplete: true,
      subscriptionTier: 'pending', accessTier: 'pending',
    });

    render(() => <App />);

    await waitFor(() => expect(screen.getByTestId('layout')).toBeInTheDocument());
    expect(assignedHref).toBeNull();
  });
});

describe('REQ-AUTH-007 AC5: first-time active user redirected to onboarding', () => {
  it('redirects a first-time active SaaS user to /app/onboarding', async () => {
    getUserMock.mockResolvedValue({
      email: 'active@example.com', authenticated: true, bucketName: 'b', role: 'user',
      saasMode: true, enterpriseMode: false, onboardingComplete: false,
      subscriptionTier: 'advanced', accessTier: 'advanced',
    });

    render(() => <App />);

    await waitFor(() => expect(assignedHref).toBe('/app/onboarding'));
  });

  it.each([true, false])('routes a newly active account and retains only callback outcomes (public=%s)', async onboardingActive => {
    window.location.search = '?cloudflare=select-account&ignored=1';
    getUserMock.mockResolvedValue({ email: 'new@example.com', authenticated: true, bucketName: 'b',
      onboardingActive, onboardingComplete: false, subscriptionTier: 'unlimited' });
    render(() => <App />);
    await waitFor(() => expect(assignedHref).toBe('/app/onboarding?cloudflare=select-account'));
    expect(screen.queryByTestId('layout')).toBeNull();
  });

  it.each([
    ['?github=expired&ignored=1', '?github=expired'],
    ['?github=denied&cloudflare=select-account&code=drop', '?cloudflare=select-account&github=denied'],
    ['?github=unavailable', '?github=unavailable'],
    ['?github=unknown&cloudflare=unknown', ''],
  ])('preserves only recognized provider results on first login: %s', async (query, suffix) => {
    window.location.search = query;
    getUserMock.mockResolvedValue({ email: 'new@example.com', authenticated: true, bucketName: 'b',
      onboardingActive: true, onboardingComplete: false, subscriptionTier: 'unlimited' });
    render(() => <App />);
    await waitFor(() => expect(assignedHref).toBe(`/app/onboarding${suffix}`));
  });

  it.each([true, false])('leaves existing unmarked accounts at home (enterprise=%s)', async enterpriseMode => {
    getUserMock.mockResolvedValue({ email: 'existing@example.com', authenticated: true, bucketName: 'b',
      enterpriseMode, onboardingActive: !enterpriseMode, subscriptionTier: 'unlimited' });
    render(() => <App />);
    expect(await screen.findByTestId('layout')).toBeVisible();
    expect(assignedHref).toBeNull();
  });

  it('does not loop on a stale profile immediately after a successful save', async () => {
    sessionStorage.setItem('guided-setup:b', String(Date.now()));
    try {
      getUserMock.mockResolvedValue({ email: 'new@example.com', authenticated: true, bucketName: 'b',
        onboardingActive: true, onboardingComplete: false, subscriptionTier: 'unlimited' });
      render(() => <App />);
      expect(await screen.findByTestId('layout')).toBeVisible();
      expect(assignedHref).toBeNull();
    } finally {
      sessionStorage.removeItem('guided-setup:b');
    }
  });

  it('keeps blocked SaaS accounts out of Guided Setup', async () => {
    getUserMock.mockResolvedValue({ email: 'blocked@example.com', authenticated: true, bucketName: 'b',
      saasMode: true, onboardingComplete: false, subscriptionTier: 'blocked' });
    render(() => <App />);
    await waitFor(() => expect(assignedHref).toBe('/app/subscribe'));
  });

  it('does not redirect to onboarding once onboarding is complete', async () => {
    getUserMock.mockResolvedValue({
      email: 'returning@example.com', authenticated: true, bucketName: 'b', role: 'user',
      saasMode: true, enterpriseMode: false, onboardingComplete: true,
      subscriptionTier: 'advanced', accessTier: 'advanced',
    });

    render(() => <App />);

    await waitFor(() => expect(screen.getByTestId('layout')).toBeInTheDocument());
    expect(assignedHref).toBeNull();
  });
});
