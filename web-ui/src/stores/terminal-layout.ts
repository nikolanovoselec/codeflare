import { createSignal } from 'solid-js';
import { publishStore } from './store-write';
import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import { CSS_TRANSITION_DELAY_MS } from '../lib/constants';
import { logger } from '../lib/logger';
import { scrollBufferToBottom, resyncViewportScrollState } from '../lib/xterm-internals';

/**
 * Terminal Layout module — extracted from terminal.ts (L26).
 *
 * Manages FitAddon registration and layout-change-triggered refits.
 * Uses dependency injection (registerLayoutDeps) to receive references
 * to eligible terminals and the connections Map from the terminal store.
 */

// ─── Dependency Injection ────────────────────────────────────────────────────

type TerminalGetter = (key: string) => Terminal | undefined;
type ConnectionsGetter = () => Map<string, WebSocket>;

let getVisibleTerminal: TerminalGetter = () => undefined;
let getConnections: ConnectionsGetter = () => new Map();

export function registerLayoutDeps(
  visibleTerminal: TerminalGetter,
  connections: ConnectionsGetter,
): void {
  getVisibleTerminal = visibleTerminal;
  getConnections = connections;
}

// ─── FitAddon Management ─────────────────────────────────────────────────────

const fitAddons = new Map<string, FitAddon>();

function makeKey(sessionId: string, terminalId: string): string {
  return `${sessionId}:${terminalId}`;
}

export function registerFitAddon(sessionId: string, terminalId: string, fitAddon: FitAddon): void {
  fitAddons.set(makeKey(sessionId, terminalId), fitAddon);
}

export function unregisterFitAddon(sessionId: string, terminalId: string): void {
  fitAddons.delete(makeKey(sessionId, terminalId));
}

export function clearFitAddons(): void {
  fitAddons.clear();
}

export function cleanupFitAddonsByPrefix(prefix: string): void {
  for (const key of [...fitAddons.keys()]) {
    if (key.startsWith(prefix)) {
      fitAddons.delete(key);
    }
  }
}

// ─── Layout Resize ───────────────────────────────────────────────────────────

const [layoutChangeCounter, setLayoutChangeCounter] = createSignal(0);

export function getLayoutChangeCounter(): number {
  return layoutChangeCounter();
}

/** Refit all registered terminals (fit + send resize to PTY if changed).
 *  Preserves scroll position: only follows output if user was already at bottom. */
function refitAllTerminals(): void {
  const connections = getConnections();

  for (const [key, fitAddon] of fitAddons) {
    try {
      // Either delayed pass can land after the pane has been parked or hidden.
      // Do not reflow xterm itself to the collapsed box, even without a socket.
      const terminal = getVisibleTerminal(key);
      if (!terminal) continue;

      const wasAtBottom = terminal.buffer.active.viewportY >= terminal.buffer.active.baseY;
      const prevCols = terminal.cols;
      const prevRows = terminal.rows;

      fitAddon.fit();

      const cols = terminal.cols;
      const rows = terminal.rows;

      // Only send resize if dimensions actually changed
      if (cols !== prevCols || rows !== prevRows) {
        const ws = connections.get(key);
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols, rows }));
        }
      }

      // Preserve user scroll position — only follow output if already at bottom.
      // Buffer-authoritative anchor + DOM resync: see xterm-internals.
      if (wasAtBottom) {
        scrollBufferToBottom(terminal);
      } else {
        resyncViewportScrollState(terminal);
      }
    } catch (err) {
      logger.warn(`[Terminal ${key}] Failed to refit on layout change:`, err);
    }
  }
}

export function triggerLayoutResize(): void {
  publishStore(() => setLayoutChangeCounter((c) => c + 1));

  setTimeout(() => {
    requestAnimationFrame(() => refitAllTerminals());
  }, CSS_TRANSITION_DELAY_MS);

  setTimeout(() => {
    requestAnimationFrame(() => refitAllTerminals());
  }, CSS_TRANSITION_DELAY_MS * 4);
}

export function refitAllTerminalsExported(): void {
  refitAllTerminals();
}
