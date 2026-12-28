import { visibleSteps } from '../../lib/guided-tours/targets';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@solidjs/testing-library';
import { createSignal, flush, Show } from 'solid-js';
import Terminal from '../../components/Terminal';
import TerminalArea from '../../components/TerminalArea';
import { createMigrationRetry } from '../../components/MigrationRetryNotice';
import { terminalStore } from '../../stores/terminal';
import { sessionStore } from '../../stores/session';
import type { SessionWithStatus, TerminalConnectionState } from '../../types';
import { isTouchDevice } from '../../lib/mobile';
import { focusMobileTerminal } from '../../lib/terminal-mobile-input';

// Mock xterm.js and addons
const mockTerminalInstance = {
  loadAddon: vi.fn(),
  open: vi.fn(),
  attachCustomKeyEventHandler: vi.fn(),
  onData: vi.fn(() => ({ dispose: vi.fn() })),
  write: vi.fn(),
  clear: vi.fn(),
  reset: vi.fn(),
  paste: vi.fn(),
  getSelection: vi.fn(() => ''),
  clearSelection: vi.fn(),
  scrollToBottom: vi.fn(),
  scrollLines: vi.fn(),
  onScroll: vi.fn(() => ({ dispose: vi.fn() })),
  refresh: vi.fn(),
  focus: vi.fn(),
  dispose: vi.fn(),
  cols: 80,
  rows: 24,
  buffer: {
    active: {
      length: 0,
      viewportY: 0,
      baseY: 0,
      getLine: vi.fn(() => null) as ReturnType<typeof vi.fn>,
    },
    onBufferChange: vi.fn(() => ({ dispose: vi.fn() })),
  },
  parser: {
    registerCsiHandler: vi.fn(() => ({ dispose: vi.fn() })),
    registerOscHandler: vi.fn(() => ({ dispose: vi.fn() })),
  },
  registerLinkProvider: vi.fn(() => ({ dispose: vi.fn() })),
  _core: {} as {
    _bufferService?: { scrollLines: ReturnType<typeof vi.fn> };
    _viewport?: { scrollToLine: ReturnType<typeof vi.fn> };
  },
};

// MOCK-DRIFT RISK: Terminal constructor returns a static mock. Real @xterm/xterm Terminal
// creates a full emulator with DOM rendering, buffer management, input handling, and
// CSI/OSC parsing. This mock only stubs the API surface used by useTerminal and the
// Terminal component — any new xterm API usage requires updating this mock.
vi.mock('@xterm/xterm', () => {
  const TerminalClass = vi.fn(function (this: any, options: import('@xterm/xterm').ITerminalOptions) {
    Object.assign(this, mockTerminalInstance, { options });
  }) as any;
  return { Terminal: TerminalClass };
});

// MOCK-DRIFT RISK: FitAddon.fit() is a no-op. Real FitAddon measures the container
// element to calculate cols/rows and calls terminal.resize(). Dimension-dependent
// tests must set cols/rows on mockTerminalInstance manually.
vi.mock('@xterm/addon-fit', () => {
  const FitAddonClass = vi.fn(function (this: any) {
    this.fit = vi.fn();
  }) as any;
  return { FitAddon: FitAddonClass };
});

// MOCK-DRIFT RISK: terminalStore is a shallow stub of the reactive SolidJS store.
// Real store manages WebSocket connections, reconnection logic, and per-session
// terminal instances. Methods like connect() actually open WebSockets; here they
// return a no-op cleanup function.
vi.mock('../../stores/terminal', () => ({
  terminalStore: {
    getConnectionState: vi.fn(),
    getRetryMessage: vi.fn(() => null),
    getTerminal: vi.fn(),
    setTerminal: vi.fn(),
    connect: vi.fn(() => vi.fn()),
    disconnect: vi.fn(),
    resize: vi.fn(),
    claimResizeAuthority: vi.fn(),
    clearPendingResizeAuthority: vi.fn(),
    registerAgentEventCallback: vi.fn(() => vi.fn()),
    submitAgentEventDisposition: vi.fn(),
    confirmAgentEventDisplay: vi.fn(),
    // FitAddon management for layout changes
    registerFitAddon: vi.fn(),
    unregisterFitAddon: vi.fn(),
    disposeLocalTerminal: vi.fn(),
    triggerLayoutResize: vi.fn(),
    layoutChangeCounter: 0,
    startUrlDetection: vi.fn(),
    stopUrlDetection: vi.fn(),
  },
}));

