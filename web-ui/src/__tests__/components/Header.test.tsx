import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@solidjs/testing-library';
import { mdiViewDashboardOutline, mdiMicrosoftVisualStudioCode } from '@mdi/js';
import Header from '../../components/Header';
import { createSignal, flush } from 'solid-js';
import * as gravatar from '../../lib/gravatar';
import type { SessionWithStatus, SleepAfterOption } from '../../types';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const headerStyles = readFileSync(resolve('src/styles/header.css'), 'utf8');
const designTokens = readFileSync(resolve('src/styles/design-tokens.css'), 'utf8');

// jsdom retains a selected var(...) rather than resolving inherited custom
// properties. Read the actual cascade and let CSSOM normalize the literal;
// this is not a substitute for real-browser rendering acceptance.
function renderedColor(element: Element): string {
  let color = getComputedStyle(element).color;
  const variable = /^var\((--[\w-]+)\)$/.exec(color);
  if (variable) {
    let owner: Element | null = element;
    color = '';
    while (owner && !color) {
      color = getComputedStyle(owner).getPropertyValue(variable[1]).trim();
      owner = owner.parentElement;
    }
    if (!color) throw new Error(`Missing rendered color property ${variable[1]}`);
  }
  const probe = document.createElement('span');
  probe.style.color = color;
  document.body.append(probe);
  try { return getComputedStyle(probe).color; }
  finally { probe.remove(); }
}

// Mock isMobile - default to desktop (false)
const isMobileMock = vi.hoisted(() => ({ value: false }));
vi.mock('../../lib/mobile', () => ({
  isMobile: () => isMobileMock.value,
  isTouchDevice: () => isMobileMock.value,
  createTerminalViewportClass: () => () => isMobileMock.value ? 'mobile' : 'desktop',
}));

// Mock SessionSwitcher
vi.mock('../../components/SessionSwitcher', () => ({
  default: (props: any) => (
    <div data-testid="session-switcher" data-active-session={props.activeSessionId} />
  ),
}));

// Mock terminal store with authUrl signal
const terminalStoreMock = vi.hoisted(() => ({
  authUrl: null as string | null,
}));

vi.mock('../../stores/terminal', () => ({
  terminalStore: {
    get authUrl() {
      return terminalStoreMock.authUrl;
    },
  },
}));

const sessionStoreState = vi.hoisted(() => ({
  activeSessionId: 'session-1' as string | null,
  error: null as string | null,
  saasMode: false as boolean,
  enterpriseMode: false as boolean,
  operatorsAvailable: false,
  sleepAfter: '30m' as SleepAfterOption,
}));

// Mock getUsageState - returns usage data for the header dropdown display
// Real getUsageState() always returns an object (never null) — see session.ts line 734
const usageStateMock = vi.hoisted(() => ({
  value: { monthlySeconds: 0, monthlyQuotaSeconds: null } as { monthlySeconds: number; monthlyQuotaSeconds: number | null },
}));

vi.mock('../../stores/session', () => ({
  sessionStore: {
    get activeSessionId() {
      return sessionStoreState.activeSessionId;
    },
    get error() {
      return sessionStoreState.error;
    },
    get saasMode() {
      return sessionStoreState.saasMode;
    },
    get enterpriseMode() {
      return sessionStoreState.enterpriseMode;
    },
    get operatorsAvailable() { return sessionStoreState.operatorsAvailable || sessionStoreState.enterpriseMode; },
    preferences: {
      get sleepAfter() {
        return sessionStoreState.sleepAfter;
      },
    },
  },
  getUsageState: () => usageStateMock.value,
}));

const defaultSessionProps = {
  sessions: [] as any[],
  activeSessionId: null as string | null,
  onSelectSession: () => {},
  onStopSession: () => {},
  onDeleteSession: () => {},
  onCreateSession: () => {},
};

// REQ-ENTERPRISE-015: Enterprise-mode admin and dropdown suppressions
// REQ-AUTH-017: Gravatar integration
// REQ-VAULT-018: Vault control gating and on-demand prewarm trigger

