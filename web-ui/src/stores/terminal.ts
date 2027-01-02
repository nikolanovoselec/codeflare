import { createSignal, createStore } from 'solid-js';
import { publishStore, synchronousSetter } from './store-write';
import type { TerminalConnectionState } from '../types';
import { getTerminalWebSocketUrl } from '../api/client';
import { newOperatorSubmission, operatorManagementRequest, privateRequestLine } from '../lib/operator-creation';
import type { Terminal } from '@xterm/xterm';
import { logger } from '../lib/logger';
import { recordFrame, recordRestore } from '../lib/ws-debug';
import { scrollBufferToBottom } from '../lib/xterm-internals';
import {
  WS_CONNECT_TIMEOUT_MS,
  WS_RETRYABLE_CLOSE_CODES,
  WS_CONTAINER_STOPPED_CODE,
} from '../lib/constants';
import {
  parseControlMessage,
  reconnectBackoffMs,
  type AgentEventControlMessage,
} from './terminal-protocol';
import {
  scheduleWrite,
  cancelPendingFlush,
  releaseTrailingOutput,
  cleanupOutputByPrefix,
  clearAllOutput,
} from './terminal-output';
import { cleanupMapByPrefix } from '../lib/map-utils';

// Re-exported for existing importers (tests and components) of the pre-split
// terminal store surface; the implementations live in the seam modules.
export { parseControlMessage, reconnectBackoffMs, cleanupMapByPrefix };
export { READ_HOLD_MAX_CHARS, RELEASE_SLICE_MAX_CHARS } from './terminal-output';
import {
  registerUrlDetectionDeps,
  setDetectedUrl,
  startUrlDetection as _startUrlDetection,
  stopUrlDetection as _stopUrlDetection,
  getLastUrlFromBuffer as _getLastUrlFromBuffer,
  isActionableUrl as _isActionableUrl,
} from './terminal-url-detection';
import {
  registerLayoutDeps,
  registerFitAddon as _registerFitAddon,
  unregisterFitAddon as _unregisterFitAddon,
  triggerLayoutResize as _triggerLayoutResize,
  getLayoutChangeCounter,
  clearFitAddons,
  cleanupFitAddonsByPrefix,
  refitAllTerminalsExported as _refitAllTerminals,
} from './terminal-layout';

const textDecoder = new TextDecoder();

// Callbacks keep terminal transport independent from session/tab state.
let onProcessName: ((sessionId: string, terminalId: string, processName: string) => void) | null = null;
let onSessionStopped: ((sessionId: string) => void) | null = null;

export function registerProcessNameCallback(
  callback: (sessionId: string, terminalId: string, processName: string) => void,
): void {
  onProcessName = callback;
}

function registerSessionStoppedCallback(callback: (sessionId: string) => void): void {
  onSessionStopped = callback;
}

export type { AgentEventControlMessage } from './terminal-protocol';

const agentEventCallbacks = new Map<string, Set<(message: AgentEventControlMessage) => void>>();

/** Register a handler for validated agent-event controls on one terminal socket. */
export function registerAgentEventCallback(
  sessionId: string,
  terminalId: string,
  callback: (message: AgentEventControlMessage) => void,
): () => void {
  const key = makeKey(sessionId, terminalId);
  const callbacks = agentEventCallbacks.get(key) ?? new Set();
  callbacks.add(callback);
  agentEventCallbacks.set(key, callbacks);
  return () => {
    callbacks.delete(callback);
    if (callbacks.size === 0) agentEventCallbacks.delete(key);
  };
}

// Helper to create compound key from sessionId and terminalId
function makeKey(sessionId: string, terminalId: string): string {
  return `${sessionId}:${terminalId}`;
}

/** Clear a pending connect-timeout for a key, if any. */
function clearConnectTimer(key: string): void {
  const t = connectTimers.get(key);
  if (t) {
    clearTimeout(t);
    connectTimers.delete(key);
  }
}

// Use plain objects to store references (Solid.js stores don't track Map mutations well)
const [state, writeState] = createStore<{
  connectionStates: Record<string, TerminalConnectionState>;
  retryMessages: Record<string, string>;
}>({
  connectionStates: {},
  retryMessages: {},
});
const setState = synchronousSetter(writeState);

// External storage for WebSocket and Terminal instances (keyed by sessionId:terminalId)
const connections = new Map<string, WebSocket>();
let parkedKey: string | undefined;
const foregroundTraffic = new Map<string, () => boolean>();
const maySendTerminalTraffic = (key: string) => parkedKey !== key && (foregroundTraffic.get(key)?.() ?? true);

