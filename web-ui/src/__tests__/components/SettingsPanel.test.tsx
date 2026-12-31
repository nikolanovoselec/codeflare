import { applyBranding, applyPersonalAppearance, branding } from '../../lib/brand';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@solidjs/testing-library';
import { within } from '@testing-library/dom';
import { createSignal } from 'solid-js';
import SettingsPanel from '../../components/SettingsPanel';
import { loadSettings, saveSettings, defaultSettings } from '../../lib/settings';
import { createGuidedTours, type GuidedTours } from '../../lib/guided-tours/controller';
import GuidedTourHost from '../../components/tours/GuidedTourHost';
import { getTourProgress } from '../../api/guided-tours';
vi.mock('../../api/guided-tours', () => ({ getTourProgress: vi.fn(), updateTourProgress: vi.fn(async () => undefined) }));
import type { Settings } from '../../lib/settings';
import type { UserPreferences } from '../../types';
import * as storageApi from '../../api/storage';

const mobileState = vi.hoisted(() => ({ mobile: false, samsung: false, iosInstall: false }));

const sessionStoreState = vi.hoisted(() => ({
  preferences: { workspaceSyncEnabled: false, fastStartEnabled: undefined, sessionMode: undefined } as UserPreferences,
  updatePreferences: vi.fn(async () => undefined),
  runPreseedUpdate: vi.fn(async (operation: () => Promise<unknown>) => operation()),
  preseedUpgrading: false,
  // The Standard/Pro session-mode selector is SaaS-gated (REQ-ENTERPRISE-008 AC2);
  // these tests exercise its behavior, so default to SaaS mode.
  saasMode: true as boolean,
}));

vi.mock('../../lib/mobile', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/mobile')>(),
  isTouchDevice: () => mobileState.mobile,
  get isSamsungBrowser() { return mobileState.samsung; },
  needsHomeScreenInstallForNotifications: () => mobileState.iosInstall,
}));

const mockGetUser = vi.hoisted(() => vi.fn());
const mockGetDeployKeys = vi.hoisted(() => vi.fn());
const mockUpdateDeployKeys = vi.hoisted(() => vi.fn());
const mockAgentNotificationPermission = vi.hoisted(() => vi.fn<() => NotificationPermission | 'unavailable'>(() => 'default'));
const mockEnableAgentNotifications = vi.hoisted(() => vi.fn(
  async (): Promise<'granted' | 'unavailable'> => 'granted',
));
const mockAgentNotificationsAvailable = vi.hoisted(() => vi.fn(async () => true));
const mockAgentNotificationsEnabled = vi.hoisted(() => vi.fn(async () => false));
const mockSetAgentNotificationsEnabled = vi.hoisted(() => vi.fn(
  async (_enabled: boolean): Promise<'on' | 'off' | 'denied' | 'unavailable'> => 'on',
));

// Defaults
mockGetUser.mockResolvedValue({ email: 'test@example.com', authenticated: true, bucketName: 'test', subscribedMode: 'advanced', allowedModes: ['default', 'advanced'], hasSubscribed: true });
mockGetDeployKeys.mockResolvedValue({});
mockUpdateDeployKeys.mockResolvedValue({});

vi.mock('../../api/client', () => ({
  getDeployKeys: () => mockGetDeployKeys(),
  updateDeployKeys: (body: unknown) => mockUpdateDeployKeys(body),
  deleteDeployKeys: vi.fn(async () => undefined),
  getUser: () => mockGetUser(),
}));

vi.mock('../../api/github', () => ({
  getGithubStatus: vi.fn(async () => ({ enabled: true, connected: true, login: 'octocat' })),
  disconnectGithub: vi.fn(async () => ({ success: true })),
  githubConnectUrl: () => '/api/github/connect',
}));
vi.mock('../../api/cloudflare', () => ({
  getCloudflareStatus: vi.fn(async () => ({ configured: true, connected: false })),
  disconnectCloudflare: vi.fn(async () => ({ success: true })),
  selectCloudflareAccount: vi.fn(async (accountId: string) => ({ success: true, accountId })),
  cloudflareConnectUrl: () => '/api/cloudflare/connect',
}));

vi.mock('../../api/mcp-portals', () => ({
  getMcpPortalStatuses: vi.fn(async () => []),
  disconnectMcpPortal: vi.fn(async () => undefined),
  mcpPortalConnectUrl: (name: string) => `/auth/mcp/connect/${encodeURIComponent(name)}`,
}));

vi.mock('../../api/storage', () => ({
  recreateGettingStartedDocs: vi.fn(async () => ({
    success: true,
    bucketCreated: false,
    written: ['Getting-Started.md', 'Documentation/README.md'],
    skipped: [],
  })),
}));

vi.mock('../../lib/agent-notifications', () => ({
  agentNotificationPermission: mockAgentNotificationPermission,
  enableAgentNotifications: mockEnableAgentNotifications,
  agentNotificationsAvailable: mockAgentNotificationsAvailable,
  agentNotificationsEnabled: mockAgentNotificationsEnabled,
  setAgentNotificationsEnabled: mockSetAgentNotificationsEnabled,
}));

vi.mock('../../stores/session', () => ({
  sessionStore: {
    get preferences() {
      return sessionStoreState.preferences;
    },
    get saasMode() {
      return sessionStoreState.saasMode;
    },
    get preseedUpgrading() {
      return sessionStoreState.preseedUpgrading;
    },
    updatePreferences: (...args: Parameters<typeof sessionStoreState.updatePreferences>) =>
      sessionStoreState.updatePreferences(...args),
    runPreseedUpdate: (...args: Parameters<typeof sessionStoreState.runPreseedUpdate>) =>
      sessionStoreState.runPreseedUpdate(...args),
  },
}));

// Mock localStorage
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] || null),
    setItem: vi.fn((key: string, value: string) => {
      store[key] = value;
    }),
    removeItem: vi.fn((key: string) => {
      delete store[key];
    }),
    clear: vi.fn(() => {
      store = {};
    }),
  };
})();

Object.defineProperty(window, 'localStorage', {
  value: localStorageMock,
});

// REQ-MOB-011: Samsung Internet keyboard state recovery

