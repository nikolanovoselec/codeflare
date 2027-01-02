import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createTrackedEffect, createRoot, createSignal, flush } from 'solid-js';
import { URL_CHECK_INTERVAL_MS } from '../../lib/constants';

// Mock all heavy dependencies before importing the hook
const mockFit = vi.fn();
const mockTerminalOpen = vi.fn();
const mockTerminalDispose = vi.fn();
const mockLoadAddon = vi.fn();
const mockAttachCustomKeyEventHandler = vi.fn<(handler: (event: KeyboardEvent) => boolean) => void>();
const mockScrollToBottom = vi.fn();
const mockRefresh = vi.fn();
const mockFocus = vi.fn();
const mockRegisterOscHandler = vi.fn(
  (_identifier: number, _handler: (data: string) => boolean) => ({ dispose: vi.fn() }),
);
const agentEventCallbackState = vi.hoisted(() => ({
  handler: undefined as ((message: any) => void | Promise<void>) | undefined,
}));
const mockRegisterAgentEventCallback = vi.hoisted(() => vi.fn(
  (_sessionId: string, _terminalId: string, handler: (message: any) => void) => {
    agentEventCallbackState.handler = handler;
    return vi.fn();
  },
));
const mockAgentEventDisposition = vi.hoisted(() => vi.fn(
  (_presence?: { activeSessionMatches: boolean }) => 'suppress' as 'suppress' | 'display-request',
));
const mockShowGrantedAgentEvent = vi.hoisted(() => vi.fn(async () => true));
const mockAttachHerdrMouseInput = vi.hoisted(() => vi.fn(() => vi.fn()));
const mockTerminalCell = vi.hoisted(() => vi.fn(() => ({ column: 3, row: 2 })));
const mockActivateLinkAt = vi.hoisted(() => vi.fn(() => false));
const mockLinkController = vi.hoisted(() => ({
  hasLinkAt: vi.fn(() => false),
  activateLinkAt: mockActivateLinkAt,
  dispose: vi.fn(),
}));
const mockXtermElement = document.createElement('div');
const mockXtermScreen = document.createElement('div');
mockXtermScreen.className = 'xterm-screen';
mockXtermElement.appendChild(mockXtermScreen);

const mockTerminalInstance = {
  loadAddon: mockLoadAddon,
  open: mockTerminalOpen,
  attachCustomKeyEventHandler: mockAttachCustomKeyEventHandler,
  onData: vi.fn(() => ({ dispose: vi.fn() })),
  write: vi.fn(),
  clear: vi.fn(),
  reset: vi.fn(),
  paste: vi.fn(),
  input: vi.fn(),
  getSelection: vi.fn(() => ''),
  clearSelection: vi.fn(),
  scrollToBottom: mockScrollToBottom,
  refresh: mockRefresh,
  focus: mockFocus,
  dispose: mockTerminalDispose,
  cols: 80,
  rows: 24,
  options: { fontFamily: 'monospace', theme: {} },
  modes: { mouseTrackingMode: 'none' },
  textarea: null,
  element: mockXtermElement,
  scrollLines: vi.fn(),
  onScroll: vi.fn(() => ({ dispose: vi.fn() })),
  buffer: {
    active: { length: 0, cursorY: 0, viewportY: 0, baseY: 0, getLine: vi.fn(() => null) },
    onBufferChange: vi.fn(() => ({ dispose: vi.fn() })),
  },
  parser: {
    registerCsiHandler: vi.fn((_id: { final: string }, _handler: (params: number[]) => boolean) => ({ dispose: vi.fn() })),
    registerOscHandler: mockRegisterOscHandler,
  },
  registerLinkProvider: vi.fn(() => ({ dispose: vi.fn() })),
  _core: {},
};

// MOCK-DRIFT RISK: Terminal constructor returns a static mock object.
// Real @xterm/xterm Terminal creates a full terminal emulator with DOM rendering,
// buffer management, and input processing. Our mock only stubs the methods
// that useTerminal calls during lifecycle.
vi.mock('@xterm/xterm', () => {
  const TerminalClass = vi.fn(function (this: any) {
    Object.assign(this, mockTerminalInstance, { options: { ...mockTerminalInstance.options } });
  }) as any;
  return { Terminal: TerminalClass };
});

// MOCK-DRIFT RISK: FitAddon.fit() is a no-op here.
// Real FitAddon calculates terminal dimensions from container element size
// and calls terminal.resize(). Our mock skips dimension calculation entirely.
vi.mock('@xterm/addon-fit', () => {
  const FitAddonClass = vi.fn(function (this: any) {
    this.fit = mockFit;
  }) as any;
  return { FitAddon: FitAddonClass };
});

// MOCK-DRIFT RISK: terminalStore.connect() returns a cleanup function.
// Real implementation opens a WebSocket, attaches data handlers, and manages
// reconnection logic. Our mock bypasses all network activity.
vi.mock('../../stores/terminal', () => ({
  terminalStore: {
    setTerminal: vi.fn(),
    registerFitAddon: vi.fn(),
    unregisterFitAddon: vi.fn(),
    disposeLocalTerminal: vi.fn(),
    connect: vi.fn(() => vi.fn()),
    claimResizeAuthority: vi.fn(),
    clearPendingResizeAuthority: vi.fn(),
    registerAgentEventCallback: mockRegisterAgentEventCallback,
    submitAgentEventDisposition: vi.fn(),
    confirmAgentEventDisplay: vi.fn(),
    resize: vi.fn(),
    getConnectionState: vi.fn(() => 'disconnected'),
    getRetryMessage: vi.fn(() => null),
    triggerLayoutResize: vi.fn(),
    startUrlDetection: vi.fn(),
    stopUrlDetection: vi.fn(),
  },
}));

// Mutable so tests can simulate the sessions store populating AFTER the
// terminal mounts (the initial-load race the OSC handler must survive).
const sessionState = vi.hoisted(() => ({
  sessions: [{ id: 'test-session-123', agentType: 'pi', name: 'Test session' }] as
    Array<{ id: string; agentType?: string; name: string }>,
}));

vi.mock('../../stores/session', () => ({
  sessionStore: {
    get sessions() { return sessionState.sessions; },
    isSessionInitializing: vi.fn(() => false),
    getInitProgressForSession: vi.fn(() => null),
    getTerminalsForSession: vi.fn(() => ({ tabs: [{ id: '1', label: 'Terminal', manual: false }], activeTabId: '1' })),
  },
}));

vi.mock('../../lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../../lib/mobile', () => ({
  isTouchDevice: vi.fn(() => false),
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
  sendTerminalKey: vi.fn(),
}));

vi.mock('../../lib/herdr-mouse', () => ({
  attachHerdrMouseInput: mockAttachHerdrMouseInput,
  sendHerdrTap: vi.fn(),
  terminalCell: mockTerminalCell,
}));

vi.mock('../../lib/terminal-link-provider', () => ({
  registerMultiLineLinkProvider: vi.fn(() => mockLinkController),
}));

vi.mock('../../lib/terminal-mobile-input', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/terminal-mobile-input')>();
  return {
    ...actual,
    focusMobileTerminal: vi.fn(),
    setupMobileInput: vi.fn(() => vi.fn()),
  };
});

vi.mock('../../lib/settings', () => ({
  loadSettings: vi.fn(() => ({ clipboardAccess: true })),
}));

vi.mock('../../lib/agent-notifications', () => ({
  showAgentNotification: vi.fn(async () => undefined),
  agentEventDisposition: mockAgentEventDisposition,
  showGrantedAgentEvent: mockShowGrantedAgentEvent,
}));

import { useTerminal, type UseTerminalOptions, DECTCEM_CURSOR_PARAM, KEYBOARD_REFIT_DEBOUNCE_MS } from '../../hooks/useTerminal';
import { Terminal as XTerm } from '@xterm/xterm';
import { terminalStore } from '../../stores/terminal';
import { sessionStore } from '../../stores/session';
import { isTouchDevice, getKeyboardHeight, isVirtualKeyboardOpen, forceResetKeyboardState, disableVirtualKeyboardOverlay } from '../../lib/mobile';
import { sendTerminalKey } from '../../lib/touch-gestures';
import * as mobileModule from '../../lib/mobile';
import { loadSettings } from '../../lib/settings';
import { showAgentNotification, showGrantedAgentEvent } from '../../lib/agent-notifications';
import * as speechInput from '../../lib/speech-input';

// REQ-TERM-016: Terminal Pane Reconnect and Resize Authority
// REQ-MOB-010: FitAddon fit calls are coordinated
// REQ-MOB-021: Terminal follows visible container changes
// REQ-TERM-019: Terminal WebSocket Control Frames and Protocol Guards

// Unlike render(), createRoot alone does not run onSettled. Commit after
// assigning the container ref so the hook mounts before browser events fire.
function mountTerminalRoot<T>(setup: (dispose: () => void) => T): T {
  return flush(() => createRoot(setup));
}