/** Keep one already-open socket for Dashboard return without foreground interaction. */
function setParked(sessionId: string, terminalId: string, parked: boolean): void {
  const key = makeKey(sessionId, terminalId);
  if (parked) {
    parkedKey = key;
    clearPendingResizeAuthority(sessionId, terminalId);
  } else if (parkedKey === key) {
    parkedKey = undefined;
  }
}
const terminals = new Map<string, Terminal>();
const retryTimeouts = new Map<string, ReturnType<typeof setTimeout>>();
const connectTimers = new Map<string, ReturnType<typeof setTimeout>>();
const abortControllers = new Map<string, AbortController>();
const pendingFocusClaims = new Set<string>();
const desiredFocusClaims = new Set<string>();
const connectionOwners = new Map<string, number>();
let nextConnectionOwner = 0;

// Bug 1 fix: Store inputDisposable outside the connect function to properly clean up
const inputDisposables = new Map<string, { dispose: () => void }>();
const herdrKeys = new Set<string>();
const manualKeys = new Set<string>();

// Both socket-open and delayed layout can race a trip to Dashboard. A
// collapsed xterm must keep its last grid until a visible fit can replace it.
function getResizableTerminal(key: string): Terminal | undefined {
  const terminal = terminals.get(key);
  if (!terminal || !maySendTerminalTraffic(key)) return;
  const container = terminal.element?.parentElement;
  if (container && (!container.clientWidth || !container.clientHeight)) return;
  return terminal;
}

// L26: FitAddon management and layout resize delegated to terminal-layout.ts
// Register layout module dependencies at module init
registerLayoutDeps(
  getResizableTerminal,
  () => connections,
);

// Get connection state
function getConnectionState(sessionId: string, terminalId: string): TerminalConnectionState {
  const key = makeKey(sessionId, terminalId);
  return state.connectionStates[key] || 'disconnected';
}

// Get retry message (for UI display)
function getRetryMessage(sessionId: string, terminalId: string): string | null {
  const key = makeKey(sessionId, terminalId);
  return state.retryMessages[key] || null;
}

// The connection and its UI message must be observed together.
function setConnectionState(
  sessionId: string,
  terminalId: string,
  connectionState: TerminalConnectionState,
  message?: string | null,
): void {
  const key = makeKey(sessionId, terminalId);
  setState(s => {
    s.connectionStates[key] = connectionState;
    if (message === null) delete s.retryMessages[key];
    else if (message !== undefined) s.retryMessages[key] = message;
  });
}

// Store terminal instance
function setTerminal(sessionId: string, terminalId: string, terminal: Terminal): void {
  const key = makeKey(sessionId, terminalId);
  terminals.set(key, terminal);
}

// Get terminal instance
function getTerminal(sessionId: string, terminalId: string): Terminal | undefined {
  const key = makeKey(sessionId, terminalId);
  return terminals.get(key);
}

/**
 * Connect to terminal WebSocket with retry logic.
 *
 * Uses an AbortController (stored in module-level map) to cancel stale retry loops.
 * When a new connect() or disconnect() is called for the same key, the previous
 * controller is aborted, ensuring only one retry loop exists per terminal at a time.
 *
 * @param sessionId - The session ID to connect to
 * @param terminalId - The terminal tab ID within the session
 * @param terminal - The xterm.js Terminal instance
 * @param _onError - Reserved callback for error reporting
 * @param manual - User-created classic tab; skips shell autostart
 * @returns Cleanup function to cancel connection and dispose resources
 */