describe('SettingsPanel Component / REQ-AGENT-019 (branded settings UI)', () => {
  const mockRecreateGettingStartedDocs = vi.mocked(storageApi.recreateGettingStartedDocs);

  beforeEach(() => {
    localStorageMock.clear();
    localStorageMock.getItem.mockReset();
    vi.clearAllMocks();
    mockRecreateGettingStartedDocs.mockResolvedValue({
      success: true,
      bucketCreated: false,
      written: ['Getting-Started.md', 'Documentation/README.md'],
      skipped: [],
    });
    sessionStoreState.preferences = { workspaceSyncEnabled: false, fastStartEnabled: undefined };
    sessionStoreState.saasMode = true;
    sessionStoreState.preseedUpgrading = false;
    sessionStoreState.updatePreferences.mockResolvedValue(undefined);
    sessionStoreState.runPreseedUpdate.mockImplementation(async (operation) => operation());
    mockGetUser.mockResolvedValue({ email: 'test@example.com', authenticated: true, bucketName: 'test', subscribedMode: 'advanced', allowedModes: ['default', 'advanced'], hasSubscribed: true });
    mockAgentNotificationPermission.mockReturnValue('default');
    mockEnableAgentNotifications.mockResolvedValue('granted');
    mockAgentNotificationsAvailable.mockResolvedValue(true);
    mockAgentNotificationsEnabled.mockResolvedValue(false);
    mockSetAgentNotificationsEnabled.mockResolvedValue('on');
  });

  afterEach(() => {
    cleanup();
  });

  it('lets an administrator cancel or confirm reset without advancing to Administration', async () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 60, 120, 40));
    vi.mocked(getTourProgress).mockResolvedValueOnce({ automatic: true, tours: { settings: 'reset', dashboard: 'completed' } });
    try {
      let tours!: ReturnType<typeof createGuidedTours>;
      render(() => {
        tours = createGuidedTours(() => 'owner', () => ({ demo: false, pi: true, github: true, vscode: true }));
        return <><SettingsPanel isOpen onClose={vi.fn()} tours={tours} currentUserRole="admin" enterpriseMode />
          <GuidedTourHost surface="settings" tours={tours} /></>;
      });
      const openReset = async () => {
        await screen.findByRole('dialog', { name: 'Reset tour progress' });
        fireEvent.click(screen.getByRole('button', { name: 'Reset all tours' }));
        await waitFor(() => expect(screen.queryByRole('button', { name: 'Close tour' })).toBeNull());
        expect(screen.getByTestId('accordion-header-tours')).toHaveAttribute('aria-expanded', 'true');
        return within(screen.getByRole('group', { name: 'Reset all tours' }));
      };
      const confirmation = await openReset();
      expect(confirmation.getByRole('button', { name: 'Cancel' })).toHaveFocus();
      fireEvent.click(confirmation.getByRole('button', { name: 'Cancel' }));
      expect(tours.saved('dashboard')).toBe('completed');
      expect(tours.saved('settings')).toBe('reset');
      fireEvent.click((await openReset()).getByRole('button', { name: 'Confirm reset' }));
      expect(tours.saved('dashboard')).toBeUndefined();
      expect(tours.saved('settings')).toBeUndefined();
      expect(tours.automatic()).toBe(true);
    } finally { rect.mockRestore(); }
  });

  it.each(['iPhone', 'iPad', 'Desktop'])('guides Settings through available controls without changing them (%s)', async device => {
    sessionStoreState.saasMode = false;
    const touch = device !== 'Desktop';
    const admin = device === 'iPhone';
    // The iPad has a trackpad as its primary pointer, so desktop paste is also available.
    mobileState.mobile = device === 'iPhone';
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: touch ? 5 : 0 });
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(device);
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(30, 60, 120, 40));
    vi.mocked(getTourProgress).mockResolvedValueOnce({ automatic: true, tours: { settings: 'fast-start' } });
    try {
      let tours!: ReturnType<typeof createGuidedTours>;
      const closed = vi.fn();
      render(() => {
        tours = createGuidedTours(() => 'owner', () => ({ demo: false, pi: true, github: true, vscode: true }));
        return <><SettingsPanel isOpen onClose={closed} tours={tours} currentUserRole={admin ? 'admin' : 'user'} enterpriseMode />
          <GuidedTourHost surface="settings" tours={tours} /></>;
      });
      const card = () => within(document.querySelector<HTMLElement>('.tour-card')!);
      const move = (name: string) => fireEvent.click(card().getByRole('button', { name }));
      await screen.findByRole('dialog', { name: 'Fast Start' });
      expect(screen.getByTestId('accordion-header-session')).toHaveAttribute('aria-expanded', 'true');
      move('Back'); expect(card().getByRole('heading')).toHaveTextContent('Herdr');
      move('Back'); expect(card().getByRole('heading')).toHaveTextContent(touch ? 'Enter to send' : 'Default workspace');
      if (touch) move('Back');
      move('Back'); await screen.findByRole('dialog', { name: 'Button labels' });
      const sections: string[] = [];
      const labels: string[] = [];
      for (let i = 0; i < 32; i++) {
        await waitFor(() => expect(document.querySelector('.tour-card')).not.toBeNull());
        const section = document.querySelector('.accordion-header[aria-expanded="true"]')!.id;
        if (section !== sections[sections.length - 1]) sections.push(section);
        labels.push(card().getByRole('heading').textContent!);
        if (card().queryByRole('button', { name: 'Finish' })) { move('Finish'); break; }
        move('Next');
      }
      expect(sections).toEqual(['appearance', 'session', 'deploy', 'mcp', 'tours', ...(admin ? ['admin'] : [])].map(s => `accordion-header-${s}`));
      expect(labels).toEqual(expect.arrayContaining(['Sync workspace files', 'Auto-sleep', 'Cloudflare', 'MCP portals', 'Automatic tours', 'Replay a tour', 'Reset tour progress']));
      expect(labels[labels.indexOf('Fast Start') + 1]).toBe('Strict Graph & Validation');
      expect(screen.getByLabelText('Strict Graph & Validation')).toHaveAttribute('aria-checked', 'false');
      expect(labels.includes('Enter to send')).toBe(touch);
      expect(labels.includes('Right-click paste')).toBe(!mobileState.mobile);
      expect(tours.saved('settings')).toBe('completed');
      expect(tours.automatic()).toBe(true);
      expect(sessionStoreState.preferences.workspaceSyncEnabled).toBe(false);
      expect(screen.getByTestId('settings-workspace-sync-toggle')).toHaveAttribute('aria-checked', 'false');
      expect(closed).not.toHaveBeenCalled();
      tours.start('settings');
      await waitFor(() => expect(screen.getByTestId('accordion-header-appearance')).toHaveAttribute('aria-expanded', 'true'));
      expect(await screen.findByRole('button', { name: 'Back' })).toBeDisabled();
    } finally {
      Reflect.deleteProperty(navigator, 'maxTouchPoints');
      mobileState.mobile = false; rect.mockRestore(); agent.mockRestore();
    }
  });

  it.each([false, true])('REQ-AGENT-228 AC4: MCP Settings is available in both Pi modes and all subscription modes (enterprise=%s)', async enterprise => {
    for (const mode of ['default', 'advanced'] as const) {
      for (const tier of ['free', 'standard', 'advanced', 'max', 'unlimited'] as const) {
        sessionStoreState.preferences = { sessionMode: mode };
        mockGetUser.mockResolvedValue({ email: 'owner@example.com', authenticated: true, subscriptionTier: tier, subscribedMode: mode });
        render(() => <SettingsPanel isOpen={true} onClose={() => {}} currentUserRole="user" enterpriseMode={enterprise} />);
        const header = screen.getByRole('button', { name: /Model Context Protocol.*Connect portals/ });
        fireEvent.click(header);
        expect(header).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByRole('region', { name: 'Model Context Protocol' })).toBeInTheDocument();
        expect(await screen.findByText(/No portals configured/)).toBeInTheDocument();
        cleanup();
      }
    }
  });

  describe.each([
    { mode: 'default', saas: false, enterprise: false },
    { mode: 'onboarding', saas: false, enterprise: false },
    { mode: 'saas', saas: true, enterprise: false },
    { mode: 'enterprise', saas: false, enterprise: true },
  ])('REQ-AGENT-018/064: $mode Settings Integrations', ({ saas, enterprise }) => {
    it.each(['default', 'advanced'] as const)('offers Cloudflare without GitHub in %s session mode', async sessionMode => {
      sessionStoreState.saasMode = saas;
      sessionStoreState.preferences = { sessionMode };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} currentUserRole="user" enterpriseMode={enterprise} />);
      const header = screen.getByRole('button', { name: /^Integrations/ });
      expect(header).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('button', { name: /Push & Deploy/ })).not.toBeInTheDocument();
      fireEvent.click(header);
      expect(header).toHaveAttribute('aria-expanded', 'true');
      const integrations = within(screen.getByRole('region', { name: 'Integrations' }));
      expect(await integrations.findByRole('button', { name: 'Connect Cloudflare' })).toBeInTheDocument();
      expect(integrations.queryByTestId('github-connect-card')).not.toBeInTheDocument();
      expect(integrations.queryByText(/GitHub|git push|gh CLI|AWS|Azure|GCP/i)).not.toBeInTheDocument();
    });
  });

  describe('KittScanner', () => {
    it('should NOT render KittScanner inside settings panel', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const panel = screen.getByTestId('settings-panel');
      const kittScanner = panel.querySelector('.kitt-scanner');
      expect(kittScanner).not.toBeInTheDocument();
    });
  });

  describe('Panel Visibility', () => {
    it('should render when isOpen is true', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const panel = screen.getByTestId('settings-panel');
      expect(panel).toBeInTheDocument();
      expect(panel).toHaveClass('open');
    });

    it('should not be visible when isOpen is false', () => {
      render(() => <SettingsPanel isOpen={false} onClose={() => {}} />);

      const panel = screen.getByTestId('settings-panel');
      expect(panel).toBeInTheDocument();
      expect(panel).not.toHaveClass('open');
    });

    it('should show backdrop when open', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const backdrop = screen.getByTestId('settings-backdrop');
      expect(backdrop).toHaveClass('open');
    });

    it('should hide backdrop when closed', () => {
      render(() => <SettingsPanel isOpen={false} onClose={() => {}} />);

      const backdrop = screen.getByTestId('settings-backdrop');
      expect(backdrop).not.toHaveClass('open');
    });
  });

  describe('Close Button', () => {
    it('should call onClose when close button is clicked', () => {
      const handleClose = vi.fn();
      render(() => <SettingsPanel isOpen={true} onClose={handleClose} />);

      const closeButton = screen.getByTestId('settings-close-button');
      fireEvent.click(closeButton);

      expect(handleClose).toHaveBeenCalledTimes(1);
    });

    it('should call onClose when backdrop is clicked', () => {
      const handleClose = vi.fn();
      render(() => <SettingsPanel isOpen={true} onClose={handleClose} />);

      const backdrop = screen.getByTestId('settings-backdrop');
      fireEvent.click(backdrop);

      expect(handleClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('R2 Sync Settings', () => {
    it('shows workspace sync toggle defaulted to off', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const toggle = screen.getByTestId('settings-workspace-sync-toggle');
      expect(toggle).toBeInTheDocument();
      expect(toggle).not.toHaveClass('toggle-on');
      expect(toggle).toHaveAttribute('aria-checked', 'false');
    });

    it('toggles workspace sync preference via sessionStore', () => {
      sessionStoreState.preferences = { workspaceSyncEnabled: false, fastStartEnabled: true };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const toggle = screen.getByTestId('settings-workspace-sync-toggle');
      fireEvent.click(toggle);

      expect(sessionStoreState.updatePreferences).toHaveBeenCalledWith({ workspaceSyncEnabled: true });
    });

    it('renders the workspace-sync explanation hint element', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      // Assert the hint renders and is non-empty (structural), without pinning
      // its prose copy.
      const hint = screen.getByTestId('settings-workspace-sync-hint');
      expect(hint).toBeInTheDocument();
      expect((hint.textContent ?? '').trim().length).toBeGreaterThan(0);
    });

    it('renders recreate documentation button', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const button = screen.getByTestId('settings-recreate-docs-label');
      expect(button).toBeInTheDocument();
    });

    it('recreates getting-started docs via API', async () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const button = screen.getByTestId('settings-recreate-docs-label');
      await fireEvent.click(button);

      expect(mockRecreateGettingStartedDocs).toHaveBeenCalledTimes(1);
      const success = await screen.findByTestId('settings-recreate-docs-success');
      expect(success.textContent).toContain('Recreated 2');
    });

    it('shows error when recreate docs API fails', async () => {
      mockRecreateGettingStartedDocs.mockRejectedValueOnce(new Error('Seed failed'));
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const button = screen.getByTestId('settings-recreate-docs-label');
      await fireEvent.click(button);

      const error = await screen.findByTestId('settings-recreate-docs-error');
      expect(error.textContent).toContain('Seed failed');
    });
  });

  describe('Agent notifications / REQ-TERM-025 AC1-AC6', () => {
    it('hides the notification setting when sender configuration is absent', async () => {
      mockAgentNotificationsAvailable.mockResolvedValueOnce(false);
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      await vi.waitFor(() => expect(mockAgentNotificationsAvailable).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId('settings-agent-notifications')).not.toBeInTheDocument();
    });

    it('renders one off switch when no valid Push subscription exists', async () => {
      mockAgentNotificationsEnabled.mockResolvedValueOnce(false);
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const control = await screen.findByTestId('settings-agent-notifications');
      expect(control).toHaveAttribute('role', 'switch');
      expect(control).toHaveAttribute('aria-checked', 'false');
      expect(mockSetAgentNotificationsEnabled).not.toHaveBeenCalled();
    });

    it('requests permission and subscribes only after the user turns the switch on', async () => {
      mockAgentNotificationsEnabled.mockResolvedValueOnce(false);
      mockSetAgentNotificationsEnabled.mockResolvedValueOnce('on');
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const control = await screen.findByTestId('settings-agent-notifications');
      expect(mockSetAgentNotificationsEnabled).not.toHaveBeenCalled();
      await fireEvent.click(control);

      expect(mockSetAgentNotificationsEnabled).toHaveBeenCalledWith(true);
      await waitFor(() => expect(control).toHaveAttribute('aria-checked', 'true'));
    });

    it('turning the switch off unsubscribes locally and deletes server registration', async () => {
      mockAgentNotificationsEnabled.mockResolvedValueOnce(true);
      mockSetAgentNotificationsEnabled.mockResolvedValueOnce('off');
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const control = await screen.findByTestId('settings-agent-notifications');
      expect(control).toHaveAttribute('aria-checked', 'true');
      await fireEvent.click(control);

      expect(mockSetAgentNotificationsEnabled).toHaveBeenCalledWith(false);
      await waitFor(() => expect(control).toHaveAttribute('aria-checked', 'false'));
    });

    it('legacy granted permission without a valid subscription still reads off', async () => {
      mockAgentNotificationPermission.mockReturnValueOnce('granted');
      mockAgentNotificationsEnabled.mockResolvedValueOnce(false);
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      expect(await screen.findByTestId('settings-agent-notifications'))
        .toHaveAttribute('aria-checked', 'false');
    });

    it('keeps the switch off after denial and does not report successful enrollment', async () => {
      mockAgentNotificationsEnabled.mockResolvedValueOnce(false);
      mockSetAgentNotificationsEnabled.mockResolvedValueOnce('denied');
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      const control = await screen.findByTestId('settings-agent-notifications');
      await fireEvent.click(control);
      expect(control).toHaveAttribute('aria-checked', 'false');
      await waitFor(() => expect(screen.getByTestId('settings-agent-notifications-status')).toHaveTextContent('Blocked in browser site settings'));
    });

    it('keeps a successful enable when an earlier passive read resolves off', async () => {
      let finish!: (value: boolean) => void;
      const initial = new Promise<boolean>(resolve => { finish = resolve; });
      mockAgentNotificationsEnabled.mockReturnValueOnce(initial);
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      const control = await screen.findByTestId('settings-agent-notifications');
      expect(control).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(control);
      await waitFor(() => expect(control).toHaveAttribute('aria-checked', 'true'));
      finish(false);
      await initial;
      expect(control).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByTestId('settings-agent-notifications-status')).toHaveTextContent('Enabled for this device');
    });

    it('reports pending enable, ignores duplicates, and waits for success before switching on', async () => {
      let finish!: (value: 'on') => void;
      mockSetAgentNotificationsEnabled.mockImplementationOnce(() => {
        return new Promise(resolve => { finish = resolve; });
      });
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      const control = await screen.findByTestId('settings-agent-notifications');
      fireEvent.click(control);
      fireEvent.click(control);
      await Promise.resolve();
      const status = screen.getByTestId('settings-agent-notifications-status');
      expect(status).toHaveAttribute('role', 'status');
      expect(status).toHaveTextContent('Enabling notifications…');
      expect(control).toBeDisabled();
      expect(control).toHaveAttribute('aria-busy', 'true');
      expect(control).toHaveAttribute('aria-checked', 'false');
      finish('on');
      await waitFor(() => expect(control).toHaveAttribute('aria-checked', 'true'));
      expect(status).toHaveTextContent('Enabled for this device');
      expect(control).toBeEnabled();
    });

    it.each(['unavailable', 'rejection'] as const)('allows retry after %s without blaming browser support or leaking errors', async failure => {
      let finish!: () => void;
      mockSetAgentNotificationsEnabled.mockImplementationOnce(() => new Promise((resolve, reject) => {
        finish = () => failure === 'rejection'
          ? reject(new Error('endpoint=secret-key')) : resolve('unavailable');
      }));
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      const control = await screen.findByTestId('settings-agent-notifications');
      fireEvent.click(control);
      finish();
      const status = screen.getByTestId('settings-agent-notifications-status');
      await waitFor(() => expect(status).toHaveTextContent('Could not enable notifications. Try again.'));
      expect(status).not.toHaveTextContent(/unsupported|Unavailable in this browser|endpoint|secret-key/);
      expect(control).toHaveAttribute('aria-checked', 'false');
      expect(control).toBeEnabled();
      fireEvent.click(control);
      await waitFor(() => expect(control).toHaveAttribute('aria-checked', 'true'));
    });

    it.each(['unavailable', 'rejection'] as const)('retains enrollment after %s disable, then allows retry', async failure => {
      mockAgentNotificationsEnabled.mockResolvedValueOnce(true);
      let finish!: () => void;
      mockSetAgentNotificationsEnabled.mockImplementationOnce(() => new Promise((resolve, reject) => {
        finish = () => failure === 'rejection'
          ? reject(new Error('endpoint=secret-key')) : resolve('unavailable');
      }));
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      const control = await screen.findByTestId('settings-agent-notifications');
      await waitFor(() => expect(control).toHaveAttribute('aria-checked', 'true'));
      fireEvent.click(control);
      fireEvent.click(control);
      await Promise.resolve();
      const status = screen.getByTestId('settings-agent-notifications-status');
      expect(status).toHaveTextContent('Disabling notifications…');
      expect(control).toBeDisabled();
      expect(control).toHaveAttribute('aria-checked', 'true');
      finish();
      await waitFor(() => expect(status).toHaveTextContent('Could not disable notifications. Try again.'));
      expect(control).toHaveAttribute('aria-checked', 'true');
      expect(control).toBeEnabled();
      mockSetAgentNotificationsEnabled.mockResolvedValueOnce('off');
      fireEvent.click(control);
      await waitFor(() => expect(control).toHaveAttribute('aria-checked', 'false'));
    });

    it('marks unavailable iOS browser tabs with Home Screen install guidance', async () => {
      mobileState.iosInstall = true;
      try {
        mockAgentNotificationsEnabled.mockResolvedValueOnce(false);
        mockSetAgentNotificationsEnabled.mockResolvedValueOnce('unavailable');
        render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
        fireEvent.click(screen.getByTestId('accordion-header-session'));
        const control = await screen.findByTestId('settings-agent-notifications');
        await fireEvent.click(control);
        await waitFor(() => expect(screen.getByTestId('settings-agent-notifications-status'))
          .toHaveAttribute('data-guidance', 'ios-install'));
      } finally {
        mobileState.iosInstall = false;
      }
    });
  });

  describe('Session Mode', () => {
    it('renders segmented control with "Default" and "Advanced" options', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      expect(screen.getByTestId('session-mode-control')).toBeInTheDocument();
      expect(screen.getByTestId('session-mode-default')).toBeInTheDocument();
      expect(screen.getByTestId('session-mode-advanced')).toBeInTheDocument();
    });

    it('"Default" selected when sessionMode is undefined', () => {
      sessionStoreState.preferences = { workspaceSyncEnabled: false, fastStartEnabled: undefined };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      expect(screen.getByTestId('session-mode-default')).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByTestId('session-mode-advanced')).toHaveAttribute('aria-checked', 'false');
    });

    it('"Default" selected when sessionMode is "default"', () => {
      sessionStoreState.preferences = { workspaceSyncEnabled: false, fastStartEnabled: undefined, sessionMode: 'default' } as typeof sessionStoreState.preferences;
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      expect(screen.getByTestId('session-mode-default')).toHaveAttribute('aria-checked', 'true');
    });

    it('"Advanced" selected when sessionMode is "advanced"', () => {
      sessionStoreState.preferences = { workspaceSyncEnabled: false, fastStartEnabled: undefined, sessionMode: 'advanced' } as typeof sessionStoreState.preferences;
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      expect(screen.getByTestId('session-mode-advanced')).toHaveAttribute('aria-checked', 'true');
    });

    it('clicking "Advanced" calls updatePreferences with sessionMode "advanced"', async () => {
      sessionStoreState.preferences = { workspaceSyncEnabled: false, fastStartEnabled: undefined };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      await waitFor(() => expect(screen.getByTestId('session-mode-advanced')).not.toBeDisabled());
      fireEvent.click(screen.getByTestId('session-mode-advanced'));
      expect(sessionStoreState.updatePreferences).toHaveBeenCalledWith({ sessionMode: 'advanced' });
    });

    it('clicking "Default" resets mode and workspace in one preference update', () => {
      sessionStoreState.preferences = {
        workspaceSyncEnabled: false,
        fastStartEnabled: undefined,
        sessionMode: 'advanced',
        defaultWorkspace: 'vscode',
      };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      fireEvent.click(screen.getByTestId('session-mode-default'));
      expect(sessionStoreState.updatePreferences).toHaveBeenCalledTimes(1);
      expect(sessionStoreState.updatePreferences).toHaveBeenCalledWith({
        sessionMode: 'default',
        defaultWorkspace: 'terminal',
      });
    });

    it('clicking already-selected mode is a no-op', () => {
      sessionStoreState.preferences = { workspaceSyncEnabled: false, fastStartEnabled: undefined };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      fireEvent.click(screen.getByTestId('session-mode-default'));
      expect(sessionStoreState.updatePreferences).not.toHaveBeenCalled();
    });

    it('segmented control visible inside Session Defaults accordion', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const panel = screen.getByTestId('accordion-panel-session');
      const control = within(panel).getByTestId('session-mode-control');
      expect(control).toBeInTheDocument();
    });

    it('has accessible role="radiogroup" with aria-label', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const control = screen.getByTestId('session-mode-control');
      expect(control).toHaveAttribute('role', 'radiogroup');
      expect(control).toHaveAttribute('aria-label', 'Session mode');
    });

    it('each option has role="radio" with correct aria-checked', () => {
      sessionStoreState.preferences = { workspaceSyncEnabled: false, fastStartEnabled: undefined, sessionMode: 'advanced' } as typeof sessionStoreState.preferences;
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const defaultOpt = screen.getByTestId('session-mode-default');
      const advancedOpt = screen.getByTestId('session-mode-advanced');
      expect(defaultOpt).toHaveAttribute('role', 'radio');
      expect(advancedOpt).toHaveAttribute('role', 'radio');
      expect(defaultOpt).toHaveAttribute('aria-checked', 'false');
      expect(advancedOpt).toHaveAttribute('aria-checked', 'true');
    });

    it('hint text explains auto-update on mode switch', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const hint = screen.getByTestId('session-mode-hint');
      expect(hint.textContent).toContain('automatically');
    });

    it.each([
      { metadata: 'default', allowedModes: ['default', 'advanced'], enabled: true },
      { metadata: 'advanced', allowedModes: ['default'], enabled: false },
      { metadata: 'advanced', allowedModes: undefined, enabled: false },
    ])('REQ-SUB-014: Pro availability follows allowedModes, not $metadata metadata ($enabled)', async ({ metadata, allowedModes, enabled }) => {
      sessionStoreState.preferences = { sessionMode: 'advanced' };
      mockGetUser.mockResolvedValueOnce({ email: 'test@example.com', authenticated: true,
        bucketName: 'test', subscribedMode: metadata, allowedModes, hasSubscribed: true });
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} currentUserRole="user" />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      await waitFor(() => expect(screen.getByTestId('session-mode-advanced').hasAttribute('disabled')).toBe(!enabled));
      expect(screen.queryByText('LLM API Keys')).not.toBeInTheDocument();
    });

    it('REQ-SUB-014: unavailable entitlement never enables SaaS Pro from saved Advanced', async () => {
      sessionStoreState.preferences = { sessionMode: 'advanced' };
      let reject!: (error: Error) => void;
      mockGetUser.mockReturnValueOnce(new Promise((_resolve, rejectResponse) => { reject = rejectResponse; }));
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} currentUserRole="user" />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      expect(screen.getByTestId('session-mode-advanced')).toBeDisabled();
      reject(new Error('User response unavailable'));
      await Promise.resolve();
      await waitFor(() => expect(screen.getByTestId('session-mode-advanced')).toBeDisabled());
    });

    it('REQ-SUB-014: reopening uses revoked allowedModes despite unchanged paid metadata', async () => {
      mockGetUser.mockResolvedValueOnce({ email: 'test@example.com', authenticated: true,
        bucketName: 'test', subscribedMode: 'advanced', allowedModes: ['default', 'advanced'] });
      const [isOpen, setIsOpen] = createSignal(true);
      render(() => <SettingsPanel isOpen={isOpen()} onClose={() => setIsOpen(false)} currentUserRole="user" />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      await waitFor(() => expect(screen.getByTestId('session-mode-advanced')).not.toBeDisabled());
      setIsOpen(false);
      await waitFor(() => expect(screen.getByTestId('settings-panel')).toHaveAttribute('aria-hidden', 'true'));
      mockGetUser.mockResolvedValueOnce({ email: 'test@example.com', authenticated: true,
        bucketName: 'test', subscribedMode: 'advanced', allowedModes: ['default'] });
      setIsOpen(true);
      await waitFor(() => expect(screen.getByTestId('settings-panel')).toHaveAttribute('aria-hidden', 'false'));
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      await waitFor(() => expect(screen.getByTestId('session-mode-advanced')).toBeDisabled());
    });

    it.each([false, true])('REQ-ENTERPRISE-008 AC2: non-SaaS selector remains absent (enterprise=%s)', async enterprise => {
      sessionStoreState.saasMode = false;
      sessionStoreState.preferences = { sessionMode: 'advanced' };
      mockGetUser.mockResolvedValueOnce({ email: 'test@example.com', authenticated: true,
        bucketName: 'test', subscribedMode: 'advanced' });
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} enterpriseMode={enterprise} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      expect(screen.queryByTestId('session-mode-control')).not.toBeInTheDocument();
      expect(screen.getByTestId('default-workspace-control')).toBeInTheDocument();
      expect(screen.queryByText('LLM API Keys')).not.toBeInTheDocument();
    });

    it('REQ-SUB-014: admin retains Pro access without entitlement metadata', () => {
      mockGetUser.mockResolvedValueOnce({ email: 'test@example.com', authenticated: true, bucketName: 'test' });
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} currentUserRole="admin" />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      expect(screen.getByTestId('session-mode-advanced')).not.toBeDisabled();
    });

  });

  describe('Default Workspace', () => {
    it('falls back to Terminal and persists VS Code through preferences', () => {
      sessionStoreState.preferences = {
        workspaceSyncEnabled: false,
        fastStartEnabled: true,
        sessionMode: 'advanced',
      };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      expect(screen.getByTestId('default-workspace-terminal')).toBeChecked();
      fireEvent.click(screen.getByTestId('default-workspace-vscode'));

      expect(sessionStoreState.updatePreferences).toHaveBeenCalledWith({ defaultWorkspace: 'vscode' });
    });

    it('hides selector for Standard mode', () => {
      sessionStoreState.preferences = {
        workspaceSyncEnabled: false,
        fastStartEnabled: true,
        sessionMode: 'default',
      };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      expect(screen.queryByTestId('default-workspace-control')).not.toBeInTheDocument();
    });

    it('shows selector in enterprise forced Advanced mode', () => {
      sessionStoreState.saasMode = false;
      sessionStoreState.preferences = { workspaceSyncEnabled: false, fastStartEnabled: true };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} enterpriseMode={true} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      expect(screen.getByTestId('default-workspace-control')).toBeInTheDocument();
    });
  });

  describe('Agent Startup Settings', () => {
    it.each([undefined, true, false])('REQ-AGENT-019 AC4: shows and changes the strict graph default %s', choice => {
      sessionStoreState.preferences = { strictGraphValidation: choice };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      const toggle = screen.getByRole('switch', { name: 'Strict Graph & Validation' });
      expect(toggle).toHaveAttribute('aria-checked', String(choice === true));
      expect(toggle).toHaveAccessibleDescription(/next session start.*Validator.*tasks.*dependencies/i);
      fireEvent.click(toggle);
      expect(sessionStoreState.updatePreferences).toHaveBeenCalledWith({ strictGraphValidation: !choice });
    });

    it('shows fast start toggle defaulted to ON (undefined treated as true)', () => {
      sessionStoreState.preferences = { workspaceSyncEnabled: false, fastStartEnabled: undefined };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const toggle = screen.getByTestId('settings-fast-start-toggle');
      expect(toggle).toBeInTheDocument();
      expect(toggle).toHaveClass('toggle-on');
      expect(toggle).toHaveAttribute('aria-checked', 'true');
    });

    it('toggles fast start off via sessionStore.updatePreferences', () => {
      sessionStoreState.preferences = { workspaceSyncEnabled: false, fastStartEnabled: undefined };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const toggle = screen.getByTestId('settings-fast-start-toggle');
      fireEvent.click(toggle);

      expect(sessionStoreState.updatePreferences).toHaveBeenCalledWith({ fastStartEnabled: false });
    });

    it('toggles fast start on when currently off', () => {
      sessionStoreState.preferences = { workspaceSyncEnabled: false, fastStartEnabled: false };
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const toggle = screen.getByTestId('settings-fast-start-toggle');
      expect(toggle).not.toHaveClass('toggle-on');
      fireEvent.click(toggle);

      expect(sessionStoreState.updatePreferences).toHaveBeenCalledWith({ fastStartEnabled: true });
    });

    it('shows hint text containing "instant startup" and "auto-update"', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const hint = screen.getByTestId('settings-fast-start-hint');
      expect(hint.textContent).toContain('instant startup');
      expect(hint.textContent).toContain('auto-update');
    });
  });

  describe('Account appearance', () => {
    const defaults = { ...branding(), allowPersonalOverrides: true, accentColor: '#112233', fontFamily: 'inter', uiScale: 110 } as const;
    const original = branding();
    afterEach(() => { applyPersonalAppearance(); applyBranding(original); });

    it('hides all personal fields and Reset when disabled, keeping unrelated settings available', async () => {
      localStorageMock.getItem.mockReturnValue(JSON.stringify({ accentColor: '#ff0000' }));
      applyBranding({ ...defaults, allowPersonalOverrides: false });
      render(() => <SettingsPanel isOpen onClose={() => {}} />);
      expect(screen.queryByLabelText('Accent color')).toBeNull();
      expect(screen.queryByLabelText('Choose accent color')).toBeNull();
      expect(screen.queryByLabelText('Font')).toBeNull();
      expect(screen.queryByLabelText('UI scale')).toBeNull();
      expect(screen.queryByText('Reset to admin defaults')).toBeNull();
      expect(screen.getByRole('switch', { name: 'Show tips on dashboard' })).toBeVisible();
      expect(screen.getByRole('switch', { name: 'Show button labels' })).toBeVisible();
      applyBranding(defaults);
      expect(await screen.findByLabelText('Accent color')).toHaveValue('#112233');
      expect(screen.getByRole('button', { name: 'Reset to admin defaults' })).toBeDisabled();
    });

    it('offers the complete grouped catalog and all scales, showing only current account choices', () => {
      applyBranding(defaults);
      applyPersonalAppearance({ fontFamily: '', accentColor: '#ff0000' });
      render(() => <SettingsPanel isOpen onClose={() => {}} />);
      expect(screen.getByLabelText('Choose accent color')).toHaveValue('#ff0000');
      const font = screen.getByRole('combobox', { name: 'Font' });
      expect(font).toHaveValue('');
      expect(within(font).getAllByRole('option')).toHaveLength(35);
      expect(within(font).getByRole('group', { name: 'Monospace' }).children).toHaveLength(20);
      expect(within(font).getByRole('group', { name: 'Proportional' }).children).toHaveLength(15);
      const scale = screen.getByRole('combobox', { name: 'UI scale' });
      expect(scale).toHaveValue('110');
      expect(within(scale).getAllByRole('option').map(option => option.textContent)).toEqual(['80%', '90%', '100%', '110%', '120%']);
      expect(screen.getByRole('button', { name: 'Reset to admin defaults' })).toBeEnabled();
    });

    it('restores saved values and reports a failed appearance save', async () => {
      applyBranding(defaults);
      sessionStoreState.updatePreferences.mockRejectedValueOnce(new Error('unavailable'));
      render(() => <SettingsPanel isOpen onClose={() => {}} />);
      const font = screen.getByRole('combobox', { name: 'Font' });
      fireEvent.change(font, { target: { value: 'georgia' } });
      expect(await screen.findByText(/Could not save appearance/)).toBeVisible();
      expect(font).toHaveValue('inter');
      expect(screen.getByLabelText('Accent color')).toHaveValue('#112233');
    });
  });

  it('REQ-TERM-064: full-screen sessions default off and persist in this browser', () => {
    const [enabled, update] = createSignal(false);
    const panel = () => render(() => <SettingsPanel isOpen onClose={() => {}} onFullScreenChange={update} />);
    const first = panel();
    const toggle = () => within(screen.getByRole('region', { name: 'Appearance' }))
      .getByRole('switch', { name: 'Full-screen sessions' });
    expect(toggle()).not.toBeChecked();
    fireEvent.click(toggle());
    expect(enabled()).toBe(true);
    expect(toggle()).toBeChecked();
    first.unmount();
    localStorageMock.getItem.mockReturnValue(localStorageMock.setItem.mock.calls.slice(-1)[0][1]);
    panel();
    expect(toggle()).toBeChecked();
    fireEvent.click(toggle());
    expect(enabled()).toBe(false);
    expect(toggle()).not.toBeChecked();
  });

  it('REQ-AGENT-346: desktop users can turn off Vibe labels with the shared button switch', () => {
    render(() => <SettingsPanel isOpen onClose={() => {}} />);
    const toggle = screen.getByRole('switch', { name: 'Show button labels' });
    expect(toggle).toHaveAccessibleDescription(/open or return to Vibe.*keyboard in Terminal/i);
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(JSON.parse(localStorageMock.setItem.mock.calls.slice(-1)[0][1]).showButtonLabels).toBe(false);
  });

  describe('Button Labels Toggle', () => {
    beforeEach(() => { mobileState.mobile = true; });
    afterEach(() => { mobileState.mobile = false; });

    it('shows button labels toggle defaulted to on', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const toggle = screen.getByTestId('settings-button-labels-toggle');
      expect(toggle).toBeInTheDocument();
      expect(toggle).toHaveClass('toggle-on');
      expect(toggle).toHaveAttribute('aria-checked', 'true');
    });

    it('activates the preference once when tapping its label', () => {
      render(() => <SettingsPanel isOpen onClose={() => {}} />);
      fireEvent.click(screen.getByText('Show button labels'));
      expect(screen.getByRole('switch', { name: 'Show button labels' })).toHaveAttribute('aria-checked', 'false');
    });

    it('toggles button labels off when clicked', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const toggle = screen.getByTestId('settings-button-labels-toggle');
      fireEvent.click(toggle);

      expect(localStorageMock.setItem).toHaveBeenCalled();
      const lastCall = localStorageMock.setItem.mock.calls.slice(-1)[0];
      const savedSettings = JSON.parse(lastCall[1]);
      expect(savedSettings.showButtonLabels).toBe(false);
    });

    it('loads button labels setting from localStorage', () => {
      const customSettings: Settings = { showButtonLabels: false };
      localStorageMock.getItem.mockReturnValue(JSON.stringify(customSettings));

      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const toggle = screen.getByTestId('settings-button-labels-toggle');
      expect(toggle).not.toHaveClass('toggle-on');
      expect(toggle).toHaveAttribute('aria-checked', 'false');
    });

    it('has accessible switch role', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const toggle = screen.getByTestId('settings-button-labels-toggle');
      expect(toggle).toHaveAttribute('role', 'switch');
      expect(toggle).toHaveAttribute('aria-checked');
    });
  });

  describe('Samsung Address Bar Toggle', () => {
    beforeEach(() => { mobileState.samsung = true; });
    afterEach(() => { mobileState.samsung = false; });

    it('should hide Samsung section when not Samsung browser', () => {
      mobileState.samsung = false;
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const toggle = screen.queryByTestId('settings-samsung-bar-top-toggle');
      expect(toggle).not.toBeInTheDocument();
    });

    it('should show Samsung section when Samsung browser', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const toggle = screen.getByTestId('settings-samsung-bar-top-toggle');
      expect(toggle).toBeInTheDocument();
    });

    it('should default Samsung address bar toggle to on', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const toggle = screen.getByTestId('settings-samsung-bar-top-toggle');
      expect(toggle).toHaveClass('toggle-on');
      expect(toggle).toHaveAttribute('aria-checked', 'true');
    });

    it('should toggle Samsung address bar setting off when clicked', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const toggle = screen.getByTestId('settings-samsung-bar-top-toggle');
      fireEvent.click(toggle);

      expect(localStorageMock.setItem).toHaveBeenCalled();
      const lastCall = localStorageMock.setItem.mock.calls.slice(-1)[0];
      const savedSettings = JSON.parse(lastCall[1]);
      expect(savedSettings.samsungAddressBarTop).toBe(false);
    });

    it('should load Samsung address bar setting from localStorage', () => {
      const customSettings: Settings = { samsungAddressBarTop: false };
      localStorageMock.getItem.mockReturnValue(JSON.stringify(customSettings));

      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const toggle = screen.getByTestId('settings-samsung-bar-top-toggle');
      expect(toggle).not.toHaveClass('toggle-on');
      expect(toggle).toHaveAttribute('aria-checked', 'false');
    });

    it('should have accessible switch role', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const toggle = screen.getByTestId('settings-samsung-bar-top-toggle');
      expect(toggle).toHaveAttribute('role', 'switch');
      expect(toggle).toHaveAttribute('aria-checked');
    });
  });

  it('REQ-AGENT-300: Appearance explains the dashboard strip and guides and remembers the tips switch', async () => {
    const open = () => render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
    const toggle = () => screen.getByRole('switch', { name: 'Show tips on dashboard' });
    const { unmount } = open();
    expect(toggle()).toHaveAccessibleDescription('Show the tip strip and guides on Dashboard cards and browsers.');
    expect(toggle()).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(screen.getByText('Show tips on dashboard'));
    expect(sessionStoreState.updatePreferences).toHaveBeenCalledWith({ showTips: true });
    await waitFor(() => expect(toggle()).toBeEnabled());
    unmount();
    sessionStoreState.preferences = { showTips: true, tipsRevision: 0 };
    open();
    expect(toggle()).toHaveAttribute('aria-checked', 'true');
    sessionStoreState.updatePreferences.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(toggle());
    expect(sessionStoreState.updatePreferences).toHaveBeenCalledWith({ showTips: false });
    expect(await screen.findByText(/could not save dashboard tips/i)).toBeVisible();
    expect(toggle()).toHaveAttribute('aria-checked', 'true');
  });

  describe('Group Structure', () => {
    it('renders "Appearance" group heading inside accordion header', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const header = screen.getByTestId('accordion-header-appearance');
      const titleSpan = header.querySelector('.settings-group-title');
      expect(titleSpan).toHaveTextContent('Appearance');
      // h3 wraps the button
      expect(header.parentElement?.tagName).toBe('H3');
    });

    it('renders "Session Defaults" group heading inside accordion header', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const header = screen.getByTestId('accordion-header-session');
      const titleSpan = header.querySelector('.settings-group-title');
      expect(titleSpan).toHaveTextContent('Session Defaults');
    });

    it('lets an administrator change auto-sleep even when the account tier is free', async () => {
      mockGetUser.mockResolvedValue({
        email: 'admin@example.com', authenticated: true, bucketName: 'test',
        accessTier: 'free', subscribedMode: 'default', hasSubscribed: false,
      });
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} currentUserRole="admin" />);

      fireEvent.click(screen.getByTestId('accordion-header-session'));
      const select = await screen.findByTestId('settings-sleep-after-select');
      expect(select).not.toBeDisabled();
    });

    it('REQ-SESSION-014 AC3: a Free user can change auto-sleep in Settings', async () => {
      mockGetUser.mockResolvedValue({
        email: 'free@example.com', authenticated: true, bucketName: 'test',
        accessTier: 'free', hasSubscribed: true,
      });
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} currentUserRole="user" />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      const select = await screen.findByLabelText('Sleep after inactivity');
      await waitFor(() => expect(select).toBeEnabled());
      expect(select).toHaveValue('1h');
      fireEvent.change(select, { target: { value: '8h' } });
      expect(sessionStoreState.updatePreferences).toHaveBeenCalledWith({ sleepAfter: '8h' });
    });

    it('REQ-SESSION-004 AC7 / REQ-SESSION-014 AC3: disables auto-sleep for a non-admin without an active plan', async () => {
      const [isOpen, setIsOpen] = createSignal(true);
      render(() => <SettingsPanel isOpen={isOpen()} onClose={() => setIsOpen(false)} currentUserRole="user" />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      await waitFor(() => expect(screen.getByLabelText('Sleep after inactivity')).toBeEnabled());

      fireEvent.click(screen.getByTestId('settings-close-button'));
      mockGetUser.mockResolvedValueOnce({
        email: 'test@example.com', authenticated: true, bucketName: 'test',
        subscriptionTier: 'pending', hasSubscribed: false,
      });
      setIsOpen(true);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      await waitFor(() => expect(screen.getByLabelText('Sleep after inactivity')).toBeDisabled());
    });

    it('renders "Administration" group heading for admins', () => {
      render(() => (
        <SettingsPanel
          isOpen={true}
          onClose={() => {}}
          currentUserRole="admin"
          currentUserEmail="admin@example.com"
        />
      ));

      const header = screen.getByTestId('accordion-header-admin');
      const titleSpan = header.querySelector('.settings-group-title');
      expect(titleSpan).toHaveTextContent('Administration');
    });

    it('hides "Administration" group for non-admins', () => {
      render(() => (
        <SettingsPanel
          isOpen={true}
          onClose={() => {}}
          currentUserRole="user"
          currentUserEmail="user@example.com"
        />
      ));

      expect(screen.queryByTestId('accordion-header-admin')).not.toBeInTheDocument();
    });

    it('REQ-SETUP-026 AC1-AC2: routes all admin access through one Administration entry', () => {
      render(() => (
        <SettingsPanel
          isOpen={true}
          onClose={() => {}}
          currentUserRole="admin"
          currentUserEmail="admin@example.com"
        />
      ));
      const groups = screen.getAllByRole('button', { expanded: false });
      const admin = screen.getByRole('button', { name: /^Administration/ });
      expect(groups[groups.length - 1]).toBe(admin);
      expect(screen.getByRole('button', { name: /^Guided Tours/ }).compareDocumentPosition(admin)
        & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fireEvent.click(admin);

      const administrationLink = screen.getByRole('link', { name: /Open Administration/ });
      expect(administrationLink).toHaveAttribute('href', '/admin');
      const actions = screen.getByTestId('settings-administration-actions');
      expect(actions.children).toHaveLength(1);
      expect(actions.querySelector('button')).not.toBeInTheDocument();
    });
  });

  describe('Administration section', () => {
    it('shows administration section with the Administration entry for admin', () => {
      render(() => (
        <SettingsPanel
          isOpen={true}
          onClose={() => {}}
          currentUserRole="admin"
          currentUserEmail="admin@example.com"
        />
      ));
      fireEvent.click(screen.getByTestId('accordion-header-admin'));

      const header = screen.getByTestId('accordion-header-admin');
      expect(header).toBeInTheDocument();
      expect(screen.getByRole('link', { name: /Open Administration/ })).toHaveAttribute('href', '/admin');
    });

    it('hides administration for non-admin', () => {
      render(() => (
        <SettingsPanel
          isOpen={true}
          onClose={() => {}}
          currentUserRole="user"
          currentUserEmail="viewer@example.com"
        />
      ));

      expect(screen.queryByTestId('accordion-header-admin')).not.toBeInTheDocument();
    });

    it('does NOT render UserManagement component', () => {
      render(() => (
        <SettingsPanel
          isOpen={true}
          onClose={() => {}}
          currentUserRole="admin"
          currentUserEmail="admin@example.com"
        />
      ));

      expect(screen.queryByTestId('settings-user-management')).not.toBeInTheDocument();
    });
  });

  describe('Accessibility', () => {
    it('should have correct ARIA attributes', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const panel = screen.getByTestId('settings-panel');
      expect(panel).toHaveAttribute('role', 'dialog');
      expect(panel).toHaveAttribute('aria-label', 'Settings');
    });

    it('should have aria-hidden when closed', () => {
      render(() => <SettingsPanel isOpen={false} onClose={() => {}} />);

      const panel = screen.getByTestId('settings-panel');
      expect(panel).toHaveAttribute('aria-hidden', 'true');
    });

    it('should not have aria-hidden when open', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const panel = screen.getByTestId('settings-panel');
      expect(panel).toHaveAttribute('aria-hidden', 'false');
    });

    it('is inert when closed and not inert when open (focus cannot be retained under aria-hidden)', () => {
      const { unmount } = render(() => <SettingsPanel isOpen={false} onClose={() => {}} />);
      expect(screen.getByTestId('settings-panel')).toHaveAttribute('inert');
      unmount();

      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      expect(screen.getByTestId('settings-panel')).not.toHaveAttribute('inert');
    });

    it('should have accessible toggle switch for workspace sync', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const toggle = screen.getByTestId('settings-workspace-sync-toggle');
      expect(toggle).toHaveAttribute('role', 'switch');
      expect(toggle).toHaveAttribute('aria-checked');
    });

    it('returns focus to the opener when Escape dismisses Settings from the accent field', () => {
      const original = branding();
      applyBranding({ ...original, allowPersonalOverrides: true });
      const [open, setOpen] = createSignal(false);
      render(() => <><button onClick={() => setOpen(true)}>Preferences</button>
        <SettingsPanel isOpen={open()} onClose={() => setOpen(false)} /></>);
      const opener = screen.getByRole('button', { name: 'Preferences' });
      opener.focus();
      fireEvent.click(opener);
      const field = screen.getByRole('textbox', { name: /accent color/i });
      field.focus();
      fireEvent.keyDown(field, { key: 'Escape' });
      expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
      expect(opener).toHaveFocus();
      applyBranding(original);
    });

    it('should have accessible close button', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const closeButton = screen.getByTestId('settings-close-button');
      expect(closeButton).toHaveAttribute('title', 'Close settings');
    });
  });

  it('hides Enter key as send outside mobile Session Defaults', () => {
    saveSettings({ vibeEnterSends: true });
    const [enabled, update] = createSignal<boolean | undefined>(true);
    render(() => <SettingsPanel isOpen onClose={() => {}} onVibeEnterChange={update} />);
    fireEvent.click(screen.getByTestId('accordion-header-session'));
    expect(screen.queryByText('Enter key as send')).not.toBeInTheDocument();
    expect(enabled()).toBeUndefined();
  });

  it.each([
    ['landscape iPhone', 'iPhone', 844, true, 5, true],
    ['landscape Android phone', 'Android 15; Mobile', 900, true, 5, true],
    ['split-screen iPad', 'iPad; Mobile', 390, true, 5, true],
    ['split-screen Android tablet', 'Android 15; Tablet', 390, true, 5, true],
    ['landscape iPad with trackpad', 'Macintosh; Intel Mac OS X', 1366, false, 5, true],
    ['Android tablet with mouse', 'Android 15; Tablet', 820, false, 5, true],
    ['narrow desktop window', 'Macintosh; Intel Mac OS X', 390, false, 0, false],
    ['touchscreen laptop', 'Windows NT 10.0', 1366, false, 10, false],
  ] as const)('applies the saved Vibe shortcut by device, not viewport: %s', (_, userAgent, width, coarse, points, eligible) => {
    mobileState.mobile = coarse;
    vi.stubGlobal('innerWidth', width);
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: points });
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue(userAgent.includes('Macintosh') ? 'MacIntel' : '');
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
    try {
      saveSettings({ vibeEnterSends: true });
      const [enabled, update] = createSignal<boolean | undefined>(false);
      render(() => <SettingsPanel isOpen onClose={() => {}} onVibeEnterChange={update} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));
      expect(!!screen.queryByRole('switch', { name: 'Enter key as send' })).toBe(eligible);
      expect(enabled()).toBe(eligible ? true : undefined);
    } finally {
      Reflect.deleteProperty(navigator, 'maxTouchPoints');
      platform.mockRestore();
      agent.mockRestore();
      vi.unstubAllGlobals();
      mobileState.mobile = false;
    }
  });

  it.each(['iPhone', 'iPad', 'Android 15; Tablet'])('persists the opt-in Enter key as send switch for Vibe Mode on %s', device => {
    const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(device);
    mobileState.mobile = device === 'iPhone';
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });
    const [enabled, update] = createSignal<boolean | undefined>(undefined);
    try {
      const open = () => {
        render(() => <SettingsPanel isOpen onClose={() => {}} onVibeEnterChange={update} />);
        fireEvent.click(screen.getByTestId('accordion-header-session'));
        const session = within(screen.getByRole('region', { name: 'Session Defaults' }));
        return session.getByRole('switch', { name: 'Enter key as send' });
      };
      const toggle = open();
      expect(enabled()).toBe(false);
      expect(toggle).toHaveAttribute('aria-checked', 'false');
      expect(toggle).toHaveAccessibleDescription(/Vibe Mode/);
      fireEvent.click(screen.getByText('Enter key as send'));
      expect(toggle).toHaveAttribute('aria-checked', 'true');
      expect(enabled()).toBe(true);
      cleanup();
      const restored = open();
      expect(restored).toHaveAttribute('aria-checked', 'true');
      fireEvent.click(restored);
      expect(enabled()).toBe(false);
      cleanup();
      expect(open()).toHaveAttribute('aria-checked', 'false');
    } finally {
      Reflect.deleteProperty(navigator, 'maxTouchPoints');
      agent.mockRestore(); mobileState.mobile = false;
    }
  });

  describe('Clipboard Access Toggle', () => {
    it('should render clipboard access toggle defaulted to off', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const toggle = screen.getByTestId('settings-clipboard-access-toggle');
      expect(toggle).toBeInTheDocument();
      expect(toggle).not.toHaveClass('toggle-on');
      expect(toggle).toHaveAttribute('aria-checked', 'false');
    });

    it('should toggle clipboard access setting on when clicked', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const toggle = screen.getByTestId('settings-clipboard-access-toggle');
      fireEvent.click(toggle);

      expect(localStorageMock.setItem).toHaveBeenCalled();
      const lastCall = localStorageMock.setItem.mock.calls.slice(-1)[0];
      const savedSettings = JSON.parse(lastCall[1]);
      expect(savedSettings.clipboardAccess).toBe(true);
    });

    it('should hide clipboard toggle on mobile (paste always works)', () => {
      mobileState.mobile = true;
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);
      fireEvent.click(screen.getByTestId('accordion-header-session'));

      const toggle = screen.queryByTestId('settings-clipboard-access-toggle');
      expect(toggle).not.toBeInTheDocument();
      mobileState.mobile = false;
    });
  });

  describe('R2 Warning (admin)', () => {
    it('shows R2 warning hint in admin context', () => {
      render(() => (
        <SettingsPanel
          isOpen={true}
          onClose={() => {}}
          currentUserRole="admin"
          currentUserEmail="admin@example.com"
        />
      ));
      fireEvent.click(screen.getByTestId('accordion-header-admin'));

      const warning = screen.getByTestId('settings-r2-warning');
      expect(warning).toBeInTheDocument();
      expect(warning.textContent).toContain('Initialization');
    });

    it('hides R2 warning hint for non-admin users', () => {
      render(() => (
        <SettingsPanel
          isOpen={true}
          onClose={() => {}}
          currentUserRole="user"
          currentUserEmail="user@example.com"
        />
      ));

      expect(screen.queryByTestId('settings-r2-warning')).not.toBeInTheDocument();
    });
  });

  describe('Guided Tours management', () => {
    function openTours() {
      fireEvent.click(screen.getByRole('button', { name: /^Guided Tours/ }));
      return within(screen.getByRole('region', { name: 'Guided Tours' }));
    }

    function manage() {
      const [open, setOpen] = createSignal(true);
      const [automatic, setAutomatic] = createSignal(true);
      const [pending, setPending] = createSignal<string>();
      const [error, setError] = createSignal<string>();
      const [ready, setReady] = createSignal(true);
      const [items, setItems] = createSignal<ReturnType<GuidedTours['items']>>([
        { id: 'settings', name: 'Settings', hint: 'Adjust preferences.', status: 'Not started' },
        { id: 'storage', name: 'Storage Browser', hint: 'Open Storage Browser.', status: 'In progress' },
        { id: 'dashboard', name: 'Dashboard', hint: 'View sessions.', status: 'Completed' },
        { id: 'code', name: 'Code Mode', hint: 'Open Code Mode.', status: 'Dismissed' },
      ]);
      const launches: { id: string; settingsOpen: boolean }[] = [];
      const tours: GuidedTours = {
        ready, error, retry: () => { setError(undefined); setReady(true); },
        automatic, setAutomatic, items, pending, cancelPending: () => setPending(undefined),
        start: id => { launches.push({ id, settingsOpen: open() }); },
        reset: () => setItems(rows => rows.map(row => ({ ...row, status: 'Not started' as const }))),
      };
      render(() => <SettingsPanel isOpen={open()} onClose={() => setOpen(false)} tours={tours} />);
      return { panel: openTours(), launches, setPending, setError, setReady, setItems };
    }

    it('exposes Guided Setup and accordion targets without a controller', () => {
      sessionStoreState.saasMode = false;
      render(() => <SettingsPanel isOpen enterpriseMode currentUserRole="user" onClose={() => {}} />);
      const panel = openTours();
      expect(panel.getByRole('link', { name: 'Guided Setup' })).toHaveAttribute('href', '/app/onboarding');
      for (const group of ['appearance', 'session', 'deploy', 'mcp', 'tours']) {
        expect(screen.getByTestId(`accordion-header-${group}`)).toHaveAttribute('data-tour', `settings-${group}`);
      }
      expect(screen.getByTestId('accordion-header-appearance')).toHaveAttribute('aria-expanded', 'false');
    });

    it('shows available tour progress and starts Settings without closing', async () => {
      const { panel, launches, setItems } = manage();
      for (const status of ['Not started', 'In progress', 'Completed', 'Dismissed']) {
        expect(panel.getByText(status)).toBeInTheDocument();
      }
      expect(panel.getByText('Open Storage Browser.')).toBeInTheDocument();
      expect(panel.getByRole('button', { name: 'Replay Code Mode' })).toBeEnabled();
      fireEvent.click(panel.getByRole('button', { name: 'Start Settings' }));
      expect(launches).toEqual([{ id: 'settings', settingsOpen: true }]);
      setItems([]);
      await waitFor(() => expect(panel.queryByRole('listitem')).not.toBeInTheDocument());
      expect(panel.getByText(/no tours available/i)).toBeInTheDocument();
    });

    it.each([['Resume Storage Browser', 'storage'], ['Replay Dashboard', 'dashboard']])(
      'closes Settings before %s', (name, id) => {
        const { panel, launches } = manage();
        fireEvent.click(panel.getByRole('button', { name }));
        expect(launches).toEqual([{ id, settingsOpen: false }]);
      });

    it('allows manual tours with automatic tours off and cancels a queued tour', async () => {
      const { panel, setPending } = manage();
      const toggle = panel.getByRole('switch', { name: 'Automatic tours' });
      expect(toggle).toHaveAttribute('aria-checked', 'true');
      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-checked', 'false');
      expect(panel.getByRole('button', { name: 'Resume Storage Browser' })).toBeEnabled();
      setPending('Storage Browser');
      expect(await panel.findByRole('status')).toHaveTextContent('Storage Browser');
      fireEvent.click(panel.getByRole('button', { name: 'Cancel queued tour' }));
      expect(panel.queryByText(/Storage Browser is queued/)).not.toBeInTheDocument();
      expect(panel.queryByRole('button', { name: 'Cancel queued tour' })).not.toBeInTheDocument();
    });

    it('keeps Guided Setup available while loading and retries tour errors', async () => {
      const { panel, setReady, setError } = manage();
      setReady(false);
      expect(await panel.findByRole('status')).toHaveTextContent(/loading/i);
      expect(panel.queryByRole('switch')).not.toBeInTheDocument();
      setError('Could not load tours.');
      expect(await panel.findByRole('alert')).toHaveTextContent('Could not load tours.');
      expect(panel.getByRole('link', { name: 'Guided Setup' })).toHaveAttribute('href', '/app/onboarding');
      fireEvent.click(panel.getByRole('button', { name: 'Retry' }));
      expect(panel.queryByRole('alert')).not.toBeInTheDocument();
      expect(panel.getByRole('switch')).toBeEnabled();
    });

    it('confirms only tour progress reset and lets Escape cancel without closing Settings', () => {
      const { panel } = manage();
      const reset = panel.getByRole('button', { name: 'Reset all tours' });
      fireEvent.click(reset);
      expect(panel.getByText(/Guided Setup and dashboard tips/i)).toBeInTheDocument();
      fireEvent.keyDown(panel.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
      expect(reset).toHaveFocus();
      expect(panel.queryByRole('button', { name: 'Confirm reset' })).not.toBeInTheDocument();
      expect(panel.getByText('Completed')).toBeInTheDocument();
      fireEvent.click(reset);
      fireEvent.click(panel.getByRole('button', { name: 'Cancel' }));
      expect(panel.getByText('In progress')).toBeInTheDocument();
      fireEvent.click(reset);
      fireEvent.click(panel.getByRole('button', { name: 'Confirm reset' }));
      expect(panel.getAllByText('Not started')).toHaveLength(4);
      expect(reset).toHaveFocus();
    });
  });

  describe('Accordion behavior', () => {
    it('expands Appearance group by default', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const header = screen.getByTestId('accordion-header-appearance');
      expect(header).toHaveAttribute('aria-expanded', 'true');
    });

    it('collapses other groups by default', async () => {
      sessionStoreState.preferences.sessionMode = 'advanced';
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const sessionHeader = screen.getByTestId('accordion-header-session');
      const toursHeader = await screen.findByTestId('accordion-header-tours');
      expect(sessionHeader).toHaveAttribute('aria-expanded', 'false');
      expect(toursHeader).toHaveAttribute('aria-expanded', 'false');
      sessionStoreState.preferences.sessionMode = undefined;
    });

    it('clicking collapsed group opens it and closes current one', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const sessionHeader = screen.getByTestId('accordion-header-session');
      fireEvent.click(sessionHeader);

      expect(sessionHeader).toHaveAttribute('aria-expanded', 'true');
      const appearanceHeader = screen.getByTestId('accordion-header-appearance');
      expect(appearanceHeader).toHaveAttribute('aria-expanded', 'false');
    });

    it('clicking open group is a no-op (stays open)', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const appearanceHeader = screen.getByTestId('accordion-header-appearance');
      fireEvent.click(appearanceHeader);

      expect(appearanceHeader).toHaveAttribute('aria-expanded', 'true');
    });

    it('shows subtitles only on collapsed groups', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      // Appearance is open — no subtitle
      const appearanceSubtitle = screen.queryByTestId('accordion-subtitle-appearance');
      expect(appearanceSubtitle).not.toBeInTheDocument();

      // Session is collapsed — subtitle visible
      const sessionSubtitle = screen.getByTestId('accordion-subtitle-session');
      expect(sessionSubtitle).toBeInTheDocument();
    });

    it('toggles chevron class on open/close', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const appearanceHeader = screen.getByTestId('accordion-header-appearance');
      const appearanceChevron = appearanceHeader.querySelector('.accordion-chevron');
      expect(appearanceChevron).toHaveClass('accordion-chevron--open');

      const sessionHeader = screen.getByTestId('accordion-header-session');
      const sessionChevron = sessionHeader.querySelector('.accordion-chevron');
      expect(sessionChevron).not.toHaveClass('accordion-chevron--open');
    });

    it('headers are button elements inside h3 wrappers', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const header = screen.getByTestId('accordion-header-appearance');
      expect(header.tagName).toBe('BUTTON');
      expect(header.parentElement?.tagName).toBe('H3');
    });

    it('buttons have aria-controls pointing to panel IDs', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const header = screen.getByTestId('accordion-header-appearance');
      expect(header).toHaveAttribute('aria-controls', 'accordion-panel-appearance');
    });

    it('content regions have role=region, aria-labelledby, and aria-hidden', () => {
      render(() => <SettingsPanel isOpen={true} onClose={() => {}} />);

      const panel = screen.getByTestId('accordion-panel-appearance');
      expect(panel).toHaveAttribute('role', 'region');
      expect(panel).toHaveAttribute('aria-labelledby', 'accordion-header-appearance');
      expect(panel).toHaveAttribute('aria-hidden', 'false');

      const sessionPanel = screen.getByTestId('accordion-panel-session');
      expect(sessionPanel).toHaveAttribute('aria-hidden', 'true');
    });
  });

  describe('Accordion reset on reopen', () => {
    it('resets to Appearance when panel is closed and reopened', async () => {
      sessionStoreState.preferences.sessionMode = 'advanced';
      const [isOpen, setIsOpen] = createSignal(true);
      render(() => <SettingsPanel isOpen={isOpen()} onClose={() => setIsOpen(false)} />);

      // Switch to the Guided Tours group
      const toursHeader = await screen.findByTestId('accordion-header-tours');
      fireEvent.click(toursHeader);
      expect(toursHeader).toHaveAttribute('aria-expanded', 'true');

      // Close and reopen
      setIsOpen(false);
      await waitFor(() => expect(screen.getByTestId('settings-panel')).toHaveAttribute('aria-hidden', 'true'));
      setIsOpen(true);
      await waitFor(() => expect(screen.getByTestId('settings-panel')).toHaveAttribute('aria-hidden', 'false'));

      // Appearance should be expanded again
      const appearanceHeader = screen.getByTestId('accordion-header-appearance');
      expect(appearanceHeader).toHaveAttribute('aria-expanded', 'true');
      expect(await screen.findByTestId('accordion-header-tours')).toHaveAttribute('aria-expanded', 'false');
      sessionStoreState.preferences.sessionMode = undefined;
    });
  });

  describe('Accordion admin group', () => {
    it('renders admin header for admin users (collapsed by default)', () => {
      render(() => (
        <SettingsPanel
          isOpen={true}
          onClose={() => {}}
          currentUserRole="admin"
          currentUserEmail="admin@example.com"
        />
      ));

      const adminHeader = screen.getByTestId('accordion-header-admin');
      expect(adminHeader).toBeInTheDocument();
      expect(adminHeader).toHaveAttribute('aria-expanded', 'false');
    });

    it('does not render admin header for non-admin users', () => {
      render(() => (
        <SettingsPanel
          isOpen={true}
          onClose={() => {}}
          currentUserRole="user"
          currentUserEmail="user@example.com"
        />
      ));

      expect(screen.queryByTestId('accordion-header-admin')).not.toBeInTheDocument();
    });

    it('shows admin subtitle when collapsed', () => {
      render(() => (
        <SettingsPanel
          isOpen={true}
          onClose={() => {}}
          currentUserRole="admin"
          currentUserEmail="admin@example.com"
        />
      ));

      const subtitle = screen.getByTestId('accordion-subtitle-admin');
      expect(subtitle).toBeInTheDocument();
    });
  });
});