describe('useTerminal hook', () => {
  const defaultProps: UseTerminalOptions = {
    sessionId: 'test-session-123',
    terminalId: '1',
    active: true,
  };

  // Create a minimal container element for the hook
  let containerEl: HTMLDivElement;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    mockFit.mockImplementation(() => undefined);
    containerEl = document.createElement('div');
    // Give it dimensions so ResizeObserver has something to work with
    Object.defineProperty(containerEl, 'clientWidth', { value: 800, configurable: true });
    Object.defineProperty(containerEl, 'clientHeight', { value: 600, configurable: true });
    document.body.appendChild(containerEl);

    // Mock getComputedStyle for terminal theme extraction
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({
      getPropertyValue: vi.fn(() => ''),
    } as any);

    // Mock document.fonts
    Object.defineProperty(document, 'fonts', {
      value: { ready: Promise.resolve() },
      configurable: true,
    });

    // Stub window.scrollTo (not implemented in jsdom)
    window.scrollTo = vi.fn() as any;

    // Mock requestAnimationFrame
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 0;
    });
  });

  afterEach(() => {
    document.body.removeChild(containerEl);
    vi.restoreAllMocks();
  });

  it.each([true, false])('REQ-TERM-032 AC7: copies a tracked fullscreen drag only on a visible Classic Pi pane (visible=%s)', visible => {
    const sessions = sessionState.sessions;
    sessionState.sessions = [{ id: defaultProps.sessionId, name: 'Pi', agentType: 'pi' }];
    vi.mocked(isTouchDevice).mockReturnValue(false);
    const active = mockTerminalInstance.buffer.active;
    const type = Object.getOwnPropertyDescriptor(active, 'type');
    Object.defineProperty(active, 'type', { configurable: true, value: 'alternate' });
    mockTerminalInstance.modes.mouseTrackingMode = 'drag';
    active.getLine.mockReturnValue({ translateToString: () => 'copy-fixture', getCell: () => ({ getWidth: () => 1 }) } as never);
    const writeText = vi.fn().mockResolvedValue(undefined);
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    vi.spyOn(mockXtermScreen, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 240));
    const listeners = vi.spyOn(mockXtermScreen, 'addEventListener');
    const dispose = mountTerminalRoot(dispose => {
      useTerminal({ ...defaultProps, terminalMode: 'classic', visible }).containerRef(containerEl);
      return dispose;
    });
    try {
      for (const [type, clientX] of [['pointerdown', 5], ['pointerup', 115]] as const) {
        const listener = listeners.mock.calls.find(([name]) => name === type)?.[1] as EventListener | undefined;
        const preventDefault = vi.fn();
        listener?.({ isTrusted: true, isPrimary: true, pointerId: 1, pointerType: 'mouse',
          button: 0, clientX, clientY: 5, preventDefault } as unknown as PointerEvent);
        expect(preventDefault).not.toHaveBeenCalled();
      }
      if (visible) expect(writeText).toHaveBeenCalledExactlyOnceWith('copy-fixture');
      else expect(writeText).not.toHaveBeenCalled();
    } finally {
      dispose();
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
      active.getLine.mockReset().mockReturnValue(null);
      if (type) Object.defineProperty(active, 'type', type);
      else Reflect.deleteProperty(active, 'type');
      mockTerminalInstance.modes.mouseTrackingMode = 'none';
      sessionState.sessions = sessions;
    }
  });

  it('reveals a prepared Code attachment without a hidden or duplicate initial resize', async () => {
    const { terminalStore: transport, sendInputToTerminal } = await vi.importActual<typeof import('../../stores/terminal')>('../../stores/terminal');
    const methods = ['connect', 'getConnectionState', 'claimResizeAuthority', 'clearPendingResizeAuthority',
      'resize', 'disposeLocalTerminal'] as const;
    const previous = Object.fromEntries(methods.map(key => [key, terminalStore[key]]));
    Object.assign(terminalStore, Object.fromEntries(methods.map(key => [key, transport[key]])));
    const OriginalWebSocket = globalThis.WebSocket;
    const sent: string[] = [];
    // Defer normal layout refits; inspect only the frames emitted by open and reveal.
    vi.mocked(window.requestAnimationFrame).mockImplementation(() => 0);
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', class extends OriginalWebSocket {
      send(data: string) { sent.push(data); }
    });
    const sessionId = 'abcdef0123456789';
    const [revealed, reveal] = createSignal(false);
    let acceptedHiddenInput: boolean | undefined;
    let dispose: (() => void) | undefined;
    try {
      mountTerminalRoot(cleanup => {
        dispose = cleanup;
        const props = {
          ...defaultProps,
          sessionId,
          connect: true,
          get active() { return revealed(); },
          onHandoffAttached: () => reveal(true),
        };
        const pane = useTerminal(props);
        pane.containerRef(containerEl);
        createTrackedEffect(() => {
          if (pane.connectionState() !== 'connected' || revealed()) return;
          acceptedHiddenInput = sendInputToTerminal(props.sessionId, props.terminalId, 'hidden input');
          transport.claimResizeAuthority(props.sessionId, props.terminalId);
          transport.resize(props.sessionId, props.terminalId, 40, 12);
          props.onHandoffAttached();
        });
      });
      expect(sent).toEqual([]);
      await vi.advanceTimersByTimeAsync(0);
      expect(revealed()).toBe(true);
      expect(acceptedHiddenInput).toBe(false);
      expect(sent).toEqual([
        JSON.stringify({ type: 'focus' }), JSON.stringify({ type: 'resize', cols: 80, rows: 24 }),
      ]);
      expect(sendInputToTerminal(sessionId, defaultProps.terminalId, 'visible input')).toBe(true);
      expect(sent[sent.length - 1]).toBe('visible input');
    } finally {
      dispose?.();
      transport.disposeAll();
      Object.assign(terminalStore, previous);
      vi.stubGlobal('WebSocket', OriginalWebSocket);
      vi.useRealTimers();
    }
  });

  describe('lifecycle', () => {
    it('should return all expected interface members', () => {
      let result!: ReturnType<typeof useTerminal>;

      const dispose = mountTerminalRoot((dispose) => {
        result = useTerminal(defaultProps);
        return dispose;
      });

      expect(result.containerRef).toBeTypeOf('function');
      expect(result.terminal).toBeTypeOf('function');
      expect(result.dimensions).toBeTypeOf('function');
      expect(result.connectionState).toBeTypeOf('function');
      expect(result.isInitializing).toBeTypeOf('function');
      expect(result.initProgress).toBeTypeOf('function');

      dispose();
    });

    it('should provide default dimensions of 80x24', () => {
      let result!: ReturnType<typeof useTerminal>;

      const dispose = mountTerminalRoot((dispose) => {
        result = useTerminal(defaultProps);
        return dispose;
      });

      expect(result.dimensions()).toEqual({ cols: 80, rows: 24 });

      dispose();
    });

    it('should expose connectionState from terminalStore', () => {
      vi.mocked(terminalStore.getConnectionState).mockReturnValue('connected');

      let result!: ReturnType<typeof useTerminal>;

      const dispose = mountTerminalRoot((dispose) => {
        result = useTerminal(defaultProps);
        return dispose;
      });

      expect(result.connectionState()).toBe('connected');

      dispose();
    });

    it('should expose isInitializing from sessionStore', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(true);

      let result!: ReturnType<typeof useTerminal>;

      const dispose = mountTerminalRoot((dispose) => {
        result = useTerminal(defaultProps);
        return dispose;
      });

      expect(result.isInitializing()).toBe(true);

      dispose();
    });
  });

  describe('cleanup on unmount', () => {
    it('should dispose local terminal resources on unmount', () => {
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      dispose();

      expect(terminalStore.disposeLocalTerminal).toHaveBeenCalledWith(
        defaultProps.sessionId,
        defaultProps.terminalId
      );
    });
  });

  it.each(['closed', 'stale open'])('REQ-TERM-016: mobile return publishes the fitted grid before a tap (keyboard: %s)', async state => {
    const { terminalStore: transport } = await vi.importActual<typeof import('../../stores/terminal')>('../../stores/terminal');
    const methods = ['connect', 'claimResizeAuthority', 'clearPendingResizeAuthority', 'resize', 'disposeLocalTerminal'] as const;
    const previous = Object.fromEntries(methods.map(key => [key, terminalStore[key]]));
    Object.assign(terminalStore, Object.fromEntries(methods.map(key => [key, transport[key]])));
    vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
    vi.mocked(isTouchDevice).mockReturnValue(true);
    const [keyboardOpen, setKeyboardOpen] = createSignal(false);
    vi.mocked(isVirtualKeyboardOpen).mockImplementation(keyboardOpen);
    vi.mocked(getKeyboardHeight).mockImplementation(() => keyboardOpen() ? 300 : 0);
    // The browser reports zero height on return, even if it missed the close event.
    vi.mocked(mobileModule.resetKeyboardStateIfStale).mockImplementation(() => { setKeyboardOpen(false); });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const OriginalWebSocket = globalThis.WebSocket;
    const frames: string[] = [];
    vi.stubGlobal('WebSocket', class extends OriginalWebSocket {
      send(data: string) { frames.push(data); }
    });
    const [view, setView] = createSignal({ visible: true });
    const sessionId = 'abcdef0123456789';
    let pane!: ReturnType<typeof useTerminal>;
    const dispose = mountTerminalRoot(cleanup => {
      pane = useTerminal({ ...defaultProps, sessionId, connect: true, get active() { return view().visible; } });
      pane.containerRef(containerEl);
      // Like Terminal.tsx, apply keyboard padding reactively, not inside fit().
      createTrackedEffect(() => {
        Object.defineProperty(containerEl, 'clientHeight', { configurable: true, value: 600 - getKeyboardHeight() });
      });
      return cleanup;
    });
    try {
      await vi.advanceTimersByTimeAsync(200);
      expect(transport.getConnectionState(sessionId, '1')).toBe('connected');
      transport.setParked(sessionId, '1', true);
      flush(() => {
        setView({ visible: false });
        setKeyboardOpen(state === 'stale open');
      });
      frames.length = 0;
      mockFit.mockImplementation(() => {
        Object.assign(pane.terminal()!, { cols: 45, rows: containerEl.clientHeight === 600 ? 42 : 21 });
      });
      const pending: FrameRequestCallback[] = [];
      vi.mocked(window.requestAnimationFrame).mockImplementation(callback => pending.push(callback));
      transport.setParked(sessionId, '1', false);
      flush(() => setView({ visible: true }));
      await Promise.resolve();
      for (const callback of pending.splice(0)) callback(0);
      for (const callback of pending.splice(0)) callback(16);
      await vi.advanceTimersByTimeAsync(200);
      const current = JSON.stringify({ type: 'resize', cols: 45, rows: 42 });
      expect(frames.slice(0, 2)).toEqual([JSON.stringify({ type: 'focus' }), current]);
      expect(frames.slice(2).every(frame => frame === current)).toBe(true);
      frames.length = 0;
      setView({ visible: true });
      await vi.advanceTimersByTimeAsync(200);
      expect(frames.every(frame => frame === current)).toBe(true);
      expect(document.activeElement).toBe(document.body);
    } finally {
      dispose();
      transport.disposeAll();
      Object.assign(terminalStore, previous);
      vi.stubGlobal('WebSocket', OriginalWebSocket);
      vi.useRealTimers();
      vi.mocked(mobileModule.resetKeyboardStateIfStale).mockReset();
      vi.mocked(isVirtualKeyboardOpen).mockReturnValue(false);
      vi.mocked(getKeyboardHeight).mockReturnValue(0);
      vi.mocked(isTouchDevice).mockReturnValue(false);
    }
  });

  it.each(['interaction', 'blur', 'hide', 'hidden sign-in', 'activation', 'blurred initialization', 'awaiting OPEN', 'Herdr tap', 'focus before visibility', 'preserve focus on return'] as const)(
    'REQ-TERM-016: sends resize authority only for eligible browser activity (%s)', async scenario => {
      const { terminalStore: transport } = await vi.importActual<typeof import('../../stores/terminal')>('../../stores/terminal');
      const methods = ['connect', 'getConnectionState', 'claimResizeAuthority', 'clearPendingResizeAuthority',
        'resize', 'disposeLocalTerminal', 'setTerminal', 'startUrlDetection', 'stopUrlDetection'] as const;
      const previous = Object.fromEntries(methods.map(key => [key, terminalStore[key]]));
      Object.assign(terminalStore, Object.fromEntries(methods.map(key => [key, transport[key]])));
      const [initializing, setInitializing] = createSignal(scenario === 'blurred initialization' || scenario === 'awaiting OPEN');
      if (scenario === 'awaiting OPEN') vi.mocked(sessionStore.getInitProgressForSession).mockReturnValue({ stage: 'ready', progress: 100, message: 'Ready' });
      vi.mocked(sessionStore.isSessionInitializing).mockImplementation(initializing);
      const browserFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
      vi.mocked(isTouchDevice).mockReturnValue(scenario === 'Herdr tap');
      const hidden = ['hidden sign-in', 'focus before visibility', 'preserve focus on return'].includes(scenario);
      const visibility = vi.spyOn(document, 'visibilityState', 'get')
        .mockReturnValue(hidden ? 'hidden' : 'visible');
      let observer: (ResizeObserver & { callback: ResizeObserverCallback }) | undefined;
      vi.spyOn(ResizeObserver.prototype, 'observe').mockImplementation(function (this: ResizeObserver) {
        observer = this as typeof observer;
      });
      const OriginalWebSocket = globalThis.WebSocket;
      const sent: string[] = [];
      let socket!: WebSocket;
      // Keep the suite's synchronous animation frames independent of socket and URL timers.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      vi.stubGlobal('WebSocket', class extends OriginalWebSocket {
        constructor(url: string) {
          super(url);
          Object.defineProperty(this, 'readyState', { value: OriginalWebSocket.CONNECTING, writable: true });
          socket = this;
        }
        send(data: string) { sent.push(data); }
      });
      const sessionId = 'abcdef0123456789';
      const size = JSON.stringify({ type: 'resize', cols: 80, rows: 24 });
      const focus = JSON.stringify({ type: 'focus' });
      const [focused, setFocused] = createSignal(!hidden && scenario !== 'activation');
      const initialLength = mockTerminalInstance.buffer.active.length;
      const preservedInput = document.createElement('input');
      let preserveDomFocus = false;
      let dispose: (() => void) | undefined;
      try {
        mountTerminalRoot(cleanup => {
          dispose = cleanup;
          useTerminal({ ...defaultProps, sessionId,
            terminalMode: scenario === 'Herdr tap' ? 'herdr' : 'classic',
            get focused() { return focused(); },
            preserveDomFocus: () => preserveDomFocus,
          }).containerRef(containerEl);
        });
        if (scenario === 'blur') window.dispatchEvent(new Event('blur'));
        if (scenario === 'hide') {
          visibility.mockReturnValue('hidden');
          document.dispatchEvent(new Event('visibilitychange'));
        }
        if (scenario === 'blurred initialization') {
          browserFocus.mockReturnValue(false);
          window.dispatchEvent(new Event('blur'));
          flush(() => setInitializing(false));
        }
        Object.defineProperty(socket, 'readyState', { value: OriginalWebSocket.OPEN });
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).toEqual(scenario === 'interaction' || scenario === 'Herdr tap' ? [focus, size] : [size]);

        if (scenario === 'awaiting OPEN') {
          sent.length = 0;
          window.dispatchEvent(new Event('focus'));
          expect(sent).not.toContain(focus);
          flush(() => setInitializing(false));
          expect(sent).toContain(focus);
        } else if (scenario === 'interaction') {
          sent.length = 0;
          observer!.callback([], observer!);
          expect(sent).toEqual([size]);
          sent.length = 0;
          containerEl.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          expect(sent).toEqual([focus, size]);
          sent.length = 0;
          window.dispatchEvent(new Event('focus'));
          expect(sent).toEqual([focus, size]);
          sent.length = 0;
          for (const options of [{ repeat: true }, { isComposing: true }]) {
            containerEl.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a', ...options }));
          }
          expect(sent).toEqual([]);
          containerEl.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
          expect(sent).toEqual([focus, size]);
        } else if (scenario === 'activation') {
          sent.length = 0;
          window.dispatchEvent(new Event('focus'));
          expect(sent).toEqual([]);
          flush(() => setFocused(true));
          expect(sent).toEqual([focus, size]);
        } else if (scenario === 'Herdr tap') {
          const { attachSwipeGestures } = await import('../../lib/touch-gestures');
          const calls = vi.mocked(attachSwipeGestures).mock.calls;
          sent.length = 0;
          calls[calls.length - 1][4]!(42, 57);
          expect(sent).toEqual([focus, size]);
        } else if (hidden) {
          const url = 'https://claude.ai/oauth/authorize?state=fixture';
          mockTerminalInstance.buffer.active.length = 1;
          mockTerminalInstance.buffer.active.getLine.mockReturnValue({ translateToString: () => url } as never);
          sent.length = 0;
          mockFocus.mockClear();
          setFocused(true);
          await vi.advanceTimersByTimeAsync(URL_CHECK_INTERVAL_MS);
          expect(transport.authUrl).toBe(url);
          expect(sent).toEqual([]);
          expect(mockFocus).not.toHaveBeenCalled();
          if (scenario === 'preserve focus on return') {
            document.body.appendChild(preservedInput);
            preservedInput.focus();
            preserveDomFocus = true;
          }
          if (scenario === 'focus before visibility') {
            window.dispatchEvent(new Event('focus'));
            expect(sent).toEqual([]);
          } else {
            browserFocus.mockReturnValue(false);
          }
          visibility.mockReturnValue('visible');
          document.dispatchEvent(new Event('visibilitychange'));
          expect(transport.authUrl).toBe(url);
          if (scenario !== 'focus before visibility') {
            expect(sent).toEqual([]);
            browserFocus.mockReturnValue(true);
            window.dispatchEvent(new Event('focus'));
          }
          expect(sent).toEqual([focus, size]);
          if (scenario === 'preserve focus on return') {
            expect(document.activeElement).toBe(preservedInput);
            expect(mockFocus).not.toHaveBeenCalled();
          } else {
            expect(mockFocus).toHaveBeenCalledOnce();
          }
          window.dispatchEvent(new Event('focus'));
          expect(mockFocus).toHaveBeenCalledTimes(preserveDomFocus ? 0 : 1);
        }
      } finally {
        dispose?.();
        preservedInput.remove();
        transport.disposeAll();
        mockTerminalInstance.buffer.active.length = initialLength;
        mockTerminalInstance.buffer.active.getLine.mockReturnValue(null);
        Object.assign(terminalStore, previous);
        vi.stubGlobal('WebSocket', OriginalWebSocket);
        vi.useRealTimers();
        vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
        if (scenario === 'awaiting OPEN') vi.mocked(sessionStore.getInitProgressForSession).mockReturnValue(null);
        vi.mocked(isTouchDevice).mockReturnValue(false);
      }
    },
  );

  describe('Herdr surface recovery', () => {
    it('forces a repaint and same-size PTY resize when a hidden page becomes visible', () => {
      const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
      let visibilityState: DocumentVisibilityState = 'hidden';
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => visibilityState,
      });

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, terminalMode: 'herdr' });
        result.containerRef(containerEl);
        return dispose;
      });
      mockFit.mockClear();
      mockRefresh.mockClear();
      vi.mocked(terminalStore.resize).mockClear();
      vi.mocked(terminalStore.claimResizeAuthority).mockClear();

      visibilityState = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));

      expect(mockFit).toHaveBeenCalledOnce();
      expect(terminalStore.claimResizeAuthority).not.toHaveBeenCalled();
      expect(mockRefresh).toHaveBeenCalledWith(0, mockTerminalInstance.rows - 1);
      expect(terminalStore.resize).toHaveBeenCalledWith(
        defaultProps.sessionId,
        defaultProps.terminalId,
        mockTerminalInstance.cols,
        mockTerminalInstance.rows,
      );

      dispose();
      if (originalVisibility) Object.defineProperty(document, 'visibilityState', originalVisibility);
      else Reflect.deleteProperty(document, 'visibilityState');
    });
  });

  describe('xterm constructor contract', () => {
    it('REQ-MOB-021 AC3: fits all complete columns in the normal and alternate buffers without sacrificing scrollback', async () => {
      const { Terminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm');
      const { FitAddon } = await vi.importActual<typeof import('@xterm/addon-fit')>('@xterm/addon-fit');
      const dispose = mountTerminalRoot(dispose => {
        useTerminal(defaultProps, true).containerRef(containerEl);
        return dispose;
      });
      // Drive the real emulator and fitter with the hook's options. Only pixel measurements
      // are supplied by the test: jsdom has no font renderer or physical screen.
      const terminal = new Terminal(vi.mocked(XTerm).mock.calls[0][0]);
      const element = document.createElement('div');
      element.style.padding = '0px';
      containerEl.appendChild(element);
      containerEl.style.height = '400px';
      vi.mocked(window.getComputedStyle).mockRestore();
      Object.defineProperties(terminal, {
        element: { value: element },
        dimensions: { value: { css: { cell: { width: 8, height: 20 } } } },
      });
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      const write = (value: string) => new Promise<void>(resolve => terminal.write(value, resolve));
      try {
        containerEl.style.width = '392px';
        fit.fit();
        expect(terminal.cols).toBe(49);
        await write('line\r\n'.repeat(40));
        expect(terminal.buffer.normal.baseY).toBeGreaterThan(0);
        await write('\x1b[?1049h');
        expect(terminal.buffer.active.type).toBe('alternate');
        containerEl.style.width = '1027px';
        fit.fit();
        expect(terminal.cols).toBe(128);
        await write('\x1b[1;128H┃');
        expect(terminal.buffer.active.getLine(0)?.getCell(127)?.getChars()).toBe('┃');
        await write('\x1b[?1049l');
        containerEl.style.width = '375px';
        fit.fit();
        expect(terminal.cols).toBe(46);
        expect(terminal.buffer.active.type).toBe('normal');
        expect(terminal.buffer.active.baseY).toBeGreaterThan(0);
      } finally { terminal.dispose(); dispose(); }
    });

    it('should disable xterm color-scheme reporting so no CSI ?997 report can reach the PTY', () => {
      // xterm >=6.1 answers CSI ?996n / DECSET 2031 with CSI ?997;x n by
      // default (vtExtensions.colorSchemeQuery defaults to true). Claude Code
      // echoes the async report at the prompt (anthropics/claude-code#41570),
      // so the option must stay off (restores xterm 6.0.0 behavior).
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      expect(vi.mocked(XTerm)).toHaveBeenCalledWith(
        expect.objectContaining({
          vtExtensions: expect.objectContaining({ colorSchemeQuery: false }),
        })
      );

      dispose();
    });
  });

  describe('native agent notifications / REQ-TERM-023 AC2/AC3', () => {
    beforeEach(() => {
      sessionState.sessions = [{ id: 'test-session-123', agentType: 'pi', name: 'Test session' }];
      agentEventCallbackState.handler = undefined;
      mockAgentEventDisposition.mockReturnValue('suppress');
      mockShowGrantedAgentEvent.mockResolvedValue(true);
    });

    it('consumes OSC 777 without displaying or requesting permission from terminal output', () => {
      const oscDispose = vi.fn();
      mockRegisterOscHandler.mockReturnValueOnce({ dispose: oscDispose });
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, sessionName: 'Test session' });
        result.containerRef(containerEl);
        return dispose;
      });

      const handler = mockRegisterOscHandler.mock.calls.find(([identifier]) => identifier === 777)?.[1];
      expect(handler?.('notify;Pi;Ready for input')).toBe(true);
      expect(showAgentNotification).not.toHaveBeenCalled();
      expect(showGrantedAgentEvent).not.toHaveBeenCalled();

      dispose();
      expect(oscDispose).toHaveBeenCalledOnce();
    });

    it('submits suppress for an active originating terminal', () => {
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, active: true, visible: true, focused: true });
        result.containerRef(containerEl);
        return dispose;
      });

      agentEventCallbackState.handler?.({ type: 'agent-event', eventId: 'event-a', kind: 'input-required' });

      expect(mockAgentEventDisposition).toHaveBeenCalledWith(expect.objectContaining({
        documentVisible: true,
        windowFocused: expect.any(Boolean),
        terminalView: true,
        activeSessionMatches: true,
        terminalOnePaneFocused: true,
      }));
      expect(terminalStore.submitAgentEventDisposition).toHaveBeenCalledWith(
        'test-session-123', '1', 'event-a', 'suppress',
      );
      dispose();
    });

    it('submits display-request when the originating pane is away', () => {
      mockAgentEventDisposition.mockReturnValue('display-request');
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, active: false, visible: false, focused: false, connect: true });
        result.containerRef(containerEl);
        return dispose;
      });

      agentEventCallbackState.handler?.({ type: 'agent-event', eventId: 'event-a', kind: 'input-required' });
      expect(terminalStore.submitAgentEventDisposition).toHaveBeenCalledWith(
        'test-session-123', '1', 'event-a', 'display-request',
      );
      dispose();
    });

    it('displays and confirms only a host-granted event with current store-owned identity', async () => {
      mockAgentEventDisposition.mockReturnValue('display-request');
      const notificationSessionId = 'abcdef0123456789';
      sessionState.sessions = [{ id: notificationSessionId, agentType: 'pi', name: 'Test session' }];
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, sessionId: notificationSessionId, sessionName: 'Test session' });
        result.containerRef(containerEl);
        return dispose;
      });
      sessionState.sessions = [{ id: notificationSessionId, agentType: 'pi', name: 'Renamed session' }];

      await agentEventCallbackState.handler?.({
        type: 'agent-event-display-granted', eventId: 'event-a', kind: 'input-required',
      });

      expect(showGrantedAgentEvent).toHaveBeenCalledWith({
        eventId: 'event-a',
        kind: 'input-required',
        agent: 'Pi',
        sessionName: 'Renamed session',
        sessionPath: '/app/session/abcdef0123456789',
      });
      expect(terminalStore.confirmAgentEventDisplay).toHaveBeenCalledWith(
        'abcdef0123456789', '1', 'event-a',
      );
      dispose();
    });

    it('does not confirm a grant when local display fails', async () => {
      mockAgentEventDisposition.mockReturnValue('display-request');
      mockShowGrantedAgentEvent.mockResolvedValue(false);
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });
      await agentEventCallbackState.handler?.({
        type: 'agent-event-display-granted', eventId: 'event-a', kind: 'input-required',
      });
      expect(terminalStore.confirmAgentEventDisplay).not.toHaveBeenCalled();
      dispose();
    });

    it('does not display a grant that the host already cancelled', async () => {
      mockAgentEventDisposition.mockReturnValue('display-request');
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      await agentEventCallbackState.handler?.({ type: 'agent-event-cancelled', eventId: 'event-a' });
      await agentEventCallbackState.handler?.({
        type: 'agent-event-display-granted', eventId: 'event-a', kind: 'input-required',
      });

      expect(showGrantedAgentEvent).not.toHaveBeenCalled();
      expect(terminalStore.confirmAgentEventDisplay).not.toHaveBeenCalled();
      dispose();
    });

    it('rechecks presence and does not display when the granted pane is now active', async () => {
      mockAgentEventDisposition
        .mockReturnValueOnce('display-request')
        .mockReturnValueOnce('suppress');
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, active: false, visible: false, focused: false });
        result.containerRef(containerEl);
        return dispose;
      });

      await agentEventCallbackState.handler?.({ type: 'agent-event', eventId: 'event-a', kind: 'input-required' });
      await agentEventCallbackState.handler?.({
        type: 'agent-event-display-granted', eventId: 'event-a', kind: 'input-required',
      });

      expect(mockAgentEventDisposition).toHaveBeenCalledTimes(2);
      expect(terminalStore.submitAgentEventDisposition).toHaveBeenLastCalledWith(
        'test-session-123', '1', 'event-a', 'suppress',
      );
      expect(showGrantedAgentEvent).not.toHaveBeenCalled();
      expect(terminalStore.confirmAgentEventDisplay).not.toHaveBeenCalled();
      dispose();
    });

    it('REQ-TERM-023 AC2: submits late suppression when presence changes during display', async () => {
      mockAgentEventDisposition.mockImplementation(
        (presence) => presence?.activeSessionMatches ? 'suppress' : 'display-request',
      );
      let setActive!: (active: boolean) => void;
      let resolveDisplay: ((displayed: boolean) => void) | undefined;
      mockShowGrantedAgentEvent.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
        resolveDisplay = resolve;
      }));
      const dispose = mountTerminalRoot((dispose) => {
        const [active, updateActive] = createSignal(false);
        setActive = updateActive;
        const result = useTerminal({
          ...defaultProps,
          get active() { return active(); },
          visible: true,
          focused: true,
        });
        result.containerRef(containerEl);
        return dispose;
      });

      const grant = agentEventCallbackState.handler?.({
        type: 'agent-event-display-granted', eventId: 'event-a', kind: 'input-required',
      });
      await vi.waitFor(() => expect(showGrantedAgentEvent).toHaveBeenCalledOnce());
      flush(() => setActive(true));
      resolveDisplay?.(true);
      await grant;

      expect(mockAgentEventDisposition).toHaveBeenNthCalledWith(1, expect.objectContaining({
        activeSessionMatches: false,
      }));
      expect(mockAgentEventDisposition).toHaveBeenNthCalledWith(2, expect.objectContaining({
        activeSessionMatches: true,
      }));
      expect(terminalStore.submitAgentEventDisposition).toHaveBeenLastCalledWith(
        'test-session-123', '1', 'event-a', 'suppress',
      );
      expect(terminalStore.confirmAgentEventDisplay).not.toHaveBeenCalled();
      dispose();
    });

    it('never confirms a display cancelled while the browser call is pending', async () => {
      mockAgentEventDisposition.mockReturnValue('display-request');
      let resolveDisplay: ((displayed: boolean) => void) | undefined;
      mockShowGrantedAgentEvent.mockImplementationOnce(() => new Promise<boolean>((resolve) => {
        resolveDisplay = resolve;
      }));
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      const grant = agentEventCallbackState.handler?.({
        type: 'agent-event-display-granted', eventId: 'event-a', kind: 'input-required',
      });
      await vi.waitFor(() => expect(showGrantedAgentEvent).toHaveBeenCalledOnce());
      await agentEventCallbackState.handler?.({ type: 'agent-event-cancelled', eventId: 'event-a' });
      resolveDisplay?.(true);
      await grant;

      expect(terminalStore.confirmAgentEventDisplay).not.toHaveBeenCalled();
      dispose();
    });
  });

  describe('URL detection lifecycle / REQ-TERM-015', () => {
    it('should start URL detection when the pane is focused', () => {
      // isSessionInitializing returns false so the connect effect fires immediately
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      expect(terminalStore.startUrlDetection).toHaveBeenCalledWith(
        defaultProps.sessionId,
        defaultProps.terminalId
      );

      dispose();
    });

    it('REQ-TERM-015: stops URL detection for only the unmounted pane on cleanup', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      dispose();

      expect(terminalStore.stopUrlDetection).toHaveBeenCalledWith(defaultProps.sessionId, defaultProps.terminalId);
      expect(vi.mocked(terminalStore.stopUrlDetection).mock.calls).not.toContainEqual([]);
    });
  });

  // CF-051
  // The WS connect effect stores the cleanup function returned by
  // terminalStore.connect() and invokes it on dispose (the stop path). The
  // existing URL-detection tests cover start/stopUrlDetection but never assert
  // that connect() runs, nor that its returned cleanup (which tears down /
  // allows reconnect of the socket) is invoked on unmount.
  describe('WebSocket connect / stop path', () => {
    it('REQ-TERM-043 AC5: connects immediately when the session is already ready', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      expect(terminalStore.connect).toHaveBeenCalledWith(
        defaultProps.sessionId,
        defaultProps.terminalId,
        expect.anything(),
        undefined,
        false,
        true,
        false,
      );

      dispose();
    });

    it('should invoke the cleanup returned by connect() on dispose (socket teardown / reconnect path)', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);

      const connectCleanup = vi.fn();
      vi.mocked(terminalStore.connect).mockReturnValue(connectCleanup);

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // Cleanup must not run while the hook is mounted.
      expect(connectCleanup).not.toHaveBeenCalled();

      dispose();

      // On unmount the connect cleanup runs, tearing down the socket so a
      // remount can reconnect cleanly.
      expect(connectCleanup).toHaveBeenCalledTimes(1);
    });

    it('REQ-TERM-043 AC1: does not connect before the terminal service reaches mounting', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(true);
      vi.mocked(sessionStore.getInitProgressForSession).mockReturnValue({ stage: 'provisioning' } as any);

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      expect(terminalStore.connect).not.toHaveBeenCalled();

      dispose();
    });

    it('REQ-TERM-043 AC2-AC3: keeps one unfocused startup attachment through ready', async () => {
      const [stage, setStage] = createSignal<'mounting' | 'ready'>('mounting');
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(true);
      vi.mocked(sessionStore.getInitProgressForSession).mockImplementation(() => ({ stage: stage() }) as any);

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      await vi.waitFor(() => expect(terminalStore.connect).toHaveBeenCalledTimes(1));
      expect(terminalStore.startUrlDetection).not.toHaveBeenCalled();
      expect(mockFocus).not.toHaveBeenCalled();

      setStage('ready');
      await Promise.resolve();

      expect(terminalStore.connect).toHaveBeenCalledTimes(1);
      expect(terminalStore.startUrlDetection).not.toHaveBeenCalled();
      expect(mockFocus).not.toHaveBeenCalled();

      dispose();
    });

    it('REQ-TERM-011: does not connect when the pane is not allowed to own a WebSocket', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, connect: false });
        result.containerRef(containerEl);
        return dispose;
      });

      expect(terminalStore.connect).not.toHaveBeenCalled();
      expect(terminalStore.startUrlDetection).not.toHaveBeenCalled();

      dispose();
    });

    it('REQ-TERM-011: does not focus a visible terminal pane unless it is the focused pane', () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, visible: true, focused: false, connect: true });
        result.containerRef(containerEl);
        return dispose;
      });

      expect(terminalStore.connect).toHaveBeenCalled();
      expect(terminalStore.startUrlDetection).not.toHaveBeenCalled();
      expect(mockFocus).not.toHaveBeenCalled();

      dispose();
    });

    it('keeps keyboard focus in the header when a handoff terminal becomes active', async () => {
      vi.mocked(isTouchDevice).mockReturnValue(false);
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
      const trigger = document.createElement('button');
      const input = document.createElement('textarea');
      containerEl.append(trigger, input);
      trigger.focus();
      mockFocus.mockImplementation(() => input.focus());
      const [focused, setFocused] = createSignal(false);
      let keepHeaderFocus = true;
      const dispose = mountTerminalRoot(dispose => {
        const result = useTerminal({ ...defaultProps, connect: true,
          get focused() { return focused(); }, preserveDomFocus: () => keepHeaderFocus });
        result.containerRef(containerEl);
        return dispose;
      });
      try {
        flush(() => setFocused(true));
        await vi.waitFor(() => expect(trigger).toHaveFocus());
        flush(() => setFocused(false));
        keepHeaderFocus = false;
        setFocused(true);
        await vi.waitFor(() => expect(input).toHaveFocus());
      } finally {
        dispose();
        mockFocus.mockReset();
      }
    });

    it('REQ-TERM-011 / REQ-TERM-030 AC3: changes focus without reconnecting the terminal', async () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
      const connectCleanup = vi.fn();
      vi.mocked(terminalStore.connect).mockReturnValue(connectCleanup);
      const [focused, setFocused] = createSignal(false);

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({
          ...defaultProps,
          visible: true,
          get focused() { return focused(); },
          connect: true,
        });
        result.containerRef(containerEl);
        return dispose;
      });

      expect(terminalStore.connect).toHaveBeenCalledTimes(1);
      vi.mocked(terminalStore.claimResizeAuthority).mockClear();
      vi.mocked(terminalStore.resize).mockClear();
      mockFocus.mockClear();

      setFocused(true);

      await vi.waitFor(() => expect(terminalStore.claimResizeAuthority).toHaveBeenCalledWith(defaultProps.sessionId, defaultProps.terminalId));
      expect(terminalStore.startUrlDetection).toHaveBeenCalledWith(defaultProps.sessionId, defaultProps.terminalId);
      expect(terminalStore.resize).toHaveBeenCalledWith(defaultProps.sessionId, defaultProps.terminalId, 80, 24);
      const claimOrder = vi.mocked(terminalStore.claimResizeAuthority).mock.invocationCallOrder[0];
      const resizeOrder = vi.mocked(terminalStore.resize).mock.invocationCallOrder[0];
      expect(claimOrder).toBeDefined();
      expect(resizeOrder).toBeDefined();
      expect(claimOrder!).toBeLessThan(resizeOrder!);
      expect(mockFocus).toHaveBeenCalled();
      expect(terminalStore.connect).toHaveBeenCalledTimes(1);
      expect(connectCleanup).not.toHaveBeenCalled();

      vi.mocked(terminalStore.clearPendingResizeAuthority).mockClear();
      setFocused(false);

      await vi.waitFor(() => expect(terminalStore.clearPendingResizeAuthority).toHaveBeenCalledWith(defaultProps.sessionId, defaultProps.terminalId));
      expect(terminalStore.connect).toHaveBeenCalledTimes(1);
      expect(connectCleanup).not.toHaveBeenCalled();

      dispose();
      expect(connectCleanup).toHaveBeenCalledTimes(1);
    });

    it('REQ-TERM-016: clears a queued resize-authority claim when the pane loses focus', async () => {
      vi.mocked(sessionStore.isSessionInitializing).mockReturnValue(false);
      const [focused, setFocused] = createSignal(true);

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({
          ...defaultProps,
          visible: true,
          get focused() { return focused(); },
          connect: true,
        });
        result.containerRef(containerEl);
        return dispose;
      });

      vi.mocked(terminalStore.clearPendingResizeAuthority).mockClear();
      setFocused(false);

      await vi.waitFor(() => expect(terminalStore.clearPendingResizeAuthority).toHaveBeenCalledWith(defaultProps.sessionId, defaultProps.terminalId));
      expect(terminalStore.stopUrlDetection).toHaveBeenCalledWith(defaultProps.sessionId, defaultProps.terminalId);

      dispose();
    });
  });

  describe('resize handling', () => {
    it('should register fit addon in the store on mount', () => {
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      expect(terminalStore.registerFitAddon).toHaveBeenCalledWith(
        defaultProps.sessionId,
        defaultProps.terminalId,
        expect.objectContaining({ fit: expect.any(Function) })
      );

      dispose();
    });

    it('REQ-MOB-021 AC1: fits the visible container when a terminal becomes active', () => {
      const [active, setActive] = createSignal(false);
      let result!: ReturnType<typeof useTerminal>;
      const dispose = mountTerminalRoot((dispose) => {
        result = useTerminal({ ...defaultProps, get active() { return active(); } });
        result.containerRef(containerEl);
        return dispose;
      });

      mockFit.mockClear();
      vi.mocked(terminalStore.resize).mockClear();
      mockFit.mockImplementation(() => {
        const terminal = result.terminal() as any;
        terminal.cols = 101;
        terminal.rows = 31;
      });

      flush(() => setActive(true));

      expect(mockFit).toHaveBeenCalled();
      expect(terminalStore.resize).toHaveBeenCalledWith(defaultProps.sessionId, defaultProps.terminalId, 101, 31);

      dispose();
    });
  });

  describe('voice input keyboard shortcut', () => {
    it('starts dictation through the installed Ctrl+Space handler and stops it on the next shortcut', () => {
      vi.spyOn(speechInput, 'isSpeechSupported').mockReturnValue(true);
      const listening = vi.spyOn(speechInput, 'isListening').mockReturnValue(false);
      const start = vi.spyOn(speechInput, 'startListening').mockReturnValue(true);
      const stop = vi.spyOn(speechInput, 'stopListening').mockImplementation(() => {});
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      try {
        const handler = mockAttachCustomKeyEventHandler.mock.calls[0]?.[0];
        expect(handler).toBeTypeOf('function');
        const shortcut = () => new KeyboardEvent('keydown', { key: ' ', ctrlKey: true });

        expect(handler!(shortcut())).toBe(false);
        expect(start).toHaveBeenCalledWith(expect.any(Function));
        expect(stop).not.toHaveBeenCalled();
        const onText = start.mock.calls[0][0];
        onText('shortcut dictation');
        expect(mockTerminalInstance.input).toHaveBeenCalledWith('shortcut dictation', false);

        // Recognition is now active; the next shortcut must take the stop path.
        listening.mockReturnValue(true);
        start.mockClear();
        expect(handler!(shortcut())).toBe(false);
        expect(stop).toHaveBeenCalledWith();
        expect(start).not.toHaveBeenCalled();
      } finally {
        dispose();
      }
    });
  });

  describe('Herdr keyboard prefix', () => {
    function mountAndGetKeyHandler(terminalMode?: 'classic' | 'herdr') {
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, terminalMode });
        result.containerRef(containerEl);
        return dispose;
      });
      const handler = mockAttachCustomKeyEventHandler.mock.calls[0]?.[0] as
        | ((event: KeyboardEvent) => boolean)
        | undefined;
      expect(handler).toBeDefined();
      return { dispose, handler: handler! };
    }

    it('REQ-TERM-037 AC1-AC2: sends the canonical Herdr prefix and leaves its action key to xterm', () => {
      const { dispose, handler } = mountAndGetKeyHandler('herdr');

      const prefixEvent = new KeyboardEvent('keydown', {
        key: 'b',
        ctrlKey: true,
        cancelable: true,
      });
      expect(handler(prefixEvent)).toBe(false);
      expect(prefixEvent.defaultPrevented).toBe(true);
      expect(sendTerminalKey).toHaveBeenCalledWith(expect.anything(), '\x02');

      vi.mocked(sendTerminalKey).mockClear();
      expect(handler(new KeyboardEvent('keydown', { key: 's' }))).toBe(true);
      expect(sendTerminalKey).not.toHaveBeenCalled();

      dispose();
    });

    it('REQ-TERM-037 AC3: preserves classic and unrelated modified key handling', () => {
      const classic = mountAndGetKeyHandler('classic');
      expect(classic.handler(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true }))).toBe(true);
      expect(sendTerminalKey).not.toHaveBeenCalled();
      classic.dispose();

      vi.clearAllMocks();
      const herdr = mountAndGetKeyHandler('herdr');
      expect(herdr.handler(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, shiftKey: true }))).toBe(true);
      expect(sendTerminalKey).not.toHaveBeenCalled();
      herdr.dispose();
    });
  });

  describe('right-click to paste', () => {
    it('leaves contextmenu ownership to Herdr', () => {
      const addEventSpy = vi.spyOn(containerEl, 'addEventListener');
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, terminalMode: 'herdr' });
        result.containerRef(containerEl);
        return dispose;
      });
      expect(addEventSpy).not.toHaveBeenCalledWith('contextmenu', expect.any(Function));
      expect(mockAttachHerdrMouseInput).toHaveBeenCalledWith(
        mockXtermScreen,
        expect.objectContaining({ cols: 80, rows: 24 }),
        expect.any(Function),
        mockLinkController,
      );
      dispose();
    });

    it('should add contextmenu listener to container on mount', () => {
      const addEventSpy = vi.spyOn(containerEl, 'addEventListener');

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      expect(addEventSpy).toHaveBeenCalledWith('contextmenu', expect.any(Function));

      dispose();
    });

    it('should prevent default context menu and paste clipboard text', async () => {
      const clipboardText = 'pasted content';
      Object.assign(navigator, {
        clipboard: {
          readText: vi.fn().mockResolvedValue(clipboardText),
          writeText: vi.fn().mockResolvedValue(undefined),
        },
      });

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
      const preventDefaultSpy = vi.spyOn(event, 'preventDefault');
      containerEl.dispatchEvent(event);

      expect(preventDefaultSpy).toHaveBeenCalled();

      // Wait for clipboard promise to resolve
      await vi.waitFor(() => {
        expect(mockTerminalInstance.paste).toHaveBeenCalledWith(clipboardText);
      });

      dispose();
    });

    it('should not paste when clipboard is empty', async () => {
      Object.assign(navigator, {
        clipboard: {
          readText: vi.fn().mockResolvedValue(''),
          writeText: vi.fn().mockResolvedValue(undefined),
        },
      });

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      containerEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

      // Give the promise time to settle
      await new Promise((r) => setTimeout(r, 10));
      expect(mockTerminalInstance.paste).not.toHaveBeenCalled();

      dispose();
    });

    it('should handle clipboard permission denial gracefully', async () => {
      Object.assign(navigator, {
        clipboard: {
          readText: vi.fn().mockRejectedValue(new DOMException('Denied')),
          writeText: vi.fn().mockResolvedValue(undefined),
        },
      });

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // Should not throw
      containerEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

      await new Promise((r) => setTimeout(r, 10));
      expect(mockTerminalInstance.paste).not.toHaveBeenCalled();

      dispose();
    });

    it('should remove contextmenu listener on cleanup', () => {
      const removeEventSpy = vi.spyOn(containerEl, 'removeEventListener');

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      dispose();

      expect(removeEventSpy).toHaveBeenCalledWith('contextmenu', expect.any(Function));
    });
  });

  describe('Herdr deterministic touch taps', () => {
    it('REQ-TERM-042 AC3/AC4: opens a touched link without terminal touch side effects', async () => {
      mockActivateLinkAt.mockReturnValueOnce(true);
      const { attachSwipeGestures, sendTerminalKey } = await import('../../lib/touch-gestures');
      const { sendHerdrTap } = await import('../../lib/herdr-mouse');
      const { focusMobileTerminal } = await import('../../lib/terminal-mobile-input');
      const onActivate = vi.fn();
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, terminalMode: 'herdr', onActivate });
        result.containerRef(containerEl);
        return dispose;
      });
      const gestureCalls = vi.mocked(attachSwipeGestures).mock.calls;
      const tap = gestureCalls[gestureCalls.length - 1]?.[4];

      tap?.(42, 57);

      expect(onActivate).toHaveBeenCalledOnce();
      expect(mockTerminalCell).toHaveBeenCalledWith(mockXtermScreen, expect.anything(), 42, 57);
      expect(mockActivateLinkAt).toHaveBeenCalledWith(3, 2);
      expect(sendHerdrTap).not.toHaveBeenCalled();
      expect(sendTerminalKey).not.toHaveBeenCalled();
      expect(focusMobileTerminal).not.toHaveBeenCalled();
      dispose();
    });

    it('REQ-MOB-022 AC1/AC3: activates the pane and snaps Pi fullscreen history before opening mobile input', async () => {
      const { attachSwipeGestures } = await import('../../lib/touch-gestures');
      const { sendHerdrTap } = await import('../../lib/herdr-mouse');
      const { focusMobileTerminal } = await import('../../lib/terminal-mobile-input');
      const onActivate = vi.fn();
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, terminalMode: 'herdr', onActivate });
        result.containerRef(containerEl);
        return dispose;
      });
      const gestureCalls = vi.mocked(attachSwipeGestures).mock.calls;
      const tap = gestureCalls[gestureCalls.length - 1]?.[4];
      expect(tap).toBeTypeOf('function');

      tap?.(42, 57);

      expect(onActivate).toHaveBeenCalledTimes(1);
      expect(sendHerdrTap).toHaveBeenCalledWith(
        mockXtermScreen,
        expect.anything(),
        expect.any(Function),
        42,
        57,
      );
      expect(sendTerminalKey).toHaveBeenCalledWith(expect.anything(), '\x1b[F');
      expect(focusMobileTerminal).toHaveBeenCalled();
      const activateOrder = onActivate.mock.invocationCallOrder;
      const tapOrder = vi.mocked(sendHerdrTap).mock.invocationCallOrder;
      const endOrder = vi.mocked(sendTerminalKey).mock.invocationCallOrder;
      const focusOrder = vi.mocked(focusMobileTerminal).mock.invocationCallOrder;
      expect(activateOrder[activateOrder.length - 1]!).toBeLessThan(tapOrder[tapOrder.length - 1]!);
      expect(tapOrder[tapOrder.length - 1]!).toBeLessThan(endOrder[endOrder.length - 1]!);
      expect(endOrder[endOrder.length - 1]!).toBeLessThan(focusOrder[focusOrder.length - 1]!);
      dispose();
    });

    it('REQ-MOB-022 AC4: does not reset Pi fullscreen history when mobile input is already open', async () => {
      vi.mocked(isVirtualKeyboardOpen).mockReturnValue(true);
      const { attachSwipeGestures } = await import('../../lib/touch-gestures');
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, terminalMode: 'herdr' });
        result.containerRef(containerEl);
        return dispose;
      });
      const gestureCalls = vi.mocked(attachSwipeGestures).mock.calls;
      const tap = gestureCalls[gestureCalls.length - 1]?.[4];
      vi.mocked(sendTerminalKey).mockClear();

      tap?.(42, 57);

      expect(sendTerminalKey).not.toHaveBeenCalled();
      dispose();
    });
  });

  describe('Herdr clipboard bridging', () => {
    beforeEach(() => {
      Object.assign(navigator, {
        clipboard: {
          readText: vi.fn().mockResolvedValue('pasted into Herdr'),
          writeText: vi.fn().mockResolvedValue(undefined),
        },
      });
    });

    it('REQ-TERM-032: writes Herdr OSC 52 copy output even when desktop paste access is disabled', async () => {
      vi.mocked(loadSettings).mockReturnValue({ clipboardAccess: false });
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, terminalMode: 'herdr' });
        result.containerRef(containerEl);
        return dispose;
      });
      const call = mockRegisterOscHandler.mock.calls.find(([identifier]) => identifier === 52);
      expect(call).toBeDefined();

      expect(call![1]('c;Y29waWVkIGZyb20gSGVyZHI=')).toBe(true);

      await vi.waitFor(() => {
        expect(navigator.clipboard.writeText).toHaveBeenCalledWith('copied from Herdr');
      });
      dispose();
    });

    it('consumes Herdr clipboard output without writing while the retained pane is hidden', async () => {
      const [visible, setVisible] = createSignal(true);
      const dispose = mountTerminalRoot(dispose => {
        const result = useTerminal({ ...defaultProps, terminalMode: 'herdr', get visible() { return visible(); }, connect: true });
        result.containerRef(containerEl);
        return dispose;
      });
      try {
        const copy = mockRegisterOscHandler.mock.calls.find(([identifier]) => identifier === 52)![1];
        flush(() => setVisible(false));
        expect(copy('c;Y29waWVkIGZyb20gSGVyZHI=')).toBe(true);
        expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
        flush(() => setVisible(true));
        expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
        expect(copy('c;Y29waWVkIGZyb20gSGVyZHI=')).toBe(true);
        expect(navigator.clipboard.writeText).toHaveBeenCalledWith('copied from Herdr');
        await Promise.resolve();
      } finally { dispose(); }
    });

    it('retains a rejected OSC 52 write for the next Ctrl+V', async () => {
      vi.mocked(navigator.clipboard.writeText).mockRejectedValueOnce(new Error('denied'));
      vi.mocked(navigator.clipboard.readText).mockRejectedValueOnce(new Error('denied'));
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, terminalMode: 'herdr' });
        result.containerRef(containerEl);
        return dispose;
      });
      const osc = mockRegisterOscHandler.mock.calls.find(([identifier]) => identifier === 52)?.[1];
      expect(osc?.('c;cmV0YWluZWQgc2VsZWN0aW9u')).toBe(true);
      await vi.waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalled());
      await Promise.resolve();
      await Promise.resolve();

      const handler = mockAttachCustomKeyEventHandler.mock.calls[0]?.[0];
      expect(handler?.({
        type: 'keydown', key: 'v', ctrlKey: true, metaKey: false,
        altKey: false, shiftKey: false, preventDefault: vi.fn(),
      } as unknown as KeyboardEvent)).toBe(false);

      expect(mockTerminalInstance.paste).toHaveBeenCalledWith('retained selection');
      expect(navigator.clipboard.readText).not.toHaveBeenCalled();
      dispose();
    });

    it('does not retain an older failed write after a newer write succeeds', async () => {
      let rejectFirst!: (reason?: unknown) => void;
      let resolveSecond!: () => void;
      const first = new Promise<void>((_resolve, reject) => { rejectFirst = reject; });
      const second = new Promise<void>((resolve) => { resolveSecond = resolve; });
      vi.mocked(navigator.clipboard.writeText)
        .mockImplementationOnce(() => first)
        .mockImplementationOnce(() => second);
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, terminalMode: 'herdr' });
        result.containerRef(containerEl);
        return dispose;
      });
      const osc = mockRegisterOscHandler.mock.calls.find(([identifier]) => identifier === 52)?.[1];
      expect(osc?.('c;Zmlyc3Q=')).toBe(true);
      expect(osc?.('c;c2Vjb25k')).toBe(true);

      resolveSecond();
      await second;
      rejectFirst(new Error('older denied'));
      await first.catch(() => undefined);
      await Promise.resolve();

      const handler = mockAttachCustomKeyEventHandler.mock.calls[0]?.[0];
      expect(handler?.({
        type: 'keydown', key: 'v', ctrlKey: true, metaKey: false,
        altKey: false, shiftKey: false, preventDefault: vi.fn(),
      } as unknown as KeyboardEvent)).toBe(false);

      await vi.waitFor(() => {
        expect(navigator.clipboard.readText).toHaveBeenCalledOnce();
        expect(mockTerminalInstance.paste).toHaveBeenCalledWith('pasted into Herdr');
      });
      expect(mockTerminalInstance.paste).not.toHaveBeenCalledWith('first');
      dispose();
    });

    it('pastes browser clipboard text through xterm on Ctrl+V', async () => {
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, terminalMode: 'herdr' });
        result.containerRef(containerEl);
        return dispose;
      });
      const handler = mockAttachCustomKeyEventHandler.mock.calls[0]?.[0];
      const preventDefault = vi.fn();

      expect(handler?.({
        type: 'keydown',
        key: 'v',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        preventDefault,
      } as unknown as KeyboardEvent)).toBe(false);

      expect(preventDefault).toHaveBeenCalledOnce();
      await vi.waitFor(() => {
        expect(mockTerminalInstance.paste).toHaveBeenCalledWith('pasted into Herdr');
      });
      dispose();
    });
  });

  describe('clipboard access setting', () => {
    beforeEach(() => {
      Object.assign(navigator, {
        clipboard: {
          readText: vi.fn().mockResolvedValue('clipboard text'),
          writeText: vi.fn().mockResolvedValue(undefined),
        },
      });
    });

    it('should not read clipboard on right-click when clipboardAccess is disabled', async () => {
      vi.mocked(loadSettings).mockReturnValue({ clipboardAccess: false });

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      containerEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

      await new Promise((r) => setTimeout(r, 10));
      expect(navigator.clipboard.readText).not.toHaveBeenCalled();

      dispose();
    });

    it('should read clipboard on right-click when clipboardAccess is enabled', async () => {
      vi.mocked(loadSettings).mockReturnValue({ clipboardAccess: true });

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      containerEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));

      await vi.waitFor(() => {
        expect(navigator.clipboard.readText).toHaveBeenCalled();
      });

      dispose();
    });
  });

  describe('font loading refit', () => {
    it('REQ-MOB-001 AC5: skips the deferred font-ready refit when the container has zero visible height', async () => {
      let resolveFonts!: () => void;
      const ready = new Promise<void>((resolve) => {
        resolveFonts = resolve;
      });
      Object.defineProperty(document, 'fonts', {
        value: { ready },
        configurable: true,
      });
      Object.defineProperty(containerEl, 'clientHeight', { value: 0, configurable: true });

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      mockFit.mockClear();
      mockScrollToBottom.mockClear();
      vi.mocked(terminalStore.resize).mockClear();
      resolveFonts();
      await ready;
      await Promise.resolve();

      expect(mockFit).not.toHaveBeenCalled();
      expect(mockScrollToBottom).not.toHaveBeenCalled();
      expect(terminalStore.resize).not.toHaveBeenCalled();
      dispose();
    });
  });

  describe('keyboard height refit', () => {
    // Keep Solid's microtasks and the fixture's animation frames independent
    // of the trailing keyboard debounce, even if a test fails mid-animation.
    beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
    afterEach(() => { vi.useRealTimers(); });

    it('REQ-MOB-021 AC2: fits the visible container after keyboard geometry changes', async () => {
      const isTouchDeviceMock = vi.mocked(isTouchDevice);
      const getKeyboardHeightMock = vi.mocked(getKeyboardHeight);
      const isVirtualKeyboardOpenMock = vi.mocked(isVirtualKeyboardOpen);

      isTouchDeviceMock.mockReturnValue(true);

      const [kbHeight, setKbHeight] = createSignal(0);
      const [kbOpen, setKbOpen] = createSignal(false);
      getKeyboardHeightMock.mockImplementation(() => kbHeight());
      isVirtualKeyboardOpenMock.mockImplementation(() => kbOpen());

      let result!: ReturnType<typeof useTerminal>;
      const dispose = mountTerminalRoot((dispose) => {
        result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      mockScrollToBottom.mockClear();
      mockFit.mockClear();
      vi.mocked(terminalStore.resize).mockClear();
      mockFit.mockImplementation(() => {
        const terminal = result.terminal() as any;
        terminal.cols = 103;
        terminal.rows = 32;
      });

      // Simulate keyboard opening (closed→open)
      setKbHeight(300);
      setKbOpen(true);

      await vi.advanceTimersByTimeAsync(200);

      expect(mockFit).toHaveBeenCalled();
      expect(mockScrollToBottom).toHaveBeenCalled();
      expect(terminalStore.resize).toHaveBeenCalledWith(defaultProps.sessionId, defaultProps.terminalId, 103, 32);

      dispose();
    });

    it('should NOT scroll to bottom when keyboard closes (open→closed transition)', async () => {
      const isTouchDeviceMock = vi.mocked(isTouchDevice);
      const getKeyboardHeightMock = vi.mocked(getKeyboardHeight);
      const isVirtualKeyboardOpenMock = vi.mocked(isVirtualKeyboardOpen);

      isTouchDeviceMock.mockReturnValue(true);

      const [kbHeight, setKbHeight] = createSignal(0);
      const [kbOpen, setKbOpen] = createSignal(false);
      getKeyboardHeightMock.mockImplementation(() => kbHeight());
      isVirtualKeyboardOpenMock.mockImplementation(() => kbOpen());

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // Open keyboard first
      setKbHeight(300);
      setKbOpen(true);
      await vi.advanceTimersByTimeAsync(200);

      mockScrollToBottom.mockClear();
      mockFit.mockClear();

      // Close keyboard
      setKbHeight(0);
      setKbOpen(false);
      await vi.advanceTimersByTimeAsync(200);

      expect(mockFit).toHaveBeenCalled();
      expect(mockScrollToBottom).not.toHaveBeenCalled();

      dispose();
    });

    it('should scroll to bottom on close→reopen even if close debounce was cancelled', async () => {
      const isTouchDeviceMock = vi.mocked(isTouchDevice);
      const getKeyboardHeightMock = vi.mocked(getKeyboardHeight);
      const isVirtualKeyboardOpenMock = vi.mocked(isVirtualKeyboardOpen);

      isTouchDeviceMock.mockReturnValue(true);

      const [kbHeight, setKbHeight] = createSignal(0);
      const [kbOpen, setKbOpen] = createSignal(false);
      getKeyboardHeightMock.mockImplementation(() => kbHeight());
      isVirtualKeyboardOpenMock.mockImplementation(() => kbOpen());

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // Open keyboard and let debounce complete
      setKbHeight(300);
      setKbOpen(true);
      await vi.advanceTimersByTimeAsync(200);

      mockScrollToBottom.mockClear();
      mockFit.mockClear();

      // Close keyboard but reopen BEFORE the close debounce fires (within 150ms).
      setKbHeight(0);
      setKbOpen(false);
      // Advance only 50ms — not enough for close debounce to fire
      await vi.advanceTimersByTimeAsync(50);

      // Reopen keyboard — the close debounce was cancelled
      setKbHeight(300);
      setKbOpen(true);
      await vi.advanceTimersByTimeAsync(200);

      expect(mockFit).toHaveBeenCalled();
      expect(mockScrollToBottom).toHaveBeenCalled();

      dispose();
    });

    it('should scroll to bottom on mid-animation height adjustments while keyboard stays open', async () => {
      const isTouchDeviceMock = vi.mocked(isTouchDevice);
      const getKeyboardHeightMock = vi.mocked(getKeyboardHeight);
      const isVirtualKeyboardOpenMock = vi.mocked(isVirtualKeyboardOpen);

      isTouchDeviceMock.mockReturnValue(true);

      const [kbHeight, setKbHeight] = createSignal(0);
      const [kbOpen, setKbOpen] = createSignal(false);
      getKeyboardHeightMock.mockImplementation(() => kbHeight());
      isVirtualKeyboardOpenMock.mockImplementation(() => kbOpen());

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // Open keyboard
      setKbHeight(300);
      setKbOpen(true);
      await vi.advanceTimersByTimeAsync(200);

      mockScrollToBottom.mockClear();
      mockFit.mockClear();

      // Height adjustment while keyboard stays open (e.g. Samsung address bar)
      setKbHeight(350);
      await vi.advanceTimersByTimeAsync(200);

      expect(mockFit).toHaveBeenCalled();
      // Always scroll to bottom when keyboard is open — fit() can reset scroll
      // position, so we must re-anchor to prevent "jump to top"
      expect(mockScrollToBottom).toHaveBeenCalled();

      dispose();
    });

    it('REQ-MOB-001 AC5: skips the keyboard refit (no fit, no PTY resize) when the container has zero visible height', async () => {
      // Inactive / hidden pane: container reports zero height. The layout
      // recalculation must be skipped to avoid corrupting row math.
      Object.defineProperty(containerEl, 'clientHeight', { value: 0, configurable: true });

      const isTouchDeviceMock = vi.mocked(isTouchDevice);
      const getKeyboardHeightMock = vi.mocked(getKeyboardHeight);
      const isVirtualKeyboardOpenMock = vi.mocked(isVirtualKeyboardOpen);

      isTouchDeviceMock.mockReturnValue(true);

      const [kbHeight, setKbHeight] = createSignal(0);
      const [kbOpen, setKbOpen] = createSignal(false);
      getKeyboardHeightMock.mockImplementation(() => kbHeight());
      isVirtualKeyboardOpenMock.mockImplementation(() => kbOpen());

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      mockFit.mockClear();
      mockScrollToBottom.mockClear();
      vi.mocked(terminalStore.resize).mockClear();

      // Keyboard opens, but the container is zero-height.
      setKbHeight(300);
      setKbOpen(true);
      await vi.advanceTimersByTimeAsync(200);

      // Both the leading-edge microtask fit and the trailing-edge debounced fit
      // are guarded by `clientHeight === 0` → no fit, no scroll, no PTY resize.
      expect(mockFit).not.toHaveBeenCalled();
      expect(mockScrollToBottom).not.toHaveBeenCalled();
      expect(terminalStore.resize).not.toHaveBeenCalled();

      dispose();
    });

    it('REQ-MOB-010 AC2: suppresses competing fits while a keyboard refit is pending', async () => {
      const isTouchDeviceMock = vi.mocked(isTouchDevice);
      const getKeyboardHeightMock = vi.mocked(getKeyboardHeight);

      // Mobile device
      isTouchDeviceMock.mockReturnValue(true);

      // Use a SolidJS signal to back the mock so the keyboard effect re-tracks
      const [kbHeight, setKbHeight] = createSignal(0);
      getKeyboardHeightMock.mockImplementation(() => kbHeight());

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // Clear mount-time fit calls
      mockFit.mockClear();

      // Trigger keyboard height change — sets kbDebouncePending = true
      flush(() => setKbHeight(300));

      // At this point kbDebouncePending is true (debounce timer hasn't fired).
      // No synchronous fit() calls should happen because:
      //  - The keyboard refit effect only starts a debounce timer (no immediate fit)
      //  - The active-state effect's fit() is guarded by kbDebouncePending
      //  - The ResizeObserver's fit() is also guarded by kbDebouncePending
      expect(mockFit).not.toHaveBeenCalled();

      // Now advance past debounce — the debounced keyboard refit should call fit()
      await vi.advanceTimersByTimeAsync(KEYBOARD_REFIT_DEBOUNCE_MS + 50);

      // fit() should have been called at least once (by the debounced refit callback;
      // other deferred effects like document.fonts.ready may also contribute)
      expect(mockFit).toHaveBeenCalled();

      dispose();
    });
  });

  describe('named constants / REQ-MOB-008 (cursor visible for all agents)', () => {
    it('DECTCEM_CURSOR_PARAM equals 25', () => {
      expect(DECTCEM_CURSOR_PARAM).toBe(25);
    });

    it('KEYBOARD_REFIT_DEBOUNCE_MS equals 150', () => {
      expect(KEYBOARD_REFIT_DEBOUNCE_MS).toBe(150);
    });
  });

  describe('extracted functions', () => {
    it.each([
      ['mono', 'monospace'], ['ibm-plex-mono', "'Brand IBM Plex Mono'"], ['fira-code', "'Brand Fira Code'"],
      ['cascadia-code', "'Brand Cascadia Code'"], ['source-code-pro', "'Brand Source Code Pro'"],
      ['geist-mono', "'Brand Geist Mono'"], ['dm-sans', "'JetBrains Mono'"], ['fraunces', "'JetBrains Mono'"],
      ['inter', "'JetBrains Mono'"], ['georgia', "'JetBrains Mono'"], ['', "'JetBrains Mono'"],
    ])('uses grid-safe Branding fonts for %s', (font, expected) => {
      document.documentElement.dataset.brandFont = font;
      const dispose = mountTerminalRoot(dispose => {
        useTerminal(defaultProps).containerRef(containerEl);
        return dispose;
      });
      try {
        expect(XTerm).toHaveBeenCalledWith(expect.objectContaining({ fontFamily: expect.stringMatching('^' + expected + '(,|$)') }));
      } finally {
        delete document.documentElement.dataset.brandFont;
        dispose();
      }
    });

    it.each([['80', 11.2], ['100', 14], ['120', 16.8]])('uses the saved %s percent scale for terminal cells', (scale, size) => {
      document.documentElement.dataset.brandScale = String(scale);
      const dispose = mountTerminalRoot(dispose => {
        useTerminal(defaultProps).containerRef(containerEl);
        return dispose;
      });
      try {
        expect(XTerm).toHaveBeenCalledWith(expect.objectContaining({ fontSize: size, fontFamily: expect.stringContaining('monospace') }));
      } finally {
        delete document.documentElement.dataset.brandScale;
        dispose();
      }
    });

    it.each([false, true])('updates retained Terminal colors on accent edits and reset (transparent=%s)', async transparent => {
      const style = document.documentElement.style;
      const previous = style.getPropertyValue('--accent-hue');
      const palette = document.createElement('div').style;
      vi.mocked(window.getComputedStyle).mockReturnValue(palette);
      const defaults = { background: '#1a2332', black: '#1a2332', brightBlack: '#627088' };
      const custom = { background: '#321a1a', black: '#321a1a', brightBlack: '#886262' };
      const pane = mountTerminalRoot(dispose => {
        const terminal = useTerminal(defaultProps, transparent);
        terminal.containerRef(containerEl);
        return { terminal, dispose };
      });
      try {
        const original = pane.terminal.terminal()!;
        const cursor = (final: string) => {
          const [, handle] = mockTerminalInstance.parser.registerCsiHandler.mock.calls.find(([id]) => id.final === final)!;
          handle([25]);
        };
        cursor('l');
        palette.setProperty('--color-terminal-theme-bg', custom.background);
        palette.setProperty('--color-terminal-theme-black', custom.black);
        palette.setProperty('--color-terminal-theme-bright-black', custom.brightBlack);
        style.setProperty('--accent-hue', '0');
        await vi.waitFor(() => expect(original.options.theme).toMatchObject({
          ...custom, background: transparent ? '#00000000' : custom.background, cursor: 'transparent', cursorAccent: 'transparent',
        }));
        cursor('h');
        const shownCursor = original.options.theme?.cursor;
        expect(shownCursor).toMatch(/^#[\da-f]{6}$/i);
        expect(original.options.theme?.cursorAccent).toBe(custom.background);
        palette.cssText = '';
        style.removeProperty('--accent-hue');
        await vi.waitFor(() => expect(original.options.theme).toMatchObject({
          ...defaults, background: transparent ? '#00000000' : defaults.background,
          cursor: shownCursor, cursorAccent: defaults.background,
        }));
        expect(pane.terminal.terminal()).toBe(original);
      } finally {
        pane.dispose();
        style.setProperty('--accent-hue', previous);
      }
    });

    it('refits a retained terminal after font and scale changes without re-opening it', async () => {
      const root = document.documentElement;
      let finishLoading!: () => void;
      const loading = new Promise<void>(resolve => { finishLoading = resolve; });
      Object.defineProperty(document, 'fonts', {
        value: { ready: Promise.resolve(), load: () => loading }, configurable: true,
      });
      const pane = mountTerminalRoot(dispose => {
        const terminal = useTerminal(defaultProps);
        terminal.containerRef(containerEl);
        return { terminal, dispose };
      });
      try {
        const original = pane.terminal.terminal()!;
        await document.fonts.ready;
        mockFit.mockImplementation(() => { Object.assign(original, { cols: 68, rows: 20 }); });
        root.dataset.brandFont = 'geist-mono';
        root.dataset.brandScale = '110';
        await vi.waitFor(() => expect(original.options.fontFamily).toContain('Brand Geist Mono'));
        expect(original.options.fontSize).toBe(15.4);
        expect(pane.terminal.dimensions()).toEqual({ cols: 80, rows: 24 });
        finishLoading();
        await vi.waitFor(() => expect(pane.terminal.dimensions()).toEqual({ cols: 68, rows: 20 }));
        expect(terminalStore.resize).toHaveBeenCalledWith(defaultProps.sessionId, defaultProps.terminalId, 68, 20);
        root.dataset.brandFont = 'georgia';
        delete root.dataset.brandScale;
        await vi.waitFor(() => expect(original.options.fontFamily).toContain('JetBrains Mono'));
        expect(original.options.fontSize).toBe(12.6);
        expect(pane.terminal.terminal()).toBe(original);
      } finally {
        pane.dispose();
        delete root.dataset.brandFont;
        delete root.dataset.brandScale;
      }
    });

    it('initializeTerminal creates Terminal with correct options', async () => {
      const { Terminal } = await import('@xterm/xterm');

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // Terminal constructor should have been called with expected options
      expect(Terminal).toHaveBeenCalledWith(
        expect.objectContaining({
          cursorBlink: true,
          cursorStyle: 'bar',
          fontSize: 12.6,
          lineHeight: 1.2,
          allowProposedApi: true,
          convertEol: true,
          scrollback: 5000,
          // Keystroke re-anchoring is app-owned (onData → BufferService);
          // xterm's built-in path resolves through clamp-vulnerable DOM state.
          scrollOnUserInput: false,
        })
      );

      dispose();
    });

    it('REQ-TERM-014 AC6: user input while reading scrollback re-anchors the viewport to the live bottom', () => {
      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // The onData mock is declared parameterless, so its recorded calls must
      // be re-typed to reach the registered listener.
      const onDataCalls = vi.mocked(mockTerminalInstance.onData).mock.calls as unknown as Array<[(data: string) => void]>;
      expect(onDataCalls.length).toBeGreaterThan(0);
      const handler = onDataCalls[onDataCalls.length - 1][0];

      const active = mockTerminalInstance.buffer.active as any;
      const prevType = active.type;
      const prevViewportY = active.viewportY;
      const prevBaseY = active.baseY;
      try {
        // Reading scrollback: any input route re-anchors (fallback path —
        // the mock has no _bufferService, so the public anchor is used).
        // Mount-time effects legitimately anchor a bottom viewport; drop
        // those calls so the assertion isolates the input-driven anchor.
        Object.assign(active, { type: 'normal', viewportY: 100, baseY: 500 });
        mockScrollToBottom.mockClear();
        handler('x');
        expect(mockScrollToBottom).toHaveBeenCalledTimes(1);

        // Already at the bottom: input does not inject a scroll.
        mockScrollToBottom.mockClear();
        Object.assign(active, { viewportY: 500, baseY: 500 });
        handler('y');
        expect(mockScrollToBottom).not.toHaveBeenCalled();

        // Alternate-buffer applications own their screen: no re-anchor.
        Object.assign(active, { type: 'alternate', viewportY: 0, baseY: 80 });
        handler('z');
        expect(mockScrollToBottom).not.toHaveBeenCalled();
      } finally {
        Object.assign(active, { type: prevType, viewportY: prevViewportY, baseY: prevBaseY });
      }

      dispose();
    });

    it('REQ-MOB-016 AC2: swaps a textarea created during terminal.open() for a password input and restores createElement afterward', () => {
      vi.mocked(isTouchDevice).mockReturnValue(true);

      const origCreateElement = document.createElement.bind(document);
      let createdDuringOpen: HTMLElement | undefined;

      // initializeTerminal installs the createElement monkey-patch, calls
      // term.open(container), then restores createElement in a finally block.
      // Drive a textarea creation *during* open() so the patch is exercised.
      mockTerminalOpen.mockImplementationOnce(() => {
        createdDuringOpen = document.createElement('textarea');
      });

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // The textarea request was intercepted and turned into a password input
      // (so the mobile OS suppresses autocorrect), with focus neutralized.
      expect(createdDuringOpen).toBeDefined();
      expect(createdDuringOpen!.tagName).toBe('INPUT');
      expect(createdDuringOpen!.getAttribute('type')).toBe('password');

      // The patch is scoped to open(): afterward, creating a textarea yields a
      // real textarea again (createElement was restored).
      const afterOpen = document.createElement('textarea');
      expect(afterOpen.tagName).toBe('TEXTAREA');

      dispose();
      // Restore in case the assertion above ran before restoration (defensive).
      document.createElement = origCreateElement;
    });

    it('setupMobileTerminal is called when touch device detected', async () => {
      const isTouchDeviceMock = vi.mocked(isTouchDevice);
      isTouchDeviceMock.mockReturnValue(true);

      const { setupMobileInput } = await import('../../lib/terminal-mobile-input');

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // setupMobileInput should be called on mobile devices
      expect(setupMobileInput).toHaveBeenCalled();

      dispose();
    });
  });

  describe('Samsung focusout keyboard dismiss (Fix 1) / REQ-MOB-011 (Samsung keyboard state recovery)', () => {
    beforeEach(() => {
      vi.mocked(isTouchDevice).mockReturnValue(true);
    });

    afterEach(() => {
      vi.mocked(isTouchDevice).mockReturnValue(false);
      // Reset isSamsungBrowser
      (mobileModule as any).isSamsungBrowser = false;
    });

    it('should register focusout handler on Samsung to detect back-button keyboard dismiss', () => {
      (mobileModule as any).isSamsungBrowser = true;

      // Provide a textarea on the mock terminal for the handler to attach to
      const mockTextarea = document.createElement('textarea');
      const addEventSpy = vi.spyOn(mockTextarea, 'addEventListener');
      mockTerminalInstance.textarea = mockTextarea as any;

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // Should have attached a focusout handler
      expect(addEventSpy).toHaveBeenCalledWith('focusout', expect.any(Function));

      dispose();
      mockTerminalInstance.textarea = null;
    });

    it('should call forceResetKeyboardState when focusout fires while keyboard is open on Samsung', async () => {
      (mobileModule as any).isSamsungBrowser = true;
      vi.mocked(isVirtualKeyboardOpen).mockReturnValue(true);
      // Genuine back-button dismiss: focus has left every terminal surface.
      vi.mocked(mobileModule.isFocusOnTerminalInput).mockReturnValue(false);

      const mockTextarea = document.createElement('textarea');
      mockTerminalInstance.textarea = mockTextarea as any;

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // Simulate focusout event (Samsung back-button dismiss)
      mockTextarea.dispatchEvent(new Event('focusout'));
      // Handler defers one tick before deciding dismiss-vs-handoff.
      await new Promise((r) => setTimeout(r, 0));

      expect(forceResetKeyboardState).toHaveBeenCalled();

      dispose();
      mockTerminalInstance.textarea = null;
    });

    it('does NOT forceReset on focusout when focus moved to a sibling terminal pane (handoff)', async () => {
      (mobileModule as any).isSamsungBrowser = true;
      vi.mocked(isVirtualKeyboardOpen).mockReturnValue(true);
      // Pane-to-pane handoff: focus stays on a terminal input iframe.
      vi.mocked(mobileModule.isFocusOnTerminalInput).mockReturnValue(true);

      const mockTextarea = document.createElement('textarea');
      mockTerminalInstance.textarea = mockTextarea as any;

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      vi.mocked(forceResetKeyboardState).mockClear();
      mockTextarea.dispatchEvent(new Event('focusout'));
      await new Promise((r) => setTimeout(r, 0));

      expect(forceResetKeyboardState).not.toHaveBeenCalled();

      dispose();
      mockTerminalInstance.textarea = null;
    });

    it('clears the pending focusout defer on cleanup so it cannot fire after unmount', async () => {
      (mobileModule as any).isSamsungBrowser = true;
      vi.mocked(isVirtualKeyboardOpen).mockReturnValue(true);
      vi.mocked(mobileModule.isFocusOnTerminalInput).mockReturnValue(false);

      const mockTextarea = document.createElement('textarea');
      mockTerminalInstance.textarea = mockTextarea as any;

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      vi.mocked(forceResetKeyboardState).mockClear();
      // Schedule the deferred dismiss decision, then tear down before the tick fires.
      mockTextarea.dispatchEvent(new Event('focusout'));
      dispose();
      // The unmount teardown itself may reset once; capture that baseline.
      const afterCleanup = vi.mocked(forceResetKeyboardState).mock.calls.length;
      await new Promise((r) => setTimeout(r, 0));

      // Timer was cleared on cleanup, so the deferred callback adds no further reset.
      expect(vi.mocked(forceResetKeyboardState).mock.calls.length).toBe(afterCleanup);

      mockTerminalInstance.textarea = null;
    });

    it('should NOT register focusout handler on non-Samsung browsers', () => {
      (mobileModule as any).isSamsungBrowser = false;

      const mockTextarea = document.createElement('textarea');
      const addEventSpy = vi.spyOn(mockTextarea, 'addEventListener');
      mockTerminalInstance.textarea = mockTextarea as any;

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      const focusoutCalls = addEventSpy.mock.calls.filter(([type]) => type === 'focusout');
      expect(focusoutCalls).toHaveLength(0);

      dispose();
      mockTerminalInstance.textarea = null;
    });
  });

  describe('REQ-MOB-015: keyboard persists across terminal pane focus handoff', () => {
    beforeEach(() => {
      vi.mocked(isTouchDevice).mockReturnValue(true);
    });
    afterEach(() => {
      vi.mocked(isTouchDevice).mockReturnValue(false);
    });

    it('AC2: keeps shared keyboard state when a pane loses focus to a sibling terminal pane', () => {
      // Handoff: focus stays on a terminal input iframe.
      vi.mocked(mobileModule.isFocusOnTerminalInput).mockReturnValue(true);
      const [focused, setFocused] = createSignal(true);

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, get focused() { return focused(); } });
        result.containerRef(containerEl);
        return dispose;
      });

      vi.mocked(disableVirtualKeyboardOverlay).mockClear();
      vi.mocked(forceResetKeyboardState).mockClear();

      // Deselect this pane — focus is handed to a sibling pane.
      flush(() => setFocused(false));

      expect(disableVirtualKeyboardOverlay).not.toHaveBeenCalled();
      expect(forceResetKeyboardState).not.toHaveBeenCalled();

      dispose();
    });

    it('AC4: tears down shared keyboard state when focus leaves the terminal entirely', () => {
      // Exit: focus is no longer on any terminal input.
      vi.mocked(mobileModule.isFocusOnTerminalInput).mockReturnValue(false);
      const [focused, setFocused] = createSignal(true);

      const dispose = mountTerminalRoot((dispose) => {
        const result = useTerminal({ ...defaultProps, get focused() { return focused(); } });
        result.containerRef(containerEl);
        return dispose;
      });

      vi.mocked(disableVirtualKeyboardOverlay).mockClear();
      vi.mocked(forceResetKeyboardState).mockClear();

      flush(() => setFocused(false));

      expect(disableVirtualKeyboardOverlay).toHaveBeenCalled();
      expect(forceResetKeyboardState).toHaveBeenCalled();

      dispose();
    });
  });

  describe('kbDebounceTimer race fix (Fix 3)', () => {
    it('REQ-MOB-010 AC1/AC2: fits after viewport resizing once keyboard refit finishes', async () => {
      vi.useFakeTimers();

      let resizeObserver: (ResizeObserver & { callback: ResizeObserverCallback }) | undefined;
      vi.spyOn(ResizeObserver.prototype, 'observe').mockImplementation(function (this: ResizeObserver) {
        resizeObserver = this as ResizeObserver & { callback: ResizeObserverCallback };
      });

      const isTouchDeviceMock = vi.mocked(isTouchDevice);
      const getKeyboardHeightMock = vi.mocked(getKeyboardHeight);

      isTouchDeviceMock.mockReturnValue(true);

      const [kbHeight, setKbHeight] = createSignal(0);
      getKeyboardHeightMock.mockImplementation(() => kbHeight());

      let result!: ReturnType<typeof useTerminal>;
      const dispose = mountTerminalRoot((dispose) => {
        result = useTerminal(defaultProps);
        result.containerRef(containerEl);
        return dispose;
      });

      // Trigger keyboard height change — starts debounce timer
      setKbHeight(300);

      // Let debounce timer fire and complete
      await vi.advanceTimersByTimeAsync(KEYBOARD_REFIT_DEBOUNCE_MS + 50);

      mockFit.mockClear();
      vi.mocked(terminalStore.resize).mockClear();
      mockFit.mockImplementation(() => {
        const terminal = result.terminal() as any;
        terminal.cols = 112;
        terminal.rows = 34;
      });

      expect(resizeObserver?.callback).toBeTypeOf('function');
      resizeObserver!.callback([], resizeObserver!);
      await vi.advanceTimersByTimeAsync(20);

      expect(mockFit).toHaveBeenCalled();
      expect(terminalStore.resize).toHaveBeenCalledWith(defaultProps.sessionId, defaultProps.terminalId, 112, 34);

      dispose();
      vi.useRealTimers();
    });
  });

  // Pointer-events toggle tests removed — xterm 6.0.0 moved scrolling to
  // SmoothScrollableElement (JS-based). Touch scrolling when keyboard is closed
  // is now handled by touch-gestures.ts via terminal.scrollLines().
});
