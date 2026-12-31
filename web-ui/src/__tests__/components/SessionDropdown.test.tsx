import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, fireEvent, cleanup, within } from '@solidjs/testing-library';
import { createSignal, flush } from 'solid-js';
import SessionDropdown from '../../components/SessionDropdown';
import GuidedTourHost from '../../components/tours/GuidedTourHost';
import { createGuidedTours } from '../../lib/guided-tours/controller';

vi.mock('../../api/guided-tours', () => ({
  getTourProgress: async () => ({ automatic: true, tours: { switcher: 'new' } }),
  updateTourProgress: async () => undefined,
}));
import SessionSwitcher from '../../components/SessionSwitcher';
import { terminalWorkspaceStore } from '../../stores/terminal-workspace';
import { sessionStore } from '../../stores/session';
import type { SessionWithStatus } from '../../types';

// Mock child components
vi.mock('../../components/SessionStatCard', () => ({
  default: (props: any) => (
    <div
      data-testid={`session-stat-card-${props.session.id}`}
      data-active={String(props.isActive)}
      onClick={props.onSelect}
    >
      {props.session.name}
      <button
        data-testid={`card-menu-${props.session.id}`}
        onClick={(e: MouseEvent) => {
          e.stopPropagation(); // Session actions do not activate the card.
          props.onMenuClick?.(e, props.session);
        }}
      >
        menu
      </button>
    </div>
  ),
}));

vi.mock('../../stores/session', () => {
  let _preseedUpgrading = false;
  let _preseedUpgradeFailed = false;
  let _managedReleaseStatus: 'current' | 'upgrading' | 'update_pending' | null = null;
  let _managedReleaseBlockedReason: 'runtime_incompatible' | null = null;
  return {
    sessionStore: {
      getMetricsForSession: vi.fn(() => null),
      getInitProgressForSession: vi.fn(() => null),
      renameSession: vi.fn(),
      killSession: vi.fn().mockResolvedValue(undefined),
      sessions: [],
      allowedAgents: ['pi', 'bash'],
      preferences: { lastAgentType: 'pi' },
      get preseedUpgrading() { return _preseedUpgrading; },
      get preseedUpgradeFailed() { return _preseedUpgradeFailed; },
      _setPreseedUpgradeFailed: (v: boolean) => { _preseedUpgradeFailed = v; },
      get managedReleaseStatus() { return _managedReleaseStatus; },
      get managedReleaseBlockedReason() { return _managedReleaseBlockedReason; },
      _setManagedReleaseBlockedReason: (v: 'runtime_incompatible' | null) => { _managedReleaseBlockedReason = v; },
      _setPreseedUpgrading: (v: boolean) => { _preseedUpgrading = v; },
      _setManagedReleaseStatus: (v: 'current' | 'upgrading' | 'update_pending' | null) => { _managedReleaseStatus = v; },
    },
  };
});

vi.mock('../../stores/terminal', () => ({
  terminalStore: {
    getConnectionState: vi.fn(() => 'connected'),
  },
}));

function createSession(overrides: Partial<SessionWithStatus> = {}): SessionWithStatus {
  return {
    id: 'test-1',
    name: 'Test Session',
    createdAt: new Date().toISOString(),
    lastAccessedAt: new Date().toISOString(),
    status: 'stopped',
    ...overrides,
  };
}