function connect(
  sessionId: string,
  terminalId: string,
  terminal: Terminal,
  _onError?: (error: string) => void,
  manual?: boolean,
  processLabels = true,
  herdr = false,
  allowTraffic?: () => boolean,
): () => void {
  const key = makeKey(sessionId, terminalId);

  // Close existing connection if any
  disconnect(sessionId, terminalId);
  if (allowTraffic) foregroundTraffic.set(key, allowTraffic);
  if (herdr) herdrKeys.add(key);
  else herdrKeys.delete(key);
  if (manual) manualKeys.add(key);
  else manualKeys.delete(key);

  const owner = ++nextConnectionOwner;
  connectionOwners.set(key, owner);
  terminals.set(key, terminal);

  // Bug 1 fix: Dispose any existing input handler before creating a new one
  const existingDisposable = inputDisposables.get(key);
  if (existingDisposable) {
    logger.debug(`[Terminal ${key}] Disposing existing input handler`);
    existingDisposable.dispose();
    inputDisposables.delete(key);
  }

  // Abort any previous retry loop for this key and create a new controller
  const previousController = abortControllers.get(key);
  if (previousController) {
    previousController.abort();
  }
  const controller = new AbortController();
  const signal = controller.signal;
  abortControllers.set(key, controller);

  // Whether this terminal has ever successfully connected (for dead container detection).

  // Attempt connection with retries
  const ownsConnection = () => connectionOwners.get(key) === owner;
  let attemptGeneration = 0;

  function attemptConnection(attemptNumber: number): void {
    if (signal.aborted || !ownsConnection() || parkedKey === key) return;

    const generation = ++attemptGeneration;
    const ownsAttempt = () => ownsConnection() && generation === attemptGeneration;

    // REQ-TERM-020 AC3: once this socket opens successfully, its later close
    // must reconnect from attempt 1 (fast), not continue the pre-open backoff.
    // onopen resets this; a pre-open failure leaves it == attemptNumber.
    let currentAttempt = attemptNumber;

    // Clear any existing retry timeout
    const existingTimeout = retryTimeouts.get(key);
    if (existingTimeout) {
      clearTimeout(existingTimeout);
      retryTimeouts.delete(key);
    }
    // Clear any prior connect-timeout (a superseding attempt)
    clearConnectTimer(key);

    setConnectionState(sessionId, terminalId, 'connecting',
      attemptNumber > 1 ? `Reconnecting... (attempt ${attemptNumber})` : 'Connecting...');
    if (desiredFocusClaims.has(key)) pendingFocusClaims.add(key);

    const url = getTerminalWebSocketUrl(sessionId, terminalId, manual);
    const ws = new WebSocket(url);

    ws.binaryType = 'arraybuffer';

    // Connect-timeout: a socket frozen in CONNECTING (network re-establishing
    // after a mobile app-switch) emits no close/error event and would otherwise
    // strand the terminal on "Connecting". Force-close it and schedule the
    // backoff retry (REQ-TERM-020 AC2).
    clearConnectTimer(key);
    connectTimers.set(key, setTimeout(() => {
      if (signal.aborted || !ownsAttempt()) return;
      if (ws.readyState === WebSocket.CONNECTING) {
        logger.warn(`[Terminal ${key}] connect timeout (${WS_CONNECT_TIMEOUT_MS}ms), forcing retry`);
        scheduleReconnect(attemptNumber);
        try { ws.close(); } catch { /* noop */ }
      }
    }, WS_CONNECT_TIMEOUT_MS));

    ws.onopen = () => {
      if (signal.aborted || !ownsAttempt()) {
        ws.close();
        return;
      }
      clearConnectTimer(key);
      logger.debug(`[Terminal ${key}] WebSocket opened`);
      currentAttempt = 0; // REQ-TERM-020 AC3: reset backoff on successful open
      const foregroundAtOpen = maySendTerminalTraffic(key);
      setConnectionState(sessionId, terminalId, 'connected', null);

      // Bug 1 fix: Dispose any existing input handler before creating a new one
      const existingDisposable = inputDisposables.get(key);
      if (existingDisposable) {
        logger.debug(`[Terminal ${key}] Disposing existing input handler in onopen`);
        existingDisposable.dispose();
        inputDisposables.delete(key);
      }

      // Set up terminal input handler on successful connection
      // Send RAW data directly to PTY (no JSON wrapping)
      const requestLine = terminalId === '1' && !manual && !herdr ? privateRequestLine() : undefined;
      let bindInput: ((prompt: string) => (() => Promise<void>) | undefined) | undefined;
      if (requestLine) void Promise.all([import('./session'), import('../api/operator-creation')]).then(([{ sessionStore }, api]) => {
        bindInput = prompt => {
          if (!sessionStore.operatorsAvailable || sessionStore.statusUnavailable) return;
          const session = sessionStore.sessions.find(item => item.id === sessionId);
          if (!session || !api.creationSession(session) || (session.effectivePiSurface ?? session.piSurface) === 'chat') return;
          const generation = session.generation!;
          const submission = newOperatorSubmission(generation);
          // Correlate this Enter only. The DCS frame contains neither text nor an execution grant.
          ws.send(`\u001bPcodeflare;operator-${operatorManagementRequest(prompt) ? 'proposal' : 'input'};${submission}\u001b\\`);
          return () => api.delegateDirectRequest(sessionId, generation, prompt, submission);
        };
      }).catch(() => { /* Terminal input is independent of Operator eligibility. */ });
      const inputDisposable = terminal.onData((data) => {
        if (ws.readyState === WebSocket.OPEN && ownsAttempt() && maySendTerminalTraffic(key)) {
          const prompt = requestLine?.(data);
          const submitted = prompt && bindInput?.(prompt);
          ws.send(data);
          if (submitted) void submitted().catch(() => { /* No grant. */ });
        }
      });

      // Bug 1 fix: Store inputDisposable in the external Map for proper cleanup
      inputDisposables.set(key, inputDisposable);
      logger.debug(`[Terminal ${key}] Created new input handler`);

      if (foregroundAtOpen && maySendTerminalTraffic(key) && pendingFocusClaims.has(key)) {
        ws.send(JSON.stringify({ type: 'focus' }));
        pendingFocusClaims.delete(key);
      }

      // Bug 5 fix: Send initial resize to sync PTY dimensions with xterm.js
      // Without this, PTY starts with default 80x24 but xterm.js may have different dimensions
      // causing garbled/duplicated text until user manually resizes window
      const cols = terminal.cols;
      const rows = terminal.rows;
      if (foregroundAtOpen && getResizableTerminal(key) === terminal && cols > 0 && rows > 0) {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }));
        logger.debug(`[Terminal ${key}] Sent initial resize: ${cols}x${rows}`);
      }
    };

    function handleWebSocketMessage(event: MessageEvent): void {
      if (signal.aborted || !ownsAttempt()) return;

      // Server sends RAW terminal data - write directly to xterm
      let messageData: string;
      if (event.data instanceof ArrayBuffer) {
        messageData = textDecoder.decode(event.data);
      } else if (typeof event.data === 'string') {
        messageData = event.data;
      } else {
        logger.warn('Unknown message type:', typeof event.data);
        return;
      }

      recordFrame(key, messageData.length);

      // Discriminate JSON control messages (restore, process-name) from raw
      // PTY output by the leading {"type": field (REQ-TERM-009 AC2).
      const control = parseControlMessage(messageData);
      if (control.kind === 'restore') {
        if (control.state) {
          // Diagnostic: capture restore frame size + a "duplication
          // signature" — the count of "Claude Code v" substrings inside
          // the saved state. Single-copy = 1; >1 means the server's
          // saved state already contains duplicated content (server-
          // side render bug). Single-copy here while client still
          // shows duplication = client-side render bug
          // (terminal.reset() not synchronously clearing).
          const claudeSignatureCount = (control.state.match(/Claude Code v/g) || []).length;
          recordRestore(key, control.state.length, claudeSignatureCount);

          // Belt-and-suspenders clear: xterm's terminal.reset() has
          // had async-renderer quirks where the buffer wasn't
          // synchronously zeroed before the next write landed. Issue
          // ANSI clear-screen + clear-scrollback + cursor-home FIRST
          // (synchronous PTY-level clear), then call .clear() (xterm
          // viewport clear), then .reset() (full terminal state
          // reset), and only then write the restored state.
          terminal.write('\x1b[2J\x1b[3J\x1b[H');
          terminal.clear();
          terminal.reset();
          terminal.write(control.state);
          // Buffer-authoritative anchor: the public scrollToBottom() resolves
          // relative to DOM scroll state that a reset can leave stale.
          scrollBufferToBottom(terminal);
          terminal.refresh(0, terminal.rows - 1);
        }
        return;
      }
      if (control.kind === 'process-name') {
        if (processLabels) onProcessName?.(sessionId, terminalId, control.processName);
        return;
      }
      if (control.kind === 'agent-event') {
        if (control.message) {
          for (const callback of agentEventCallbacks.get(key) ?? []) {
            callback(control.message);
          }
        }
        return;
      }
      scheduleWrite(key, terminal, messageData);
    }

    function handleWebSocketClose(event: CloseEvent): void {
      if (signal.aborted || !ownsAttempt()) return;
      clearConnectTimer(key);

      const expectedStartupClose = event.code === WS_CONTAINER_STOPPED_CODE || event.code === 1013;
      const closeLog = `[Terminal ${key}] WS CLOSED: code=${event.code}, reason="${event.reason}", state=${getConnectionState(sessionId, terminalId)}`;
      if (expectedStartupClose) logger.debug(closeLog);
      else logger.warn(closeLog);
      connections.delete(key);

      // Stream boundary: a partially assembled synchronized frame always dies
      // with the socket — releasing it later (or letting it absorb the next
      // stream until its first end marker) would corrupt the screen. Queued
      // COMPLETE units differ by close kind: on a reconnectable close the
      // host's serialize-based restore supersedes them (pure discard), while
      // a final close has no restore coming, so the at-most-one-tick of
      // already-complete output paints once before the state is dropped.

      // Intentional disconnect from dashboard — do not reconnect
      if (event.reason === 'dashboard-disconnect') {
        controller.abort();
        abortControllers.delete(key);
        connectionOwners.delete(key);
        releaseTrailingOutput(key, terminal);
        setConnectionState(sessionId, terminalId, 'disconnected');
        return;
      }

      // This connection saw stopping/stopped evidence, which may now be stale.
      // Close only this transport; the session owner refreshes ordered D1 state
      // before deciding whether the current workspace can be disposed.
      if (event.code === WS_CONTAINER_STOPPED_CODE) {
        logger.info(`[Terminal ${key}] Container stopped (4503)`);
        controller.abort();
        abortControllers.delete(key);
        connectionOwners.delete(key);
        releaseTrailingOutput(key, terminal);
        setConnectionState(sessionId, terminalId, 'disconnected', 'Session stopped');
        onSessionStopped?.(sessionId);
        return;
      }

      // Retry on retryable close codes (flat delay, no limit).
      // Network errors (1006) just retry — KV polling handles session status.
      if (WS_RETRYABLE_CLOSE_CODES.has(event.code) && !signal.aborted) {
        cancelPendingFlush(key);
        const retryLog = `[Terminal ${key}] Scheduling reconnect, next attempt ${currentAttempt + 1}, code=${event.code}`;
        if (event.code === 1013) logger.debug(retryLog);
        else logger.warn(retryLog);
        scheduleReconnect(currentAttempt);
        return;
      }

      // Non-retryable close (normal closure, etc.)
      controller.abort();
      abortControllers.delete(key);
      connectionOwners.delete(key);
      releaseTrailingOutput(key, terminal);
      setConnectionState(sessionId, terminalId, 'disconnected', null);
    }

    ws.onmessage = handleWebSocketMessage;

    ws.onerror = (event) => {
      // A teardown that closes a still-CONNECTING socket (rapid enter/exit, or a
      // superseding connect) surfaces here as an error event. The disconnect has
      // already aborted the signal and released ownership, so this is expected
      // churn, not a real failure — stay silent (mirrors the onclose guard) so it
      // does not spam the console with "[Terminal …] WS ERROR" (REQ-TERM-020 AC1).
      if (signal.aborted || !ownsAttempt()) return;
      logger.error(`[Terminal ${key}] WS ERROR`, event);
    };

    ws.onclose = handleWebSocketClose;

    connections.set(key, ws);
  }

  // Schedule a backoff reconnect for the NEXT attempt (REQ-TERM-020 AC2/AC3).
  // Paused while the tab is hidden — the visibility-return handler restarts at
  // attempt 1 on foreground, so background tabs burn no battery/connect budget.
  function scheduleReconnect(attemptNumber: number): void {
    if (signal.aborted || !ownsConnection()) return;
    // Retire this attempt before closing or waiting: late events cannot own the next retry.
    attemptGeneration += 1;
    clearConnectTimer(key);
    const existing = retryTimeouts.get(key);
    if (existing) {
      clearTimeout(existing);
      retryTimeouts.delete(key);
    }
    if (parkedKey === key) {
      setConnectionState(sessionId, terminalId, 'disconnected');
      return;
    }
    // A drop AFTER a successful open leaves the state at 'connected'. Mark it 'connecting'
    // before we (possibly) defer, so a tab-hidden reconnect is still rescued on return:
    // reconnectOnVisibilityReturn only revives 'disconnected'/'connecting' panes, so without
    // this a pane that drops while backgrounded strands as a dead 'connected' socket
    // (typing silently dropped, needs a reload) — the exact mobile app-switch failure this
    // feature exists to cure (REQ-TERM-020 AC2/AC3).
    setConnectionState(sessionId, terminalId, 'connecting');
    if (typeof document !== 'undefined' && document.hidden) {
      logger.debug(`[Terminal ${key}] tab hidden — deferring reconnect to visibility return`);
      return;
    }
    const delay = reconnectBackoffMs(attemptNumber + 1);
    const timeout = setTimeout(() => attemptConnection(attemptNumber + 1), delay);
    retryTimeouts.set(key, timeout);
  }

  // Start first connection attempt
  attemptConnection(1);

  // Return cleanup function
  return () => {
    controller.abort();
    if (!ownsConnection()) return;

    cancelPendingFlush(key);

    // Bug 1 fix: Dispose input handler from the external Map
    const disposable = inputDisposables.get(key);
    if (disposable) {
      disposable.dispose();
      inputDisposables.delete(key);
    }

    // Clear any pending retry
    const timeout = retryTimeouts.get(key);
    if (timeout) {
      clearTimeout(timeout);
      retryTimeouts.delete(key);
    }

    disconnect(sessionId, terminalId);
  };
}