describe('Settings Helper Functions', () => {
  beforeEach(() => {
    localStorageMock.clear();
    vi.clearAllMocks();
  });

  describe('loadSettings', () => {
    it('should return default settings when localStorage is empty', () => {
      localStorageMock.getItem.mockReturnValue(null);

      const settings = loadSettings();
      expect(settings).toEqual(defaultSettings);
    });

    it('should return saved settings when available', () => {
      const customSettings: Settings = { clipboardAccess: true };
      localStorageMock.getItem.mockReturnValue(JSON.stringify(customSettings));

      const settings = loadSettings();
      expect(settings.clipboardAccess).toBe(true);
    });

    it('should merge partial settings with defaults', () => {
      localStorageMock.getItem.mockReturnValue(JSON.stringify({ clipboardAccess: true }));

      const settings = loadSettings();
      expect(settings.clipboardAccess).toBe(true);
      expect(settings.showButtonLabels).toBe(true);
    });

    it('should default showButtonLabels to true', () => {
      localStorageMock.getItem.mockReturnValue(null);

      const settings = loadSettings();
      expect(settings.showButtonLabels).toBe(true);
    });

    it('should preserve showButtonLabels false from storage', () => {
      localStorageMock.getItem.mockReturnValue(JSON.stringify({ showButtonLabels: false }));

      const settings = loadSettings();
      expect(settings.showButtonLabels).toBe(false);
    });

    it('should return default settings on parse error', () => {
      localStorageMock.getItem.mockReturnValue('invalid json');

      const settings = loadSettings();
      expect(settings).toEqual(defaultSettings);
    });
  });

  describe('saveSettings', () => {
    it('should save settings to localStorage', () => {
      const customSettings: Settings = { clipboardAccess: true };

      saveSettings(customSettings);

      expect(localStorageMock.setItem).toHaveBeenCalledWith(
        'codeflare-settings',
        JSON.stringify(customSettings)
      );
    });

    it('should not throw on localStorage error', () => {
      localStorageMock.setItem.mockImplementation(() => {
        throw new Error('Storage full');
      });

      expect(() => saveSettings(defaultSettings)).not.toThrow();
    });
  });
});