// MOCK-DRIFT RISK: sessionStore is a shallow stub. Real store manages session
// lifecycle (create/start/stop/delete), init progress tracking, metrics polling,
// and terminal tab state. Only the methods consumed by the Terminal component
// are mocked here.
vi.mock('../../stores/session', () => ({
  sessionStore: {
    isSessionInitializing: vi.fn(),
    getInitProgressForSession: vi.fn(),
    getTerminalsForSession: vi.fn(() => ({ tabs: [{ id: '1', label: 'Terminal', manual: false }], activeTabId: '1' })),
  },
}));

vi.mock('../../stores/terminal-workspace', () => ({
  terminalWorkspaceStore: {
    isTerminalSession: (session: SessionWithStatus | null) => session?.workspace === 'terminal',
    getVisiblePanes: () => [],
    getFocusedPaneId: () => null,
    setSingleSessionWorkspace: () => {},
  },
}));
vi.mock('../../components/Dashboard', () => ({ default: () => null }));
vi.mock('../../components/TerminalTabs', () => ({ default: () => null }));
vi.mock('../../components/TilingButton', () => ({ default: () => null }));
vi.mock('../../components/FloatingTerminalButtons', () => ({ default: () => null }));

// MOCK-DRIFT RISK: InitProgress is replaced with a trivial div. Real component
// renders a multi-stage progress overlay with animations, stage timings, and
// detail rows. Tests that depend on InitProgress internals should use the real
// component or a more detailed mock.
vi.mock('../../components/InitProgress', () => ({
  default: (props: { sessionName: string; progress?: { stage: string; message?: string }; connectingTerminal?: string; onOpen?: () => void }) => (
    <div data-testid="init-progress">
      Init Progress: {props.sessionName}
      <Show when={props.connectingTerminal || props.progress?.message}><p>{props.connectingTerminal || props.progress?.message}</p></Show>
      <Show when={props.progress?.stage === 'ready' && !props.connectingTerminal}>
        <button type="button" data-testid="init-progress-open-btn" onClick={props.onOpen}>Open</button>
      </Show>
    </div>
  ),
}));

// MOCK-DRIFT RISK: mobile module is stubbed to return desktop defaults.
// Tests that need touch behavior must override isTouchDevice per-test.
vi.mock('../../lib/mobile', () => ({
  isTouchDevice: vi.fn(() => false),
  isIOSDevice: vi.fn(() => false),
  isVirtualKeyboardOpen: vi.fn(() => false),
  getKeyboardHeight: vi.fn(() => 0),
  enableVirtualKeyboardOverlay: vi.fn(),
  disableVirtualKeyboardOverlay: vi.fn(),
  resetKeyboardStateIfStale: vi.fn(),
  forceResetKeyboardState: vi.fn(),
  isFocusOnTerminalInput: vi.fn(() => false),
  isSamsungBrowser: false,
}));

vi.mock('../../lib/touch-gestures', () => ({
  attachSwipeGestures: vi.fn(() => vi.fn()),
}));

vi.mock('../../lib/terminal-mobile-input', () => ({
  focusMobileTerminal: vi.fn(),
  setupMobileInput: vi.fn(() => vi.fn()),
}));

vi.mock('../../lib/terminal-link-provider', () => ({
  registerMultiLineLinkProvider: vi.fn(),
}));