// Disconnect from terminal
function disconnect(sessionId: string, terminalId: string): void {
  const key = makeKey(sessionId, terminalId);
  if (parkedKey === key) parkedKey = undefined;

  // Cancel any buffered writes.
  cancelPendingFlush(key);

  // Abort any in-flight retry loops for this key (THE BUG FIX)
  const controller = abortControllers.get(key);
  if (controller) {
    controller.abort();
    abortControllers.delete(key);
  }

  connectionOwners.delete(key);
  foregroundTraffic.delete(key);

  // Clear any pending retry
  const timeout = retryTimeouts.get(key);
  if (timeout) {
    clearTimeout(timeout);
    retryTimeouts.delete(key);
  }
  clearConnectTimer(key);

  // Bug 1 fix: Dispose input handler before closing WebSocket
  const disposable = inputDisposables.get(key);
  if (disposable) {
    logger.debug(`[Terminal ${key}] Disposing input handler in disconnect`);
    disposable.dispose();
    inputDisposables.delete(key);
  }

  const ws = connections.get(key);
  if (ws) {
    // Closing a still-CONNECTING socket makes the browser log "WebSocket is
    // closed before the connection is established" and fires a spurious onerror —
    // the console noise seen on rapid enter/exit. The signal was aborted and
    // ownership released above, so the connect() handlers close the socket
    // cleanly once the handshake resolves (onopen) and stay silent on failure.
    // Force-close only a socket that has actually opened (REQ-TERM-020 AC1).
    if (ws.readyState !== WebSocket.CONNECTING) {
      ws.close();
    }
    connections.delete(key);
  }
  pendingFocusClaims.delete(key);
  desiredFocusClaims.delete(key);
  setConnectionState(sessionId, terminalId, 'disconnected', null);
}

