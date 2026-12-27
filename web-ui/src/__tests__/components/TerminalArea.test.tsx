import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@solidjs/testing-library';
import { createRoot, createSignal, flush } from 'solid-js';

const terminalLifecycle = vi.hoisted(() => ({
  unmounted: [] as string[],
}));

// Mock child components
vi.mock('../../components/Terminal', async () => {
  const { onCleanup } = await import('solid-js');
  return {
    default: (props: any) => {
      const key = `${props.sessionId}:${props.terminalId}`;
      onCleanup(() => terminalLifecycle.unmounted.push(key));
      return (
        <div
          data-testid={`terminal-${props.sessionId}-${props.terminalId}`}
          data-visible={String(props.visible ?? props.active)}
          data-focused={String(props.focused ?? props.active)}
          data-connect={String(props.connect ?? props.active)}
          onTouchEnd={(event) => {
            event.stopPropagation();
            props.onActivate?.();
          }}
        />
      );
    },
  };
});

vi.mock('../../components/TerminalTabs', () => ({
  default: (props: any) => <div data-testid="terminal-tabs" data-session={props.sessionId} />
}));

vi.mock('../../components/TilingButton', () => ({
  default: () => <div data-testid="tiling-button" />
}));

vi.mock('../../components/TilingOverlay', () => ({
  default: () => <div data-testid="tiling-overlay" />
}));

vi.mock('../../components/TiledTerminalContainer', () => ({
  default: (props: any) => (
    <div data-testid="tiled-container">
      {(props.tabOrder || []).map((tabId: string, index: number) => props.renderTerminal?.(tabId, index))}
    </div>
  )
}));

vi.mock('../../components/FloatingTerminalButtons', () => ({
  default: () => <div data-testid="floating-buttons" />
}));

vi.mock('../../components/InitProgress', () => ({
  default: (props: { onOpen: () => void; openReady?: boolean }) => <div data-testid="init-progress">
    {props.openReady !== false && <button onClick={props.onOpen}>Open</button>}
  </div>
}));

vi.mock('../../components/Dashboard', () => ({
  default: (_props: any) => <div data-testid="dashboard" />
}));

vi.mock('../../lib/session-utils', () => ({
  generateSessionName: vi.fn(() => 'New Session'),
}));

let mockSessions: any[] = [];
let mockActiveSessionId: string | null = null;
let mockVisiblePanes: any[] = [];
let mockFocusedPaneId: string | null = null;
let mockWorkspaceLayout = 'tabbed';
let readWorkspaceVersion = () => 0;
let bumpWorkspaceVersion = () => {};

vi.mock('../../stores/terminal-workspace', () => ({
  terminalWorkspaceStore: {
    getVisiblePanes: vi.fn(() => { readWorkspaceVersion(); return mockVisiblePanes; }),
    getFocusedPaneId: vi.fn(() => { readWorkspaceVersion(); return mockFocusedPaneId; }),
    getLayout: vi.fn(() => { readWorkspaceVersion(); return mockWorkspaceLayout; }),
    isTerminalSession: vi.fn((session: any) => session != null && session.workspace !== 'vscode'),
    setDashboardWorkspace: vi.fn(),
    setSingleSessionWorkspace: vi.fn(),
    setFocusedPane: vi.fn(),
  },
}));

let terminalConnected = (_sessionId: string, _terminalId: string) => false;
vi.mock('../../stores/terminal', () => ({ terminalStore: { isConnected: (sessionId: string, terminalId: string) => terminalConnected(sessionId, terminalId) } }));

vi.mock('../../stores/session', () => ({
  sessionStore: {
    get sessions() { readWorkspaceVersion(); return mockSessions; },
    get activeSessionId() { readWorkspaceVersion(); return mockActiveSessionId; },
    getActiveSession: vi.fn(() => {
      readWorkspaceVersion();
      if (!mockActiveSessionId) return null;
      return mockSessions.find((s: any) => s.id === mockActiveSessionId) || null;
    }),
    isSessionInitializing: vi.fn(() => false),
    getInitProgressForSession: vi.fn(() => null),
    getTerminalsForSession: vi.fn(() => null),
    getTilingForSession: vi.fn(() => null),
    getTabOrder: vi.fn(() => []),
  },
}));

import TerminalArea from '../../components/TerminalArea';
import { createMigrationRetry } from '../../components/MigrationRetryNotice';
import { terminalWorkspaceStore } from '../../stores/terminal-workspace';
import { sessionStore } from '../../stores/session';