describe('Terminal Component', () => {
  const defaultProps = {
    sessionId: 'test-session-123',
    terminalId: '1',
    sessionName: 'Test Session',
    active: true,
  };

  beforeEach(() => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    vi.clearAllMocks();
    // Default mock return values
    vi.mocked(terminalStore.getConnectionState).mockReturnValue('disconnected');
    vi.mocked(terminalStore.getRetryMessage).mockReturnValue(null);
    vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
    vi.mocked(sessionStore.getInitProgressForSession).mockReturnValue(null);
    mockTerminalInstance._core = {};
  });

  afterEach(() => {
    vi.mocked(document.hasFocus).mockRestore();
    cleanup();
  });

  it('REQ-TERM-016: only the primary Classic Pi terminal has a transparent base', () => {
    const terminals = new Map<string, import('@xterm/xterm').Terminal>();
    vi.mocked(terminalStore.setTerminal).mockImplementation((_session, id, terminal) => { terminals.set(id, terminal); });
    try {
      render(() => <>
        <Terminal {...defaultProps} agentType="pi" />
        <Terminal {...defaultProps} agentType="pi" terminalId="2" />
      </>);
      const panes = document.querySelectorAll<HTMLElement>('.terminal-container');
      expect(panes[0].style.backgroundColor).toBe('transparent');
      expect(panes[1].style.backgroundColor).not.toBe('transparent');
      const pi = terminals.get('1')!.options;
      expect(pi.allowTransparency).toBe(true);
      expect(pi.theme?.background).toBe('#00000000');
      for (const color of [pi.theme?.foreground, pi.theme?.cursor, pi.theme?.selectionBackground, pi.theme?.black]) {
        expect(color).toMatch(/^#[0-9a-f]{6}$/i);
      }
      expect(terminals.get('2')!.options.theme?.background).not.toBe('#00000000');
    } finally {
      vi.mocked(terminalStore.setTerminal).mockReset();
    }
  });

  it('keeps the prepared tiled socket through Code reveal and retires it on workspace change', async () => {
    const { terminalStore: transport } = await vi.importActual<typeof import('../../stores/terminal')>('../../stores/terminal');
    const store = { ...terminalStore };
    const sessions = ['abcdef0123456789', 'fedcba9876543210'].map(id => ({
      id, name: id, generation: 1, status: 'running', workspace: 'terminal',
      createdAt: '2026-01-01', lastAccessedAt: '2026-01-01',
    } satisfies SessionWithStatus));
    const [session, setSession] = createSignal(sessions[0]);
    const [revealed, reveal] = createSignal(false);
    const [activeTabId, setTab] = createSignal('3');
    const [error, setError] = createSignal<string | null>(null);
    const sessionProps = {
      sessions,
      getActiveSession: session,
      get activeSessionId() { return session().id; },
      getTilingForSession: () => ({ enabled: true, layout: '2-split' as const }),
      getTabOrder: () => ['1', '2', '3'],
      getTerminalsForSession: () => ({
        activeTabId: activeTabId(), tabs: ['1', '2', '3'].map(id => ({ id, createdAt: '2026-01-01' })),
      }),
    };
    const OriginalWebSocket = globalThis.WebSocket;
    class Socket extends OriginalWebSocket {
      readonly sent: string[] = [];
      constructor(readonly url: string) { super(url); sockets.push(this); }
      send(data: string) { this.sent.push(data); }
    }
    const sockets: Socket[] = [];
    const forTab = (id: string, tab: string) => sockets.filter(socket => new URL(socket.url).pathname === `/api/terminal/${id}-${tab}/ws`);
    const noop = () => {};
    Object.assign(terminalStore, Object.fromEntries(Object.keys(store).filter(key => key !== 'layoutChangeCounter')
      .map(key => [key, transport[key as keyof typeof transport]])));
    const originalSessionProps = Object.getOwnPropertyDescriptors(sessionStore);
    Object.defineProperties(sessionStore, Object.getOwnPropertyDescriptors(sessionProps));
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', Socket);
    try {
      render(() => <TerminalArea migrationRetry={createMigrationRetry()} showTerminal viewState="terminal"
        showPiWebPanel={!revealed()} prepareNativeTerminal={!revealed()} handoffPending={!revealed()}
        codeAttachment={!revealed() ? { terminalId: '1', onAttached: () => { setTab('1'); reveal(true); } } : undefined}
        piWebPanel={<span>Vibe source</span>} showTilingOverlay={false} onTilingButtonClick={noop}
        onSelectTilingLayout={noop} onCloseTilingOverlay={noop} onTileClick={setTab}
        onOpenSessionById={noop} onStartSession={noop} onOpenVscodeSession={noop} onStopSession={noop}
        onDeleteSession={noop} onCreateSession={noop} onTerminalError={setError} error={error()} onDismissError={noop} />);
      const pane = screen.getByTestId('tiled-slot-1');
      const [prepared] = forTab(sessions[0].id, '1');
      expect(prepared).toBeDefined();
      expect(sockets).toEqual([prepared]);
      expect(pane).not.toBeVisible();
      expect(screen.getByText('Vibe source')).toBeVisible();
      await vi.advanceTimersByTimeAsync(0);
      expect(pane).toBeVisible();
      expect(pane).toHaveAttribute('data-active', 'true');
      expect(forTab(sessions[0].id, '1')).toEqual([prepared]);
      expect(prepared.readyState).toBe(WebSocket.OPEN);
      expect(prepared.sent).toContain(JSON.stringify({ type: 'focus' }));

      setSession(sessions[1]);
      await vi.advanceTimersByTimeAsync(0);
      expect(pane).not.toBeInTheDocument();
      expect(prepared.readyState).toBe(WebSocket.CLOSED);
      const currentSockets = forTab(sessions[1].id, '1');
      expect(currentSockets).toHaveLength(1);
      const [current] = currentSockets;
      expect(current.readyState).toBe(WebSocket.OPEN);

      setSession({ ...sessions[1], generation: sessions[1].generation + 1 });
      await vi.advanceTimersByTimeAsync(0);
      const nextSockets = forTab(sessions[1].id, '1');
      expect(nextSockets).toHaveLength(2);
      expect(current.readyState).toBe(WebSocket.CLOSED);
      expect(nextSockets[1].readyState).toBe(WebSocket.OPEN);
    } finally {
      cleanup();
      transport.disposeAll();
      Object.assign(terminalStore, store);
      for (const key of Object.keys(sessionProps)) {
        const original = originalSessionProps[key as keyof typeof sessionStore];
        if (original) Object.defineProperty(sessionStore, key, original);
        else Reflect.deleteProperty(sessionStore, key);
      }
      vi.stubGlobal('WebSocket', OriginalWebSocket);
      vi.useRealTimers();
    }
  });

  describe('Init Progress Overlay', () => {
    it('should show init progress overlay when session is initializing', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(true);
      vi.mocked(sessionStore.getInitProgressForSession).mockReturnValue({
        stage: 'starting',
        progress: 25,
        message: 'Starting container...',
        details: [],
      });

      render(() => <Terminal {...defaultProps} />);

      expect(screen.getByTestId('init-progress')).toBeInTheDocument();
    });

    it('should not show init progress overlay when session is not initializing', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);

      render(() => <Terminal {...defaultProps} />);

      expect(screen.queryByTestId('init-progress')).not.toBeInTheDocument();
    });

    it('should pass sessionName to InitProgress component', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(true);

      render(() => <Terminal {...defaultProps} sessionName="My Custom Session" />);

      expect(screen.getByText('Init Progress: My Custom Session')).toBeInTheDocument();
    });

    it('should use fallback sessionName when not provided', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(true);

      // Render without sessionName prop to test fallback
      render(() => (
        <Terminal
          sessionId={defaultProps.sessionId}
          terminalId={defaultProps.terminalId}
          active={defaultProps.active}
        />
      ));

      expect(screen.getByText('Init Progress: Terminal')).toBeInTheDocument();
    });
  });

  describe('Connection State Overlay', () => {
    it('should show Connecting overlay before first connection', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('connecting');

      render(() => <Terminal {...defaultProps} />);

      expect(screen.getByText('Connecting...')).toBeInTheDocument();
    });

    it('should not show connection overlay when connected', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('connected');

      render(() => <Terminal {...defaultProps} />);

      // Should not find "Connecting..." text
      expect(screen.queryByText('Connecting...')).not.toBeInTheDocument();
    });

    it('should not show connection overlay when session is initializing', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(true);
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('disconnected');

      render(() => <Terminal {...defaultProps} />);

      // Init progress overlay takes precedence
      expect(screen.getByTestId('init-progress')).toBeInTheDocument();
      // Connection overlay should not be visible (hidden by init overlay)
    });

    it('offers provider sign-in only on a connected primary agent terminal in demo mode', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
      const [connection, setConnection] = createSignal<TerminalConnectionState>('connecting');
      vi.mocked(terminalStore.getConnectionState).mockImplementation(connection);
      const box = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 500));
      try {
        render(() => <Terminal {...defaultProps} active agentType="pi" terminalId="1" />);
        const steps = (demo: boolean) => visibleSteps('code', { demo, pi: true, github: false, vscode: false });
        expect(steps(true)).toHaveLength(0);
        flush(() => setConnection('connected'));
        expect(steps(true)[0].body).toContain('/login');
        expect(steps(false)[0].body).not.toContain('/login');
        flush(() => setConnection('disconnected'));
        expect(steps(true)).toHaveLength(0);
      } finally { box.mockRestore(); }
    });

    it('should NOT show overlay after first connection (transparent reconnect via hasConnected latch)', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);

      // Use a SolidJS signal to back the mock so useTerminal's createMemo
      // tracks it and re-evaluates when the signal changes.
      const [connState, setConnState] = createSignal<TerminalConnectionState>('connecting');
      vi.mocked(terminalStore.getConnectionState).mockImplementation(() => connState());

      render(() => <Terminal {...defaultProps} />);

      // Phase 1: 'connecting' — overlay should show (hasConnected is false)
      expect(screen.getByText('Connecting...')).toBeInTheDocument();

      // Phase 2: transition to 'connected' — overlay disappears, hasConnected latches true
      flush(() => setConnState('connected'));
      expect(screen.queryByText('Connecting...')).not.toBeInTheDocument();

      // Phase 3: transition to 'disconnected' — overlay should NOT reappear
      // because hasConnected is a one-way latch (transparent reconnect)
      flush(() => setConnState('disconnected'));
      expect(screen.queryByText('Connecting...')).not.toBeInTheDocument();
    });
  });

  describe('Terminal Visibility', () => {
    it('should display terminal when active is true', () => {
      render(() => <Terminal {...defaultProps} active={true} />);

      const wrapper = document.querySelector('.terminal-wrapper');
      expect(wrapper).toHaveStyle({ visibility: 'visible' });
      expect(wrapper).toHaveStyle({ position: 'relative' });
    });

    it('reports a hidden handoff pane only when it owns the connected terminal', () => {
      const attached = vi.fn();
      const [connection, setConnection] = createSignal<TerminalConnectionState>('connected');
      vi.mocked(terminalStore.getConnectionState).mockImplementation(connection);
      vi.mocked(terminalStore.getTerminal).mockReturnValue(undefined);
      render(() => <Terminal {...defaultProps} active={false} visible={false} connect onHandoffAttached={attached} />);
      expect(attached).not.toHaveBeenCalled();
      flush(() => setConnection('connecting'));
      const calls = vi.mocked(terminalStore.connect).mock.calls;
      vi.mocked(terminalStore.getTerminal).mockReturnValue(calls[calls.length - 1]?.[2]);
      flush(() => setConnection('connected'));
      expect(attached).toHaveBeenCalled();
      vi.mocked(terminalStore.getTerminal).mockReturnValue(undefined);
    });

    it('REQ-TERM-043 AC8: exposes a native startup question without offering Open', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(true);
      const [question, setQuestion] = createSignal(false);
      vi.mocked(sessionStore.getInitProgressForSession).mockImplementation(() => ({
        stage: 'mounting', progress: 90, message: 'Preparing terminal', terminalStartupQuestion: question(),
      }));
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('connected');
      render(() => <Terminal {...defaultProps} terminalId="1" />);
      const pane = document.querySelector<HTMLElement>('.terminal-container')!;
      expect(pane).not.toBeVisible();
      flush(() => setQuestion(true));
      expect(pane).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
      flush(() => setQuestion(false));
      expect(pane).not.toBeVisible();
    });

    it('REQ-TERM-043 AC4; REQ-TERM-044 AC2: OPEN reveals and focuses the already-mounted terminal', () => {
      const [initializing, setInitializing] = createSignal(true);
      vi.mocked(sessionStore.isSessionInitializing).mockImplementation(() => initializing());
      vi.mocked(sessionStore.getInitProgressForSession).mockReturnValue({ stage: 'ready' } as any);
      const [connection, setConnection] = createSignal<TerminalConnectionState>('connecting');
      vi.mocked(terminalStore.getConnectionState).mockImplementation(connection);
      vi.mocked(terminalStore.getRetryMessage).mockImplementation(() => connection() === 'connecting' ? 'Connecting...' : null);
      mockTerminalInstance._core = {
        _bufferService: { scrollLines: vi.fn() },
        _viewport: { scrollToLine: vi.fn(() => { throw new TypeError('Viewport dimensions are unavailable'); }) },
      };

      render(() => <Terminal {...defaultProps} onInitComplete={() => setInitializing(false)} />);

      const startupContainer = document.querySelector<HTMLElement>('.terminal-container')!;
      Object.defineProperty(startupContainer, 'clientHeight', { value: 100 });
      startupContainer.tabIndex = -1;
      mockTerminalInstance.focus.mockImplementationOnce(() => startupContainer.focus());
      expect(startupContainer).not.toBeVisible();
      expect(startupContainer).not.toHaveFocus();
      expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();
      expect(screen.getByText('Connecting Terminal')).toBeVisible();

      flush(() => setConnection('connected'));
      fireEvent.click(screen.getByRole('button', { name: 'Open' }));

      expect(document.querySelector('.terminal-container')).toBe(startupContainer);
      expect(startupContainer).toBeVisible();
      expect(startupContainer).toHaveFocus();
      expect(screen.queryByText('Connecting...')).not.toBeInTheDocument();
    });

    it('REQ-TERM-043 AC6: OPEN leaves foreign-session terminal instances unchanged', () => {
      const [initializing, setInitializing] = createSignal<Record<string, boolean>>({
        [defaultProps.sessionId]: true,
        'other-session': true,
      });
      vi.mocked(sessionStore.isSessionInitializing).mockImplementation((sessionId) => initializing()[sessionId] === true);
      vi.mocked(sessionStore.getInitProgressForSession).mockReturnValue({ stage: 'ready' } as any);
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('connected');

      render(() => (
        <>
          <Terminal {...defaultProps} onInitComplete={() => setInitializing((state) => ({ ...state, [defaultProps.sessionId]: false }))} />
          <Terminal {...defaultProps} sessionId="other-session" />
        </>
      ));

      const startupContainers = [...document.querySelectorAll<HTMLElement>('.terminal-container')];
      fireEvent.click(screen.getAllByTestId('init-progress-open-btn')[0]);
      const openedContainers = [...document.querySelectorAll<HTMLElement>('.terminal-container')];

      expect(openedContainers[0]).toBe(startupContainers[0]);
      expect(openedContainers[1]).toBe(startupContainers[1]);
    });

    it('should hide terminal when active is false', () => {
      render(() => <Terminal {...defaultProps} active={false} />);

      const wrapper = document.querySelector('.terminal-wrapper');
      expect(wrapper).toHaveStyle({ visibility: 'hidden' });
      expect(wrapper).toHaveStyle({ position: 'absolute' });
    });
  });

  describe('Store Interactions', () => {
    it('should call setTerminal on mount', () => {
      render(() => <Terminal {...defaultProps} />);

      expect(terminalStore.setTerminal).toHaveBeenCalledWith(
        defaultProps.sessionId,
        defaultProps.terminalId,
        expect.any(Object)
      );
    });

    it('should get connection state with correct session and terminal IDs', () => {
      render(() => <Terminal {...defaultProps} />);

      expect(terminalStore.getConnectionState).toHaveBeenCalledWith(
        defaultProps.sessionId,
        defaultProps.terminalId
      );
    });

    it('should check session initializing state', () => {
      render(() => <Terminal {...defaultProps} />);

      expect(sessionStore.isSessionInitializing).toHaveBeenCalledWith(defaultProps.sessionId);
    });
  });

  describe('Overlay Priority', () => {
    it('should show init overlay when both init and connection would show', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(true);
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('disconnected');

      render(() => <Terminal {...defaultProps} />);

      expect(screen.getByTestId('init-progress')).toBeInTheDocument();
      // Connection overlay is hidden by init overlay (both rendered but init has higher z-index)
    });

    it('should show connection overlay when not initializing and not connected', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('disconnected');

      render(() => <Terminal {...defaultProps} />);

      expect(screen.queryByTestId('init-progress')).not.toBeInTheDocument();
      expect(screen.getByText('Connecting...')).toBeInTheDocument();
    });

    it('should show no overlays when connected', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('connected');

      render(() => <Terminal {...defaultProps} terminalId="1" />);

      expect(screen.queryByTestId('init-progress')).not.toBeInTheDocument();
      expect(screen.queryByText('Connecting...')).not.toBeInTheDocument();
    });
  });

  describe('Connection Spinner', () => {
    it('should render spinner when showing connection status', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('connecting');

      render(() => <Terminal {...defaultProps} />);

      expect(document.querySelector('.terminal-connection-spinner')).toBeInTheDocument();
    });

    it('should not render spinner when connected', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('connected');

      render(() => <Terminal {...defaultProps} terminalId="1" />);

      expect(document.querySelector('.terminal-connection-spinner')).not.toBeInTheDocument();
    });
  });

  describe('Mobile Touch Behavior', () => {
    // jsdom lacks PointerEvent — polyfill as a subclass of MouseEvent
    const PointerEventPolyfill = class extends MouseEvent {
      constructor(type: string, init?: MouseEventInit) { super(type, init); }
    };
    if (typeof globalThis.PointerEvent === 'undefined') {
      (globalThis as any).PointerEvent = PointerEventPolyfill;
    }

    beforeEach(() => {
      vi.mocked(isTouchDevice).mockReturnValue(true);
      // Provide a terminal instance so touch handlers can access it
      vi.mocked(terminalStore.getTerminal).mockReturnValue(mockTerminalInstance as any);
    });

    afterEach(() => {
      vi.mocked(isTouchDevice).mockReturnValue(false);
    });

    it('should not focus mobile input on pointerdown', () => {
      render(() => <Terminal {...defaultProps} />);
      vi.mocked(focusMobileTerminal).mockClear();

      const container = document.querySelector('.terminal-container')!;
      container.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));

      expect(focusMobileTerminal).not.toHaveBeenCalled();
    });

    it('focuses mobile input on click', () => {
      render(() => <Terminal {...defaultProps} />);
      const mounted = vi.mocked(terminalStore.setTerminal).mock.calls[0][2];
      vi.mocked(focusMobileTerminal).mockClear();

      const container = document.querySelector('.terminal-container')!;
      container.dispatchEvent(new MouseEvent('click', { bubbles: true }));

      expect(vi.mocked(focusMobileTerminal).mock.calls[0][0]).toBe(mounted);
    });

    it('should set user-select: none on terminal container for mobile', () => {
      render(() => <Terminal {...defaultProps} />);

      const container = document.querySelector('.terminal-container') as HTMLElement;
      expect(container.style.userSelect).toBe('none');
    });

    it('should set touch-action: none on mobile (all touch handled in JS)', () => {
      const spy = vi.spyOn(CSSStyleDeclaration.prototype, 'setProperty');

      render(() => <Terminal {...defaultProps} />);

      const touchActionCalls = spy.mock.calls.filter(([prop]) => prop === 'touch-action');
      expect(touchActionCalls.length).toBeGreaterThan(0);
      expect(touchActionCalls[touchActionCalls.length - 1][1]).toBe('none');
      spy.mockRestore();
    });
  });
});