const AGENT_EVENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

function submitAgentEventDisposition(
  sessionId: string,
  terminalId: string,
  eventId: string,
  disposition: 'suppress' | 'display-request',
): boolean {
  const ws = connections.get(makeKey(sessionId, terminalId));
  if (ws?.readyState !== WebSocket.OPEN || !AGENT_EVENT_ID_PATTERN.test(eventId)) return false;
  ws.send(JSON.stringify({ type: 'agent-event-disposition', eventId, disposition }));
  return true;
}

function confirmAgentEventDisplay(
  sessionId: string,
  terminalId: string,
  eventId: string,
): boolean {
  const ws = connections.get(makeKey(sessionId, terminalId));
  if (ws?.readyState !== WebSocket.OPEN || !AGENT_EVENT_ID_PATTERN.test(eventId)) return false;
  ws.send(JSON.stringify({ type: 'agent-event-displayed', eventId }));
  return true;
}

function claimResizeAuthority(sessionId: string, terminalId: string): void {
  const key = makeKey(sessionId, terminalId);
  if (!maySendTerminalTraffic(key)) return;
  desiredFocusClaims.add(key);
  const ws = connections.get(key);
  if (ws?.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'focus' }));
    pendingFocusClaims.delete(key);
  } else if (ws?.readyState === WebSocket.CONNECTING) {
    pendingFocusClaims.add(key);
  }
}

