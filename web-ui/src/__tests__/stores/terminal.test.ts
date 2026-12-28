import { createEffect, createRoot, flush } from 'solid-js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { useScrollCorrection } from '../../hooks/useScrollCorrection';

// Mock constants before importing terminal store
vi.mock('../../lib/constants', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    // Short backoff window so fake-timer advances stay small: with base 50ms and
    // Math.random pinned to 1 (see beforeEach), reconnectBackoffMs(2)=100ms and
    // reconnectBackoffMs(3+)=200ms (capped). A huge connect-timeout keeps the
    // CONNECTING-freeze watchdog from firing in these socket-closes-at-t0 tests.
    WS_RECONNECT_BASE_MS: 50,
    WS_RECONNECT_MAX_MS: 200,
    WS_CONNECT_TIMEOUT_MS: 1_000_000,
    CSS_TRANSITION_DELAY_MS: 10,
  };
});

// Mock API client
vi.mock('../../api/client', () => ({
  getTerminalWebSocketUrl: vi.fn(
    (sessionId: string, terminalId: string, manual?: boolean) =>
      `ws://localhost/api/terminal/${sessionId}-${terminalId}/ws${manual ? '?manual=1' : ''}`
  ),
}));

// Import after mocks
import { terminalStore, sendInputToTerminal, reconnectDisconnectedTerminals, reconnectOnVisibilityReturn, scheduleDisconnect, cancelScheduledDisconnect, cleanupMapByPrefix, READ_HOLD_MAX_CHARS, RELEASE_SLICE_MAX_CHARS } from '../../stores/terminal';

// Get mock WebSocket class from global
const _MockWebSocket = globalThis.WebSocket as unknown as {
  new (url: string): WebSocket & {
    _simulateMessage: (data: string | ArrayBuffer) => void;
    _simulateError: () => void;
  };
  CONNECTING: number;
  OPEN: number;
  CLOSING: number;
  CLOSED: number;
};

// REQ-TERM-016: Terminal Pane Reconnect and Resize Authority
// REQ-TERM-019: Terminal WebSocket Control Frames and Protocol Guards