// REQ-TERM-018: MultiView Reopen and Close
describe('SessionDropdown', () => {
  const defaultProps = {
    isOpen: true,
    sessions: [
      createSession({ id: 's1', name: 'Running Session', status: 'running' }),
      createSession({ id: 's2', name: 'Stopped Session', status: 'stopped' }),
      createSession({ id: 's3', name: 'Initializing Session', status: 'initializing' }),
    ],
    activeSessionId: 's1' as string | null,
    onSelectSession: vi.fn(),
    onStopSession: vi.fn(),
    onDeleteSession: vi.fn(),
    onCreateSession: vi.fn(),
    onClose: vi.fn(),
    isMobileView: false,
  };

  beforeEach(() => { vi.clearAllMocks(); });
  afterEach(() => cleanup());

  describe('Rendering', () => {
    it('renders when isOpen is true', () => {
      render(() => <SessionDropdown {...defaultProps} />);
      expect(screen.getByTestId('session-dropdown')).toBeInTheDocument();
    });

    it('does not render when isOpen is false', () => {
      render(() => <SessionDropdown {...defaultProps} isOpen={false} />);
      expect(screen.queryByTestId('session-dropdown')).not.toBeInTheDocument();
    });
  });

  describe('Session ordering', () => {
    it('REQ-SESSION-243: uses start order for live work and recent activity for the rest', () => {
      const early = '2026-01-02T10:00:00Z';
      const late = '2026-01-02T12:00:00Z';
      const sessions = [
        createSession({ id: '1', name: 'New run', status: 'running', lastStartedAt: late }),
        createSession({ id: '2', name: 'Starting', status: 'starting', lastActiveAt: early }),
        createSession({ id: '3', name: 'Recently stopped', status: 'stopped', lastActiveAt: late }),
        createSession({ id: '4', name: 'First run', status: 'running', lastStartedAt: early }),
        createSession({ id: '5', name: 'Restarting', status: 'starting', lastActiveAt: early, lastStartedAt: '2026-01-02T13:00:00Z' }),
      ];
      render(() => <SessionDropdown {...defaultProps} activeSessionId="1" sessions={sessions} />);
      const cards = screen.getAllByTestId(/^session-stat-card-/);
      ['First run', 'New run', 'Restarting', 'Recently stopped', 'Starting'].forEach((name, index) => {
        expect(cards[index]).toHaveTextContent(name);
      });
    });
  });

  describe('Session selection', () => {
    it('calls onSelectSession and onClose when a card is clicked', () => {
      const onSelectSession = vi.fn();
      const onClose = vi.fn();
      render(() => <SessionDropdown {...defaultProps} onSelectSession={onSelectSession} onClose={onClose} />);

      fireEvent.click(screen.getByTestId('session-stat-card-s1'));
      expect(onSelectSession).toHaveBeenCalledWith('s1');
      expect(onClose).toHaveBeenCalled();
    });
  });

  describe('New Session button', () => {
    it('guides the newly opened Code agent choices without starting a session', async () => {
      const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 20, 160, 44));
      try {
        render(() => {
          const tours = createGuidedTours(() => 'owner', () => ({ demo: false, pi: true, github: true, vscode: true }));
          return <><SessionDropdown {...defaultProps} /><GuidedTourHost tours={tours} surface="code" /></>;
        });
        await screen.findByRole('dialog', { name: 'Start another session' });
        fireEvent.click(screen.getByRole('button', { name: 'New Session' }));
        await screen.findByRole('dialog', { name: 'Choose how to start' });
        expect(screen.getByRole('button', { name: /^Pi\b/ })).toBeVisible();
        expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
        expect(defaultProps.onClose).not.toHaveBeenCalled();
      } finally { rect.mockRestore(); }
    });

    it.each([false, true])('toggles allowed Code agents inline without another dialog (mobile: %s)', isMobileView => {
      render(() => <SessionDropdown {...defaultProps} isMobileView={isMobileView} />);
      const menu = within(screen.getByTestId('session-dropdown'));
      const toggle = menu.getByRole('button', { name: 'New Session', expanded: false });
      expect(menu.queryByRole('button', { name: /^Pi\b/ })).not.toBeInTheDocument();

      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      const pi = menu.getByRole('button', { name: /^Pi\b/ });
      expect(pi).toContainElement(menu.getByText('Last used'));
      expect(menu.getByRole('button', { name: /^Bash\b/ })).toBeEnabled();
      expect(menu.queryByRole('button', { name: /^Codex\b/ })).not.toBeInTheDocument();
      expect(menu.getByText('Running Session')).toBeVisible();

      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(menu.queryByRole('button', { name: /^Pi\b/ })).not.toBeInTheDocument();
      expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
      expect(defaultProps.onClose).not.toHaveBeenCalled();
    });

    it('collapses the inline picker on Escape and returns focus to New Session without closing the switcher', () => {
      render(() => <SessionSwitcher {...defaultProps} />);
      fireEvent.click(screen.getByTestId('session-switcher'));
      const toggle = screen.getByRole('button', { name: 'New Session' });
      fireEvent.click(toggle);
      const bash = screen.getByRole('button', { name: /^Bash\b/ });
      bash.focus();
      fireEvent.keyDown(bash, { key: 'Escape' });
      expect(screen.queryByRole('button', { name: /^Bash\b/ })).not.toBeInTheDocument();
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(toggle).toHaveFocus();
      expect(screen.getByText('Stopped Session')).toBeVisible();
      expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
      expect(defaultProps.onSelectSession).not.toHaveBeenCalled();
    });

    it('launches the chosen inline agent in one click and closes the switcher', () => {
      const launches: Array<[string, string | undefined]> = [];
      render(() => <SessionSwitcher {...defaultProps}
        onCreateSession={(name, type) => launches.push([name, type])} />);
      fireEvent.click(screen.getByTestId('session-switcher'));
      fireEvent.click(screen.getByRole('button', { name: 'New Session' }));
      fireEvent.click(screen.getByRole('button', { name: /^Bash\b/ }));
      expect(launches).toEqual([['Bash #1', 'bash']]);
      expect(screen.queryByTestId('session-dropdown')).not.toBeInTheDocument();
      expect(defaultProps.onSelectSession).not.toHaveBeenCalled();
    });
  });

  describe('Mobile bottom sheet', () => {
    it('renders as bottom-sheet when isMobileView is true', () => {
      render(() => <SessionDropdown {...defaultProps} isMobileView={true} />);
      const dropdown = screen.getByTestId('session-dropdown');
      expect(dropdown).toHaveClass('session-dropdown--bottom-sheet');
    });

    it('renders as popover when isMobileView is false', () => {
      render(() => <SessionDropdown {...defaultProps} isMobileView={false} />);
      const dropdown = screen.getByTestId('session-dropdown');
      expect(dropdown).toHaveClass('session-dropdown--popover');
    });
  });

  describe('REQ-SESSION-027 AC1: rename', () => {
    it('renames the session the menu was opened for', () => {
      render(() => <SessionDropdown {...defaultProps} />);

      fireEvent.click(screen.getByTestId('card-menu-s2'));
      fireEvent.click(screen.getByTestId('context-menu-rename'));
      fireEvent.input(screen.getByTestId('context-menu-rename-input'), { target: { value: 'Renamed session' } });
      fireEvent.submit(screen.getByTestId('context-menu-rename-form'));

      expect(vi.mocked(sessionStore.renameSession)).toHaveBeenCalledWith('s2', 'Renamed session');
    });
  });

  it.each(['stopping', 'unreachable', 'starting'] as const)(
    'REQ-SESSION-035: offers non-deleting Stop recovery for a persisted %s session', status => {
      const stopped: string[] = [];
      render(() => <SessionDropdown {...defaultProps}
        sessions={[createSession({ id: 'recover', status })]}
        onStopSession={id => stopped.push(id)}
        onDeleteSession={() => { throw Error('Stop recovery must not delete'); }} />);
      fireEvent.click(screen.getByTestId('card-menu-recover'));
      fireEvent.click(screen.getByRole('button', { name: status === 'stopping' ? 'Retry Stop' : 'Stop' }));
      expect(stopped).toEqual(['recover']);
      expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();
    },
  );

  it.each([['stopping', 'consolidating'], ['stopped', 'queued']] as const)(
    'REQ-SESSION-043: keeps Kill without Retry Stop while %s with phase %s', (status, shutdownPhase) => {
      render(() => <SessionDropdown {...defaultProps}
        sessions={[createSession({ id: 'recover', status, shutdownPhase })]} />);
      fireEvent.click(screen.getByTestId('card-menu-recover'));
      expect(screen.getByRole('button', { name: 'Kill' })).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Retry Stop' })).not.toBeInTheDocument();
    },
  );

  describe('REQ-SESSION-038: KILL in the existing session menu', () => {
    it.each(['starting', 'running', 'unreachable', 'stopping'] as const)(
      'AC1/AC3 and inherited-behavior constraints: offers one KILL for %s, targets only the selected session and closes its menu', status => {
        const killed: string[] = [];
        const store = sessionStore as typeof sessionStore & { killSession: (id: string) => Promise<void> };
        vi.mocked(store.killSession).mockImplementation(async id => { killed.push(id); });
        const stopped: string[] = [];
        const deleted: string[] = [];
        render(() => <SessionDropdown {...defaultProps}
          sessions={[
            createSession({ id: 'active-other', status: 'running' }),
            createSession({ id: 'kill-target', status }),
          ]}
          activeSessionId="active-other"
          onStopSession={id => stopped.push(id)}
          onDeleteSession={id => deleted.push(id)} />);

        fireEvent.click(screen.getByTestId('card-menu-kill-target'));
        // Kill's exact user copy is the deliberate recovery-action contract.
        const kill = screen.getByRole('button', { name: 'Kill' });
        expect(kill).toBeEnabled();
        expect(screen.getByRole('button', { name: status === 'stopping' ? 'Retry Stop' : 'Stop' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Rename' })).toBeEnabled();
        expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
        fireEvent.click(kill);

        expect(killed).toEqual(['kill-target']);
        expect(stopped).toEqual([]);
        expect(deleted).toEqual([]);
        expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();
        expect(screen.getByTestId('session-stat-card-kill-target')).toBeInTheDocument();
        expect(screen.getByTestId('session-stat-card-active-other')).toBeInTheDocument();
      },
    );

    it('AC1 and inherited-behavior constraint: hides KILL for a confirmed-stopped session without hiding Rename or Delete', () => {
      render(() => <SessionDropdown {...defaultProps} />);
      fireEvent.click(screen.getByTestId('card-menu-s2'));
      expect(screen.queryByRole('button', { name: 'Kill' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Rename' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
    });

    it('AC2/AC3 and inherited menu-dismissal constraint: keeps KILL usable after Stop is submitted but has not settled', async () => {
      const stopped: string[] = [];
      const killed: string[] = [];
      let finishStop!: () => void;
      const pendingStop = new Promise<void>(resolve => { finishStop = resolve; });
      const store = sessionStore as typeof sessionStore & { killSession: (id: string) => Promise<void> };
      vi.mocked(store.killSession).mockImplementation(async id => { killed.push(id); });
      render(() => <SessionDropdown {...defaultProps}
        sessions={[createSession({ id: 'pending-stop', status: 'stopping' })]}
        onStopSession={id => { stopped.push(id); return pendingStop; }} />);
      try {
        fireEvent.click(screen.getByTestId('card-menu-pending-stop'));
        fireEvent.click(screen.getByRole('button', { name: 'Retry Stop' }));
        expect(stopped).toEqual(['pending-stop']);
        expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();

        fireEvent.click(screen.getByTestId('card-menu-pending-stop'));
        const kill = screen.getByRole('button', { name: 'Kill' });
        expect(kill).toBeEnabled();
        fireEvent.click(kill);
        expect(killed).toEqual(['pending-stop']);
        expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();
      } finally {
        finishStop();
        await pendingStop;
      }
    });

    it('Inherited-behavior constraint: keeps Stop, Rename and confirmed Delete targeting the selected session with KILL present', () => {
      const stopped: string[] = [];
      const renamed: Array<[string, string]> = [];
      const deleted: string[] = [];
      vi.mocked(sessionStore.renameSession).mockImplementation(async (id, name) => { renamed.push([id, name]); });
      render(() => <SessionDropdown {...defaultProps}
        onStopSession={id => stopped.push(id)} onDeleteSession={id => deleted.push(id)} />);

      fireEvent.click(screen.getByTestId('card-menu-s1'));
      expect(screen.getByRole('button', { name: 'Kill' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
      expect(stopped).toEqual(['s1']);
      expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('card-menu-s1'));
      fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
      fireEvent.input(screen.getByRole('textbox', { name: 'Session name' }), { target: { value: 'Still retained' } });
      fireEvent.submit(screen.getByTestId('context-menu-rename-form'));
      expect(renamed).toEqual([['s1', 'Still retained']]);
      expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('card-menu-s1'));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      expect(deleted).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'Are you sure?' }));
      expect(deleted).toEqual(['s1']);
      expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();
    });
  });

  describe('Active session highlighting', () => {
    it('marks the active session card as active', () => {
      render(() => <SessionDropdown {...defaultProps} activeSessionId="s1" />);
      const card = screen.getByTestId('session-stat-card-s1');
      expect(card).toHaveAttribute('data-active', 'true');
    });
  });

  describe('REQ-TERM-013 AC7: switcher backing', () => {
    it('dismisses the nested confirmation before the switcher without changing sessions', () => {
      const actions: string[] = [];
      render(() => <SessionSwitcher {...defaultProps} onSelectSession={id => actions.push(`select:${id}`)}
        onDeleteSession={id => actions.push(`delete:${id}`)} />);
      fireEvent.click(screen.getByTestId('session-switcher'));
      fireEvent.click(screen.getByTestId('card-menu-s2'));
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      expect(screen.getByRole('button', { name: 'Are you sure?' })).toBeVisible();
      fireEvent.click(document.querySelector('.session-context-menu__backdrop')!);
      expect(screen.queryByTestId('session-context-menu')).not.toBeInTheDocument();
      fireEvent.click(screen.getByTestId('card-menu-s2'));
      expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
      fireEvent.click(document.querySelector('.session-context-menu__backdrop')!);
      fireEvent.click(document.querySelector('.session-dropdown__backdrop')!);
      expect(screen.queryByTestId('session-dropdown')).not.toBeInTheDocument();
      expect(actions).toEqual([]);
    });

    it('fits a long Vibe session list below the centered header as the viewport changes', async () => {
      const style = document.createElement('style');
      style.textContent = readFileSync('src/styles/session-dropdown.css', 'utf8');
      document.head.append(style);
      const sheetLimit = document.createElement('div');
      sheetLimit.style.maxHeight = '60dvh';
      document.body.append(sheetLimit);
      try {
        vi.stubGlobal('innerWidth', 955);
        vi.stubGlobal('innerHeight', 1000);
        const anchor = document.createElement('button');
        anchor.getBoundingClientRect = () => new DOMRect(154, 104, 158, 34);
        const [mobile, setMobile] = createSignal(false);
        const sessions = Array.from({ length: 20 }, (_, i) => createSession({ id: String(i) }));
        render(() => <SessionDropdown {...defaultProps} sessions={sessions} anchorRef={anchor}
          vibeLaunch={{ disabled: false, create: vi.fn() }} isMobileView={mobile()} />);
        const menu = screen.getByTestId('session-dropdown');
        const checkBounds = (bottom: number) => {
          const surface = getComputedStyle(menu);
          expect(surface.position).toBe('fixed');
          expect(surface.overflowY).toBe('auto');
          expect(parseFloat(menu.style.top)).toBe(146);
          expect(parseFloat(menu.style.top) + parseFloat(menu.style.maxHeight)).toBe(bottom - 8);
        };
        await vi.waitFor(() => checkBounds(1000));
        vi.stubGlobal('innerHeight', 600);
        fireEvent.resize(window);
        checkBounds(600);
        vi.stubGlobal('innerWidth', 390);
        setMobile(true);
        fireEvent.resize(window);
        await vi.waitFor(() => expect(getComputedStyle(menu).maxHeight).toBe(getComputedStyle(sheetLimit).maxHeight));
        expect(getComputedStyle(menu).bottom).toBe('0px');
        fireEvent.click(screen.getByTestId('session-stat-card-19'));
        expect(defaultProps.onSelectSession).toHaveBeenCalledWith('19');
      } finally {
        vi.unstubAllGlobals();
        sheetLimit.remove();
        style.remove();
      }
    });

    it('keeps the open Code switcher at 90% opacity and above the keyboard across phone breakpoints', async () => {
      const style = document.createElement('style');
      style.textContent = readFileSync('src/styles/workspace-overlay.css', 'utf8') + readFileSync(resolve('src/styles/session-dropdown.css'), 'utf8');
      document.head.append(style);
      try {
        vi.stubGlobal('innerHeight', 800);
        vi.stubGlobal('innerWidth', 641);
        const [mobile, setMobile] = createSignal(false);
        let anchor!: HTMLButtonElement;
        let layout!: HTMLDivElement;
        render(() => <div class="layout-workspace" ref={layout}>
          <button ref={anchor}>Sessions</button>
          <div class="layout-middle" />
          <SessionDropdown {...defaultProps} anchorRef={anchor} isMobileView={mobile()} />
        </div>);
        const menu = screen.getByTestId('session-dropdown');
        layout.style.setProperty('--workspace-keyboard-inset', '200px');
        await vi.waitFor(() => expect(menu.style.maxHeight).toBe('584px'));
        for (const width of [640, 641]) {
          vi.stubGlobal('innerWidth', width);
          setMobile(width === 640);
          fireEvent.resize(window);
          const surface = getComputedStyle(menu);
          expect(surface.backgroundColor).toBe('rgba(25, 31, 35, 0.9)');
          expect(surface.position).toBe('fixed');
          expect(menu.style.maxHeight).toBe(width === 640 ? '600px' : '584px');
          expect(Number(surface.opacity || '1')).toBe(1);
          expect(surface.getPropertyValue('backdrop-filter') || 'none').toBe('none');
        }

        const middle = layout.querySelector('.layout-middle')!;
        const tile = document.createElement('div');
        tile.className = 'tiled-terminal-slot';
        const chat = document.createElement('section');
        chat.className = 'pi-web-chat--active';
        const frame = document.createElement('div');
        frame.className = 'pi-web-chat__frame';
        chat.append(frame);
        middle.append(tile, chat);
        tile.getBoundingClientRect = () => new DOMRect(300, 240, 320, 420);
        frame.getBoundingClientRect = () => new DOMRect(40, 80, 520, 400);
        Object.defineProperty(menu, 'offsetWidth', { value: 300 });
        tile.dataset.active = 'true';
        await vi.waitFor(() => expect(menu.style.top).toBe('248px'));
        expect(menu.style.right).toBe('33px');
        expect(menu.style.maxWidth).toBe('304px');
        expect(menu.style.maxHeight).toBe('344px');
        tile.dataset.active = 'false';
        await vi.waitFor(() => expect(menu.style.top).toBe('88px'));
        expect(menu.style.right).toBe('293px');
        expect(menu.style.maxWidth).toBe('504px');
        expect(menu.style.maxHeight).toBe('384px');
      } finally {
        vi.unstubAllGlobals();
        style.remove();
      }
    });
  });

  describe('REQ-AGENT-175: environment update lockdown', () => {
    afterEach(() => {
      (sessionStore as any)._setPreseedUpgrading(false);
      (sessionStore as any)._setPreseedUpgradeFailed(false);
      (sessionStore as any)._setManagedReleaseStatus(null);
      (sessionStore as any)._setManagedReleaseBlockedReason(null);
    });

    it('REQ-AGENT-175 AC1: disables New Session button and shows Updating during preseed sync', () => {
      (sessionStore as any)._setPreseedUpgrading(true);
      render(() => <SessionDropdown {...defaultProps} />);
      const btn = screen.getByTestId('session-dropdown-new');
      expect(btn).toBeDisabled();
      expect(btn.textContent).toContain('Updating');
      expect(btn).toHaveAttribute('aria-label', 'Updating session environment');
    });

    it('REQ-AGENT-175 AC4: disables New Session button and shows Updating during managed reconciliation', () => {
      (sessionStore as any)._setManagedReleaseStatus('upgrading');
      render(() => <SessionDropdown {...defaultProps} />);
      const btn = screen.getByTestId('session-dropdown-new');
      expect(btn).toBeDisabled();
      expect(btn.textContent).toContain('Updating');
      expect(btn).toHaveAttribute('aria-label', 'Updating session environment');
    });

    it('REQ-AGENT-175 AC3: the switcher wrapper cannot resume a dimmed session', () => {
      (sessionStore as any)._setManagedReleaseStatus('upgrading');
      render(() => <SessionDropdown {...defaultProps} />);
      fireEvent.click(screen.getByTestId('session-card-s2'));
      expect(defaultProps.onSelectSession).not.toHaveBeenCalled();
      expect(defaultProps.onClose).not.toHaveBeenCalled();
      fireEvent.click(screen.getByTestId('session-card-s1'));
      expect(defaultProps.onSelectSession).toHaveBeenCalledWith('s1');
    });

    it('REQ-AGENT-175 AC2: disables New Session while a managed update waits for sessions to stop', () => {
      (sessionStore as any)._setManagedReleaseStatus('update_pending');
      render(() => <SessionDropdown {...defaultProps} />);
      const btn = screen.getByTestId('session-dropdown-new');
      expect(btn).toBeDisabled();
      expect(btn.textContent).toContain('Update pending');
      expect(btn).toHaveAttribute('aria-label', 'Session environment update pending until session stops');
    });

    it('REQ-STOR-023 AC5 / REQ-AGENT-175: runtime incompatibility preserves the existing pending control', () => {
      (sessionStore as any)._setManagedReleaseStatus('update_pending');
      (sessionStore as any)._setManagedReleaseBlockedReason('runtime_incompatible');
      render(() => <SessionDropdown {...defaultProps} />);
      const button = screen.getByTestId('session-dropdown-new');
      expect(button).toBeDisabled();
      expect(button).toHaveTextContent('Update pending');
      expect(button).toHaveAttribute('aria-label', 'Session environment update pending until session stops');
      fireEvent.click(button);
      expect(screen.queryByRole('button', { name: /^Pi\b/ })).not.toBeInTheDocument();
      expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
    });

    it('REQ-AGENT-175: a failed baked upgrade cannot be bypassed through New Session', () => {
      (sessionStore as any)._setPreseedUpgradeFailed(true);
      render(() => <SessionDropdown {...defaultProps} />);
      const button = screen.getByTestId('session-dropdown-new');
      expect(button).toBeDisabled();
      fireEvent.click(button);
      expect(screen.queryByRole('button', { name: /^Pi\b/ })).not.toBeInTheDocument();
      expect(defaultProps.onCreateSession).not.toHaveBeenCalled();
    });

    it('enables New Session button when no environment update is running', () => {
      render(() => <SessionDropdown {...defaultProps} />);
      const btn = screen.getByTestId('session-dropdown-new');
      expect(btn).not.toBeDisabled();
      expect(btn.textContent).not.toContain('Updating');
    });
  });

  describe('MultiView selection', () => {
    const choices = [...defaultProps.sessions, createSession({ id: 's4', name: 'Third', status: 'running' })];

    it('REQ-TERM-013: starts the only eligible pair immediately with the current pane first', () => {
      const launched: string[][] = [];
      render(() => <SessionDropdown {...defaultProps} activeSessionId="s3"
        sessions={[...defaultProps.sessions, createSession({ id: 'ide', workspace: 'vscode', status: 'running' }),
          createSession({ id: 'queued', status: 'running', shutdownPhase: 'queued' })]}
        multiView={{ capacity: 2, existing: null, onLaunch: ids => { launched.push(ids); }, onOpen: vi.fn(), onClose: vi.fn() }} />);
      const start = screen.getByRole('button', { name: 'Start MultiView' });
      expect(start).toHaveTextContent('Initializing Session + Running Session');
      fireEvent.click(start);
      expect(launched).toEqual([['s3', 's1']]);
      expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
    });

    it('REQ-TERM-018: one tap restores the same split and focus after viewing one member alone', () => {
      const sessions = defaultProps.sessions;
      const store = terminalWorkspaceStore;
      const [active, setActive] = createSignal<string | null>('s1');
      try {
        store.resetForTest();
        render(() => <SessionSwitcher {...defaultProps} activeSessionId={active()}
          onSelectSession={id => { store.setSingleSessionWorkspace(id, '1', sessions[0]!); setActive(id); }}
          onOpenMultiView={() => { store.openMultiView(sessions); setActive(null); }} />);
        fireEvent.click(screen.getByTestId('session-switcher'));
        fireEvent.click(screen.getByRole('button', { name: 'Start MultiView' }));
        expect(screen.queryByTestId('session-dropdown')).not.toBeInTheDocument();
        const panes = store.getVisiblePanes();
        expect(panes.map(pane => pane.sessionId)).toEqual(['s1', 's3']);
        store.setFocusedPane(panes[1]!.id);
        flush();
        fireEvent.click(screen.getByTestId('session-switcher'));
        expect(screen.getByText('Current')).toBeVisible();
        expect(screen.getByText('Running Session + Initializing Session')).toBeVisible();
        expect(screen.queryByRole('button', { name: /Start MultiView|Return to MultiView/ })).not.toBeInTheDocument();
        fireEvent.click(screen.getByTestId('session-card-s1'));
        expect(store.getVisiblePanes().map(pane => pane.sessionId)).toEqual(['s1']);
        fireEvent.click(screen.getByRole('button', { name: 'Return to MultiView' }));
        expect(screen.queryByTestId('session-dropdown')).not.toBeInTheDocument();
        expect(store.getVisiblePanes()).toEqual(panes);
        expect(store.getFocusedPaneId()).toBe(panes[1]!.id);
        expect(screen.queryByRole('button', { name: 'Return to MultiView' })).not.toBeInTheDocument();
      } finally { store.resetForTest(); }
    });

    it('REQ-TERM-012: reopens saved members from either session mode', () => {
      const members = ['s1', 's3'];
      const sessions = defaultProps.sessions.map(row => ({ ...row, effectivePiSurface: 'chat' as const }));
      expect(terminalWorkspaceStore.createOrUpdateMultiView(members, sessions, 'desktop')).toBe(true);
      try {
        render(() => <SessionSwitcher {...defaultProps} sessions={sessions} vibeLaunch={{ disabled: false, create: vi.fn() }}
          onOpenMultiView={() => terminalWorkspaceStore.openMultiView(sessions)} />);
        fireEvent.click(screen.getByTestId('session-switcher'));
        fireEvent.click(within(screen.getByTestId('session-dropdown')).getByRole('button', { name: 'Return to MultiView' }));
        expect(terminalWorkspaceStore.getVisiblePanes().map(pane => pane.sessionId)).toEqual(members);
      } finally { terminalWorkspaceStore.closeMultiView(); }
    });

    it('REQ-TERM-013: keeps the dropdown open while toggling MultiView member sessions', () => {
      const onLaunchMultiView = vi.fn();
      render(() => (
        <SessionDropdown
          {...defaultProps} sessions={choices}
          multiView={{ capacity: 4, existing: null, onLaunch: onLaunchMultiView, onOpen: vi.fn(), onClose: vi.fn() }}
        />
      ));

      const start = screen.getByRole('button', { name: 'Start MultiView' });
      expect(start).toHaveTextContent('Choose 2–4 sessions');
      fireEvent.click(start);
      expect(screen.getByTestId('session-dropdown')).toBeInTheDocument();
      expect(screen.getByText('1 of 4 selected')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();

      fireEvent.click(screen.getByTestId('session-card-s3'));
      expect(screen.getByTestId('session-card-s1')).toHaveAttribute('data-selected', 'true');
      expect(screen.getByTestId('session-card-s3')).toHaveAttribute('data-selected', 'true');
      expect(defaultProps.onSelectSession).not.toHaveBeenCalled();

      expect(screen.getByText('2 of 4 selected')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Open' }));
      expect(onLaunchMultiView).toHaveBeenCalledWith(['s1', 's3']);
    });

    it('REQ-TERM-013 AC3: exits selection below two members without launching or navigating', () => {
      const launched: string[][] = [];
      render(() => <SessionDropdown {...defaultProps} sessions={choices} multiView={{ capacity: 4, existing: null,
        onLaunch: ids => { launched.push(ids); }, onOpen: vi.fn(), onClose: vi.fn() }} />);
      fireEvent.click(screen.getByTestId('session-dropdown-multiview-action'));
      fireEvent.click(screen.getByTestId('session-card-s3'));
      fireEvent.click(screen.getByTestId('session-card-s1'));
      expect(screen.getByTestId('session-card-s3')).toHaveAttribute('data-selected', 'true');
      expect(screen.getByTestId('session-card-s1')).toHaveAttribute('data-selected', 'false');
      expect(screen.getByRole('button', { name: 'Open' })).toBeDisabled();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByRole('button', { name: 'Start MultiView' })).toBeVisible();
      expect(screen.getByTestId('session-dropdown')).toBeInTheDocument();
      expect(launched).toEqual([]);
      expect(defaultProps.onClose).not.toHaveBeenCalled();
      expect(defaultProps.onSelectSession).not.toHaveBeenCalled();
    });

    it('REQ-TERM-018: only Remove layout dismisses the current grid without stopping sessions', () => {
      const store = terminalWorkspaceStore;
      const sessions = [defaultProps.sessions[0]!, createSession({ id: 's3', status: 'unreachable' })];
      try {
        store.resetForTest();
        store.createOrUpdateMultiView(['s1', 's3'], sessions, 'desktop');
        store.openMultiView(sessions);
        render(() => <SessionSwitcher {...defaultProps} sessions={sessions} activeSessionId={null}
          onCloseMultiView={() => store.closeMultiView()} />);
        fireEvent.click(screen.getByTestId('session-switcher'));
        const options = screen.getByRole('button', { name: 'MultiView options' });
        expect(screen.queryByRole('button', { name: 'Remove layout' })).not.toBeInTheDocument();
        fireEvent.click(options);
        const remove = screen.getByRole('button', { name: 'Remove layout' });
        fireEvent.keyDown(remove, { key: 'Escape' });
        expect(options).toHaveFocus();
        expect(options).toHaveAttribute('aria-expanded', 'false');
        expect(store.getActiveWorkspace().kind).toBe('multiview');
        fireEvent.click(options);
        fireEvent.click(screen.getByRole('button', { name: 'Remove layout' }));
        expect(screen.queryByTestId('session-dropdown')).not.toBeInTheDocument();
        expect(store.getMultiView()).toBeNull();
        expect(store.getActiveWorkspace().kind).toBe('dashboard');
        expect(defaultProps.onStopSession).not.toHaveBeenCalled();
        expect(defaultProps.onDeleteSession).not.toHaveBeenCalled();
      } finally { store.resetForTest(); }
    });

    it('REQ-TERM-013: Cancel and Escape discard a valid pair without launching or navigating', () => {
      const [open, setOpen] = createSignal(true);
      const launched: string[][] = [];
      render(() => <SessionDropdown {...defaultProps} isOpen={open()} sessions={choices}
        vibeLaunch={{ disabled: false, create: vi.fn() }} multiView={{ capacity: 2, existing: null,
          onLaunch: ids => { launched.push(ids); }, onOpen: vi.fn(), onClose: vi.fn() }} />);
      fireEvent.click(screen.getByRole('button', { name: 'Start MultiView' }));
      for (const action of ['Cancel', 'Escape']) {
        expect(screen.getByText('1 of 2 selected')).toBeVisible();
        fireEvent.click(screen.getByTestId('session-card-s3'));
        const openButton = screen.getByRole('button', { name: 'Open' });
        expect(openButton).toBeEnabled();
        if (action === 'Cancel') fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        else fireEvent.keyDown(openButton, { key: 'Escape' });
        expect(screen.getByRole('button', { name: 'Start MultiView' })).toHaveFocus();
        expect(screen.getByTestId('session-card-s3')).toHaveAttribute('data-selected', 'false');
        expect(launched).toEqual([]);
        expect(defaultProps.onClose).not.toHaveBeenCalled();
        expect(defaultProps.onSelectSession).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Start MultiView' }));
      }
      fireEvent.click(screen.getByTestId('session-card-s3'));
      setOpen(false);
      flush();
      setOpen(true);
      flush();
      expect(screen.getByRole('button', { name: 'Start MultiView' })).toBeVisible();
      expect(launched).toEqual([]);
    });

    it('REQ-TERM-013: rejects selection beyond desktop capacity without changing selected sessions', () => {
      render(() => (
        <SessionDropdown
          {...defaultProps}
          sessions={[
            createSession({ id: 's1', status: 'running' }),
            createSession({ id: 's2', status: 'running' }),
            createSession({ id: 's3', status: 'running' }),
            createSession({ id: 's4', status: 'running' }),
            createSession({ id: 's5', status: 'running' }),
          ]}
          multiView={{ capacity: 4, existing: null, onLaunch: vi.fn(), onOpen: vi.fn(), onClose: vi.fn() }}
        />
      ));

      fireEvent.click(screen.getByTestId('session-dropdown-multiview-action'));
      fireEvent.click(screen.getByTestId('session-card-s2'));
      fireEvent.click(screen.getByTestId('session-card-s3'));
      fireEvent.click(screen.getByTestId('session-card-s4'));
      fireEvent.click(screen.getByTestId('session-card-s5'));

      expect(screen.getByTestId('session-card-s1')).toHaveAttribute('data-selected', 'true');
      expect(screen.getByTestId('session-card-s2')).toHaveAttribute('data-selected', 'true');
      expect(screen.getByTestId('session-card-s3')).toHaveAttribute('data-selected', 'true');
      expect(screen.getByTestId('session-card-s4')).toHaveAttribute('data-selected', 'true');
      expect(screen.getByTestId('session-card-s5')).toHaveAttribute('data-selected', 'false');
      expect(screen.getByTestId('session-dropdown-multiview-limit')).toHaveAttribute('data-visible', 'true');
    });

    it('REQ-TERM-013: queued shutdown frees a selected slot and leaves Cancel available', () => {
      const a = createSession({ id: 's1', status: 'running' });
      const b = createSession({ id: 's2', status: 'running' });
      const c = createSession({ id: 's3', status: 'running' });
      const [sessions, setSessions] = createSignal([a, b, c]);
      render(() => <SessionDropdown {...defaultProps} sessions={sessions()} multiView={{ capacity: 2, existing: null,
        onLaunch: vi.fn(), onOpen: vi.fn(), onClose: vi.fn() }} />);
      fireEvent.click(screen.getByRole('button', { name: 'Start MultiView' }));
      fireEvent.click(screen.getByTestId('session-card-s2'));
      const queued = { ...a, shutdownPhase: 'queued' as const };
      setSessions([queued, b, c]);
      flush();
      expect(screen.getByTestId('session-card-s1')).toHaveAttribute('data-selected', 'false');
      fireEvent.click(screen.getByTestId('session-card-s3'));
      expect(screen.getByTestId('session-card-s3')).toHaveAttribute('data-selected', 'true');
      setSessions([queued, { ...b, shutdownPhase: 'consolidating' }, c]);
      flush();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(screen.getByTestId('session-card-s3')).toHaveAttribute('data-selecting', 'false');
    });

    it('REQ-TERM-013: moving to tablet keeps the first two selected panes and limits Open', () => {
      const [capacity, setCapacity] = createSignal(4);
      const launches: string[][] = [];
      render(() => <SessionDropdown {...defaultProps} sessions={choices} multiView={{ capacity: capacity(), existing: null,
        onLaunch: ids => { launches.push(ids); }, onOpen: vi.fn(), onClose: vi.fn() }} />);
      fireEvent.click(screen.getByRole('button', { name: 'Start MultiView' }));
      fireEvent.click(screen.getByTestId('session-card-s4'));
      fireEvent.click(screen.getByTestId('session-card-s3'));
      expect(screen.getByText('3 of 4 selected')).toBeVisible();
      setCapacity(2);
      flush();
      expect(screen.getByText('2 of 2 selected')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Open' }));
      expect(launches).toEqual([['s1', 's4']]);
    });

    it('REQ-TERM-013: resizing to phone exits selection without launching', () => {
      const [capacity, setCapacity] = createSignal(2);
      const launch = vi.fn();
      render(() => <SessionDropdown {...defaultProps} sessions={choices} multiView={{ capacity: capacity(), existing: null,
        onLaunch: launch, onOpen: vi.fn(), onClose: vi.fn() }} />);
      fireEvent.click(screen.getByRole('button', { name: 'Start MultiView' }));
      fireEvent.click(screen.getByTestId('session-card-s3'));
      expect(screen.getByTestId('session-card-s3')).toHaveAttribute('data-selected', 'true');
      setCapacity(0);
      flush();
      expect(screen.queryByRole('button', { name: /MultiView/ })).not.toBeInTheDocument();
      setCapacity(2);
      flush();
      expect(screen.getByRole('button', { name: 'Start MultiView' })).toBeEnabled();
      expect(screen.getByTestId('session-card-s3')).toHaveAttribute('data-selected', 'false');
      expect(launch).not.toHaveBeenCalled();
    });

    it('REQ-TERM-013: hides the MultiView action on mobile', () => {
      const onLaunchMultiView = vi.fn();
      render(() => (
        <SessionDropdown
          {...defaultProps}
          isMobileView
          multiView={{ capacity: 0, existing: null, onLaunch: onLaunchMultiView, onOpen: vi.fn(), onClose: vi.fn() }}
        />
      ));

      expect(screen.queryByTestId('session-dropdown-multiview-action')).not.toBeInTheDocument();
      expect(onLaunchMultiView).not.toHaveBeenCalled();
    });
  });

});