function clearPendingResizeAuthority(sessionId: string, terminalId: string): void {
  const key = makeKey(sessionId, terminalId);
  pendingFocusClaims.delete(key);
  desiredFocusClaims.delete(key);
}

// Send resize event to terminal
function resize(sessionId: string, terminalId: string, cols: number, rows: number): void {
  const key = makeKey(sessionId, terminalId);
  if (!getResizableTerminal(key)) return;
  const ws = connections.get(key);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'resize', cols, rows }));
  }
}

// Check if connected
function isConnected(sessionId: string, terminalId: string): boolean {
  return getConnectionState(sessionId, terminalId) === 'connected';
}

/** True while transport owns a live socket, connection attempt, or retry loop. */
function ownsSession(sessionId: string): boolean {
  const prefix = `${sessionId}:`;
  for (const [key, controller] of abortControllers) {
    if (key.startsWith(prefix) && !controller.signal.aborted && connectionOwners.has(key)) return true;
  }
  return false;
}

// Dispose terminal UI resources without killing the server-side PTY.
function disposeLocalTerminal(sessionId: string, terminalId: string): void {
  const key = makeKey(sessionId, terminalId);
  disconnect(sessionId, terminalId);
  herdrKeys.delete(key);
  manualKeys.delete(key);
  clearPendingResizeAuthority(sessionId, terminalId);
  _unregisterFitAddon(sessionId, terminalId);
  const terminal = terminals.get(key);
  if (terminal) {
    terminal.dispose();
    terminals.delete(key);
  }
}

// Dispose terminal and connection
function dispose(sessionId: string, terminalId: string): void {
  const key = makeKey(sessionId, terminalId);

  // Send kill message before disconnecting so the server kills the PTY immediately
  const ws = connections.get(key);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'kill' }));
  }

  disconnect(sessionId, terminalId);
  herdrKeys.delete(key);
  manualKeys.delete(key);
  clearPendingResizeAuthority(sessionId, terminalId);
  const terminal = terminals.get(key);
  if (terminal) {
    terminal.dispose();
    terminals.delete(key);
  }
}

// Dispose ALL terminals for a session (called when session stops/deletes)
function disposeSession(sessionId: string): void {
  const prefix = `${sessionId}:`;
  if (parkedKey?.startsWith(prefix)) parkedKey = undefined;

  // Disconnect all WebSocket connections for this session (handles abort + input disposable cleanup)
  for (const key of [...connections.keys()]) {
    if (key.startsWith(prefix)) {
      const terminalId = key.slice(prefix.length);
      disconnect(sessionId, terminalId);
    }
  }

  // L14: Use cleanupMapByPrefix for remaining auxiliary Maps
  cleanupMapByPrefix(terminals, prefix, (terminal) => terminal.dispose());
  cleanupFitAddonsByPrefix(prefix);
  cleanupMapByPrefix(abortControllers, prefix, (controller) => controller.abort());
  cleanupMapByPrefix(connectionOwners, prefix);
  cleanupMapByPrefix(foregroundTraffic, prefix);
  cleanupMapByPrefix(inputDisposables, prefix, (disposable) => disposable.dispose());
  cleanupOutputByPrefix(prefix);
  for (const key of [...herdrKeys]) {
    if (key.startsWith(prefix)) herdrKeys.delete(key);
  }
  for (const key of [...manualKeys]) {
    if (key.startsWith(prefix)) manualKeys.delete(key);
  }
  for (const key of [...pendingFocusClaims]) {
    if (key.startsWith(prefix)) pendingFocusClaims.delete(key);
  }
  for (const key of [...desiredFocusClaims]) {
    if (key.startsWith(prefix)) desiredFocusClaims.delete(key);
  }

  // Clean up state
  setState((s) => {
    for (const key of Object.keys(s.connectionStates)) {
      if (key.startsWith(prefix)) {
        delete s.connectionStates[key];
      }
    }
    for (const key of Object.keys(s.retryMessages)) {
      if (key.startsWith(prefix)) {
        delete s.retryMessages[key];
      }
    }
  });
}