// REQ-TERM-017: MultiView Pane Focus and Input Routing
describe('TerminalArea', () => {
  let migrationRetry: ReturnType<typeof createMigrationRetry>;
  let disposeMigrationRetry: () => void;
  const defaultProps = {
    get migrationRetry() { return migrationRetry; },
    showTerminal: false,
    showTilingOverlay: false,
    onTilingButtonClick: vi.fn(),
    onSelectTilingLayout: vi.fn(),
    onCloseTilingOverlay: vi.fn(),
    onTileClick: vi.fn(),
    onOpenSessionById: vi.fn(),
    onStartSession: vi.fn(),
    onOpenVscodeSession: vi.fn(),
    onStopSession: vi.fn(),
    onDeleteSession: vi.fn(),
    onCreateSession: vi.fn(),
    onTerminalError: vi.fn(),
    error: null,
    onDismissError: vi.fn(),
    viewState: 'dashboard' as const,
  };

  beforeEach(() => {
    migrationRetry = createRoot(dispose => {
      disposeMigrationRetry = dispose;
      return createMigrationRetry();
    });
    vi.clearAllMocks();
    mockSessions = [];
    mockActiveSessionId = null;
    mockVisiblePanes = [];
    mockFocusedPaneId = null;
    mockWorkspaceLayout = 'tabbed';
    terminalLifecycle.unmounted = [];
    vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
    vi.mocked(sessionStore.getInitProgressForSession).mockReturnValue(null);
    terminalConnected = () => false;
    vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue(null);
    vi.mocked(sessionStore.getTilingForSession).mockReturnValue(null);
    vi.mocked(sessionStore.getTabOrder).mockReturnValue([]);
    const [workspaceVersion, setWorkspaceVersion] = createSignal(0);
    readWorkspaceVersion = workspaceVersion;
    bumpWorkspaceVersion = () => setWorkspaceVersion((value) => value + 1);
  });

  afterEach(() => {
    cleanup();
    disposeMigrationRetry();
  });

  it('renders the layout-main container', () => {
    const { container } = render(() => <TerminalArea {...defaultProps} />);

    expect(container.querySelector('.layout-main')).toBeInTheDocument();
  });

  it('keeps the standard startup screen until Open reveals Chat, without mounting a native terminal', async () => {
    const id = 'abcdefgh1234';
    mockSessions = [{ id, name: 'Pi workspace', status: 'running', workspace: 'terminal' }];
    mockActiveSessionId = id;
    mockVisiblePanes = [{ sessionId: id, terminalId: '1' }];
    const [initializing, setInitializing] = createSignal(true);
    vi.mocked(sessionStore.isSessionInitializing).mockImplementation(initializing);
    const open = vi.fn(() => setInitializing(false));
    const [ready, setReady] = createSignal(false);
    const [question, setQuestion] = createSignal(false);
    render(() => <TerminalArea {...defaultProps} showTerminal showPiWebPanel viewState="terminal"
      piWebOpenReady={ready()} piWebShowDuringStartup={question()}
      piWebPanel={<div>Pi Chat frame</div>} onOpenSessionById={open} />);

    const frame = screen.getByText('Pi Chat frame');
    expect(screen.getByTestId('init-progress')).toBeVisible();
    expect(frame).not.toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
    expect(screen.queryByTestId(`terminal-${id}-1`)).not.toBeInTheDocument();
    flush(() => setQuestion(true));
    expect(frame).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
    flush(() => setQuestion(false));
    expect(frame).not.toBeVisible();
    flush(() => setReady(true));
    await fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(open).toHaveBeenCalledWith(id);
    expect(screen.getByText('Pi Chat frame')).toBe(frame);
    expect(frame).toBeVisible();
    expect(screen.queryByTestId(`terminal-${id}-1`)).not.toBeInTheDocument();
  });

  it('attaches Code behind Vibe and reveals the same prepared pane', () => {
    const id = 'abcdefgh1234';
    mockSessions = [{ id, status: 'running', workspace: 'terminal' }];
    mockActiveSessionId = id;
    mockVisiblePanes = [{ id: `${id}:1`, source: 'session', sessionId: id, terminalId: '1' }];
    const [chat, showChat] = createSignal(true);
    render(() => <TerminalArea {...defaultProps} showTerminal showPiWebPanel={chat()} prepareNativeTerminal={chat()}
      codeAttachment={{ terminalId: '1', onAttached: () => {} }} viewState="terminal" piWebPanel={<div>Pi Chat frame</div>} />);
    const terminal = screen.getByTestId(`terminal-${id}-1`);
    expect(screen.getByText('Pi Chat frame')).toBeVisible();
    expect(terminal).not.toBeVisible();
    expect(terminal).toHaveAttribute('data-connect', 'true');
    expect(terminal).toHaveAttribute('data-focused', 'false');
    flush(() => showChat(false));
    expect(screen.getByTestId(`terminal-${id}-1`)).toBe(terminal);
    expect(terminal).toBeVisible();
    expect(screen.queryByText('Pi Chat frame')).not.toBeInTheDocument();
  });

  it('prepares Vibe invisibly until the stock view is ready to replace Code', () => {
    const id = 'abcdefgh1234';
    mockSessions = [{ id, status: 'running', workspace: 'terminal' }];
    mockActiveSessionId = id;
    mockVisiblePanes = [{ id: `${id}:1`, source: 'session', sessionId: id, terminalId: '1' }];
    const [chat, showChat] = createSignal(false);
    render(() => <TerminalArea {...defaultProps} showTerminal showPiWebPanel={chat()} preparePiWebPanel={!chat()}
      viewState="terminal" piWebPanel={<div>Pi Chat frame</div>} />);
    const frame = screen.getByText('Pi Chat frame');
    expect(frame).not.toBeVisible();
    expect(screen.getByTestId(`terminal-${id}-1`)).toBeVisible();
    flush(() => showChat(true));
    expect(screen.getByText('Pi Chat frame')).toBe(frame);
    expect(frame).toBeVisible();
    expect(screen.queryByTestId(`terminal-${id}-1`)).not.toBeInTheDocument();
  });

  it('shows Dashboard when showTerminal is false', () => {
    render(() => <TerminalArea {...defaultProps} showTerminal={false} />);

    expect(screen.getByTestId('dashboard')).toBeInTheDocument();
  });

  it('hides terminal container when showTerminal is false', () => {
    const { container } = render(() => <TerminalArea {...defaultProps} showTerminal={false} />);

    const terminalContainer = container.querySelector('.layout-terminal-container');
    expect(terminalContainer).toBeInTheDocument();
    expect((terminalContainer as HTMLElement).style.display).toBe('none');
  });

  it('keeps Dashboard mounted while a VS Code session initializes', () => {
    mockSessions = [{ id: 'vscode-a', name: 'VS Code', status: 'initializing', workspace: 'vscode' }];
    vi.mocked(sessionStore.isSessionInitializing).mockImplementation((id) => id === 'vscode-a');

    render(() => <TerminalArea {...defaultProps} showTerminal={false} />);

    expect(screen.getByTestId('dashboard')).toBeInTheDocument();
  });

  it.each(['initializing', 'starting', 'running'] as const)(
    'REQ-SESSION-037: renders the selected dashboard while a %s terminal retains startup progress', status => {
      mockSessions = [{ id: 'terminal-a', name: 'Terminal', status, workspace: 'terminal' }];
      vi.mocked(sessionStore.isSessionInitializing).mockImplementation(id => id === 'terminal-a');
      render(() => <TerminalArea {...defaultProps} showTerminal={false} />);
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    },
  );

  it('REQ-SESSION-037: another initializing session cannot hide the dashboard as background startup completes or fails', () => {
    mockSessions = [{ id: 'background', name: 'Background', status: 'initializing', workspace: 'terminal' }];
    vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(true);
    render(() => <TerminalArea {...defaultProps} showTerminal={false} />);
    expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    for (const status of ['running', 'error']) {
      mockSessions = [{ ...mockSessions[0], status }];
      bumpWorkspaceVersion();
      expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    }
  });

  it('shows error banner when error prop is provided', () => {
    render(() => <TerminalArea {...defaultProps} error="Something went wrong" />);

    const errorDiv = document.querySelector('.layout-error');
    expect(errorDiv).toBeInTheDocument();
    expect(errorDiv?.textContent).toContain('Something went wrong');
  });

  it('renders dismiss button in error banner', () => {
    render(() => <TerminalArea {...defaultProps} error="Error" />);

    const dismissBtn = document.querySelector('.layout-error button');
    expect(dismissBtn).toBeInTheDocument();
    expect(dismissBtn?.textContent).toBe('Dismiss');
  });

  it('does not show error banner when error is null', () => {
    render(() => <TerminalArea {...defaultProps} error={null} />);

    expect(document.querySelector('.layout-error')).not.toBeInTheDocument();
  });

  it('renders FloatingTerminalButtons', () => {
    render(() => <TerminalArea {...defaultProps} />);

    expect(screen.getByTestId('floating-buttons')).toBeInTheDocument();
  });

  it('REQ-TERM-011: renders no terminal panes on Dashboard even when sessions are running', () => {
    mockSessions = [
      { id: 'session-a', name: 'A', status: 'running' },
      { id: 'session-b', name: 'B', status: 'running' },
    ];
    mockActiveSessionId = null;
    mockVisiblePanes = [];

    render(() => <TerminalArea {...defaultProps} showTerminal={false} />);

    expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    expect(screen.queryByTestId('terminal-session-a-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('terminal-session-b-1')).not.toBeInTheDocument();
  });

  it('REQ-TERM-011: does not mount a stale visible pane while Dashboard is showing', () => {
    mockSessions = [{ id: 'session-a', name: 'A', status: 'running' }];
    mockActiveSessionId = 'session-a';
    mockVisiblePanes = [{ id: 'session:session-a:1', sessionId: 'session-a', terminalId: '1', source: 'session' }];
    mockFocusedPaneId = 'session:session-a:1';

    render(() => <TerminalArea {...defaultProps} showTerminal={false} />);

    expect(screen.getByTestId('dashboard')).toBeInTheDocument();
    expect(screen.queryByTestId('terminal-session-a-1')).not.toBeInTheDocument();
  });

  it('REQ-TERM-012: does not clear a pending MultiView workspace before the terminal transition renders it', () => {
    mockSessions = [
      { id: 'session-a', name: 'A', status: 'running' },
      { id: 'session-b', name: 'B', status: 'running' },
    ];
    mockActiveSessionId = null;
    mockVisiblePanes = [
      { id: 'multiview:session-a:1', sessionId: 'session-a', terminalId: '1', source: 'multiview' },
      { id: 'multiview:session-b:1', sessionId: 'session-b', terminalId: '1', source: 'multiview' },
    ];

    render(() => <TerminalArea {...defaultProps} showTerminal={false} />);

    expect(terminalWorkspaceStore.setDashboardWorkspace).not.toHaveBeenCalled();
    expect(screen.queryByTestId('terminal-session-a-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('terminal-session-b-1')).not.toBeInTheDocument();
  });

  it('REQ-TERM-011: renders only the visible single-session workspace pane', () => {
    mockSessions = [
      { id: 'session-a', name: 'A', status: 'running' },
      { id: 'session-b', name: 'B', status: 'running' },
    ];
    mockActiveSessionId = 'session-a';
    mockVisiblePanes = [{ id: 'session:session-a:1', sessionId: 'session-a', terminalId: '1', source: 'session' }];
    mockFocusedPaneId = 'session:session-a:1';

    render(() => <TerminalArea {...defaultProps} showTerminal viewState="terminal" />);

    const visibleTerminal = screen.getByTestId('terminal-session-a-1');
    expect(visibleTerminal).toHaveAttribute('data-connect', 'true');
    expect(visibleTerminal).toHaveAttribute('data-focused', 'true');
    expect(screen.queryByTestId('terminal-session-b-1')).not.toBeInTheDocument();
  });

  it('REQ-TERM-012: renders one connected terminal pane for each visible MultiView member', () => {
    mockSessions = [
      { id: 'session-a', name: 'A', status: 'running' },
      { id: 'session-b', name: 'B', status: 'running' },
      { id: 'session-c', name: 'C', status: 'running' },
    ];
    mockActiveSessionId = null;
    mockVisiblePanes = [
      { id: 'multiview:session-a:1', sessionId: 'session-a', terminalId: '1', source: 'multiview' },
      { id: 'multiview:session-b:1', sessionId: 'session-b', terminalId: '1', source: 'multiview' },
    ];
    mockFocusedPaneId = 'multiview:session-b:1';
    mockWorkspaceLayout = '2-split';

    render(() => <TerminalArea {...defaultProps} showTerminal viewState="terminal" />);

    const paneA = screen.getByTestId('terminal-session-a-1');
    const paneB = screen.getByTestId('terminal-session-b-1');
    expect(paneA).toHaveAttribute('data-connect', 'true');
    expect(paneA).toHaveAttribute('data-focused', 'false');
    expect(paneB).toHaveAttribute('data-connect', 'true');
    expect(paneB).toHaveAttribute('data-focused', 'true');
    expect(screen.queryByTestId('terminal-session-c-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('terminal-tabs')).not.toBeInTheDocument();
  });

  it('renders classic tabs and tiling controls', () => {
    mockSessions = [{ id: 'classic-a', name: 'Classic', status: 'running', terminalMode: 'classic' }];
    mockActiveSessionId = 'classic-a';
    mockVisiblePanes = [{ id: 'session:classic-a:1', sessionId: 'classic-a', terminalId: '1', source: 'session' }];
    mockFocusedPaneId = 'session:classic-a:1';
    vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
      tabs: [
        { id: '1', createdAt: 'now' },
        { id: '2', createdAt: 'now' },
      ],
      activeTabId: '1',
      tabOrder: ['1', '2'],
      tiling: { enabled: false, layout: 'tabbed' },
    });
    vi.mocked(sessionStore.getTilingForSession).mockReturnValue({ enabled: false, layout: 'tabbed' });
    vi.mocked(sessionStore.getTabOrder).mockReturnValue(['1', '2']);

    render(() => <TerminalArea {...defaultProps} showTerminal={true} viewState="terminal" />);

    expect(screen.getByTestId('terminal-tabs')).toBeInTheDocument();
    expect(screen.getByTestId('tiling-button')).toBeInTheDocument();
    expect(screen.getByTestId('terminal-classic-a-1')).toBeInTheDocument();
  });

  it('renders one Herdr surface without classic tabs or tiling controls', () => {
    mockSessions = [{ id: 'herdr-a', name: 'Herdr', status: 'running', terminalMode: 'herdr' }];
    mockActiveSessionId = 'herdr-a';
    mockVisiblePanes = [{ id: 'session:herdr-a:1', sessionId: 'herdr-a', terminalId: '1', source: 'session' }];
    mockFocusedPaneId = 'session:herdr-a:1';
    vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
      tabs: [{ id: '1', createdAt: 'now' }],
      activeTabId: '1',
      tabOrder: ['1'],
      tiling: { enabled: false, layout: 'tabbed' },
    });

    render(() => <TerminalArea {...defaultProps} showTerminal={true} viewState="terminal" />);

    expect(screen.getByTestId('terminal-herdr-a-1')).toBeInTheDocument();
    expect(screen.queryByTestId('terminal-tabs')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tiling-button')).not.toBeInTheDocument();
  });

  it('keeps tiled startup progress visible until the primary question is connected', () => {
    mockSessions = [{ id: 'pi-a', name: 'Pi Code', status: 'starting' }];
    mockActiveSessionId = 'pi-a';
    vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(true);
    vi.mocked(sessionStore.getInitProgressForSession).mockReturnValue({ stage: 'mounting', terminalStartupQuestion: true } as any);
    vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({ activeTabId: '1', tabs: [{ id: '1' }, { id: '2' }] } as any);
    vi.mocked(sessionStore.getTilingForSession).mockReturnValue({ enabled: true, layout: '2-split' });
    vi.mocked(sessionStore.getTabOrder).mockReturnValue(['1', '2']);
    const [connected, setConnected] = createSignal<string[]>([]);
    terminalConnected = (sessionId, terminalId) => connected().includes(`${sessionId}:${terminalId}`);
    render(() => <TerminalArea {...defaultProps} showTerminal viewState="terminal" />);
    const progress = screen.getByTestId('init-progress');
    expect(progress).toBeVisible();
    flush(() => setConnected(['pi-a:2', 'other:1']));
    expect(progress).toBeVisible();
    flush(() => setConnected(['pi-a:1', 'pi-a:2', 'other:1']));
    expect(progress).not.toBeVisible();
    flush(() => setConnected(['pi-a:2', 'other:1']));
    expect(progress).toBeVisible();
  });

  it('does not give a VS Code active session terminal workspace or WebSocket ownership', () => {
    mockSessions = [{ id: 'vscode-a', name: 'VS Code', status: 'running', workspace: 'vscode' }];
    mockActiveSessionId = 'vscode-a';
    mockVisiblePanes = [
      { id: 'session:vscode-a:1', sessionId: 'vscode-a', terminalId: '1', source: 'session' },
    ];
    vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
      activeTabId: '1',
      tabs: [{ id: '1' }],
    } as any);
    vi.mocked(sessionStore.getTilingForSession).mockReturnValue({ enabled: true, layout: '2-split' });
    vi.mocked(sessionStore.getTabOrder).mockReturnValue(['1']);

    render(() => <TerminalArea {...defaultProps} showTerminal viewState="terminal" />);

    expect(terminalWorkspaceStore.setSingleSessionWorkspace).not.toHaveBeenCalled();
    expect(screen.queryByTestId('terminal-tabs')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tiling-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tiled-container')).not.toBeInTheDocument();
    expect(screen.queryByTestId('terminal-vscode-a-1')).not.toBeInTheDocument();
    expect(document.querySelector('[data-connect="true"]')).not.toBeInTheDocument();
  });

  it('filters stale VS Code MultiView panes before Terminal connection ownership', () => {
    mockSessions = [
      { id: 'terminal-a', name: 'Terminal', status: 'running', workspace: 'terminal' },
      { id: 'vscode-a', name: 'VS Code', status: 'running', workspace: 'vscode' },
    ];
    mockVisiblePanes = [
      { id: 'multiview:terminal-a:1', sessionId: 'terminal-a', terminalId: '1', source: 'multiview' },
      { id: 'multiview:vscode-a:1', sessionId: 'vscode-a', terminalId: '1', source: 'multiview' },
    ];
    mockFocusedPaneId = 'multiview:terminal-a:1';
    mockWorkspaceLayout = '2-split';

    render(() => <TerminalArea {...defaultProps} showTerminal viewState="terminal" />);

    expect(screen.getByTestId('terminal-terminal-a-1')).toHaveAttribute('data-connect', 'true');
    expect(screen.queryByTestId('terminal-vscode-a-1')).not.toBeInTheDocument();
    expect(document.querySelectorAll('[data-connect="true"]')).toHaveLength(1);
  });

  it('REQ-SESSION-012 AC3 / TERM-045 AC5: retains the same rendered panes through unreachable and recovery', async () => {
    mockSessions = [
      { id: 'session-a', name: 'A', status: 'running', generation: 2, revision: 4 },
      { id: 'session-b', name: 'B', status: 'running', generation: 1, revision: 3 },
    ];
    mockVisiblePanes = [
      { id: 'multiview:session-a:1', sessionId: 'session-a', terminalId: '1', source: 'multiview' },
      { id: 'multiview:session-b:1', sessionId: 'session-b', terminalId: '1', source: 'multiview' },
    ];
    mockFocusedPaneId = 'multiview:session-a:1';
    mockWorkspaceLayout = '2-split';
    render(() => <TerminalArea {...defaultProps} showTerminal viewState="terminal" />);
    const a = screen.getByTestId('terminal-session-a-1');
    const b = screen.getByTestId('terminal-session-b-1');
    for (const [status, revision] of [['unreachable', 5], ['running', 6]] as const) {
      mockSessions = mockSessions.map(session => session.id === 'session-a' ? { ...session, status, revision } : session);
      bumpWorkspaceVersion();
      await waitFor(() => {
        expect(screen.getByTestId('terminal-session-a-1')).toBe(a);
        expect(screen.getByTestId('terminal-session-b-1')).toBe(b);
        expect(a).toHaveAttribute('data-focused', 'true');
        expect(b).toHaveAttribute('data-focused', 'false');
        expect(a).toHaveAttribute('data-visible', 'true');
        expect(b).toHaveAttribute('data-visible', 'true');
        expect(a).toHaveAttribute('data-connect', 'true');
        expect(b).toHaveAttribute('data-connect', 'true');
      });
    }
  });

  it('REQ-TERM-012: changes MultiView pane focus without remounting terminal panes / REQ-TERM-017', async () => {
    mockSessions = [
      { id: 'session-a', name: 'A', status: 'running' },
      { id: 'session-b', name: 'B', status: 'running' },
    ];
    mockActiveSessionId = null;
    mockVisiblePanes = [
      { id: 'multiview:session-a:1', sessionId: 'session-a', terminalId: '1', source: 'multiview' },
      { id: 'multiview:session-b:1', sessionId: 'session-b', terminalId: '1', source: 'multiview' },
    ];
    mockFocusedPaneId = 'multiview:session-a:1';
    mockWorkspaceLayout = '2-split';

    render(() => <TerminalArea {...defaultProps} showTerminal viewState="terminal" />);

    expect(screen.getByTestId('terminal-session-a-1')).toHaveAttribute('data-focused', 'true');
    expect(screen.getByTestId('terminal-session-b-1')).toHaveAttribute('data-focused', 'false');

    terminalLifecycle.unmounted = [];
    mockFocusedPaneId = 'multiview:session-b:1';
    bumpWorkspaceVersion();

    await waitFor(() => expect(screen.getByTestId('terminal-session-b-1')).toHaveAttribute('data-focused', 'true'));
    expect(screen.getByTestId('terminal-session-a-1')).toHaveAttribute('data-focused', 'false');
    expect(terminalLifecycle.unmounted).toEqual([]);
  });

  it('REQ-TERM-017: routes direct terminal touch activation to MultiView pane focus', () => {
    mockSessions = [
      { id: 'session-a', name: 'A', status: 'running', terminalMode: 'herdr' },
      { id: 'session-b', name: 'B', status: 'running', terminalMode: 'herdr' },
    ];
    mockVisiblePanes = [
      { id: 'multiview:session-a:1', sessionId: 'session-a', terminalId: '1', source: 'multiview' },
      { id: 'multiview:session-b:1', sessionId: 'session-b', terminalId: '1', source: 'multiview' },
    ];
    mockFocusedPaneId = 'multiview:session-a:1';
    mockWorkspaceLayout = '2-split';

    render(() => <TerminalArea {...defaultProps} showTerminal viewState="terminal" />);

    screen.getByTestId('terminal-session-b-1').dispatchEvent(new TouchEvent('touchend', { bubbles: true }));

    expect(terminalWorkspaceStore.setFocusedPane).toHaveBeenCalledWith('multiview:session-b:1');
  });

  it('REQ-TERM-012: renders the MultiView terminal id tracked by the visible workspace', () => {
    mockSessions = [
      { id: 'session-a', name: 'A', status: 'running' },
      { id: 'session-b', name: 'B', status: 'running' },
    ];
    mockActiveSessionId = null;
    mockVisiblePanes = [
      { id: 'multiview:session-a:2', sessionId: 'session-a', terminalId: '2', source: 'multiview' },
      { id: 'multiview:session-b:1', sessionId: 'session-b', terminalId: '1', source: 'multiview' },
    ];
    mockFocusedPaneId = 'multiview:session-a:2';
    mockWorkspaceLayout = '2-split';
    vi.mocked(sessionStore.getTerminalsForSession).mockReturnValue({
      activeTabId: '3',
      tabs: [
        { id: '1', label: 'One', manual: false },
        { id: '2', label: 'Two', manual: true },
        { id: '3', label: 'Three', manual: true },
      ],
    } as any);

    render(() => <TerminalArea {...defaultProps} showTerminal viewState="terminal" />);

    expect(screen.getByTestId('terminal-session-a-2')).toHaveAttribute('data-focused', 'true');
    expect(screen.queryByTestId('terminal-session-a-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('terminal-session-a-3')).not.toBeInTheDocument();
  });

  it('REQ-TERM-011: tears down the old single-session terminal when the visible pane key changes', async () => {
    mockSessions = [
      { id: 'session-a', name: 'A', status: 'running' },
      { id: 'session-b', name: 'B', status: 'running' },
    ];
    mockActiveSessionId = 'session-a';
    mockVisiblePanes = [{ id: 'session:session-a:1', sessionId: 'session-a', terminalId: '1', source: 'session' }];
    mockFocusedPaneId = 'session:session-a:1';

    render(() => <TerminalArea {...defaultProps} showTerminal viewState="terminal" />);
    expect(screen.getByTestId('terminal-session-a-1')).toHaveAttribute('data-connect', 'true');

    terminalLifecycle.unmounted = [];
    mockActiveSessionId = 'session-b';
    mockVisiblePanes = [{ id: 'session:session-b:1', sessionId: 'session-b', terminalId: '1', source: 'session' }];
    mockFocusedPaneId = 'session:session-b:1';
    bumpWorkspaceVersion();

    await waitFor(() => expect(screen.getByTestId('terminal-session-b-1')).toHaveAttribute('data-connect', 'true'));
    expect(screen.queryByTestId('terminal-session-a-1')).not.toBeInTheDocument();
    expect(terminalLifecycle.unmounted).toContain('session-a:1');
  });
});