// REQ-VAULT-033: Vault button availability and opening
describe('Header Component / REQ-VAULT-012 (vault button render and readiness gating) / REQ-AUTH-016 (header user dropdown)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStoreState.activeSessionId = 'session-1';
    sessionStoreState.error = null;
    sessionStoreState.saasMode = false;
    sessionStoreState.enterpriseMode = false;
    sessionStoreState.sleepAfter = '30m';
    isMobileMock.value = false;
    terminalStoreMock.authUrl = null;
    usageStateMock.value = { monthlySeconds: 0, monthlyQuotaSeconds: null };
  });

  afterEach(() => {
    cleanup();
  });

  it('REQ-OPERATOR-040: keeps Operators in the header but not in the Enterprise account menu', async () => {
    sessionStoreState.enterpriseMode = true;
    const props = { ...defaultSessionProps, operatorManagementEligible: true };
    render(() => <Header {...props} />);
    await fireEvent.click(screen.getByTestId('header-user-menu'));
    expect(screen.getByRole('button', { name: 'Operator activity' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Usage' })).toHaveAttribute('href', '/app/usage');
    expect(screen.queryByRole('link', { name: 'Operators' })).not.toBeInTheDocument();
  });

  describe('REQ-SESSION-036: Header sleep countdown', () => {
    const now = Date.parse('2026-09-22T12:00:00Z');
    const minutesAgo = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
    const runningSession = (overrides: Partial<SessionWithStatus> = {}): SessionWithStatus => ({
      id: 'session-1', name: 'Current session', status: 'running',
      createdAt: minutesAgo(60), lastAccessedAt: minutesAgo(1),
      lastStartedAt: minutesAgo(29), lastActiveAt: minutesAgo(22), ...overrides,
    });
    let stylesheet: HTMLStyleElement;

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(now);
      // Apply the production stylesheet so severity assertions observe rendered
      // treatment, rather than inspecting classes or recreating CSS in the test.
      stylesheet = document.createElement('style');
      stylesheet.textContent = `${designTokens}\n${headerStyles}`;
      document.head.append(stylesheet);
    });

    afterEach(() => {
      cleanup();
      stylesheet.remove();
      vi.useRealTimers();
    });

    it.each([
      { remainingMs: 600_001, visible: false },
      { remainingMs: 600_000, visible: false },
      { remainingMs: 599_999, visible: true },
      { remainingMs: 1, visible: true },
      { remainingMs: 0, visible: false },
    ])('REQ-SESSION-036 AC2: shows the Header countdown only below ten minutes and before expiry ($remainingMs ms remaining)', ({ remainingMs, visible }) => {
      const session = runningSession({ lastStartedAt: minutesAgo(31), lastActiveAt: new Date(now - (1_800_000 - remainingMs)).toISOString() });
      render(() => <Header {...defaultSessionProps} sessions={[session]} activeSessionId={session.id} />);

      if (visible) expect(screen.getByTestId('header-timer-button')).toBeVisible();
      else expect(screen.queryByTestId('header-timer-button')).not.toBeInTheDocument();
    });

    it('keeps Profile immediately before Vault when the sleep countdown is visible', () => {
      const session = runningSession();
      render(() => <Header {...defaultSessionProps} sessions={[session]} activeSessionId={session.id}
        workspaceMode={{ value: 'terminal', onSelect: () => {} }} onVaultOpen={() => {}} vaultStatus="ready" />);
      expect(screen.getByTestId('header-timer-button')).toBeVisible();
      const buttons = screen.getAllByRole('button');
      const profileIndex = buttons.indexOf(screen.getByTestId('header-user-menu'));
      expect(buttons[profileIndex + 1]).toBe(screen.getByTestId('header-vault-button'));
    });

    it('REQ-SESSION-036 AC1: opens the active running session countdown and explains idle stopping', () => {
      const active = runningSession();
      const other = runningSession({ id: 'other-session', lastActiveAt: minutesAgo(26) });
      render(() => <Header {...defaultSessionProps} sessions={[other, active]} activeSessionId={active.id} />);

      const timer = screen.getByRole('button', { name: '< 10 min' });
      expect(screen.queryByTestId('header-timer-dropdown')).not.toBeInTheDocument();
      fireEvent.click(timer);
      expect(screen.getByTestId('header-timer-dropdown')).toBeVisible();
      expect(screen.getByTestId('header-timer-dropdown')).toHaveTextContent('< 10 min');
      expect(screen.getByTestId('header-timer-dropdown')).toHaveTextContent('When this timer expires, your session will stop.');
      fireEvent.mouseDown(document.body);
      expect(screen.queryByTestId('header-timer-dropdown')).not.toBeInTheDocument();
    });

    it.each([
      { remainingMs: 300_000, bucket: '< 10 min', color: 'rgb(245, 158, 11)', pulse: '2s', ac: 'AC3' },
      { remainingMs: 299_999, bucket: '< 5 min', color: 'rgb(239, 68, 68)', pulse: '1s', ac: 'AC4' },
    ])('REQ-SESSION-036 $ac: renders $bucket with its warning or critical treatment ($remainingMs ms remaining)', ({ remainingMs, bucket, color, pulse }) => {
      const session = runningSession({ lastActiveAt: new Date(now - (1_800_000 - remainingMs)).toISOString() });
      render(() => <Header {...defaultSessionProps} sessions={[session]} activeSessionId={session.id} />);

      const timer = screen.getByRole('button', { name: bucket });
      expect(timer).toBeVisible();
      const treatment = getComputedStyle(timer);
      expect(renderedColor(timer)).toBe(color);
      expect(treatment.animation).toContain(pulse);
      fireEvent.click(timer);
      expect(screen.getByTestId('header-timer-dropdown')).toHaveTextContent(bucket);
    });

    it.each([{ state: 'absent' }, { state: 'stopped' }])('REQ-SESSION-036 AC5: hides the Header countdown when the active session is $state even when another session is running', ({ state }) => {
      const active = runningSession({ status: 'stopped' });
      const other = runningSession({ id: 'other-session' });
      render(() => <Header {...defaultSessionProps} sessions={state === 'absent' ? [other] : [active, other]} activeSessionId={active.id} />);

      expect(screen.queryByTestId('header-timer-button')).not.toBeInTheDocument();
      expect(screen.queryByTestId('header-timer-dropdown')).not.toBeInTheDocument();
    });

    it('REQ-SESSION-036 AC6: recomputes the configured idle countdown as time passes without session updates', async () => {
      sessionStoreState.sleepAfter = '15m';
      const session = runningSession({ lastStartedAt: minutesAgo(6), lastActiveAt: minutesAgo(5) });
      render(() => <Header {...defaultSessionProps} sessions={[session]} activeSessionId={session.id} />);
      expect(screen.queryByTestId('header-timer-button')).not.toBeInTheDocument();

      await vi.advanceTimersByTimeAsync(15_000);
      fireEvent.click(screen.getByRole('button', { name: '< 10 min' }));
      expect(screen.getByTestId('header-timer-dropdown')).toHaveTextContent('< 10 min');
      await vi.advanceTimersByTimeAsync(300_000);
      expect(screen.getByRole('button', { name: '< 5 min' })).toBeVisible();
      expect(screen.getByTestId('header-timer-dropdown')).toHaveTextContent('< 5 min');
      await vi.advanceTimersByTimeAsync(285_000);
      expect(screen.queryByTestId('header-timer-button')).not.toBeInTheDocument();
      expect(screen.queryByTestId('header-timer-dropdown')).not.toBeInTheDocument();
    });

    it.each([
      { context: 'no terminal input', lastStartedAt: minutesAgo(25), lastActiveAt: undefined, bucket: '< 10 min' },
      { context: 'expired prior-run input', lastStartedAt: minutesAgo(25), lastActiveAt: minutesAgo(40), bucket: '< 10 min' },
      { context: 'recent restart with prior-run input', lastStartedAt: minutesAgo(1), lastActiveAt: minutesAgo(25), bucket: null },
    ])('REQ-SESSION-036 AC7: uses current-run start before new input ($context)', ({ lastStartedAt, lastActiveAt, bucket }) => {
      const session = runningSession({ lastStartedAt, lastActiveAt });
      render(() => <Header {...defaultSessionProps} sessions={[session]} activeSessionId={session.id} />);

      if (bucket) expect(screen.getByRole('button', { name: bucket })).toBeVisible();
      else expect(screen.queryByTestId('header-timer-button')).not.toBeInTheDocument();
    });

    it('REQ-SESSION-036 AC7: uses current-run terminal input instead of run start and resets after new input', () => {
      const [session, setSession] = createSignal(runningSession({ lastStartedAt: minutesAgo(29), lastActiveAt: minutesAgo(22) }));
      render(() => <Header {...defaultSessionProps} sessions={[session()]} activeSessionId={session().id} />);
      expect(screen.getByRole('button', { name: '< 10 min' })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: '< 10 min' }));
      expect(screen.getByTestId('header-timer-dropdown')).toBeVisible();

      setSession({ ...session(), lastActiveAt: new Date(now).toISOString() });
      flush();
      expect(screen.queryByTestId('header-timer-button')).not.toBeInTheDocument();
      expect(screen.queryByTestId('header-timer-dropdown')).not.toBeInTheDocument();
    });
  });

  describe('Default Rendering', () => {
    it('should render with required elements', () => {
      render(() => <Header sessions={[]} activeSessionId={null} onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}} onCreateSession={() => {}} />);

      const logo = screen.getByTestId('header-logo');
      expect(logo).toBeInTheDocument();

      const settingsButton = screen.getByTestId('header-settings-button');
      expect(settingsButton).toBeInTheDocument();

      const userMenu = screen.getByTestId('header-user-menu');
      expect(userMenu).toBeInTheDocument();
    });

    it('should render logo with dashboard icon', () => {
      render(() => <Header sessions={[]} activeSessionId={null} onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}} onCreateSession={() => {}} />);
      const logo = screen.getByTestId('header-logo');
      const icon = logo.querySelector('svg');

      expect(icon).toBeInTheDocument();
    });

    it('should use mdiViewDashboardOutline icon path for the logo', () => {
      render(() => <Header sessions={[]} activeSessionId={null} onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}} onCreateSession={() => {}} />);
      const logo = screen.getByTestId('header-logo');
      const svgPath = logo.querySelector('svg path');

      expect(svgPath).toBeInTheDocument();
      expect(svgPath?.getAttribute('d')).toBe(mdiViewDashboardOutline);
    });
  });

  describe('Vault button behavior', () => {
    it('does not render the Vault button when no open handler is provided', () => {
      render(() => <Header {...defaultSessionProps} />);

      expect(screen.queryByTestId('header-vault-button')).not.toBeInTheDocument();
    });

    it('keeps the Vault button visible and explains when browser prewarm is still running', () => {
      const onVaultOpen = vi.fn();
      render(() => <Header {...defaultSessionProps} onVaultOpen={onVaultOpen} vaultStatus="prewarming" />);

      const button = screen.getByTestId('header-vault-button');
      fireEvent.click(button);

      expect(button).not.toBeDisabled();
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAttribute('data-vault-status', 'prewarming');
      expect(screen.getByTestId('header-vault-status')).toBeInTheDocument();
      expect(onVaultOpen).not.toHaveBeenCalled();
    });

    it('dismisses the guarded Vault feedback when the user clicks elsewhere', () => {
      const onVaultOpen = vi.fn();
      render(() => <Header {...defaultSessionProps} onVaultOpen={onVaultOpen} vaultStatus="prewarming" />);

      fireEvent.click(screen.getByTestId('header-vault-button'));
      expect(screen.getByTestId('header-vault-status')).toBeInTheDocument();

      fireEvent.click(document.body);

      expect(screen.queryByTestId('header-vault-status')).not.toBeInTheDocument();
      expect(onVaultOpen).not.toHaveBeenCalled();
    });

    it('opens the Vault only after prewarm reaches ready', () => {
      const onVaultOpen = vi.fn();
      render(() => <Header {...defaultSessionProps} onVaultOpen={onVaultOpen} vaultStatus="ready" />);

      const button = screen.getByTestId('header-vault-button');
      fireEvent.click(button);

      expect(button).not.toBeDisabled();
      expect(button).toHaveAttribute('aria-disabled', 'false');
      expect(button).toHaveAttribute('data-vault-status', 'ready');
      expect(onVaultOpen).toHaveBeenCalledOnce();
    });

    it('lets the user retry timeout and error states explicitly', () => {
      const onVaultOpen = vi.fn();
      const { unmount } = render(() => <Header {...defaultSessionProps} onVaultOpen={onVaultOpen} vaultStatus="timeout" />);
      const timeoutButton = screen.getByTestId('header-vault-button');
      expect(timeoutButton).toHaveAttribute('aria-disabled', 'false');
      expect(timeoutButton).toHaveAttribute('data-vault-status', 'timeout');
      fireEvent.click(timeoutButton);
      expect(onVaultOpen).toHaveBeenCalledTimes(1);
      unmount();

      render(() => <Header {...defaultSessionProps} onVaultOpen={onVaultOpen} vaultStatus="error" />);
      const errorButton = screen.getByTestId('header-vault-button');
      expect(errorButton).toHaveAttribute('aria-disabled', 'false');
      expect(errorButton).toHaveAttribute('data-vault-status', 'error');
      fireEvent.click(errorButton);
      expect(onVaultOpen).toHaveBeenCalledTimes(2);
    });
  });

  // REQ-IDE-001/003: the browser-IDE (OpenVSCode) header button. The Show gate
  // renders it only when the parent (Layout, for an advanced running session)
  // passes onVscodeOpen; clicking invokes that handler (which opens the IDE tab).
  describe('Browser IDE button / REQ-IDE-001, REQ-IDE-003 (per-session VS Code)', () => {
    it('does not render the IDE button when no open handler is provided', () => {
      render(() => <Header {...defaultSessionProps} />);
      expect(screen.queryByTestId('header-vscode-button')).not.toBeInTheDocument();
    });

    it('renders the IDE button and invokes the handler on click when provided', () => {
      const onVscodeOpen = vi.fn();
      render(() => <Header {...defaultSessionProps} onVscodeOpen={onVscodeOpen} />);

      const button = screen.getByRole('button', { name: 'Visual Studio Code' });
      expect(button).toHaveAttribute('title', 'Visual Studio Code');
      fireEvent.click(button);
      expect(onVscodeOpen).toHaveBeenCalledOnce();
    });

    it('uses the Microsoft VS Code icon', () => {
      render(() => <Header {...defaultSessionProps} onVscodeOpen={vi.fn()} />);
      const svgPath = screen.getByTestId('header-vscode-button').querySelector('svg path');
      expect(svgPath?.getAttribute('d')).toBe(mdiMicrosoftVisualStudioCode);
    });
  });

  it('shows the Profile email only at the top of the open workspace menu', () => {
    const email = 'long.account.address.for.profile.acceptance@example.com';
    render(() => <Header {...defaultSessionProps} userName={email} />);
    const profile = screen.getByRole('button', { name: 'User menu' });
    expect(profile.querySelector('svg, img')).toBeVisible();
    expect(profile).toHaveTextContent(/^$/);
    expect(screen.queryByText(email)).not.toBeInTheDocument();
    fireEvent.click(profile);
    const menu = screen.getByTestId('header-user-dropdown');
    expect(within(menu).getByTitle(email)).toHaveTextContent(email);
    expect(within(menu).getByText(email)).toBeVisible();
    const actions = within(menu).getByRole('group', { name: 'Account actions' });
    expect(within(actions).queryByText(email)).not.toBeInTheDocument();
  });

  it('dismisses the Profile sheet on its outside surface, not on clicks inside', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 640px)', media: query,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    try {
      render(() => <div class="layout-workspace--chat" data-testid="profile-test-workspace"><Header {...defaultSessionProps} /></div>);
      const profile = screen.getByRole('button', { name: 'User menu' });
      const header = profile.closest('header');
      const workspace = screen.getByTestId('profile-test-workspace');
      expect(header).toHaveClass('animate-fadeInUp');
      profile.focus();
      fireEvent.click(profile, { detail: 0 });
      await Promise.resolve();
      const menu = screen.getByTestId('header-user-dropdown');
      const outside = screen.getByTestId('header-profile-dismiss-surface');
      expect(profile).toHaveAttribute('aria-expanded', 'true');
      expect(workspace).not.toContainElement(menu);
      expect(workspace).not.toContainElement(outside);
      const usage = within(menu).getByRole('link', { name: /usage/i });
      expect(usage).toHaveFocus();
      expect(header).not.toHaveClass('animate-fadeInUp');
      fireEvent.click(within(menu).getByRole('group', { name: 'Account actions' }));
      expect(menu).toBeVisible();
      fireEvent.click(outside);
      expect(menu).not.toBeInTheDocument();
      expect(outside).not.toBeInTheDocument();
      expect(header).not.toHaveClass('animate-fadeInUp');
      expect(profile).toHaveAttribute('aria-expanded', 'false');
      expect(profile).toHaveFocus();
      fireEvent.click(profile, { detail: 0 });
      await Promise.resolve();
      const reopenedUsage = screen.getByTestId('header-user-dropdown-usage');
      expect(reopenedUsage).toHaveFocus();
      fireEvent.keyDown(reopenedUsage, { key: 'Escape' });
      expect(screen.queryByTestId('header-user-dropdown')).not.toBeInTheDocument();
      expect(profile).toHaveFocus();
      fireEvent.click(profile);
      expect(screen.getByTestId('header-user-dropdown')).toBeVisible();
      fireEvent.click(profile);
      expect(screen.queryByTestId('header-user-dropdown')).not.toBeInTheDocument();
      expect(header).not.toHaveClass('animate-fadeInUp');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([true, false])('keeps focus when Profile leaves sheet placement (sheet owns focus: %s)', async ownsFocus => {
    let narrow = true;
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: narrow && query === '(max-width: 640px)', media: query,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    vi.stubGlobal('innerHeight', 800);
    try {
      render(() => <><Header {...defaultSessionProps} /><button>Background control</button></>);
      const profile = screen.getByRole('button', { name: 'User menu' });
      const background = screen.getByRole('button', { name: 'Background control' });
      fireEvent.click(profile);
      await Promise.resolve();
      expect(screen.getByTestId('header-user-dropdown-usage')).toHaveFocus();
      if (!ownsFocus) background.focus();
      narrow = false;
      fireEvent.resize(window);
      expect(screen.queryByTestId('header-profile-dismiss-surface')).not.toBeInTheDocument();
      if (ownsFocus) {
        expect(screen.queryByTestId('header-user-dropdown')).not.toBeInTheDocument();
        expect(profile).toHaveFocus();
      } else {
        expect(screen.getByTestId('header-user-dropdown')).toBeVisible();
        expect(background).toHaveFocus();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps Profile actions reachable when an open menu loses its email', () => {
    const [email, setEmail] = createSignal<string | undefined>('fixture@example.com');
    render(() => <Header {...defaultSessionProps} userName={email()} />);
    fireEvent.click(screen.getByRole('button', { name: 'User menu' }));
    expect(screen.getByText('fixture@example.com')).toBeVisible();
    setEmail(undefined);
    fireEvent.resize(window);
    expect(screen.queryByText('fixture@example.com')).not.toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Account actions' })).getByRole('link', { name: /Usage/ })).toBeVisible();
  });

  it('places the labeled desktop mode dropdown immediately before Profile', () => {
    render(() => <Header {...defaultSessionProps} workspaceMode={{ value: 'terminal', onSelect: () => {} }} />);
    const trigger = screen.getByRole('button', { name: 'Workspace mode: Code Mode' });
    expect(trigger).toHaveTextContent('Code Mode');
    const profile = screen.getByTestId('header-user-menu');
    const toolbarButtons = within(profile.closest('.header-actions') as HTMLElement).getAllByRole('button');
    expect(toolbarButtons[toolbarButtons.indexOf(profile) - 1]).toBe(trigger);
    fireEvent.click(trigger);
    expect(screen.getByRole('button', { name: 'Vibe Mode' })).toBeVisible();
  });

  it('moves VS Code, Operators, then Vault into Profile and restores them in reverse order', async () => {
    isMobileMock.value = true;
    sessionStoreState.enterpriseMode = true;
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 640px)', media: query,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    let width = 800;
    const measurements: Array<() => void> = [];
    const measure = () => measurements.forEach(callback => callback());
    const layoutWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
    const actionWidth = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() =>
      ({ width: 44 } as DOMRect));
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { measurements.push(callback); }
      observe() {}
      disconnect() {}
    });
    try {
      const openEditor = vi.fn();
      const openVault = vi.fn();
      render(() => <Header {...defaultSessionProps} workspaceMode={{ value: 'chat', onSelect: () => {} }}
        onVscodeOpen={openEditor} onVaultOpen={openVault} vaultStatus="prewarming" />);
      // Isolate placement from CSS: five fixed slots, a reserved gap, and three
      // removable slots. Real padding, spacing, and hitboxes are a browser check.
      const header = screen.getByRole('banner');
      header.style.padding = '0px';
      header.style.columnGap = '0px';
      header.querySelector<HTMLElement>('.header-actions')!.style.columnGap = '0px';
      const expectToolbar = (vscode: boolean, operators: boolean, vault: boolean) => {
        expect(!!screen.queryByTestId('header-vscode-button')).toBe(vscode);
        expect(!!screen.queryByRole('button', { name: 'Operator activity' })).toBe(operators);
        expect(!!screen.queryByTestId('header-vault-button')).toBe(vault);
      };
      expectToolbar(true, true, true);
      for (const [nextWidth, vscode, operators, vault] of [
        [395, false, true, true], [351, false, false, true], [307, false, false, false],
      ] as const) {
        width = nextWidth;
        measure();
        flush();
        expectToolbar(vscode, operators, vault);
      }
      await fireEvent.click(screen.getByTestId('header-user-menu'));
      const menu = screen.getByTestId('header-user-dropdown');
      expect(menu).toHaveTextContent(/Visual Studio Code.*Operators.*Vault/);
      const operators = within(menu).getByRole('button', { name: 'Operator activity' });
      operators.focus();
      fireEvent.keyDown(operators, { key: 'Escape' });
      expect(menu).not.toBeInTheDocument();
      const profile = screen.getByTestId('header-user-menu');
      expect(profile).toHaveFocus();
      await fireEvent.click(profile);
      const reopened = screen.getByTestId('header-user-dropdown');
      await fireEvent.click(within(reopened).getByTestId('header-vault-button'));
      expect(within(reopened).getByRole('status')).toHaveTextContent('Preparing Vault on this device');
      expect(openVault).not.toHaveBeenCalled();
      await fireEvent.click(within(reopened).getByRole('button', { name: 'Visual Studio Code' }));
      expect(openEditor).toHaveBeenCalledOnce();
      fireEvent.click(screen.getByTestId('header-user-menu'));
      fireEvent.click(within(screen.getByTestId('header-user-dropdown')).getByRole('button', { name: 'Operator activity' }));
      const operatorsPanel = await screen.findByRole('dialog', { name: 'Operator activity' });
      expect(operatorsPanel).toBeVisible();
      fireEvent.click(within(operatorsPanel).getByRole('button', { name: 'Close operators' }));
      for (const [nextWidth, vscode, operators, vault] of [
        [308, false, false, true], [352, false, true, true], [396, true, true, true],
      ] as const) {
        width = nextWidth;
        measure();
        flush();
        expectToolbar(vscode, operators, vault);
      }
    } finally {
      cleanup();
      layoutWidth.mockRestore();
      actionWidth.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('REQ-OPERATOR-040: shows the operator control for eligible onboarding users without Enterprise mode', () => {
    sessionStoreState.operatorsAvailable = true;
    try {
      render(() => <Header {...defaultSessionProps} />);
      expect(screen.getByRole('button', { name: 'Operator activity' })).toBeVisible();
    } finally { sessionStoreState.operatorsAvailable = false; }
  });

  describe('REQ-OPERATOR-040: Enterprise operator placement', () => {
    it('places the operator control between VS Code and Storage in a terminal header', () => {
      sessionStoreState.enterpriseMode = true;
      render(() => <Header {...defaultSessionProps} onVscodeOpen={vi.fn()} />);

      const vscode = screen.getByTestId('header-vscode-button');
      const operator = screen.getByRole('button', { name: 'Operator activity' });
      const storage = screen.getByTestId('header-storage-button');
      expect(vscode.compareDocumentPosition(operator) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(operator.compareDocumentPosition(storage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('keeps the operator control after the user control on the dashboard', () => {
      sessionStoreState.enterpriseMode = true;
      render(() => <Header {...defaultSessionProps} />);

      const user = screen.getByTestId('header-user-menu');
      const operator = screen.getByRole('button', { name: 'Operator activity' });
      expect(user.compareDocumentPosition(operator) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });

  describe('User Name Display', () => {
    it('should show default avatar when no user name', () => {
      render(() => <Header {...defaultSessionProps} />);
      const userMenu = screen.getByTestId('header-user-menu');
      const icon = userMenu.querySelector('svg');

      expect(icon).toBeInTheDocument();
    });
  });

  it('REQ-AUTH-017 AC5: Enterprise uses a local avatar without contacting Gravatar', () => {
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    try {
      for (let mount = 0; mount < 2; mount++) {
        const view = render(() => <Header {...defaultSessionProps} enterpriseMode userName="user@example.com" />);
        expect(screen.getByRole('button', { name: 'User menu' }).querySelector('svg')).toBeInTheDocument();
        expect(screen.queryByRole('img', { name: 'Avatar' })).not.toBeInTheDocument();
        view.unmount();
      }
      expect(request.mock.calls.some(([url]) => String(url).startsWith('https://www.gravatar.com/'))).toBe(false);
    } finally { request.mockRestore(); }
  });

  it('REQ-AUTH-017 AC1: renders the Gravatar belonging to the displayed user', async () => {
    const probe = vi.spyOn(gravatar, 'gravatarExists').mockResolvedValue(true);
    try {
      render(() => <Header {...defaultSessionProps} userName="user@example.com" />);
      expect(await screen.findByRole('img', { name: 'Avatar' })).toHaveAttribute(
        'src', 'https://www.gravatar.com/avatar/b58996c504c5638798eb6b511e6f49af?s=48&d=404',
      );
      fireEvent.click(screen.getByTestId('header-user-menu'));
      expect(screen.getByText('user@example.com')).toBeVisible();
    } finally { probe.mockRestore(); }
  });

  describe('Storage Button', () => {
    it('should render file-cabinet icon button with correct testid', () => {
      render(() => <Header {...defaultSessionProps} />);

      const storageButton = screen.getByTestId('header-storage-button');
      expect(storageButton).toBeInTheDocument();
    });

    it('should call onStoragePanelToggle when clicked', () => {
      const handleToggle = vi.fn();
      render(() => <Header {...defaultSessionProps} onStoragePanelToggle={handleToggle} />);

      const storageButton = screen.getByTestId('header-storage-button');
      fireEvent.click(storageButton);

      expect(handleToggle).toHaveBeenCalledTimes(1);
    });

    it('should not throw when clicked without handler', () => {
      render(() => <Header {...defaultSessionProps} />);
      const storageButton = screen.getByTestId('header-storage-button');

      expect(() => fireEvent.click(storageButton)).not.toThrow();
    });
  });

  describe('Settings Button', () => {
    it('should call onSettingsClick when clicked', () => {
      const handleSettingsClick = vi.fn();
      render(() => <Header {...defaultSessionProps} onSettingsClick={handleSettingsClick} />);

      const settingsButton = screen.getByTestId('header-settings-button');
      fireEvent.click(settingsButton);

      expect(handleSettingsClick).toHaveBeenCalledTimes(1);
    });

    it('should not throw when clicked without handler', () => {
      render(() => <Header {...defaultSessionProps} />);
      const settingsButton = screen.getByTestId('header-settings-button');

      expect(() => fireEvent.click(settingsButton)).not.toThrow();
    });
  });

  describe('Accessibility', () => {
    it('should have accessible button labels', () => {
      render(() => <Header {...defaultSessionProps} />);

      const settingsButton = screen.getByTestId('header-settings-button');
      expect(settingsButton).toHaveAttribute('title');
    });
  });

  describe('Logo', () => {
    it('should show dashboard icon on desktop', () => {
      isMobileMock.value = false;
      render(() => <Header sessions={[]} activeSessionId={null} onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}} onCreateSession={() => {}} onLogoClick={() => {}} />);

      const logo = screen.getByTestId('header-logo');
      const svg = logo.querySelector('svg');
      expect(svg).toBeInTheDocument();
      expect(logo).toHaveClass('header-logo--clickable');
    });

    it('should call onLogoClick on desktop when logo is clicked', () => {
      isMobileMock.value = false;
      const handleLogoClick = vi.fn();
      render(() => <Header sessions={[]} activeSessionId={null} onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}} onCreateSession={() => {}} onLogoClick={handleLogoClick} />);

      fireEvent.click(screen.getByTestId('header-logo'));
      expect(handleLogoClick).toHaveBeenCalledTimes(1);
    });

    it('lets keyboard users return to Dashboard from the icon-only header', () => {
      isMobileMock.value = true;
      const onLogoClick = vi.fn();
      render(() => <Header {...defaultSessionProps} onLogoClick={onLogoClick} />);
      const dashboard = screen.getByRole('button', { name: 'Dashboard' });
      expect(dashboard.tabIndex).toBe(0);
      fireEvent.keyDown(dashboard, { key: 'Enter' });
      expect(onLogoClick).toHaveBeenCalledOnce();
    });

    it('should always use mdiViewDashboardOutline icon (never mdiMenu), even on mobile', () => {
      isMobileMock.value = true;
      render(() => <Header sessions={[]} activeSessionId={null} onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}} onCreateSession={() => {}} />);

      const logo = screen.getByTestId('header-logo');
      const svgPath = logo.querySelector('svg path');
      expect(svgPath?.getAttribute('d')).toBe(mdiViewDashboardOutline);
    });
  });

  describe('Session Switcher', () => {
    it('renders SessionSwitcher component', () => {
      render(() => <Header sessions={[]} activeSessionId={null} onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}} onCreateSession={() => {}} />);
      expect(screen.getByTestId('session-switcher')).toBeInTheDocument();
    });

    it('does not render "Codeflare" title text', () => {
      render(() => <Header sessions={[]} activeSessionId={null} onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}} onCreateSession={() => {}} />);
      expect(screen.queryByText('Codeflare')).not.toBeInTheDocument();
    });

    it('does not render hamburger menu icon on mobile', () => {
      isMobileMock.value = true;
      render(() => <Header sessions={[]} activeSessionId={null} onSelectSession={() => {}} onStopSession={() => {}} onDeleteSession={() => {}} onCreateSession={() => {}} />);
      const logo = screen.getByTestId('header-logo');
      const svgPath = logo.querySelector('svg path');
      expect(svgPath?.getAttribute('d')).toBe(mdiViewDashboardOutline);
    });
  });

  describe('Usage Dropdown Item', () => {
    // Usage is a per-user consumption surface in every deployment mode; only
    // quota and subscription actions remain SaaS-specific.

    it('should show formatted spent time when usage data is available', () => {
      // 2h 15m = 8100 seconds, quota = 10h = 36000 seconds
      usageStateMock.value = { monthlySeconds: 8100, monthlyQuotaSeconds: 36000 };
      render(() => <Header {...defaultSessionProps} />);

      // Open user menu
      fireEvent.click(screen.getByTestId('header-user-menu'));

      const usageItem = screen.getByTestId('header-user-dropdown-usage');
      expect(usageItem).toBeInTheDocument();
      // Should show compact duration format: "2h 15m / 10h"
      expect(usageItem.textContent).toMatch(/2h 15m/);
      expect(usageItem.textContent).toMatch(/10h/);
    });

    it('should show "Usage" without time when no usage data is available', () => {
      // Default state: 0 seconds used, no quota — matches real getUsageState() initial state
      usageStateMock.value = { monthlySeconds: 0, monthlyQuotaSeconds: null };
      render(() => <Header {...defaultSessionProps} />);

      // Open user menu
      fireEvent.click(screen.getByTestId('header-user-menu'));

      const usageItem = screen.getByTestId('header-user-dropdown-usage');
      expect(usageItem).toBeInTheDocument();
      expect(usageItem.textContent).toContain('Usage');
      // Should NOT contain time formatting (monthlySeconds is 0 and quota is null)
      expect(usageItem.textContent).not.toMatch(/\d+h\s*\d+m/);
    });

    it('should show usage with unlimited quota (no denominator)', () => {
      // 5h = 18000 seconds, unlimited quota = null
      usageStateMock.value = { monthlySeconds: 18000, monthlyQuotaSeconds: null };
      render(() => <Header {...defaultSessionProps} />);

      // Open user menu
      fireEvent.click(screen.getByTestId('header-user-menu'));

      const usageItem = screen.getByTestId('header-user-dropdown-usage');
      expect(usageItem).toBeInTheDocument();
      // Should show "5h"
      expect(usageItem.textContent).toMatch(/5h/);
    });

    it('should show zero usage correctly', () => {
      usageStateMock.value = { monthlySeconds: 0, monthlyQuotaSeconds: 3600 };
      render(() => <Header {...defaultSessionProps} />);

      // Open user menu
      fireEvent.click(screen.getByTestId('header-user-menu'));

      const usageItem = screen.getByTestId('header-user-dropdown-usage');
      expect(usageItem).toBeInTheDocument();
      // Should show "0s / 1h"
      expect(usageItem.textContent).toMatch(/0s/);
    });
  });

  describe('Auth URL Button', () => {
    it('renders auth URL button when terminalStore.authUrl is set', () => {
      terminalStoreMock.authUrl = 'https://console.anthropic.com/oauth/authorize?client_id=abc';
      render(() => <Header {...defaultSessionProps} />);

      const authBtn = document.querySelector('.header-auth-url-btn');
      expect(authBtn).toBeInTheDocument();
      expect(authBtn?.textContent).toContain('Open URL');
    });

    it('does NOT render auth URL button when terminalStore.authUrl is null', () => {
      terminalStoreMock.authUrl = null;
      render(() => <Header {...defaultSessionProps} />);

      const authBtn = document.querySelector('.header-auth-url-btn');
      expect(authBtn).not.toBeInTheDocument();
    });

    it('auth URL button has bounce animation class', () => {
      terminalStoreMock.authUrl = 'https://console.anthropic.com/oauth/authorize?client_id=abc';
      render(() => <Header {...defaultSessionProps} />);

      const authBtn = document.querySelector('.header-auth-url-btn');
      expect(authBtn).toBeInTheDocument();
      // The button or its container should have the bounce-in animation class
      expect(authBtn?.className).toContain('header-auth-url-bounce-in');
    });

    it('clicking auth URL button calls window.open with the URL', () => {
      const testUrl = 'https://console.anthropic.com/oauth/authorize?client_id=abc';
      terminalStoreMock.authUrl = testUrl;

      const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
      render(() => <Header {...defaultSessionProps} />);

      const authBtn = document.querySelector('.header-auth-url-btn') as HTMLElement;
      expect(authBtn).toBeInTheDocument();
      fireEvent.click(authBtn);

      expect(openSpy).toHaveBeenCalledWith(testUrl, '_blank', 'noopener');
      openSpy.mockRestore();
    });
  });

  // REQ-SUB-023 AC1/AC3/AC6/AC7: Subscription remains SaaS-only while Usage
  // and supported self-service actions stay available outside enterprise.
  describe('Subscription/Usage gating', () => {
    it('shows the Subscription menu item in SaaS mode', () => {
      sessionStoreState.saasMode = true;
      render(() => <Header {...defaultSessionProps} />);

      fireEvent.click(screen.getByTestId('header-user-menu'));

      expect(screen.getByTestId('header-user-dropdown-profile')).toBeInTheDocument();
    });

    it('REQ-SUB-023 AC1/6/7: SaaS account menu retains Usage, Guided Setup, and Logout', () => {
      sessionStoreState.saasMode = true;
      render(() => <Header {...defaultSessionProps} />);
      fireEvent.click(screen.getByTestId('header-user-menu'));
      expect(screen.getByTestId('header-user-dropdown-profile')).toBeInTheDocument();
      expect(screen.getByTestId('header-user-dropdown-usage')).toBeInTheDocument();
      expect(screen.getByTestId('header-user-dropdown-onboarding')).toBeInTheDocument();
      expect(screen.getByTestId('header-user-dropdown-logout')).toBeInTheDocument();
    });

    it('shows Usage but hides Subscription in onboarding/default mode', () => {
      render(() => <Header {...defaultSessionProps} />);

      fireEvent.click(screen.getByTestId('header-user-menu'));

      expect(screen.queryByTestId('header-user-dropdown-profile')).not.toBeInTheDocument();
      expect(screen.getByTestId('header-user-dropdown-usage')).toBeInTheDocument();
      expect(screen.getByTestId('header-user-dropdown-onboarding')).toBeInTheDocument();
      expect(screen.getByTestId('header-user-dropdown-logout')).toBeInTheDocument();
    });

  });

  // REQ-SUB-023: Enterprise keeps Usage and Guided Setup, not Subscription or Logout.
  describe('enterprise user menu', () => {
    it('shows Guided Setup and Logout outside enterprise mode', () => {
      render(() => <Header {...defaultSessionProps} />);
      fireEvent.click(screen.getByTestId('header-user-menu'));
      expect(screen.getByTestId('header-user-dropdown-onboarding')).toBeInTheDocument();
      expect(screen.getByTestId('header-user-dropdown-logout')).toBeInTheDocument();
    });

    it('links to Guided Setup from the Enterprise mobile Profile sheet', () => {
      sessionStoreState.enterpriseMode = true;
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(max-width: 640px)', media: query,
        addEventListener: vi.fn(), removeEventListener: vi.fn(),
      }));
      try {
        render(() => <Header {...defaultSessionProps} />);
        fireEvent.click(screen.getByRole('button', { name: 'User menu' }));
        expect(screen.getByTestId('header-profile-dismiss-surface')).toBeInTheDocument();
        const sheet = screen.getByTestId('header-user-dropdown');
        expect(within(sheet).getByRole('link', { name: 'Guided Setup' })).toHaveAttribute('href', '/app/onboarding');
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('offers Usage and Guided Setup without billing or logout in Enterprise', () => {
      sessionStoreState.enterpriseMode = true;
      render(() => <Header {...defaultSessionProps} />);
      expect(screen.getByTestId('header-user-menu')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('header-user-menu'));
      expect(screen.getByTestId('header-user-dropdown')).toBeInTheDocument();
      expect(screen.getByTestId('header-user-dropdown-usage')).toBeInTheDocument();
      expect(screen.queryByTestId('header-user-dropdown-profile')).not.toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Guided Setup' })).toHaveAttribute('href', '/app/onboarding');
      expect(screen.queryByTestId('header-user-dropdown-logout')).not.toBeInTheDocument();
    });
  });
});