// Dispose all terminals and connections
function disposeAll(): void {
  parkedKey = undefined;
  for (const key of connections.keys()) {
    const [sessionId, terminalId] = key.split(':');
    disconnect(sessionId, terminalId);
  }
  for (const [, terminal] of terminals) {
    terminal.dispose();
  }
  terminals.clear();
  herdrKeys.clear();
  manualKeys.clear();

  // Clear auxiliary Maps that live outside the reactive store
  for (const disposable of inputDisposables.values()) {
    disposable.dispose();
  }
  inputDisposables.clear();

  for (const timeout of retryTimeouts.values()) {
    clearTimeout(timeout);
  }
  retryTimeouts.clear();

  // Cancel all pending write flushes
  clearAllOutput();

  // Abort all retry loops
  for (const controller of abortControllers.values()) {
    controller.abort();
  }
  abortControllers.clear();
  connectionOwners.clear();
  foregroundTraffic.clear();
  pendingFocusClaims.clear();
  desiredFocusClaims.clear();

  clearFitAddons();
  setState(s => { s.connectionStates = {}; s.retryMessages = {}; });
}

// Reconnect to terminal WebSocket
function reconnect(sessionId: string, terminalId: string, onError?: (error: string) => void): (() => void) | null {
  const key = makeKey(sessionId, terminalId);
  if (parkedKey === key) return null;
  const terminal = terminals.get(key);
  if (!terminal) {
    logger.error(`Cannot reconnect: no terminal for ${key}`);
    return null;
  }

  // Clear any existing retry timeout
  const existingTimeout = retryTimeouts.get(key);
  if (existingTimeout) {
    clearTimeout(existingTimeout);
    retryTimeouts.delete(key);
  }

  // Close existing connection and reconnect
  const herdr = herdrKeys.has(key);
  const manual = manualKeys.has(key);
  const allowTraffic = foregroundTraffic.get(key);
  disconnect(sessionId, terminalId);
  return connect(sessionId, terminalId, terminal, onError, manual, !herdr, herdr, allowTraffic);
}

// Send input text to a terminal's WebSocket connection
export function sendInputToTerminal(sessionId: string, terminalId: string, text: string): boolean {
  const key = makeKey(sessionId, terminalId);
  if (!maySendTerminalTraffic(key)) return false;
  const ws = connections.get(key);
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(text);
    return true;
  }
  return false;
}

// L26: URL detection delegated to terminal-url-detection.ts
// Reactive signals for detected URLs (kept here for terminalStore API compat)
const [authUrl, setAuthUrl] = createSignal<string | null>(null);
const [normalUrl, setNormalUrl] = createSignal<string | null>(null);

// Register URL detection module dependencies at module init
registerUrlDetectionDeps(
  (sessionId: string, terminalId: string) => getTerminal(sessionId, terminalId),
  setAuthUrl,
  setNormalUrl,
);

// ─── Scheduled Disconnect & Reconnection (Dashboard Sleep Support) ───────────
//
// Dashboard schedules a WebSocket disconnect after a grace period. The one
// already-connected parked pane is exempt and cannot send input or reconnect.
// Returning to an active terminal cancels the timer.
// The existing reconnect logic (SerializeAddon state restore) handles
// reconnection when the user eventually returns.
//
// Cloudflare's runtime handles protocol-level WebSocket keepalive automatically
// for Durable Object/Container connections, so no application-level ping/pong
// is needed.

// Module-scope timer ID for the scheduled disconnect
let disconnectTimerId: ReturnType<typeof setTimeout> | null = null;

/**
 * Reconnect terminals that are in 'disconnected' state (e.g. after the
 * dashboard scheduled disconnect fired).  Connected terminals are left as-is.
 *
 * @param activeSessionId - If provided, only reconnect terminals belonging to
 *   this session. This prevents auto-starting containers for OTHER sessions
 *   whose terminals are still in the map from a previous view. Without this
 *   filter, `container.fetch()` on a stopped DO auto-starts its container
 *   (SDK `containerFetch` line 525), causing phantom containers.
 */
export function reconnectDisconnectedTerminals(activeSessionId?: string, visibleKeys?: string[]): void {
  const allowedKeys = visibleKeys ? new Set(visibleKeys) : null;
  for (const [key] of terminals) {
    const [sessionId, terminalId] = key.split(':');
    if (allowedKeys && !allowedKeys.has(key)) continue;
    if (activeSessionId && sessionId !== activeSessionId) continue;
    if (getConnectionState(sessionId, terminalId) === 'disconnected') {
      logger.info(`[Terminal ${key}] Disconnected, triggering reconnect`);
      reconnect(sessionId, terminalId);
    }
  }
}