describe('Terminal Store / REQ-TERM-003 (WS reconnect with exponential backoff (reconnectBackoffMs)) / REQ-TERM-004 (WebSocket lifecycle: connect, attach, detach, close-codes 4503/1013) / REQ-TERM-008 (flushWriteBuffer batches xterm writes for performance)', () => {
  const sessionId = 'test-session-123';
  const terminalId = '1';

  // Mock terminal instance
  const createMockTerminal = (): Terminal =>
    ({
      cols: 80,
      rows: 24,
      options: { scrollback: 1000 },
      onData: vi.fn(() => ({ dispose: vi.fn() })),
      write: vi.fn((_data: string, cb?: () => void) => { if (cb) cb(); }),
      clear: vi.fn(),
      reset: vi.fn(),
      scrollToBottom: vi.fn(),
      refresh: vi.fn(),
      dispose: vi.fn(),
      buffer: { active: { viewportY: 100, baseY: 100 } },
    }) as unknown as Terminal;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    // Pin jitter so reconnectBackoffMs is deterministic: rand=1 ⇒ full (100%)
    // backoff, i.e. reconnectBackoffMs(2)=100ms, reconnectBackoffMs(3+)=200ms.
    vi.spyOn(Math, 'random').mockReturnValue(1);
    // Write batching uses setTimeout(cb, 33) for 30fps throttle.
    // Fake timers handle this — tests must advance by ≥33ms to flush writes.
    // Also stub rAF for any remaining callers (ResizeObserver, etc).
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 0; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
    // Clean up any connections
    terminalStore.disposeAll();
  });

  describe('getConnectionState', () => {
    it('should return "disconnected" for unknown session/terminal', () => {
      const state = terminalStore.getConnectionState('unknown', '1');
      expect(state).toBe('disconnected');
    });
  });

  describe('setTerminal', () => {
    it('should store terminal instance', () => {
      const terminal = createMockTerminal();
      terminalStore.setTerminal(sessionId, terminalId, terminal);

      const storedTerminal = terminalStore.getTerminal(sessionId, terminalId);
      expect(storedTerminal).toBe(terminal);
    });

    it('should return undefined for unknown terminal', () => {
      const terminal = terminalStore.getTerminal('unknown', '1');
      expect(terminal).toBeUndefined();
    });
  });

  describe('connect', () => {
    it('should set connection state to "connecting" initially', () => {
      const terminal = createMockTerminal();

      terminalStore.connect(sessionId, terminalId, terminal);

      expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('connecting');
    });

    it('should return a cleanup function', () => {
      const terminal = createMockTerminal();

      const cleanup = terminalStore.connect(sessionId, terminalId, terminal);

      expect(typeof cleanup).toBe('function');
    });

    it('REQ-TERM-012: stale cleanup from an older connection cannot close a newer connection for the same terminal', () => {
      const OriginalWebSocket = globalThis.WebSocket;
      const sockets: Array<WebSocket & { send: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; _open: () => void; readyState: number }> = [];
      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        onopen: (() => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        readyState: number = WebSocket.CONNECTING;
        binaryType = 'arraybuffer';
        send = vi.fn();
        close = vi.fn(() => { this.readyState = WebSocket.CLOSED; });
        constructor(_url: string) { sockets.push(this as any); }
        _open() { this.readyState = WebSocket.OPEN; this.onopen?.(); }
      } as unknown as typeof WebSocket);

      try {
        const firstCleanup = terminalStore.connect(sessionId, terminalId, createMockTerminal());
        sockets[0]._open();
        const secondCleanup = terminalStore.connect(sessionId, terminalId, createMockTerminal());
        sockets[1]._open();

        firstCleanup();

        expect(sendInputToTerminal(sessionId, terminalId, 'x')).toBe(true);
        expect(sockets[1].send).toHaveBeenCalledWith('x');
        expect(sockets[1].close).not.toHaveBeenCalled();
        secondCleanup();
      } finally {
        vi.stubGlobal('WebSocket', OriginalWebSocket);
      }
    });

    it('should set connection state to "connected" on WebSocket open', async () => {
      const terminal = createMockTerminal();

      terminalStore.connect(sessionId, terminalId, terminal);

      // Allow WebSocket to simulate opening
      await vi.advanceTimersByTimeAsync(0);

      expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('connected');
    });

    it('should send initial resize on connection', async () => {
      const terminal = {
        ...createMockTerminal(),
        cols: 120,
        rows: 40,
      } as unknown as Terminal;

      // Track WebSocket send calls
      const sendSpy = vi.fn();
      const OriginalWebSocket = globalThis.WebSocket;
      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        send = sendSpy;
        constructor(url: string) {
          super(url);
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);

      // Allow WebSocket to open
      await vi.advanceTimersByTimeAsync(0);

      expect(sendSpy).toHaveBeenCalledWith(
        JSON.stringify({ type: 'resize', cols: 120, rows: 40 })
      );

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('suppresses hidden Code input, focus and resize on the wire, including after reconnect', async () => {
      const terminal = createMockTerminal();
      let input: (data: string) => void = () => {};
      vi.mocked(terminal.onData).mockImplementation(listener => {
        input = listener;
        return { dispose() {} };
      });
      let revealed = false;
      const sent = vi.fn();
      const OriginalWebSocket = globalThis.WebSocket;
      vi.stubGlobal('WebSocket', class extends OriginalWebSocket {
        send(data: string) { sent(data); }
      });
      try {
        terminalStore.connect(sessionId, terminalId, terminal, undefined, false, true, false, () => revealed);
        await vi.advanceTimersByTimeAsync(0);
        expect(sent).not.toHaveBeenCalled();
        terminalStore.reconnect(sessionId, terminalId);
        await vi.advanceTimersByTimeAsync(0);
        expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('connected');
        input('hidden input');
        expect(sendInputToTerminal(sessionId, terminalId, 'hidden command')).toBe(false);
        terminalStore.claimResizeAuthority(sessionId, terminalId);
        terminalStore.resize(sessionId, terminalId, 120, 40);
        expect(sent).not.toHaveBeenCalled();

        revealed = true;
        terminalStore.claimResizeAuthority(sessionId, terminalId);
        terminalStore.resize(sessionId, terminalId, 120, 40);
        input('visible input');
        expect(sent.mock.calls.flat()).toEqual([
          JSON.stringify({ type: 'focus' }), JSON.stringify({ type: 'resize', cols: 120, rows: 40 }), 'visible input',
        ]);
      } finally { vi.stubGlobal('WebSocket', OriginalWebSocket); }
    });

    it('should dispose existing input handler before creating new one', async () => {
      const terminal = createMockTerminal();
      const listeners = new Set<(data: string) => void>();
      const disposeFn = vi.fn();
      (terminal.onData as ReturnType<typeof vi.fn>).mockImplementation((listener: (data: string) => void) => {
        listeners.add(listener);
        return { dispose: () => { disposeFn(); listeners.delete(listener); } };
      });
      const OriginalWebSocket = globalThis.WebSocket;
      const sent: string[][] = [];
      vi.stubGlobal('WebSocket', class extends OriginalWebSocket {
        private readonly output: string[];
        constructor(url: string) { super(url); this.output = []; sent.push(this.output); }
        send(data: string) { this.output.push(data); }
      });

      // First connection
      terminalStore.setTerminal(sessionId, terminalId, terminal);
      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      // Reconnect the retained terminal through the actual owner.
      terminalStore.reconnect(sessionId, terminalId);
      await vi.advanceTimersByTimeAsync(0);

      expect(disposeFn).toHaveBeenCalled();
      const before = sent.map(messages => [...messages]);
      // One xterm input event is delivered to all still-subscribed listeners.
      for (const listener of listeners) listener('x');
      expect(sent[0]).toEqual(before[0]);
      expect(sent[1]).toEqual([...before[1], 'x']);
    });
  });

  describe('disconnect', () => {
    it('should set connection state to "disconnected"', async () => {
      const terminal = createMockTerminal();

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      terminalStore.disconnect(sessionId, terminalId);

      expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('disconnected');
    });
  });

  // REQ-TERM-020 AC1: quiet teardown — tearing down an in-flight (CONNECTING)
  // connection during rapid enter/exit must not force-close the socket (which
  // makes the browser log "WebSocket is closed before the connection is
  // established") nor surface a spurious onerror. An open socket is still closed.
  describe('REQ-TERM-020 AC1: quiet teardown of in-flight connections', () => {
    function stubControllableWebSocket(sockets: Array<{ readyState: number; close: ReturnType<typeof vi.fn>; onopen: (() => void) | null; onerror: ((e: Event) => void) | null; onclose: ((e: CloseEvent) => void) | null }>, autoOpen: boolean) {
      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        readyState = 0;
        binaryType = 'arraybuffer';
        onopen: (() => void) | null = null;
        onmessage: ((e: MessageEvent) => void) | null = null;
        onerror: ((e: Event) => void) | null = null;
        onclose: ((e: CloseEvent) => void) | null = null;
        send = vi.fn();
        close = vi.fn(() => { this.readyState = 3; });
        constructor(_url: string) {
          sockets.push(this as never);
          if (autoOpen) {
            setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0);
          }
        }
      } as unknown as typeof WebSocket);
    }

    it('does NOT force-close a still-CONNECTING socket (avoids "closed before established"), but still releases the connection', () => {
      const OriginalWebSocket = globalThis.WebSocket;
      const sockets: Array<{ readyState: number; close: ReturnType<typeof vi.fn>; onopen: (() => void) | null; onerror: ((e: Event) => void) | null; onclose: ((e: CloseEvent) => void) | null }> = [];
      stubControllableWebSocket(sockets, false); // never opens — stays CONNECTING
      try {
        terminalStore.connect(sessionId, terminalId, createMockTerminal());
        expect(sockets[0].readyState).toBe(0); // CONNECTING

        terminalStore.disconnect(sessionId, terminalId);

        // The mid-handshake socket is NOT force-closed (that is what logs the warning)...
        expect(sockets[0].close).not.toHaveBeenCalled();
        // ...but the connection is still fully released.
        expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('disconnected');
        expect(terminalStore.isConnected(sessionId, terminalId)).toBe(false);
      } finally {
        vi.stubGlobal('WebSocket', OriginalWebSocket);
      }
    });

    it('still force-closes a socket that has actually OPENED', async () => {
      const OriginalWebSocket = globalThis.WebSocket;
      const sockets: Array<{ readyState: number; close: ReturnType<typeof vi.fn>; onopen: (() => void) | null; onerror: ((e: Event) => void) | null; onclose: ((e: CloseEvent) => void) | null }> = [];
      stubControllableWebSocket(sockets, true); // opens on next tick
      try {
        terminalStore.connect(sessionId, terminalId, createMockTerminal());
        await vi.advanceTimersByTimeAsync(0);
        expect(sockets[0].readyState).toBe(1); // OPEN

        terminalStore.disconnect(sessionId, terminalId);

        expect(sockets[0].close).toHaveBeenCalled();
      } finally {
        vi.stubGlobal('WebSocket', OriginalWebSocket);
      }
    });

    it('does NOT log an error when an aborted in-flight socket later errors', () => {
      const OriginalWebSocket = globalThis.WebSocket;
      const sockets: Array<{ readyState: number; close: ReturnType<typeof vi.fn>; onopen: (() => void) | null; onerror: ((e: Event) => void) | null; onclose: ((e: CloseEvent) => void) | null }> = [];
      stubControllableWebSocket(sockets, false);
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        terminalStore.connect(sessionId, terminalId, createMockTerminal());
        terminalStore.disconnect(sessionId, terminalId);
        errorSpy.mockClear();

        // The orphaned handshake now fails — browser fires onerror on the aborted socket.
        sockets[0].onerror?.(new Event('error'));

        expect(errorSpy).not.toHaveBeenCalled();
      } finally {
        errorSpy.mockRestore();
        vi.stubGlobal('WebSocket', OriginalWebSocket);
      }
    });
  });

  describe('isConnected', () => {
    it('should return false when not connected', () => {
      expect(terminalStore.isConnected(sessionId, terminalId)).toBe(false);
    });

    it('should return true when connected', async () => {
      const terminal = createMockTerminal();

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      expect(terminalStore.isConnected(sessionId, terminalId)).toBe(true);
    });

    it('should return false after disconnect', async () => {
      const terminal = createMockTerminal();

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);
      terminalStore.disconnect(sessionId, terminalId);

      expect(terminalStore.isConnected(sessionId, terminalId)).toBe(false);
    });
  });

  describe('REQ-TERM-023 AC2/AC3: agent-event control frames', () => {
    it('sends event-specific dispositions and display confirmations on the originating socket', async () => {
      const terminal = createMockTerminal();
      const sendSpy = vi.fn();
      const OriginalWebSocket = globalThis.WebSocket;
      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        send = sendSpy;
        constructor(url: string) { super(url); }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);
      terminalStore.submitAgentEventDisposition(sessionId, terminalId, 'event-a', 'suppress');
      terminalStore.submitAgentEventDisposition(sessionId, terminalId, 'event-b', 'display-request');
      terminalStore.confirmAgentEventDisplay(sessionId, terminalId, 'event-b');

      expect(sendSpy).toHaveBeenCalledWith(JSON.stringify({
        type: 'agent-event-disposition', eventId: 'event-a', disposition: 'suppress',
      }));
      expect(sendSpy).toHaveBeenCalledWith(JSON.stringify({
        type: 'agent-event-disposition', eventId: 'event-b', disposition: 'display-request',
      }));
      expect(sendSpy).toHaveBeenCalledWith(JSON.stringify({
        type: 'agent-event-displayed', eventId: 'event-b',
      }));
      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('dispatches validated server event/grant/cancel controls without writing them to xterm', async () => {
      const terminal = createMockTerminal();
      const OriginalWebSocket = globalThis.WebSocket;
      let socket: (WebSocket & { _simulateMessage(data: string): void }) | undefined;
      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          socket = this as unknown as WebSocket & { _simulateMessage(data: string): void };
        }
      } as unknown as typeof WebSocket);
      const callback = vi.fn();
      const dispose = terminalStore.registerAgentEventCallback(sessionId, terminalId, callback);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);
      socket?._simulateMessage(JSON.stringify({ type: 'agent-event', eventId: 'event-a', kind: 'input-required' }));
      socket?._simulateMessage(JSON.stringify({ type: 'agent-event-display-granted', eventId: 'event-a', kind: 'input-required' }));
      socket?._simulateMessage(JSON.stringify({ type: 'agent-event-cancelled', eventId: 'event-a' }));
      await vi.advanceTimersByTimeAsync(40);

      expect(callback.mock.calls.map(([message]) => message)).toEqual([
        { type: 'agent-event', eventId: 'event-a', kind: 'input-required' },
        { type: 'agent-event-display-granted', eventId: 'event-a', kind: 'input-required' },
        { type: 'agent-event-cancelled', eventId: 'event-a' },
      ]);
      expect(terminal.write).not.toHaveBeenCalledWith(expect.stringContaining('agent-event'));
      dispose();
      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('drops malformed agent-event controls instead of dispatching or writing them as terminal output', async () => {
      const terminal = createMockTerminal();
      const OriginalWebSocket = globalThis.WebSocket;
      let socket: (WebSocket & { _simulateMessage(data: string): void }) | undefined;
      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          socket = this as unknown as WebSocket & { _simulateMessage(data: string): void };
        }
      } as unknown as typeof WebSocket);
      const callback = vi.fn();
      const dispose = terminalStore.registerAgentEventCallback(sessionId, terminalId, callback);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);
      for (const message of [
        { type: 'agent-event', eventId: '', kind: 'input-required' },
        { type: 'agent-event', eventId: 'event-a', kind: 'unknown' },
        { type: 'agent-event-display-granted', eventId: 7, kind: 'input-required' },
        { type: 'agent-event-cancelled', eventId: 'x'.repeat(300) },
      ]) socket?._simulateMessage(JSON.stringify(message));
      await vi.advanceTimersByTimeAsync(40);

      expect(callback).not.toHaveBeenCalled();
      expect(terminal.write).not.toHaveBeenCalled();
      dispose();
      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });
  });

  describe('resize', () => {
    it('should send resize message when connected', async () => {
      const terminal = createMockTerminal();
      const sendSpy = vi.fn();
      const OriginalWebSocket = globalThis.WebSocket;
      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        send = sendSpy;
        constructor(url: string) {
          super(url);
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      terminalStore.resize(sessionId, terminalId, 100, 50);

      expect(sendSpy).toHaveBeenCalledWith(
        JSON.stringify({ type: 'resize', cols: 100, rows: 50 })
      );

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-011: should send focus ownership control frame when connected', async () => {
      const terminal = createMockTerminal();
      const sendSpy = vi.fn();
      const OriginalWebSocket = globalThis.WebSocket;
      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        send = sendSpy;
        constructor(url: string) {
          super(url);
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      terminalStore.claimResizeAuthority(sessionId, terminalId);

      expect(sendSpy).toHaveBeenCalledWith(JSON.stringify({ type: 'focus' }));

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-011: sends queued focus before the initial resize when the WebSocket opens / REQ-TERM-016', async () => {
      const terminal = {
        ...createMockTerminal(),
        cols: 132,
        rows: 43,
      } as unknown as Terminal;
      const sendSpy = vi.fn();
      const OriginalWebSocket = globalThis.WebSocket;
      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        send = sendSpy;
        constructor(url: string) {
          super(url);
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      terminalStore.claimResizeAuthority(sessionId, terminalId);
      await vi.advanceTimersByTimeAsync(0);

      expect(sendSpy.mock.calls.map(([frame]) => frame)).toEqual([
        JSON.stringify({ type: 'focus' }),
        JSON.stringify({ type: 'resize', cols: 132, rows: 43 }),
      ]);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-011 / REQ-TERM-016 AC2: resends focused resize authority after a retry reconnect opens', async () => {
      const terminal = {
        ...createMockTerminal(),
        cols: 120,
        rows: 40,
      } as unknown as Terminal;
      const sendSpy = vi.fn();
      const sockets: Array<{
        readyState: number;
        onopen: ((event: Event) => void) | null;
        onclose: ((event: CloseEvent) => void) | null;
      }> = [];
      const OriginalWebSocket = globalThis.WebSocket;
      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        send = sendSpy;
        constructor(_url: string) {
          sockets.push(this);
          setTimeout(() => {
            this.readyState = 1;
            this.onopen?.(new Event('open'));
          }, 0);
        }
        close(): void {
          this.readyState = 3;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      terminalStore.claimResizeAuthority(sessionId, terminalId);
      await vi.advanceTimersByTimeAsync(0);
      expect(sendSpy.mock.calls.map(([frame]) => frame)).toEqual([
        JSON.stringify({ type: 'focus' }),
        JSON.stringify({ type: 'resize', cols: 120, rows: 40 }),
      ]);

      sendSpy.mockClear();
      sockets[0].readyState = 3;
      sockets[0].onclose?.({ code: 1006, reason: 'network' } as CloseEvent);
      await vi.runOnlyPendingTimersAsync();
      await vi.runOnlyPendingTimersAsync();

      expect(sendSpy.mock.calls.map(([frame]) => frame)).toEqual([
        JSON.stringify({ type: 'focus' }),
        JSON.stringify({ type: 'resize', cols: 120, rows: 40 }),
      ]);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-020 AC3: a successful open resets the backoff so a later drop retries from attempt 1', async () => {
      const OriginalWebSocket = globalThis.WebSocket;
      const sockets: Array<{
        readyState: number;
        onopen: ((event: Event) => void) | null;
        onclose: ((event: CloseEvent) => void) | null;
      }> = [];
      // Manual-control sockets (no auto-open): the test drives open/close itself.
      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        send = vi.fn();
        constructor(_url: string) { sockets.push(this as never); }
        close(): void { this.readyState = 3; }
      } as unknown as typeof WebSocket);
      try {
        terminalStore.connect(sessionId, terminalId, createMockTerminal());
        expect(sockets.length).toBe(1); // attempt 1, CONNECTING

        // Attempt 1 fails without ever opening → backoff advances to attempt 2
        // (reconnectBackoffMs(2) = 100ms with the pinned base/jitter).
        sockets[0].readyState = 3;
        sockets[0].onclose?.({ code: 1006, reason: 'network' } as CloseEvent);
        await vi.advanceTimersByTimeAsync(100);
        expect(sockets.length).toBe(2); // attempt 2

        // Attempt 2 OPENS successfully — the backoff counter must reset here.
        sockets[1].readyState = 1;
        sockets[1].onopen?.(new Event('open'));

        // The open connection now drops. With the reset, the next reconnect uses
        // the attempt-1 delay (50ms); without it, it would use attempt-3 (200ms).
        sockets[1].readyState = 3;
        sockets[1].onclose?.({ code: 1006, reason: 'network' } as CloseEvent);
        await vi.advanceTimersByTimeAsync(50);
        expect(sockets.length).toBe(3); // fires at 50ms only because backoff reset
      } finally {
        vi.stubGlobal('WebSocket', OriginalWebSocket);
      }
    });

    it('REQ-TERM-014: clears a stale queued focus claim before WebSocket open', async () => {
      const terminal = {
        ...createMockTerminal(),
        cols: 132,
        rows: 43,
      } as unknown as Terminal;
      const sendSpy = vi.fn();
      const OriginalWebSocket = globalThis.WebSocket;
      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        readyState = 0;
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        send = sendSpy;
        constructor(_url: string) {
          setTimeout(() => {
            this.readyState = 1;
            this.onopen?.(new Event('open'));
          }, 0);
        }
        close(): void {
          this.readyState = 3;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      terminalStore.claimResizeAuthority(sessionId, terminalId);
      terminalStore.clearPendingResizeAuthority(sessionId, terminalId);
      await vi.advanceTimersByTimeAsync(0);

      expect(sendSpy.mock.calls.map(([frame]) => frame)).toEqual([
        JSON.stringify({ type: 'resize', cols: 132, rows: 43 }),
      ]);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('should not throw when not connected', () => {
      expect(() => {
        terminalStore.resize(sessionId, terminalId, 100, 50);
        terminalStore.claimResizeAuthority(sessionId, terminalId);
      }).not.toThrow();
    });
  });

  describe('dispose', () => {
    it('should disconnect and dispose terminal', async () => {
      const terminal = createMockTerminal();

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      terminalStore.dispose(sessionId, terminalId);

      expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('disconnected');
      expect(terminal.dispose).toHaveBeenCalled();
    });

    it('REQ-TERM-002: sends a kill control frame before closing the terminal connection', async () => {
      const terminal = createMockTerminal();
      const sendSpy = vi.fn();
      const OriginalWebSocket = globalThis.WebSocket;
      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        send = sendSpy;
        constructor(url: string) {
          super(url);
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      terminalStore.dispose(sessionId, terminalId);

      expect(sendSpy).toHaveBeenCalledWith(JSON.stringify({ type: 'kill' }));

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-011: disposes local terminal UI without killing the PTY', async () => {
      const terminal = createMockTerminal();
      const sendSpy = vi.fn();
      const OriginalWebSocket = globalThis.WebSocket;
      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        send = sendSpy;
        constructor(url: string) {
          super(url);
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);
      sendSpy.mockClear();

      terminalStore.disposeLocalTerminal(sessionId, terminalId);

      expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('disconnected');
      expect(terminalStore.getTerminal(sessionId, terminalId)).toBeUndefined();
      expect(terminal.dispose).toHaveBeenCalled();
      expect(sendSpy).not.toHaveBeenCalledWith(JSON.stringify({ type: 'kill' }));

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('should clear stored terminal', async () => {
      const terminal = createMockTerminal();
      terminalStore.setTerminal(sessionId, terminalId, terminal);

      terminalStore.dispose(sessionId, terminalId);

      expect(terminalStore.getTerminal(sessionId, terminalId)).toBeUndefined();
    });
  });

  describe('disposeSession', () => {
    it('never publishes a connecting state without its message or a stale message after disposal', () => {
      const frames: Array<[string, string | null]> = [];
      const dispose = createRoot(dispose => {
        createEffect(
          () => [terminalStore.getConnectionState(sessionId, '1'), terminalStore.getRetryMessage(sessionId, '1')] as const,
          ([state, message]) => { frames.push([state, message]); },
        );
        return dispose;
      });
      try {
        flush();
        terminalStore.connect(sessionId, '1', createMockTerminal());
        terminalStore.disposeSession(sessionId);
        expect(frames).toContainEqual(['connecting', 'Connecting...']);
        expect(frames[frames.length - 1]).toEqual(['disconnected', null]);
        expect(frames.every(([state, message]) => state === 'connecting' ? message === 'Connecting...' : message === null)).toBe(true);
      } finally {
        dispose();
      }
    });

    it('clears a pending connection and its retry message before returning', () => {
      terminalStore.connect(sessionId, '1', createMockTerminal());
      expect(terminalStore.getConnectionState(sessionId, '1')).toBe('connecting');
      expect(terminalStore.getRetryMessage(sessionId, '1')).toBe('Connecting...');
      terminalStore.disposeSession(sessionId);
      expect(terminalStore.getConnectionState(sessionId, '1')).toBe('disconnected');
      expect(terminalStore.getRetryMessage(sessionId, '1')).toBeNull();
      expect(terminalStore.getTerminal(sessionId, '1')).toBeUndefined();
    });

    it('should dispose all terminals for a session', async () => {
      const terminal1 = createMockTerminal();
      const terminal2 = createMockTerminal();

      terminalStore.connect(sessionId, '1', terminal1);
      terminalStore.connect(sessionId, '2', terminal2);
      await vi.advanceTimersByTimeAsync(0);

      terminalStore.disposeSession(sessionId);

      expect(terminalStore.getConnectionState(sessionId, '1')).toBe('disconnected');
      expect(terminalStore.getConnectionState(sessionId, '2')).toBe('disconnected');
    });

    it('should clean up fitAddons, reconnectAttempts, and inputDisposables for the session', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const terminal1 = createMockTerminal();
      const terminal2 = createMockTerminal();
      const mockFitAddon = { fit: vi.fn() };

      // Set up connections and fitAddons for the target session
      terminalStore.connect(sessionId, '1', terminal1);
      terminalStore.connect(sessionId, '2', terminal2);
      await vi.advanceTimersByTimeAsync(0);

      terminalStore.registerFitAddon(sessionId, '1', mockFitAddon as any);
      terminalStore.registerFitAddon(sessionId, '2', mockFitAddon as any);

      // Dispose the session
      terminalStore.disposeSession(sessionId);

      // Verify terminals are gone
      expect(terminalStore.getTerminal(sessionId, '1')).toBeUndefined();
      expect(terminalStore.getTerminal(sessionId, '2')).toBeUndefined();

      // Verify connections are disconnected
      expect(terminalStore.getConnectionState(sessionId, '1')).toBe('disconnected');
      expect(terminalStore.getConnectionState(sessionId, '2')).toBe('disconnected');

      // Verify reconnect returns null (no stored terminal = Maps were cleaned up)
      expect(terminalStore.reconnect(sessionId, '1')).toBeNull();
      expect(terminalStore.reconnect(sessionId, '2')).toBeNull();
      errorSpy.mockRestore();
    });

    it('should not affect other sessions', async () => {
      const terminal1 = createMockTerminal();
      const terminal2 = createMockTerminal();

      terminalStore.connect('session-1', '1', terminal1);
      terminalStore.connect('session-2', '1', terminal2);
      await vi.advanceTimersByTimeAsync(0);

      terminalStore.disposeSession('session-1');

      expect(terminalStore.getConnectionState('session-1', '1')).toBe('disconnected');
      expect(terminalStore.getConnectionState('session-2', '1')).toBe('connected');
    });
  });

  describe('disposeAll', () => {
    it('should dispose all terminals across all sessions', async () => {
      const terminal1 = createMockTerminal();
      const terminal2 = createMockTerminal();

      terminalStore.connect('session-1', '1', terminal1);
      terminalStore.connect('session-2', '1', terminal2);
      await vi.advanceTimersByTimeAsync(0);

      terminalStore.disposeAll();

      expect(terminalStore.getConnectionState('session-1', '1')).toBe('disconnected');
      expect(terminalStore.getConnectionState('session-2', '1')).toBe('disconnected');
    });

    it('should clear all auxiliary Maps (fitAddons, inputDisposables, reconnectAttempts, retryTimeouts)', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const terminal1 = createMockTerminal();
      const terminal2 = createMockTerminal();
      const mockFitAddon = { fit: vi.fn() };

      // Set up connections and fitAddons
      terminalStore.connect('session-a', '1', terminal1);
      terminalStore.connect('session-b', '1', terminal2);
      await vi.advanceTimersByTimeAsync(0);

      terminalStore.registerFitAddon('session-a', '1', mockFitAddon as any);
      terminalStore.registerFitAddon('session-b', '1', mockFitAddon as any);

      // Now dispose all
      terminalStore.disposeAll();

      // Verify terminals are gone
      expect(terminalStore.getTerminal('session-a', '1')).toBeUndefined();
      expect(terminalStore.getTerminal('session-b', '1')).toBeUndefined();

      // Verify connections are disconnected
      expect(terminalStore.getConnectionState('session-a', '1')).toBe('disconnected');
      expect(terminalStore.getConnectionState('session-b', '1')).toBe('disconnected');

      // Verify reconnect returns null (no stored terminal means Maps are cleared)
      expect(terminalStore.reconnect('session-a', '1')).toBeNull();
      expect(terminalStore.reconnect('session-b', '1')).toBeNull();
      errorSpy.mockRestore();
    });

    it('should call dispose on all terminal instances', async () => {
      const terminal1 = createMockTerminal();
      const terminal2 = createMockTerminal();

      terminalStore.setTerminal('session-x', '1', terminal1);
      terminalStore.setTerminal('session-y', '2', terminal2);
      terminalStore.connect('session-x', '1', terminal1);
      terminalStore.connect('session-y', '2', terminal2);
      await vi.advanceTimersByTimeAsync(0);

      terminalStore.disposeAll();

      expect(terminal1.dispose).toHaveBeenCalled();
      expect(terminal2.dispose).toHaveBeenCalled();
    });
  });

  it('REQ-TERM-016: a socket opening before layout does not publish the stale grid', async () => {
    const terminal = createMockTerminal();
    const parent = document.createElement('div');
    Object.assign(terminal, { element: parent.appendChild(document.createElement('div')) });
    const frames: string[] = [];
    vi.stubGlobal('WebSocket', class extends WebSocket {
      send(data: string) { frames.push(data); }
    });
    terminalStore.connect(sessionId, terminalId, terminal);
    await vi.advanceTimersByTimeAsync(0);
    expect(frames).toEqual([]);
    Object.defineProperties(parent, { clientWidth: { value: 390 }, clientHeight: { value: 760 } });
    terminalStore.resize(sessionId, terminalId, 45, 42);
    expect(frames).toEqual([JSON.stringify({ type: 'resize', cols: 45, rows: 42 })]);
  });

  it.each(['parked', 'preparing', 'zero height'])('REQ-TERM-016: delayed layout cannot resize a %s pane', async state => {
    const terminal = createMockTerminal();
    const parent = document.createElement('div');
    const element = parent.appendChild(document.createElement('div'));
    Object.assign(terminal, { element });
    let visible = true;
    Object.defineProperties(parent, {
      clientWidth: { value: 390 },
      clientHeight: { get: () => visible || state !== 'zero height' ? 600 : 0 },
    });
    const frames: string[] = [];
    vi.stubGlobal('WebSocket', class extends WebSocket {
      send(data: string) { frames.push(data); }
    });
    terminalStore.connect(sessionId, terminalId, terminal, undefined, false, true, false,
      () => state !== 'preparing' || visible);
    await vi.advanceTimersByTimeAsync(0);
    frames.length = 0;
    terminalStore.registerFitAddon(sessionId, terminalId, {
      fit: () => { Object.assign(terminal, visible ? { cols: 46, rows: 35 } : { cols: 2, rows: 1 }); },
    } as import('@xterm/addon-fit').FitAddon);
    terminalStore.triggerLayoutResize();
    visible = false;
    if (state === 'parked') terminalStore.setParked(sessionId, terminalId, true);
    await vi.advanceTimersByTimeAsync(50);
    expect([terminal.cols, terminal.rows]).toEqual([80, 24]);
    expect(frames).toEqual([]);
    visible = true;
    terminalStore.setParked(sessionId, terminalId, false);
    terminalStore.triggerLayoutResize();
    await vi.advanceTimersByTimeAsync(50);
    expect(frames.map(frame => JSON.parse(frame))).toEqual([{ type: 'resize', cols: 46, rows: 35 }]);
  });

  it('keeps only the parked socket past Dashboard disconnect and suppresses its input and resize', async () => {
    const terminal = createMockTerminal();
    let input: ((data: string) => void) | undefined;
    vi.mocked(terminal.onData).mockImplementation(listener => {
      input = listener;
      return { dispose: () => {} };
    });
    const send = vi.spyOn(WebSocket.prototype, 'send');
    const dispose = terminalStore.connect(sessionId, terminalId, terminal);
    terminalStore.connect('other-session', terminalId, createMockTerminal());
    try {
      await vi.advanceTimersByTimeAsync(0);
      send.mockClear();
      terminalStore.setParked(sessionId, terminalId, true);
      scheduleDisconnect(60_000);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('connected');
      expect(terminalStore.getConnectionState('other-session', terminalId)).toBe('disconnected');
      input?.('hidden input');
      expect(sendInputToTerminal(sessionId, terminalId, 'hidden paste')).toBe(false);
      terminalStore.claimResizeAuthority(sessionId, terminalId);
      terminalStore.resize(sessionId, terminalId, 100, 40);
      expect(send).not.toHaveBeenCalled();
      terminalStore.setParked(sessionId, terminalId, false);
      input?.('foreground input');
      expect(send).toHaveBeenCalledWith('foreground input');
    } finally {
      cancelScheduledDisconnect();
      dispose();
    }
  });

  it('defers reconnect when a parked Terminal loses its socket', async () => {
    const sockets: FakeSocket[] = [];
    class FakeSocket {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      readyState = FakeSocket.CONNECTING;
      onopen?: (event: Event) => void;
      onclose?: (event: CloseEvent) => void;
      send() {}
      close() { this.readyState = FakeSocket.CLOSED; }
      constructor(_url: string) { sockets.push(this); }
    }
    vi.stubGlobal('WebSocket', FakeSocket);
    const dispose = terminalStore.connect(sessionId, terminalId, createMockTerminal());
    try {
      const socket = sockets[0];
      socket.readyState = FakeSocket.OPEN;
      socket.onopen?.(new Event('open'));
      terminalStore.setParked(sessionId, terminalId, true);
      socket.close();
      socket.onclose?.(new CloseEvent('close', { code: 1006 }));
      await vi.advanceTimersByTimeAsync(1000);
      expect(sockets).toEqual([socket]);
      terminalStore.setParked(sessionId, terminalId, false);
      reconnectDisconnectedTerminals(sessionId, [`${sessionId}:${terminalId}`]);
      expect(sockets).toHaveLength(2);
    } finally { dispose(); }
  });

  describe('reconnect', () => {
    it('REQ-TERM-043 AC4: reconnects only disconnected visible panes for the opened session', async () => {
      const disconnected = createMockTerminal();
      const healthy = createMockTerminal();
      const hidden = createMockTerminal();
      terminalStore.connect('session-1', '1', disconnected);
      terminalStore.connect('session-1', '2', healthy);
      terminalStore.connect('session-2', '1', hidden);
      await vi.advanceTimersByTimeAsync(0);
      terminalStore.disconnect('session-1', '1');
      terminalStore.disconnect('session-2', '1');

      reconnectDisconnectedTerminals('session-1', ['session-1:1', 'session-1:2']);

      expect(terminalStore.getConnectionState('session-1', '1')).toBe('connecting');
      expect(terminalStore.getConnectionState('session-1', '2')).toBe('connected');
      expect(terminalStore.getConnectionState('session-2', '1')).toBe('disconnected');
    });

    it('REQ-TERM-020 AC3: visibility return restarts visible disconnected and connecting panes without replacing connected panes', () => {
      const OriginalWebSocket = globalThis.WebSocket;
      const sockets: Array<{
        readyState: number;
        close: ReturnType<typeof vi.fn>;
        onopen: (() => void) | null;
      }> = [];
      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        readyState: number = WebSocket.CONNECTING;
        binaryType = 'arraybuffer';
        onopen: (() => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        send = vi.fn();
        close = vi.fn(() => { this.readyState = WebSocket.CLOSED; });
        constructor(_url: string) { sockets.push(this); }
      } as unknown as typeof WebSocket);

      try {
        terminalStore.connect('session-1', '1', createMockTerminal());
        terminalStore.connect('session-1', '2', createMockTerminal());
        terminalStore.connect('session-1', '3', createMockTerminal());
        terminalStore.connect('session-1', '4', createMockTerminal());
        terminalStore.connect('session-2', '1', createMockTerminal());
        sockets[1].readyState = WebSocket.OPEN;
        sockets[1].onopen?.();
        terminalStore.disconnect('session-1', '3');
        terminalStore.disconnect('session-2', '1');

        reconnectOnVisibilityReturn('session-1', [
          'session-1:1',
          'session-1:2',
          'session-1:3',
          'session-2:1',
        ]);

        expect(sockets).toHaveLength(7);
        expect(sockets[0].close).not.toHaveBeenCalled();
        expect(sockets[1].close).not.toHaveBeenCalled();
        expect(sockets[3].close).not.toHaveBeenCalled();
        expect(sockets[4].close).not.toHaveBeenCalled();
        expect(terminalStore.getConnectionState('session-1', '1')).toBe('connecting');
        expect(terminalStore.getConnectionState('session-1', '2')).toBe('connected');
        expect(terminalStore.getConnectionState('session-1', '3')).toBe('connecting');
        expect(terminalStore.getConnectionState('session-1', '4')).toBe('connecting');
        expect(terminalStore.getConnectionState('session-2', '1')).toBe('disconnected');
      } finally {
        vi.stubGlobal('WebSocket', OriginalWebSocket);
      }
    });

    it('should return null if terminal not found', () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const result = terminalStore.reconnect('unknown', '1');
      expect(result).toBeNull();
      errorSpy.mockRestore();
    });

    it('should return cleanup function on successful reconnect', async () => {
      const terminal = createMockTerminal();
      terminalStore.setTerminal(sessionId, terminalId, terminal);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      const cleanup = terminalStore.reconnect(sessionId, terminalId);

      expect(typeof cleanup).toBe('function');
    });

    it('should disconnect before reconnecting', async () => {
      const terminal = createMockTerminal();

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);
      expect(terminalStore.isConnected(sessionId, terminalId)).toBe(true);

      // Reconnect
      terminalStore.reconnect(sessionId, terminalId);

      // Should go through connecting state again
      expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('connecting');
    });
  });

  describe('FitAddon management', () => {
    it('should register and unregister fitAddon', () => {
      const mockFitAddon = { fit: vi.fn() };

      // Should not throw
      expect(() => {
        terminalStore.registerFitAddon(sessionId, terminalId, mockFitAddon as any);
        terminalStore.unregisterFitAddon(sessionId, terminalId);
      }).not.toThrow();
    });
  });

  describe('triggerLayoutResize', () => {
    it('should increment layout change counter', () => {
      const initialCounter = terminalStore.layoutChangeCounter;

      terminalStore.triggerLayoutResize();
      vi.advanceTimersByTime(100);

      expect(terminalStore.layoutChangeCounter).toBe(initialCounter + 1);
    });
  });

  describe('restore message handling (xterm-headless reconnect)', () => {
    it('should handle restore message by resetting and writing serialized state', async () => {
      const terminal = {
        ...createMockTerminal(),
        cols: 100,
        rows: 30,
      } as unknown as Terminal;

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);

      // Allow WebSocket to open
      await vi.advanceTimersByTimeAsync(0);

      // Clear mocks to isolate restore behavior
      (terminal.clear as ReturnType<typeof vi.fn>).mockClear();
      (terminal.reset as ReturnType<typeof vi.fn>).mockClear();
      (terminal.write as ReturnType<typeof vi.fn>).mockClear();
      (terminal.scrollToBottom as ReturnType<typeof vi.fn>).mockClear();
      (terminal.refresh as ReturnType<typeof vi.fn>).mockClear();

      // Simulate server sending restore message with serialized terminal state
      const serializedState = '\x1b[?1049h\x1b[H\x1b[2Jhtop output here';
      wsInstance._simulateMessage(JSON.stringify({ type: 'restore', state: serializedState }));

      // ANSI clear-screen + clear-scrollback + cursor-home should be the
      // first write (synchronous PTY-level clear before xterm.clear/reset)
      expect(terminal.write).toHaveBeenCalledWith('\x1b[2J\x1b[3J\x1b[H');
      // xterm.clear() should have been called (viewport clear)
      expect(terminal.clear).toHaveBeenCalled();
      // terminal.reset should have been called to clear existing state
      expect(terminal.reset).toHaveBeenCalled();
      // terminal.write should have been called with the serialized state
      expect(terminal.write).toHaveBeenCalledWith(serializedState);
      // terminal.scrollToBottom should have been called
      expect(terminal.scrollToBottom).toHaveBeenCalled();
      // terminal.refresh should have been called to force repaint
      expect(terminal.refresh).toHaveBeenCalledWith(0, terminal.rows - 1);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('should ignore restore message with empty state', async () => {
      const terminal = createMockTerminal();

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);

      // Allow WebSocket to open
      await vi.advanceTimersByTimeAsync(0);

      // Clear mocks
      (terminal.reset as ReturnType<typeof vi.fn>).mockClear();

      // Simulate server sending restore message without state
      wsInstance._simulateMessage(JSON.stringify({ type: 'restore' }));

      // terminal.reset should NOT have been called (no state to restore)
      expect(terminal.reset).not.toHaveBeenCalled();

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-014 AC5: a cap-exceeding hold drops oldest chunks and never writes through a reader', async () => {
      const activeBuffer = { type: 'normal', viewportY: 500, baseY: 1000 };
      const scrollLines = vi.fn((delta: number) => {
        activeBuffer.viewportY += delta;
      });
      const scrollToBottom = vi.fn();
      const terminal = {
        ...createMockTerminal(),
        buffer: { active: activeBuffer },
        scrollLines,
        scrollToBottom,
        write: vi.fn(),
      } as unknown as Terminal;

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      // An old chunk followed by an individually cap-exceeding atomic chunk:
      // the ring drops both whole units rather than retaining an over-cap unit,
      // and NEVER writes while the user reads scrollback.
      wsInstance._simulateMessage('a'.repeat(1000));
      wsInstance._simulateMessage('x'.repeat(READ_HOLD_MAX_CHARS + 1));
      await vi.advanceTimersByTimeAsync(200);

      expect(terminal.write).not.toHaveBeenCalled();

      // Returning to the bottom has nothing over-cap to release.
      activeBuffer.viewportY = activeBuffer.baseY;
      await vi.advanceTimersByTimeAsync(50);

      expect(terminal.write).not.toHaveBeenCalled();
      expect(scrollLines).not.toHaveBeenCalled();
      expect(scrollToBottom).not.toHaveBeenCalled();

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-014 AC3: releases the hold in bounded slices and re-defers when the reader scrolls up mid-release', async () => {
      const activeBuffer = { type: 'normal', viewportY: 1000, baseY: 1000 };
      const terminal = {
        ...createMockTerminal(),
        buffer: { active: activeBuffer },
        scrollLines: vi.fn(),
        scrollToBottom: vi.fn(),
        write: vi.fn(),
      } as unknown as Terminal;

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      const chunk = 60_000;
      wsInstance._simulateMessage('a'.repeat(chunk));
      wsInstance._simulateMessage('b'.repeat(chunk));
      wsInstance._simulateMessage('c'.repeat(chunk));

      // First tick at the bottom: whole chunks up to the slice budget
      // (budget may be exceeded by at most one chunk, never split).
      await vi.advanceTimersByTimeAsync(40);
      expect(terminal.write).toHaveBeenCalledTimes(1);
      const firstSlice = vi.mocked(terminal.write).mock.calls[0][0] as string;
      expect(firstSlice.length).toBeLessThanOrEqual(RELEASE_SLICE_MAX_CHARS + chunk);
      expect(firstSlice.endsWith('b')).toBe(true);

      // Reader scrolls up before the next tick: the remainder re-defers.
      activeBuffer.viewportY = 400;
      await vi.advanceTimersByTimeAsync(200);
      expect(terminal.write).toHaveBeenCalledTimes(1);

      // Back at the bottom, the remainder releases.
      activeBuffer.viewportY = activeBuffer.baseY;
      await vi.advanceTimersByTimeAsync(50);
      expect(terminal.write).toHaveBeenCalledTimes(2);
      expect((vi.mocked(terminal.write).mock.calls[1][0] as string).startsWith('c')).toBe(true);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-021 AC1: a synchronized frame split across WebSocket messages reaches xterm as exactly one write', async () => {
      const activeBuffer = { type: 'normal', viewportY: 1000, baseY: 1000 };
      const terminal = {
        ...createMockTerminal(),
        buffer: { active: activeBuffer },
        scrollLines: vi.fn(),
        scrollToBottom: vi.fn(),
        write: vi.fn(),
      } as unknown as Terminal;

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      const BSU = '\x1b[?2026h';
      const ESU = '\x1b[?2026l';
      const body = 'x'.repeat(90_000);

      // A Pi-style full replay: clear + home + scrollback wipe, then the
      // transcript, split across three WebSocket messages with ticks between.
      wsInstance._simulateMessage(`${BSU}\x1b[2J\x1b[H\x1b[3J`);
      await vi.advanceTimersByTimeAsync(100);
      expect(terminal.write).not.toHaveBeenCalled();

      wsInstance._simulateMessage(body);
      await vi.advanceTimersByTimeAsync(100);
      expect(terminal.write).not.toHaveBeenCalled();

      wsInstance._simulateMessage(`tail${ESU}`);
      await vi.advanceTimersByTimeAsync(50);

      // Exactly one write, byte-identical, and larger than the release
      // budget — an atomic frame is never split by the slice bound.
      expect(terminal.write).toHaveBeenCalledTimes(1);
      const written = vi.mocked(terminal.write).mock.calls[0][0] as string;
      expect(written).toBe(`${BSU}\x1b[2J\x1b[H\x1b[3J${body}tail${ESU}`);
      expect(written.length).toBeGreaterThan(RELEASE_SLICE_MAX_CHARS);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-021 AC4: a held synchronized frame releases whole through the read-hold, never split', async () => {
      const activeBuffer = { type: 'normal', viewportY: 400, baseY: 1000 };
      const terminal = {
        ...createMockTerminal(),
        buffer: { active: activeBuffer },
        scrollLines: vi.fn(),
        scrollToBottom: vi.fn(),
        write: vi.fn(),
      } as unknown as Terminal;

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      const BSU = '\x1b[?2026h';
      const ESU = '\x1b[?2026l';
      const body = 'y'.repeat(90_000);
      const frame = `${BSU}${body}${ESU}`;

      // The frame completes while the user reads scrollback: it must be held
      // entirely (a reader is never written through) and stay one unit.
      wsInstance._simulateMessage(`${BSU}${body.slice(0, 45_000)}`);
      wsInstance._simulateMessage(`${body.slice(45_000)}${ESU}`);
      await vi.advanceTimersByTimeAsync(200);
      expect(terminal.write).not.toHaveBeenCalled();

      // Bottom return releases the complete frame in one write despite it
      // exceeding the per-tick release budget.
      activeBuffer.viewportY = activeBuffer.baseY;
      await vi.advanceTimersByTimeAsync(50);
      expect(terminal.write).toHaveBeenCalledTimes(1);
      expect(vi.mocked(terminal.write).mock.calls[0][0]).toBe(frame);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-021 AC3: a stalled partial frame fails open through the flush tick after the stall timeout', async () => {
      const activeBuffer = { type: 'normal', viewportY: 1000, baseY: 1000 };
      const terminal = {
        ...createMockTerminal(),
        buffer: { active: activeBuffer },
        scrollLines: vi.fn(),
        scrollToBottom: vi.fn(),
        write: vi.fn(),
      } as unknown as Terminal;

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      const BSU = '\x1b[?2026h';
      // A begin marker whose stream stalls: the flush tick must keep running
      // and the reaper must release the partial frame after the stall bound —
      // never defer output forever.
      wsInstance._simulateMessage(`${BSU}stall-tail`);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(terminal.write).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(terminal.write).toHaveBeenCalledTimes(1);
      expect(vi.mocked(terminal.write).mock.calls[0][0]).toBe(`${BSU}stall-tail`);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-021 AC6: a partially assembled frame does not survive a WebSocket stream boundary', async () => {
      const activeBuffer = { type: 'normal', viewportY: 1000, baseY: 1000 };
      const terminal = {
        ...createMockTerminal(),
        buffer: { active: activeBuffer },
        scrollLines: vi.fn(),
        scrollToBottom: vi.fn(),
        write: vi.fn(),
      } as unknown as Terminal;

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      const BSU = '\x1b[?2026h';
      const ESU = '\x1b[?2026l';

      // A frame is mid-assembly when the socket dies abnormally.
      wsInstance._simulateMessage(`${BSU}stale-partial`);
      const staleSocket = wsInstance;
      staleSocket.onclose?.(new CloseEvent('close', { code: 1006 }));

      // The retry reconnects; the new stream's frame must be the ONLY thing
      // ever written — the dead stream's partial frame must neither absorb the
      // new bytes nor be released by the stall reaper later.
      await vi.advanceTimersByTimeAsync(10_000);
      expect(wsInstance).not.toBe(staleSocket);
      wsInstance._simulateMessage(`${BSU}fresh${ESU}`);
      await vi.advanceTimersByTimeAsync(50);
      expect(terminal.write).toHaveBeenCalledTimes(1);
      expect(vi.mocked(terminal.write).mock.calls[0][0]).toBe(`${BSU}fresh${ESU}`);

      // Long after the stall bound: the stale partial never surfaces.
      await vi.advanceTimersByTimeAsync(5_000);
      const everWritten = vi.mocked(terminal.write).mock.calls.map((c) => c[0] as string).join('');
      expect(everWritten.includes('stale-partial')).toBe(false);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-021 AC6: a final close paints already-complete units once and drops the partial frame', async () => {
      const activeBuffer = { type: 'normal', viewportY: 1000, baseY: 1000 };
      const terminal = {
        ...createMockTerminal(),
        buffer: { active: activeBuffer },
        scrollLines: vi.fn(),
        scrollToBottom: vi.fn(),
        write: vi.fn(),
      } as unknown as Terminal;

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      const BSU = '\x1b[?2026h';
      const ESU = '\x1b[?2026l';

      // An over-budget complete frame, a trailing complete unit behind it,
      // and a frame mid-assembly when the session ends normally (code 1000 —
      // final, no restore will follow). The boundary drain must not strand
      // the trailing unit behind the oversized frame's release slice.
      const bigFrame = `${BSU}${'x'.repeat(90_000)}${ESU}`;
      wsInstance._simulateMessage(bigFrame);
      wsInstance._simulateMessage(`${BSU}farewell${ESU}`);
      wsInstance._simulateMessage(`${BSU}never-finished`);
      wsInstance.onclose?.(new CloseEvent('close', { code: 1000 }));

      // Every already-complete unit paints exactly once at the boundary —
      // byte order preserved — while the partial frame dies with the socket
      // and never fails open later.
      const painted = vi.mocked(terminal.write).mock.calls.map((c) => c[0] as string).join('');
      expect(painted).toBe(`${bigFrame}${BSU}farewell${ESU}`);
      await vi.advanceTimersByTimeAsync(5_000);
      const paintedAfter = vi.mocked(terminal.write).mock.calls.map((c) => c[0] as string).join('');
      expect(paintedAfter).toBe(`${bigFrame}${BSU}farewell${ESU}`);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('REQ-TERM-014 AC3: defers streamed output while the user owns the viewport and flushes on bottom return', async () => {
      const activeBuffer = { type: 'normal', viewportY: 80, baseY: 1000 };
      let onScrollHandler: ((viewportY: number) => void) | undefined;
      const scrollLines = vi.fn((delta: number) => {
        activeBuffer.viewportY += delta;
        onScrollHandler?.(activeBuffer.viewportY);
      });
      const scrollToBottom = vi.fn(() => {
        activeBuffer.viewportY = activeBuffer.baseY;
        onScrollHandler?.(activeBuffer.viewportY);
      });
      const terminal = {
        ...createMockTerminal(),
        buffer: { active: activeBuffer },
        scrollLines,
        scrollToBottom,
        onScroll: vi.fn((handler: (viewportY: number) => void) => {
          onScrollHandler = handler;
          return { dispose: vi.fn() };
        }),
        write: vi.fn(),
      } as unknown as Terminal;
      const container = document.createElement('div');
      const disposeScrollOwner = createRoot((dispose) => {
        useScrollCorrection(terminal, container, { sessionId, terminalId });
        return dispose;
      });

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;
      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      try {
        // Manual ownership must outlive the old 150ms gesture grace period.
        container.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
        onScrollHandler?.(80);
        await vi.advanceTimersByTimeAsync(200);

        terminalStore.connect(sessionId, terminalId, terminal);
        await vi.advanceTimersByTimeAsync(0);
        wsInstance._simulateMessage('dense output that would trim the viewed lines\r\n');
        // Many flush ticks elapse; the owned viewport keeps every one deferred.
        await vi.advanceTimersByTimeAsync(500);

        expect(terminal.write).not.toHaveBeenCalled();
        expect(activeBuffer.viewportY).toBe(80);

        // Returning to the live bottom releases the hold on the next tick.
        activeBuffer.viewportY = activeBuffer.baseY;
        onScrollHandler?.(activeBuffer.viewportY);
        await vi.advanceTimersByTimeAsync(50);

        expect(terminal.write).toHaveBeenCalledTimes(1);
        expect(terminal.write).toHaveBeenCalledWith('dense output that would trim the viewed lines\r\n');
        expect(scrollLines).not.toHaveBeenCalled();
        expect(scrollToBottom).not.toHaveBeenCalled();
      } finally {
        disposeScrollOwner();
        vi.stubGlobal('WebSocket', OriginalWebSocket);
      }
    });

    it.each([
      { name: 'a full buffer is being read', baseY: 1000, viewportY: 500 },
      { name: 'a partially filled buffer is being read', baseY: 900, viewportY: 500 },
      { name: 'the viewport rests at the oldest available line', baseY: 1000, viewportY: 0 },
    ])('REQ-TERM-014 AC3: defers batched writes while the user reads scrollback ($name)', async ({ baseY, viewportY }) => {
      const activeBuffer = { type: 'normal', viewportY, baseY };
      const scrollLines = vi.fn();
      const scrollToBottom = vi.fn();
      const terminal = {
        ...createMockTerminal(),
        buffer: { active: activeBuffer },
        scrollLines,
        scrollToBottom,
        write: vi.fn(),
      } as unknown as Terminal;

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      wsInstance._simulateMessage('output\r\n');
      await vi.advanceTimersByTimeAsync(200);

      expect(terminal.write).not.toHaveBeenCalled();
      expect(scrollLines).not.toHaveBeenCalled();
      expect(scrollToBottom).not.toHaveBeenCalled();
      expect(activeBuffer.viewportY).toBe(viewportY);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    const batchedWriteViewportCases = [
      { name: 'the viewport follows the live bottom', bufferType: 'normal', viewportY: 1000, baseY: 1000 },
      { name: 'an alternate-buffer application owns the screen', bufferType: 'alternate', viewportY: 0, baseY: 80 },
    ];

    it.each(batchedWriteViewportCases)('REQ-TERM-014 AC3: writes batched output without viewport correction when $name', async ({ bufferType, viewportY, baseY }) => {
      const activeBuffer = { type: bufferType, viewportY, baseY };
      const scrollLines = vi.fn((delta: number) => {
        activeBuffer.viewportY += delta;
      });
      const scrollToBottom = vi.fn();
      const terminal = {
        ...createMockTerminal(),
        buffer: { active: activeBuffer },
        scrollLines,
        scrollToBottom,
        write: vi.fn((_data: string, callback?: () => void) => {
          // xterm-side outcome of the write; the store must not react to it.
          activeBuffer.viewportY = 0;
          callback?.();
        }),
      } as unknown as Terminal;

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      wsInstance._simulateMessage('output\r\n');
      await vi.advanceTimersByTimeAsync(50);

      expect(terminal.write).toHaveBeenCalledWith('output\r\n');
      expect(scrollLines).not.toHaveBeenCalled();
      expect(scrollToBottom).not.toHaveBeenCalled();

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('should still write non-JSON raw terminal data to terminal', async () => {
      const terminal = createMockTerminal();

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);

      // Allow WebSocket to open
      await vi.advanceTimersByTimeAsync(0);

      // Simulate raw terminal data (escape sequences, text, etc.)
      const rawData = '\x1b[32mHello World\x1b[0m\r\n';
      wsInstance._simulateMessage(rawData);

      // The fixed 33ms batching contract must not flush early.
      await vi.advanceTimersByTimeAsync(32);
      expect(terminal.write).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(terminal.write).toHaveBeenCalledWith(rawData);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('should write unknown JSON control messages (e.g. pong) as raw terminal data', async () => {
      const terminal = createMockTerminal();

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);

      // Allow WebSocket to open
      await vi.advanceTimersByTimeAsync(0);

      // Send a pong message — no longer a recognized control message
      const pongMsg = JSON.stringify({ type: 'pong' });
      wsInstance._simulateMessage(pongMsg);

      // Flush write batch (30fps throttle = 33ms setTimeout)
      await vi.advanceTimersByTimeAsync(50);

      // Since pong is no longer handled, it falls through to terminal.write
      expect(terminal.write).toHaveBeenCalledWith(pongMsg);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('should write JSON-like strings that fail parsing as raw terminal data', async () => {
      const terminal = createMockTerminal();

      const OriginalWebSocket = globalThis.WebSocket;
      let wsInstance: any;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        constructor(url: string) {
          super(url);
          wsInstance = this;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);

      // Allow WebSocket to open
      await vi.advanceTimersByTimeAsync(0);

      // Send malformed JSON that starts with '{' but isn't valid JSON
      const malformedJson = '{not valid json at all';
      wsInstance._simulateMessage(malformedJson);

      // Flush write batch (30fps throttle = 33ms setTimeout)
      await vi.advanceTimersByTimeAsync(50);

      // Should fall through to raw write
      expect(terminal.write).toHaveBeenCalledWith(malformedJson);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });
  });

  describe('sendInputToTerminal', () => {
    it('should return false when no connection exists', () => {
      const result = sendInputToTerminal('nonexistent', '1', 'hello');
      expect(result).toBe(false);
    });

    it('should return true and send text when WebSocket is OPEN', async () => {
      const terminal = createMockTerminal();
      const sendSpy = vi.fn();
      const OriginalWebSocket = globalThis.WebSocket;

      vi.stubGlobal('WebSocket', class extends (OriginalWebSocket as unknown as { new (url: string): WebSocket }) {
        send = sendSpy;
        constructor(url: string) {
          super(url);
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);

      const result = sendInputToTerminal(sessionId, terminalId, 'ls -la\n');

      expect(result).toBe(true);
      expect(sendSpy).toHaveBeenCalledWith('ls -la\n');

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('should return false when WebSocket is not in OPEN state', async () => {
      const terminal = createMockTerminal();

      // Connect then disconnect (WebSocket will be closed)
      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);
      terminalStore.disconnect(sessionId, terminalId);

      const result = sendInputToTerminal(sessionId, terminalId, 'hello');
      expect(result).toBe(false);
    });
  });

  describe('WebSocket reconnection behavior', () => {
    it.each([
      { random: 0, delays: [50, 100, 100, 100] },
      { random: 1, delays: [100, 200, 200, 200] },
    ])('REQ-SESSION-012 AC3: delivered retries respect jitter extreme $random and the delay cap', async ({ random, delays }) => {
      vi.mocked(Math.random).mockReturnValue(random);
      const sockets: InstanceType<typeof _MockWebSocket>[] = [];
      vi.stubGlobal('WebSocket', class extends _MockWebSocket {
        constructor(url: string) { super(url); sockets.push(this); }
      });
      const terminal = createMockTerminal();
      terminalStore.connect(sessionId, terminalId, terminal);
      for (const delay of delays) {
        const socket = sockets[sockets.length - 1]!;
        // Deliver failure before open, so repeated failed attempts cannot reset backoff.
        socket.close(1013, 'warming');
        socket.onopen = null;
        const count = sockets.length;
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(sockets).toHaveLength(count);
        await vi.advanceTimersByTimeAsync(1);
        expect(sockets).toHaveLength(count + 1);
        expect(sockets[sockets.length - 1]!.url).toBe(socket.url);
        expect(terminalStore.getTerminal(sessionId, terminalId)).toBe(terminal);
        expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('connecting');
      }
    });

    it('REQ-SESSION-012 AC7 / REQ-TERM-003: delivered 1011 backs off, restores the same terminal and accepts fresh input/output', async () => {
      // Store-layer contract, not an end-to-end relay test: the Workers test
      // independently verifies that an upstream 1006 delivers this wire code.
      const sockets: InstanceType<typeof _MockWebSocket>[] = [];
      const inputs: string[] = [];
      let workloadScreen = 'existing workload\r\n';
      let painted = '';
      let typeInput: ((data: string) => void) | undefined;
      const terminal = {
        ...createMockTerminal(),
        write(data: string, callback?: () => void) { painted += data; callback?.(); },
        clear() { painted = ''; },
        reset() { painted = ''; },
        onData(handler: (data: string) => void) {
          typeInput = handler;
          return { dispose() { if (typeInput === handler) typeInput = undefined; } };
        },
      } as unknown as Terminal;
      const OriginalWebSocket = globalThis.WebSocket;
      vi.stubGlobal('WebSocket', class extends _MockWebSocket {
        constructor(url: string) {
          super(url);
          sockets.push(this);
          // The same in-memory workload owns authoritative restore on every
          // attach; it is not recreated by the reconnecting store.
          setTimeout(() => this._simulateMessage(JSON.stringify({ type: 'restore', state: workloadScreen })), 0);
        }
        send(data: string | ArrayBuffer | Blob | ArrayBufferView) {
          if (typeof data !== 'string' || data.startsWith('{"type":')) return;
          inputs.push(data);
          const output = `echo: ${data}`;
          workloadScreen += output;
          this._simulateMessage(output);
        }
      } as unknown as typeof WebSocket);

      try {
        terminalStore.connect(sessionId, terminalId, terminal);
        await vi.advanceTimersByTimeAsync(0);
        expect(painted).toBe(workloadScreen);
        const original = sockets[0];
        original._simulateMessage('queued obsolete bytes');
        original._simulateMessage('\x1b[?2026hstale partial');
        original.close(1011);
        workloadScreen += 'output while detached\r\n';
        expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('connecting');
        expect(sendInputToTerminal(sessionId, terminalId, 'while disconnected')).toBe(false);
        await vi.advanceTimersByTimeAsync(49);
        expect(sockets).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(sockets).toHaveLength(2);
        // Let the replacement's asynchronous open and restore arrive.
        await vi.advanceTimersByTimeAsync(1);
        expect(sockets[1].url).toBe(original.url);
        expect(terminalStore.getTerminal(sessionId, terminalId)).toBe(terminal);
        expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('connected');
        expect(painted).toBe(workloadScreen);

        // Old transport events cannot overwrite the restored screen or retire
        // its successor; the active onData subscription reaches the workload.
        original._simulateMessage('stale output');
        original.onclose?.(new CloseEvent('close', { code: 4503 }));
        typeInput?.('fresh input\r');
        await vi.advanceTimersByTimeAsync(33);
        expect(inputs).toEqual(['fresh input\r']);
        expect(painted).toBe('existing workload\r\noutput while detached\r\necho: fresh input\r');
        await vi.advanceTimersByTimeAsync(5_000);
        expect(painted).toBe(workloadScreen);
        expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('connected');
        expect(sockets).toHaveLength(2);
      } finally {
        terminalStore.disconnect(sessionId, terminalId);
        vi.stubGlobal('WebSocket', OriginalWebSocket);
      }
    });

    it.each([
      { code: 1000, reason: 'finished' },
      { code: 1005, reason: '' },
      { code: 1011, reason: 'dashboard-disconnect' },
    ])('REQ-SESSION-012 AC7: delivered final close $code "$reason" does not reconnect', async ({ code, reason }) => {
      const sockets: InstanceType<typeof _MockWebSocket>[] = [];
      const OriginalWebSocket = globalThis.WebSocket;
      vi.stubGlobal('WebSocket', class extends _MockWebSocket {
        constructor(url: string) { super(url); sockets.push(this); }
      } as unknown as typeof WebSocket);
      try {
        terminalStore.connect(sessionId, terminalId, createMockTerminal());
        await vi.advanceTimersByTimeAsync(0);
        sockets[0].close(code, reason);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('disconnected');
        expect(sendInputToTerminal(sessionId, terminalId, 'must not send')).toBe(false);
        expect(sockets).toHaveLength(1);
      } finally {
        terminalStore.disconnect(sessionId, terminalId);
        vi.stubGlobal('WebSocket', OriginalWebSocket);
      }
    });

    it('stops retrying on 4503, releases this transport, and requests session reconciliation', async () => {
      const terminal = createMockTerminal();
      const onSessionStopped = vi.fn();
      terminalStore.registerSessionStoppedCallback(onSessionStopped);
      const OriginalWebSocket = globalThis.WebSocket;
      let connectCount = 0;

      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;

        readyState = 0;
        url: string;
        binaryType: BinaryType = 'blob';
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        constructor(url: string) {
          this.url = url;
          connectCount++;
          setTimeout(() => {
            this.readyState = 3;
            if (this.onclose) {
              // The closed transport reports 4503; D1 still owns session-wide state.
              this.onclose(new CloseEvent('close', { code: 4503, reason: 'container-stopped' }));
            }
          }, 0);
        }

        send(_data: string | ArrayBuffer | Blob | ArrayBufferView): void {}
        close(_code?: number, _reason?: string): void {
          this.readyState = 3;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      expect(terminalStore.ownsSession(sessionId)).toBe(true);
      await vi.advanceTimersByTimeAsync(0);

      // This closed transport must NOT retry; session disposal is tested in session.test.ts.
      await vi.advanceTimersByTimeAsync(200);
      expect(connectCount).toBe(1);

      expect(terminalStore.getConnectionState(sessionId, terminalId)).toBe('disconnected');
      expect(terminalStore.getRetryMessage(sessionId, terminalId)).toBe('Session stopped');
      expect(terminalStore.ownsSession(sessionId)).toBe(false);
      expect(onSessionStopped).toHaveBeenCalledWith(sessionId);

      terminalStore.registerSessionStoppedCallback(() => {});
      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('retries indefinitely on 1006 (network error) without dead-container inference', async () => {
      const terminal = createMockTerminal();
      const OriginalWebSocket = globalThis.WebSocket;
      let connectCount = 0;

      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;

        readyState = 0;
        url: string;
        binaryType: BinaryType = 'blob';
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        constructor(url: string) {
          this.url = url;
          connectCount++;
          setTimeout(() => {
            this.readyState = 3;
            if (this.onclose) {
              this.onclose(new CloseEvent('close', { code: 1006 }));
            }
          }, 0);
        }

        send(_data: string | ArrayBuffer | Blob | ArrayBufferView): void {}
        close(_code?: number, _reason?: string): void {
          this.readyState = 3;
        }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);

      // Let the initial attempt fail, then walk the backoff schedule. Each socket
      // closes on its setTimeout(0), so attempts land at t=0 (initial), 100, 300,
      // 500, 700… (backoff 100, then 200 capped). advance(0) fires the first
      // close; advance(800) blows through attempts 2–5 (700 < 800).
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(800);

      // Should keep retrying — no dead-container cutoff at attemptNumber > 1
      expect(connectCount).toBeGreaterThanOrEqual(5);
      expect(terminalStore.ownsSession(sessionId)).toBe(true);
      terminalStore.disconnect(sessionId, terminalId);
      expect(terminalStore.ownsSession(sessionId)).toBe(false);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('exports getRetryMessage in the store API', () => {
      expect('getRetryMessage' in terminalStore).toBe(true);
    });
  });

  describe('WS retryable close codes (Fix 5)', () => {
    it('should retry on close code 1001 (Going Away)', async () => {
      const terminal = createMockTerminal();
      const OriginalWebSocket = globalThis.WebSocket;
      let connectCount = 0;

      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;

        readyState = 0;
        url: string;
        binaryType: BinaryType = 'blob';
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        constructor(url: string) {
          this.url = url;
          connectCount++;
          setTimeout(() => {
            this.readyState = 3;
            if (this.onclose) {
              this.onclose(new CloseEvent('close', { code: 1001 }));
            }
          }, 0);
        }

        send(_data: string | ArrayBuffer | Blob | ArrayBufferView): void {}
        close(_code?: number, _reason?: string): void { this.readyState = 3; }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);   // First WS closes with 1001
      await vi.advanceTimersByTimeAsync(100);  // first backoff = reconnectBackoffMs(2) = 100ms
      await vi.advanceTimersByTimeAsync(0);    // Second WS created

      expect(connectCount).toBeGreaterThanOrEqual(2);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('should retry on close code 1011 (Unexpected Condition)', async () => {
      const terminal = createMockTerminal();
      const OriginalWebSocket = globalThis.WebSocket;
      let connectCount = 0;

      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;

        readyState = 0;
        url: string;
        binaryType: BinaryType = 'blob';
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        constructor(url: string) {
          this.url = url;
          connectCount++;
          setTimeout(() => {
            this.readyState = 3;
            if (this.onclose) {
              this.onclose(new CloseEvent('close', { code: 1011 }));
            }
          }, 0);
        }

        send(_data: string | ArrayBuffer | Blob | ArrayBufferView): void {}
        close(_code?: number, _reason?: string): void { this.readyState = 3; }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(0);

      expect(connectCount).toBeGreaterThanOrEqual(2);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('should retry on close codes 1012 (Service Restart) and 1013 (Try Again Later)', async () => {
      const terminal = createMockTerminal();
      const OriginalWebSocket = globalThis.WebSocket;

      for (const code of [1012, 1013]) {
        let connectCount = 0;

        vi.stubGlobal('WebSocket', class {
          static CONNECTING = 0;
          static OPEN = 1;
          static CLOSING = 2;
          static CLOSED = 3;

          readyState = 0;
          url: string;
          binaryType: BinaryType = 'blob';
          onopen: ((event: Event) => void) | null = null;
          onclose: ((event: CloseEvent) => void) | null = null;
          onmessage: ((event: MessageEvent) => void) | null = null;
          onerror: ((event: Event) => void) | null = null;

          constructor(url: string) {
            this.url = url;
            connectCount++;
            setTimeout(() => {
              this.readyState = 3;
              if (this.onclose) {
                this.onclose(new CloseEvent('close', { code }));
              }
            }, 0);
          }

          send(_data: string | ArrayBuffer | Blob | ArrayBufferView): void {}
          close(_code?: number, _reason?: string): void { this.readyState = 3; }
        } as unknown as typeof WebSocket);

        terminalStore.connect(sessionId, terminalId, terminal);
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(100);
        await vi.advanceTimersByTimeAsync(0);

        expect(connectCount).toBeGreaterThanOrEqual(2);

        terminalStore.disconnect(sessionId, terminalId);
        await vi.advanceTimersByTimeAsync(0);
      }

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('should NOT retry on close code 1000 (Normal Closure)', async () => {
      const terminal = createMockTerminal();
      const OriginalWebSocket = globalThis.WebSocket;
      let connectCount = 0;

      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;

        readyState = 0;
        url: string;
        binaryType: BinaryType = 'blob';
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        constructor(url: string) {
          this.url = url;
          connectCount++;
          setTimeout(() => {
            this.readyState = 3;
            if (this.onclose) {
              this.onclose(new CloseEvent('close', { code: 1000 }));
            }
          }, 0);
        }

        send(_data: string | ArrayBuffer | Blob | ArrayBufferView): void {}
        close(_code?: number, _reason?: string): void { this.readyState = 3; }
      } as unknown as typeof WebSocket);

      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(200);

      // Should NOT have retried — only 1 connection attempt
      expect(connectCount).toBe(1);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });
  });

  describe('AbortController-based cancellation', () => {
    it('should cancel previous retry loops when connect() is called again for same key', async () => {
      const terminal = createMockTerminal();

      // Create WebSocket that immediately closes with abnormal code
      const OriginalWebSocket = globalThis.WebSocket;
      let wsCloseCount = 0;

      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;

        readyState = 0;
        url: string;
        binaryType: BinaryType = 'blob';
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        constructor(url: string) {
          this.url = url;
          // Simulate immediate failure
          setTimeout(() => {
            this.readyState = 3;
            wsCloseCount++;
            if (this.onclose) {
              this.onclose(new CloseEvent('close', { code: 1006 }));
            }
          }, 0);
        }

        send(_data: string | ArrayBuffer | Blob | ArrayBufferView): void {}
        close(_code?: number, _reason?: string): void {
          this.readyState = 3;
        }
      } as unknown as typeof WebSocket);

      // First connect — starts retry loop
      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0); // First WS fails

      // Second connect for SAME key — should abort first retry loop
      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0); // Second WS fails

      // Advance through multiple retry cycles. Each socket closes on its
      // setTimeout(0), so a single loop's closes land at t=100,300,500,700,900
      // (backoff 100ms, then 200ms capped). Over a 900ms window a single loop
      // produces 5 closes; two parallel loops (the regression) would produce ~10.
      wsCloseCount = 0;
      await vi.advanceTimersByTimeAsync(900);

      // Only ONE retry loop should be active (the second connect's loop).
      // A single loop produces 5 closes in 900ms; two parallel loops would
      // produce ~10. Assert the single-loop bound.
      expect(wsCloseCount).toBeLessThanOrEqual(6);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it.each([1006, 1011])('should cancel in-flight retries on %s when disconnect() is called', async (code) => {
      const terminal = createMockTerminal();

      // Create WebSocket that immediately closes with abnormal code
      const OriginalWebSocket = globalThis.WebSocket;
      let connectAttempts = 0;

      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;

        readyState = 0;
        url: string;
        binaryType: BinaryType = 'blob';
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        constructor(url: string) {
          this.url = url;
          connectAttempts++;
          setTimeout(() => {
            this.readyState = 3;
            if (this.onclose) {
              this.onclose(new CloseEvent('close', { code }));
            }
          }, 0);
        }

        send(_data: string | ArrayBuffer | Blob | ArrayBufferView): void {}
        close(_code?: number, _reason?: string): void {
          this.readyState = 3;
        }
      } as unknown as typeof WebSocket);

      // Connect — starts retry loop
      terminalStore.connect(sessionId, terminalId, terminal);
      await vi.advanceTimersByTimeAsync(0); // First WS fails

      // Disconnect — should abort controller and stop retries
      const attemptsBeforeDisconnect = connectAttempts;
      terminalStore.disconnect(sessionId, terminalId);

      // Advance time — no more retries should happen
      await vi.advanceTimersByTimeAsync(500);

      // disconnect() itself creates no new connections, so attempts should stay the same
      // (the +1 from disconnect calling connect is not expected here since disconnect just aborts)
      expect(connectAttempts).toBe(attemptsBeforeDisconnect);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

    it('should stop all retries when disconnectAll is called via disposeAll()', async () => {
      const terminal1 = createMockTerminal();
      const terminal2 = createMockTerminal();

      const OriginalWebSocket = globalThis.WebSocket;
      let connectAttempts = 0;

      vi.stubGlobal('WebSocket', class {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;

        readyState = 0;
        url: string;
        binaryType: BinaryType = 'blob';
        onopen: ((event: Event) => void) | null = null;
        onclose: ((event: CloseEvent) => void) | null = null;
        onmessage: ((event: MessageEvent) => void) | null = null;
        onerror: ((event: Event) => void) | null = null;

        constructor(url: string) {
          this.url = url;
          connectAttempts++;
          setTimeout(() => {
            this.readyState = 3;
            if (this.onclose) {
              this.onclose(new CloseEvent('close', { code: 1006 }));
            }
          }, 0);
        }

        send(_data: string | ArrayBuffer | Blob | ArrayBufferView): void {}
        close(_code?: number, _reason?: string): void {
          this.readyState = 3;
        }
      } as unknown as typeof WebSocket);

      // Start two failing connections
      terminalStore.connect('session-1', '1', terminal1);
      terminalStore.connect('session-2', '1', terminal2);
      await vi.advanceTimersByTimeAsync(0);

      const attemptsBeforeDispose = connectAttempts;
      terminalStore.disposeAll();

      // Advance time — no more retries
      await vi.advanceTimersByTimeAsync(500);

      expect(connectAttempts).toBe(attemptsBeforeDispose);

      vi.stubGlobal('WebSocket', OriginalWebSocket);
    });

  });


  describe('cleanupMapByPrefix', () => {
    it('cleanupMapByPrefix removes matching keys and calls teardown', () => {
      const map = new Map<string, number>();
      map.set('session-1:tab-1', 1);
      map.set('session-1:tab-2', 2);
      map.set('session-2:tab-1', 3);

      const teardown = vi.fn();
      cleanupMapByPrefix(map, 'session-1:', teardown);

      expect(map.size).toBe(1);
      expect(map.has('session-2:tab-1')).toBe(true);
      expect(teardown).toHaveBeenCalledTimes(2);
      expect(teardown).toHaveBeenCalledWith(1);
      expect(teardown).toHaveBeenCalledWith(2);
    });

    it('cleanupMapByPrefix preserves non-matching keys', () => {
      const map = new Map<string, string>();
      map.set('alpha:1', 'a');
      map.set('beta:1', 'b');
      map.set('alpha:2', 'c');

      cleanupMapByPrefix(map, 'gamma:');

      expect(map.size).toBe(3);
    });
  });
});
