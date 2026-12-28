import { flush } from 'solid-js';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@solidjs/testing-library';
import SessionStatCard from '../../components/SessionStatCard';
import { sessionStore } from '../../stores/session';
import type { SessionWithStatus } from '../../types';
import { terminalStore } from '../../stores/terminal';
import { mdiPi, mdiRobotOutline } from '@mdi/js';

// Mock stores
vi.mock('../../stores/session', async () => {
  const { createSignal } = await vi.importActual<typeof import('solid-js')>('solid-js');
  const [preseedUpgrading, setPreseedUpgrading] = createSignal(false);
  const [managedReleaseStatus, setManagedReleaseStatus] = createSignal<'current' | 'upgrading' | 'update_pending' | null>(null);
  return {
    sessionStore: {
      getMetricsForSession: vi.fn(() => ({
        bucketName: 'codeflare-test',
        cpu: '15%',
        mem: '1.2/3.0G',
        hdd: '2.1G/10G',
      })),
      getTerminalsForSession: vi.fn(() => null),
      getInitProgressForSession: vi.fn(() => ({ progress: 50 })),
      preferences: { sleepAfter: '30m' },
      get preseedUpgrading() { return preseedUpgrading(); },
      get managedReleaseStatus() { return managedReleaseStatus(); },
      _setPreseedUpgrading: setPreseedUpgrading,
      _setManagedReleaseStatus: setManagedReleaseStatus,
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
    agentType: 'claude-code',
    ...overrides,
  };
}

// REQ-SESSION-010: Session status observable from dashboard
// REQ-SESSION-013: Sleep timer countdown UI

describe('SessionStatCard', () => {
  const defaultProps = {
    session: createSession(),
    isActive: false,
    onSelect: vi.fn(),
    onStop: vi.fn(),
    onDelete: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue(null);
  });
  afterEach(() => cleanup());

  describe('Rendering', () => {
    it('renders session name', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ name: 'My Dev Session' })} />);
      expect(screen.getByText('My Dev Session')).toBeInTheDocument();
    });

    it('REQ-TERM-009 AC3: session cards expose their distinct configured agent glyphs', () => {
      render(() => <>
        <SessionStatCard {...defaultProps} session={createSession({ id: 'pi-card', agentType: 'pi' })} />
        <SessionStatCard {...defaultProps} session={createSession({ id: 'claude-card', agentType: 'claude-code' })} />
      </>);
      // Intentional rendered glyph identity contract, not generic SVG presence.
      expect(screen.getByTestId('session-stat-card-pi-card').querySelector('.stat-card__icon path')).toHaveAttribute('d', mdiPi);
      expect(screen.getByTestId('session-stat-card-pi-card').querySelector('.stat-card__icon svg')).toHaveAttribute('viewBox', '2 2 20 20');
      expect(screen.getByTestId('session-stat-card-claude-card').querySelector('.stat-card__icon path')).toHaveAttribute('d', mdiRobotOutline);
    });

    it('renders with correct data-testid', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ id: 'abc123' })} />);
      expect(screen.getByTestId('session-stat-card-abc123')).toBeInTheDocument();
    });
  });

  describe('Status indicators', () => {
    beforeEach(() => { vi.mocked(terminalStore.getConnectionState).mockReturnValue('connected'); });

    it('shows green pulsing dot for running sessions', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running' })} />);
      const dot = screen.getByTestId('session-stat-card-test-1').querySelector('.session-stat-card__dot--success');
      expect(dot).toBeInTheDocument();
      expect(dot).toHaveClass('session-stat-card__dot--pulse');
    });

    it('shows grey static dot for stopped sessions', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'stopped' })} />);
      const dot = screen.getByTestId('session-stat-card-test-1').querySelector('.session-stat-card__dot--default');
      expect(dot).toBeInTheDocument();
      expect(dot).not.toHaveClass('session-stat-card__dot--pulse');
    });

    it('shows amber animated dot for initializing sessions', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'initializing' })} />);
      const dot = screen.getByTestId('session-stat-card-test-1').querySelector('.session-stat-card__dot--warning');
      expect(dot).toBeInTheDocument();
      expect(dot).toHaveClass('session-stat-card__dot--pulse');
    });

    it('shows red static dot for error sessions', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'error' })} />);
      const dot = screen.getByTestId('session-stat-card-test-1').querySelector('.session-stat-card__dot--error');
      expect(dot).toBeInTheDocument();
    });

    it('has left accent line colored by status', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running' })} />);
      const card = screen.getByTestId('session-stat-card-test-1');
      expect(card).toHaveAttribute('data-status', 'running');
    });

    it('shows blue IDLE dot when running but this device has no terminal socket', () => {
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('disconnected');
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running' })} />);
      const dot = screen.getByTestId('session-stat-card-test-1').querySelector('.session-stat-card__dot--idle');
      expect(dot).toBeInTheDocument();
    });

    it.each(['classic', 'herdr'] as const)('REQ-TERM-045 AC1: a connected %s session stays green without card selection', terminalMode => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running', terminalMode })} />);
      expect(screen.getByRole('status', { name: 'ACTIVE' })).toHaveClass('session-stat-card__dot--success');
      expect(screen.getByTestId('session-stat-card-test-1')).toHaveAttribute('data-status', 'running');
    });

    it('REQ-TERM-045 AC2: a selected Chat cannot borrow a connected terminal', () => {
      render(() => <SessionStatCard {...defaultProps} isActive session={createSession({ status: 'running',
        agentType: 'pi', piSurface: 'terminal', effectivePiSurface: 'chat', generation: 7 })} />);
      expect(screen.getByRole('status', { name: 'IDLE' })).toHaveClass('session-stat-card__dot--idle');
    });

    it('REQ-TERM-045 AC1: effective Code uses its socket despite a saved Chat choice', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running',
        agentType: 'pi', piSurface: 'chat', effectivePiSurface: 'terminal', generation: 7 })} />);
      expect(screen.getByRole('status', { name: 'ACTIVE' })).toHaveClass('session-stat-card__dot--success');
    });

    it.each(['2', '3'])('REQ-TERM-045 AC1/AC2: uses active classic tab %s rather than hidden terminal 1', (activeTabId) => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({ activeTabId } as ReturnType<typeof sessionStore.getTerminalsForSession>);
      vi.mocked(terminalStore.getConnectionState).mockImplementation((_sessionId, tabId) => tabId === activeTabId ? 'connected' : 'disconnected');
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running', terminalMode: 'classic' })} />);
      expect(screen.getByRole('status', { name: 'ACTIVE' })).toHaveClass('session-stat-card__dot--success');
      cleanup();
      vi.mocked(terminalStore.getConnectionState).mockImplementation((_sessionId, tabId) => tabId === '1' ? 'connected' : 'disconnected');
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running', terminalMode: 'classic' })} />);
      expect(screen.getByRole('status', { name: 'IDLE' })).toHaveClass('session-stat-card__dot--idle');
    });

    it('REQ-TERM-045 AC1: Herdr presence still uses its single terminal', () => {
      vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({ activeTabId: '2' } as ReturnType<typeof sessionStore.getTerminalsForSession>);
      vi.mocked(terminalStore.getConnectionState).mockImplementation((_sessionId, tabId) => tabId === '1' ? 'connected' : 'disconnected');
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running', terminalMode: 'herdr' })} />);
      expect(screen.getByRole('status', { name: 'ACTIVE' })).toHaveClass('session-stat-card__dot--success');
    });

    it('shows green dot when running and WS connected', () => {
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('connected');
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running' })} />);
      const dot = screen.getByTestId('session-stat-card-test-1').querySelector('.session-stat-card__dot--success');
      expect(dot).toBeInTheDocument();
    });

    it.each([
      ['initializing', 'INITIALIZING', 'warning'],
      ['error', 'ERROR', 'error'],
      ['starting', 'STARTING', 'warning'],
      ['unreachable', 'UNREACHABLE', 'warning'],
      ['stopping', 'STOPPING', 'warning'],
      ['stopped', 'STOPPED', 'default'],
    ] as const)('REQ-TERM-045 AC4: renders %s as %s with %s variant', (status, label, variant) => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ workspace: 'terminal', status })} />);
      expect(screen.getByRole('status', { name: label })).toHaveClass(`session-stat-card__dot--${variant}`);
    });

    it.each([
      ['queued', 'Memory consolidation pending', 'warning'],
      ['finishing', 'Shutting down', 'warning'],
      ['memory-not-merged', 'Memory consolidation failed', 'error'],
    ] as const)('REQ-TERM-045 AC4: %s overrides local presence with one accessible shutdown status', (shutdownPhase, label, variant) => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running', shutdownPhase })} />);
      expect(screen.getByRole('status')).toHaveAccessibleName(label);
      expect(screen.getByTestId('session-stat-card-test-1').querySelector('.session-stat-card__dot')).toHaveClass(`session-stat-card__dot--${variant}`);
    });

    it('uses the terminal lifecycle label for the status dot', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running' })} />);
      expect(screen.getByRole('status')).toHaveAttribute('aria-label', 'ACTIVE');
    });

    it.each([
      [{ status: 'starting', editorReady: false }, 'warning'],
      [{ status: 'unreachable', editorReady: true }, 'success'],
      [{ status: 'unreachable', editorReady: false }, 'default'],
      [{ status: 'error', editorReady: true }, 'error'],
      [{ status: 'running', editorReady: true }, 'success'],
      [{ status: 'running', editorReady: false }, 'default'],
      [{ status: 'stopping', editorReady: true }, 'warning'],
      [{ status: 'stopped', editorReady: true }, 'default'],
      [{ status: 'running', editorReady: false, editorReadyError: true }, 'error'],
    ] as const)('REQ-IDE-050 AC1: maps VS Code readiness %o to %s', (overrides, variant) => {
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('disconnected');
      render(() => <SessionStatCard {...defaultProps} session={createSession({ workspace: 'vscode', ...overrides })} />);
      expect(screen.getByTestId('session-stat-card-test-1').querySelector(`.session-stat-card__dot--${variant}`)).toBeInTheDocument();
    });
  });

  it('REQ-SESSION-243: distinguishes an empty transcript and zero repos from missing observations', () => {
    render(() => <SessionStatCard {...defaultProps} session={createSession({ transcriptBytes: 0, restoreRepoCount: 0 })} />);
    expect(screen.getByText('0 B')).toBeVisible();
    expect(screen.getByText('0')).toBeVisible();
    cleanup();
    render(() => <SessionStatCard {...defaultProps} />);
    expect(screen.getByTestId('session-stat-card-test-1')).not.toHaveTextContent('—');
    expect(screen.queryByText('0 B')).toBeNull();
    expect(screen.queryByText('0')).toBeNull();
  });

  describe('Metrics for running sessions', () => {
    it('displays CPU metric', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ id: 's1', status: 'running' })} />);
      expect(screen.getByTestId('session-stat-card-s1-metric-cpu')).toBeInTheDocument();
    });

    it.each([['0%', '0/100%'], ['18%', '18/100%'], ['124%', '124/100%'], ['...', '...']])(
      'shows the CPU reference without clamping or inventing a reading for %s', (cpu, expected) => {
        vi.mocked(sessionStore.getMetricsForSession).mockReturnValueOnce({ cpu, mem: '1G', hdd: '2G', bucketName: 'test', syncStatus: 'success' });
        render(() => <SessionStatCard {...defaultProps} session={createSession({ id: 's1', status: 'running' })} />);
        expect(screen.getByTestId('session-stat-card-s1-metric-cpu')).toHaveTextContent(expected);
      },
    );

    it('displays MEM metric', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ id: 's1', status: 'running' })} />);
      expect(screen.getByTestId('session-stat-card-s1-metric-mem')).toBeInTheDocument();
    });

    it('displays HDD metric', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ id: 's1', status: 'running' })} />);
      expect(screen.getByTestId('session-stat-card-s1-metric-hdd')).toBeInTheDocument();
    });

    it('displays last-known metrics for stopped sessions when data exists', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ id: 's1', status: 'stopped' })} />);
      expect(screen.getByTestId('session-stat-card-s1-metric-cpu')).toBeInTheDocument();
    });
  });

  describe('Init progress for initializing sessions', () => {
    it('shows progress bar for initializing sessions', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ id: 's1', status: 'initializing' })} />);
      expect(screen.getByTestId('session-stat-card-s1-progress')).toBeInTheDocument();
    });

    it('does not show progress bar for running sessions', () => {
      render(() => <SessionStatCard {...defaultProps} session={createSession({ id: 's1', status: 'running' })} />);
      expect(screen.queryByTestId('session-stat-card-s1-progress')).not.toBeInTheDocument();
    });
  });

  describe('Active state', () => {
    it('applies active class when isActive is true', () => {
      render(() => <SessionStatCard {...defaultProps} isActive={true} />);
      const card = screen.getByTestId('session-stat-card-test-1');
      expect(card).toHaveClass('session-stat-card--active');
    });
  });

  describe('Click behavior', () => {
    it('calls onSelect when the whole-card selection control is clicked', () => {
      const onSelect = vi.fn();
      render(() => <SessionStatCard {...defaultProps} onSelect={onSelect} />);
      fireEvent.click(screen.getByTestId('session-stat-card-test-1-select'));
      expect(onSelect).toHaveBeenCalled();
    });

    it('REQ-IDE-054 AC4: keeps whole-card Open control separate from child buttons', () => {
      const onSelect = vi.fn();
      render(() => <SessionStatCard {...defaultProps} session={createSession({ workspace: 'vscode', status: 'running', editorReady: true })} onSelect={onSelect} />);

      const card = screen.getByTestId('session-stat-card-test-1');
      const selector = screen.getByTestId('session-stat-card-test-1-select');
      const menu = screen.getByTitle('Session actions');
      expect(card).not.toHaveAttribute('role');
      expect(card).not.toHaveAttribute('tabindex');
      expect(selector).toHaveAttribute('type', 'button');
      expect(selector.contains(menu)).toBe(false);
      expect(screen.queryByText('Open')).not.toBeInTheDocument();
      fireEvent.click(selector);
      expect(onSelect).toHaveBeenCalledOnce();
    });

    it('REQ-IDE-054 AC2: ignores a preparing VS Code card without disabling its child controls', () => {
      const onSelect = vi.fn();
      const onMenuClick = vi.fn();
      render(() => <SessionStatCard {...defaultProps} session={createSession({ workspace: 'vscode', status: 'running', editorReady: false })} onSelect={onSelect} onMenuClick={onMenuClick} />);

      const card = screen.getByTestId('session-stat-card-test-1');
      expect(card).not.toHaveAttribute('role');
      expect(card).not.toHaveAttribute('tabindex');
      expect(card).not.toHaveAttribute('aria-disabled');
      expect(screen.queryByTestId('session-stat-card-test-1-select')).not.toBeInTheDocument();
      fireEvent.click(card);
      fireEvent.click(screen.getByTitle('Session actions'));
      expect(onSelect).not.toHaveBeenCalled();
      expect(onMenuClick).toHaveBeenCalledOnce();
    });

    it('REQ-IDE-054 AC1: uses native button activation for a stopped card', () => {
      const onSelect = vi.fn();
      render(() => <SessionStatCard {...defaultProps} session={createSession({ workspace: 'vscode', status: 'stopped' })} onSelect={onSelect} />);

      const selector = screen.getByTestId('session-stat-card-test-1-select');
      expect(selector.tagName).toBe('BUTTON');
      expect(selector).toHaveAttribute('type', 'button');
      fireEvent.click(selector);
      expect(onSelect).toHaveBeenCalledOnce();
    });

    it('REQ-IDE-054 AC2: ignores a stopping VS Code card without disabling its child controls', () => {
      const onSelect = vi.fn();
      render(() => <SessionStatCard {...defaultProps} session={createSession({ workspace: 'vscode', status: 'stopping' })} onSelect={onSelect} />);

      const card = screen.getByTestId('session-stat-card-test-1');
      expect(card).not.toHaveAttribute('role');
      expect(card).not.toHaveAttribute('tabindex');
      expect(card).not.toHaveAttribute('aria-disabled');
      expect(screen.queryByTestId('session-stat-card-test-1-select')).not.toBeInTheDocument();
      fireEvent.click(card);
      expect(onSelect).not.toHaveBeenCalled();
    });
  });

  describe('Kebab menu trigger', () => {
    it('calls onMenuClick with event and session when kebab button is clicked', () => {
      const onMenuClick = vi.fn();
      render(() => <SessionStatCard {...defaultProps} onMenuClick={onMenuClick} />);
      const menuBtn = screen.getByTitle('Session actions');
      fireEvent.click(menuBtn);
      expect(onMenuClick).toHaveBeenCalledWith(expect.any(MouseEvent), defaultProps.session);
    });

    it('does not call onSelect when kebab button is clicked (stopPropagation)', () => {
      const onSelect = vi.fn();
      const onMenuClick = vi.fn();
      render(() => <SessionStatCard {...defaultProps} onSelect={onSelect} onMenuClick={onMenuClick} />);
      const menuBtn = screen.getByTitle('Session actions');
      fireEvent.click(menuBtn);
      expect(onMenuClick).toHaveBeenCalled();
      expect(onSelect).not.toHaveBeenCalled();
    });

    it.each(['Enter', ' '])('does not activate the card when the kebab handles %p', (key) => {
      const onSelect = vi.fn();
      render(() => <SessionStatCard {...defaultProps} onSelect={onSelect} />);
      fireEvent.keyDown(screen.getByTitle('Session actions'), { key });
      expect(onSelect).not.toHaveBeenCalled();
    });
  });

  describe('Sleep timer icon', () => {
    it('shows warning timer when remaining < 10 min', () => {
      const session = createSession({
        status: 'running',
        lastActiveAt: new Date(Date.now() - 22 * 60_000).toISOString(),
      });
      render(() => <SessionStatCard {...defaultProps} session={session} />);
      const timer = screen.getByTestId('session-stat-card-test-1-timer');
      const selector = screen.getByTestId('session-stat-card-test-1-select');
      expect(timer).toBeInTheDocument();
      expect(timer).toHaveClass('session-stat-card__timer--warning');
      expect(selector.contains(timer)).toBe(false);
    });

    it('shows critical timer when remaining < 5 min', () => {
      const session = createSession({
        status: 'running',
        lastActiveAt: new Date(Date.now() - 27 * 60_000).toISOString(),
      });
      render(() => <SessionStatCard {...defaultProps} session={session} />);
      expect(screen.getByTestId('session-stat-card-test-1-timer')).toHaveClass('session-stat-card__timer--critical');
    });

    it.each(['Enter', ' '])('does not activate the card when the timer handles %p', (key) => {
      const onSelect = vi.fn();
      render(() => <SessionStatCard
        {...defaultProps}
        onSelect={onSelect}
        session={createSession({
          status: 'running',
          lastActiveAt: new Date(Date.now() - 26 * 60_000).toISOString(),
        })}
      />);
      fireEvent.keyDown(screen.getByTestId('session-stat-card-test-1-timer'), { key });
      expect(onSelect).not.toHaveBeenCalled();
    });

    it('hides timer when remaining >= 10 min', () => {
      const session = createSession({
        status: 'running',
        lastActiveAt: new Date(Date.now() - 10 * 60_000).toISOString(),
      });
      render(() => <SessionStatCard {...defaultProps} session={session} />);
      expect(screen.queryByTestId('session-stat-card-test-1-timer')).not.toBeInTheDocument();
    });

    it('hides timer for stopped sessions', () => {
      const session = createSession({
        status: 'stopped',
        lastActiveAt: new Date(Date.now() - 28 * 60_000).toISOString(),
      });
      render(() => <SessionStatCard {...defaultProps} session={session} />);
      expect(screen.queryByTestId('session-stat-card-test-1-timer')).not.toBeInTheDocument();
    });

    it('shows tooltip on click', () => {
      const session = createSession({
        status: 'running',
        lastActiveAt: new Date(Date.now() - 26 * 60_000).toISOString(),
      });
      render(() => <SessionStatCard {...defaultProps} session={session} />);
      fireEvent.click(screen.getByTestId('session-stat-card-test-1-timer'));
      expect(screen.getByText(/remaining.*idle timeout/i)).toBeInTheDocument();
    });

    it('does not trigger onSelect when timer icon is clicked', () => {
      const onSelect = vi.fn();
      const session = createSession({
        status: 'running',
        lastActiveAt: new Date(Date.now() - 26 * 60_000).toISOString(),
      });
      render(() => <SessionStatCard {...defaultProps} session={session} onSelect={onSelect} />);
      fireEvent.click(screen.getByTestId('session-stat-card-test-1-timer'));
      expect(onSelect).not.toHaveBeenCalled();
    });
  });

  it('REQ-SESSION-013: a queued running card retains its idle countdown', () => {
    render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running', shutdownPhase: 'queued',
      lastActiveAt: new Date(Date.now() - 26 * 60_000).toISOString() })} />);
    expect(screen.getByTitle('< 5 min')).toBeVisible();
    expect(screen.queryByRole('button', { name: /activate session/i })).not.toBeInTheDocument();
  });

  describe('REQ-AGENT-175 AC3: stopped card disabled throughout managed seed update', () => {
    afterEach(() => {
      (sessionStore as any)._setPreseedUpgrading(false);
      (sessionStore as any)._setManagedReleaseStatus(null);
    });

    it.each([
      ['page-local sync', true, null],
      ['pending reconciliation', false, 'update_pending'],
      ['managed reconciliation after the update request returns', false, 'upgrading'],
    ] as const)('applies reduced opacity and blocks clicks during %s', (_phase, localUpgrade, managedStatus) => {
      (sessionStore as any)._setPreseedUpgrading(localUpgrade);
      (sessionStore as any)._setManagedReleaseStatus(managedStatus);
      const onSelect = vi.fn();
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'stopped' })} onSelect={onSelect} />);
      const card = screen.getByTestId('session-stat-card-test-1');
      expect(card.style.opacity).toBe('0.6');
      expect(card.style.pointerEvents).toBe('none');
      expect(card).not.toHaveAttribute('role');
      expect(card).not.toHaveAttribute('tabindex');
      expect(screen.queryByTestId('session-stat-card-test-1-select')).not.toBeInTheDocument();
      fireEvent.click(card);
      expect(onSelect).not.toHaveBeenCalled();
    });

    it.each(['running', 'starting', 'unreachable'] as const)(
      'REQ-AGENT-175 AC3: pending managed update keeps active %s terminal selectable', (status) => {
        (sessionStore as any)._setManagedReleaseStatus('update_pending');
        const onSelect = vi.fn();
        render(() => <SessionStatCard {...defaultProps} session={createSession({ status, workspace: 'terminal' })} onSelect={onSelect} />);
        const selector = screen.getByTestId('session-stat-card-test-1-select');
        expect(selector).toBeEnabled();
        fireEvent.click(selector);
        expect(onSelect).toHaveBeenCalledOnce();
      },
    );

    it('REQ-SESSION-012 AC3 / REQ-AGENT-175 AC3: pending update allows reopening a ready unreachable editor without starting it', () => {
      (sessionStore as any)._setManagedReleaseStatus('update_pending');
      const onSelect = vi.fn();
      render(() => <SessionStatCard {...defaultProps} session={createSession({
        workspace: 'vscode', status: 'unreachable', editorReady: true,
      })} onSelect={onSelect} />);
      const selector = screen.getByTestId('session-stat-card-test-1-select');
      fireEvent.click(selector);
      expect(onSelect).toHaveBeenCalledOnce();
    });

    it.each([
      { workspace: 'terminal', status: 'stopped' },
      { workspace: 'vscode', status: 'error' },
      { workspace: 'vscode', status: 'running', editorReadyError: true },
    ] as const)('keeps a resumable $workspace $status card dim until authoritative completion', session => {
      const onSelect = vi.fn();
      render(() => <SessionStatCard {...defaultProps} session={createSession(session)} onSelect={onSelect} />);
      const card = screen.getByTestId('session-stat-card-test-1');
      const selector = () => screen.queryByTestId('session-stat-card-test-1-select');
      expect(selector()).toBeEnabled();
      (sessionStore as any)._setManagedReleaseStatus('upgrading');
      for (const requestActive of [true, false]) {
        (sessionStore as any)._setPreseedUpgrading(requestActive);
        flush();
        expect(card.style.opacity).toBe('0.6');
        expect(selector()).toBeNull();
        fireEvent.click(card);
        expect(onSelect).not.toHaveBeenCalled();
      }
      (sessionStore as any)._setManagedReleaseStatus('current');
      flush();
      expect(card.style.opacity).toBe('');
      fireEvent.click(selector()!);
      expect(onSelect).toHaveBeenCalledOnce();
    });

    it('does not dim running card during upgrade', () => {
      (sessionStore as any)._setManagedReleaseStatus('upgrading');
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'running' })} />);
      const card = screen.getByTestId('session-stat-card-test-1');
      expect(card.style.opacity).not.toBe('0.6');
    });

    it.each([null, 'current'] as const)('allows a stopped card when managed release status is %s', (managedStatus) => {
      (sessionStore as any)._setManagedReleaseStatus(managedStatus);
      render(() => <SessionStatCard {...defaultProps} session={createSession({ status: 'stopped' })} />);
      const card = screen.getByTestId('session-stat-card-test-1');
      expect(card.style.opacity).not.toBe('0.6');
      expect(screen.getByTestId('session-stat-card-test-1-select')).toBeInTheDocument();
    });
  });
});