/**
 * Reconnect terminals that are in 'disconnected' OR 'connecting' state.
 * More aggressive than reconnectDisconnectedTerminals — also rescues
 * terminals stuck in a retry loop (state === 'connecting') after the browser
 * tab was backgrounded long enough for the retry timers to stall.
 */
export function reconnectOnVisibilityReturn(activeSessionId?: string, visibleKeys?: string[]): void {
  const allowedKeys = visibleKeys ? new Set(visibleKeys) : null;
  for (const [key] of terminals) {
    const [sessionId, terminalId] = key.split(':');
    if (allowedKeys && !allowedKeys.has(key)) continue;
    if (activeSessionId && sessionId !== activeSessionId) continue;
    const state = getConnectionState(sessionId, terminalId);
    if (state === 'disconnected' || state === 'connecting') {
      logger.info(`[Terminal ${key}] ${state}, triggering reconnect (visibility return)`);
      reconnect(sessionId, terminalId);
    }
  }
}

/**
 * Close all WebSocket connections with a normal close code (1000).
 * Clears connection entries, input disposables, and retry state for every
 * connection — but leaves Terminal instances intact so the UI can trigger
 * reconnect later.
 */
function disconnectAll(): void {
  if (parkedKey) {
    for (const key of connectionOwners.keys()) {
      if (key === parkedKey) continue;
      const [sessionId, terminalId] = key.split(':');
      disconnect(sessionId, terminalId);
    }
    return;
  }
  for (const [key, ws] of connections) {
    // Dispose input handler before closing
    const disposable = inputDisposables.get(key);
    if (disposable) {
      disposable.dispose();
      inputDisposables.delete(key);
    }

    logger.debug(`[Terminal ${key}] Disconnecting (dashboard scheduled disconnect)`);
    ws.close(1000, 'dashboard-disconnect');
  }
  connections.clear();
  pendingFocusClaims.clear();
  desiredFocusClaims.clear();

  // Clear pending retries — we intentionally disconnected
  for (const timeout of retryTimeouts.values()) {
    clearTimeout(timeout);
  }
  retryTimeouts.clear();

  // Cancel all pending write flushes
  clearAllOutput();

  // Abort all retry loops
  for (const controller of abortControllers.values()) {
    controller.abort();
  }
  abortControllers.clear();

  // Mark all connections as disconnected in the reactive store
  setState((s) => {
    for (const key of Object.keys(s.connectionStates)) {
      s.connectionStates[key] = 'disconnected';
    }
    // Clear retry messages
    for (const key of Object.keys(s.retryMessages)) {
      delete s.retryMessages[key];
    }
  });
}

/**
 * Schedule a full WebSocket disconnect after `delayMs` milliseconds.
 * Calling this again before the timer fires replaces the previous timer.
 */
export function scheduleDisconnect(delayMs: number): void {
  cancelScheduledDisconnect();
  disconnectTimerId = setTimeout(() => {
    disconnectTimerId = null;
    logger.debug('[Terminal] Scheduled disconnect firing — closing all WebSocket connections');
    disconnectAll();
  }, delayMs);
  logger.debug(`[Terminal] Scheduled disconnect in ${delayMs}ms`);
}

/**
 * Cancel a previously scheduled disconnect (e.g. user returned to terminal view).
 */
export function cancelScheduledDisconnect(): void {
  if (disconnectTimerId !== null) {
    clearTimeout(disconnectTimerId);
    disconnectTimerId = null;
    logger.debug('[Terminal] Scheduled disconnect cancelled');
  }
}

// Export store and actions
export const terminalStore = {
  // State accessors
  getConnectionState,
  getRetryMessage,
  getTerminal,
  isConnected,
  ownsSession,
  registerSessionStoppedCallback,

  // URL detection signals
  get authUrl() {
    return authUrl();
  },
  get normalUrl() {
    return normalUrl();
  },

  // Layout change signal (for reactive resize in tiled mode)
  get layoutChangeCounter() {
    return getLayoutChangeCounter();
  },

  // Actions
  setTerminal,
  connect,
  disconnect,
  reconnect,
  setParked,
  disposeLocalTerminal,
  claimResizeAuthority,
  registerAgentEventCallback,
  submitAgentEventDisposition,
  confirmAgentEventDisplay,
  clearPendingResizeAuthority,
  resize,
  dispose,
  disposeSession: (id: string) => publishStore(() => disposeSession(id)),
  disposeAll: () => publishStore(disposeAll),

  // FitAddon management for layout changes (L26: delegated to terminal-layout.ts)
  registerFitAddon: _registerFitAddon,
  unregisterFitAddon: _unregisterFitAddon,
  triggerLayoutResize: _triggerLayoutResize,

  // URL detection (L26: delegated to terminal-url-detection.ts)
  setDetectedUrl,
  startUrlDetection: _startUrlDetection,
  stopUrlDetection: _stopUrlDetection,
  getLastUrlFromBuffer: _getLastUrlFromBuffer,
  isActionableUrl: _isActionableUrl,
};
