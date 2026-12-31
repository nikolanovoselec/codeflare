/**
 * Session class — represents a single PTY terminal instance.
 *
 * Manages the PTY lifecycle: spawn, attach/detach WebSocket clients,
 * resize, kill, and headless terminal state for reconnection.
 */

import pty from 'node-pty';
import type { IPty } from 'node-pty';
import { WebSocket } from 'ws';
import HeadlessPkg from '@xterm/headless';
const { Terminal: HeadlessTerminal } = HeadlessPkg;
import { SerializeAddon } from '@xterm/addon-serialize';
import {
  AgentEventQueue,
  OscAgentEventParser,
  type AgentEventAction,
  type AgentEventDisposition,
  type AgentEventDrainResult,
  type AgentEventKind,
} from './agent-events.js';

import type {
  SessionOptions,
  SessionJSON,
  TabConfigMap,
  Logger,
  WsEventLogger,
  ActivityTracker,
} from './types.js';

const PROCESS_NAME_POLL_MS = 2000;

/**
 * Strip terminal emulator response sequences from input before writing to PTY.
 *
 * When xterm.js responds to queries from PTY programs (DSR, device attributes,
 * focus/mouse reports), the responses travel back through WebSocket and can
 * pollute stdin — e.g., `gh secret set` reads an OSC 11 response as the secret.
 *
 * Returns the cleaned string (for writing to PTY). The caller also uses this
 * to decide whether to count the data as "user input" for idle detection.
 */
function stripTerminalResponses(data: string): string {
  return data
    .replace(/\x1b\[\d+;\d+R/g, '')                              // CPR
    .replace(/\x1b\]1[012];[^\x07\x1b]*(?:\x07|\x1b\\)/g, '')   // OSC 10/11/12
    .replace(/\x1b\[\?[\d;]*c/g, '');                             // DA1
}

/**
 * Check if data contains actual user input for idle detection.
 *
 * Whitelist approach — only these count as "user is active":
 * - Printable characters (typing/pasting)
 * - Control keys: Enter, Backspace, Tab, Ctrl+key
 * - Arrow keys, Home, End, PgUp, PgDn, Delete, Insert, Function keys
 * - Alt+key combinations
 * - Mouse clicks (SGR press events ending in M, not m which is release)
 *
 * Everything else (terminal responses, focus reports, mouse movement,
 * device attributes, OSC/DCS replies) does NOT count.
 */
function containsUserInput(data: string): boolean {
  const cleaned = data
    // 1. Mark known user-input CSI sequences FIRST (before CSI stripping)
    // Arrow keys / cursor movement (CSI A-H)
    .replace(/\x1b\[[A-H]/g, '\x01')
    // Function keys (CSI <num> ~)
    .replace(/\x1b\[\d+~/g, '\x01')
    // Mouse button presses only — ignore SGR motion/drag reports (bit 32).
    .replace(/\x1b\[<(\d+);\d+;\d+M/g, (sequence, button: string) =>
      (Number(button) & 32) === 0 ? '\x01' : '',
    )
    // SS3 keypad/function keys (ESC O + letter)
    .replace(/\x1bO[A-Za-z]/g, '\x01')
    // 2. Strip ALL multi-byte ESC sequences (CSI, OSC, DCS, APC, PM, SOS)
    .replace(/\x1b\[[\s\S]*?[\x40-\x7e]/g, '')    // CSI (responses, reports, etc.)
    .replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, '') // OSC
    .replace(/\x1bP[\s\S]*?(?:\x07|\x1b\\)/g, '')  // DCS
    .replace(/\x1b_[\s\S]*?(?:\x07|\x1b\\)/g, '')  // APC
    .replace(/\x1b\^[\s\S]*?(?:\x07|\x1b\\)/g, '') // PM
    .replace(/\x1bX[\s\S]*?(?:\x07|\x1b\\)/g, '')  // SOS
    // 3. AFTER stripping multi-byte sequences, mark Alt+key (ESC + printable)
    // Must come AFTER CSI/OSC/DCS stripping — otherwise ESC+[ (CSI introducer)
    // gets matched as Alt+[ and breaks all CSI sequence processing.
    .replace(/\x1b[\x20-\x7e]/g, '\x01')
    // 4. Catch any remaining ESC + single byte
    .replace(/\x1b./g, '');

  // Anything left is: printable chars, control keys, or our \x01 markers
  return /[\x01-\x1a\x20-\x7e\x7f\u0080-\uffff]/.test(cleaned);
}

// Forward reference — SessionManager is imported only as a type to avoid
// circular runtime dependencies.
interface SessionManagerLike {
  clients: Map<string, WebSocket>;
  sessions: Map<string, Session>;
}

/**
 * Session represents a PTY terminal instance.
 */
export class Session {
  id: string;
  name: string;
  manual: boolean;
  ptyProcess: IPty | null;
  clients: Set<WebSocket>;
  headlessTerminal: InstanceType<typeof HeadlessTerminal>;
  serializeAddon: InstanceType<typeof SerializeAddon>;
  createdAt: string;
  lastAccessedAt: string;
  disconnectedAt: string | null;
  keepAliveTimeout: ReturnType<typeof setTimeout> | null;
  lastProcessName: string | null;
  processNameInterval: ReturnType<typeof setInterval> | null;
  orphanTimeout: ReturnType<typeof setTimeout> | null;
  resizeAuthorityClient: WebSocket | null;
  private readonly clientResizeRequests: Map<WebSocket, { cols: number; rows: number }>;
  private readonly agentEventParser: OscAgentEventParser;
  private readonly attachOnlyClients = new Set<WebSocket>();
  private readonly attentionClients = new Set<WebSocket>();
  private readonly agentEventQueue: AgentEventQueue;

  private classicTheme: boolean | undefined;

  // Injected dependencies
  private readonly _tabConfigMap: TabConfigMap;
  private readonly _terminalCommand: string;
  private readonly _terminalArgs: string;
  private readonly _getWorkingDirectory: () => string;
  private readonly _log: Logger;
  private readonly _logWsEvent: WsEventLogger;
  private readonly _activityTracker: ActivityTracker | null;
  readonly managedPiPrimary: boolean;
  private readonly _ptyKeepaliveMs: number;
  private readonly _stopTerminalRuntime: (() => void) | null;

  constructor(id: string, name = 'Terminal', manual = false, options: SessionOptions = {}) {
    this.id = id;
    this.name = name;
    this.manual = manual;
    this.ptyProcess = null;
    this.clients = new Set();
    this.headlessTerminal = new HeadlessTerminal({ cols: 80, rows: 24, scrollback: 1000, allowProposedApi: true });
    // SerializeAddon preserves SGR cells, but not the Classic theme opt-in.
    this.headlessTerminal.parser.registerOscHandler(6973, data => {
      if (data === '1' || data === '0') this.classicTheme = data === '1';
      return true;
    });
    this.serializeAddon = new SerializeAddon();
    this.headlessTerminal.loadAddon(this.serializeAddon);
    this.createdAt = new Date().toISOString();
    this.lastAccessedAt = this.createdAt;
    this.disconnectedAt = null;
    this.keepAliveTimeout = null;
    this.lastProcessName = null;
    this.processNameInterval = null;
    this.orphanTimeout = null;
    this.resizeAuthorityClient = null;
    this.clientResizeRequests = new Map();
    this.agentEventParser = new OscAgentEventParser();
    this.agentEventQueue = new AgentEventQueue();

    // Injected dependencies
    this._tabConfigMap = options.tabConfigMap ?? {};
    this._terminalCommand = options.terminalCommand ?? '/bin/bash';
    this._terminalArgs = options.terminalArgs ?? '-l';
    this._getWorkingDirectory = options.getWorkingDirectory ?? (() => '/tmp');
    this._log = options.log ?? (() => {});
    this._logWsEvent = options.logWsEvent ?? (() => {});
    this._activityTracker = options.activityTracker ?? null;
    this.managedPiPrimary = options.managedPiPrimary === true && !manual && this.terminalId === '1';
    // The PTY safety net must never preempt a supported 12h container idle policy.
    this._ptyKeepaliveMs = Number.isFinite(options.ptyKeepaliveMs)
      ? Math.max(43_200_000, options.ptyKeepaliveMs!) : 43_200_000;
    this._stopTerminalRuntime = options.stopTerminalRuntime ?? null;
  }

  /**
   * Get the terminal ID from the compound session ID (e.g., "abc123-2" -> "2")
   */
  get terminalId(): string {
    const parts = this.id.split('-');
    return parts[parts.length - 1];
  }

  /**
   * Resolve the display name for the foreground process.
   */
  resolveProcessName(): string | null {
    const rawName = this.ptyProcess ? this.ptyProcess.process : null;
    if (!rawName) return null;

    const configuredCmd = this._tabConfigMap[this.terminalId];
    if (configuredCmd) {
      const baseName = rawName.split('/').pop();
      if (['node', 'nodejs', 'bash', 'sh', 'zsh'].includes(baseName ?? '')) {
        return configuredCmd.split(/\s+/)[0];
      }
    }

    return rawName.split('/').pop() ?? rawName;
  }

  /**
   * Poll the foreground process name and broadcast a `process-name` control
   * message to attached clients — but only when the name has CHANGED since the
   * last observation. This is the per-tick body of the process-name interval;
   * extracting it lets the change-detection + broadcast behaviour be exercised
   * directly. Returns true when a change was detected and emitted.
   */
  emitProcessNameIfChanged(): boolean {
    const processName = this.resolveProcessName();
    if (processName === this.lastProcessName) {
      return false;
    }
    this.lastProcessName = processName;
    const msg = JSON.stringify({ type: 'process-name', terminalId: this.id, processName });
    for (const client of this.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(msg);
      }
    }
    return true;
  }

  /**
   * Build the environment passed to the spawned PTY. A manual (user-created)
   * tab exposes MANUAL_TAB=1 so the shell init can skip its agent-autostart
   * block; non-manual tabs omit the variable entirely. Extracted from start()
   * so the manual-flag → env exposure can be exercised without spawning a PTY.
   */
  buildPtyEnv(terminalId: string): Record<string, string> {
    const ptyEnv: Record<string, string> = {
      ...process.env as Record<string, string>,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      HOME: process.env.HOME ?? '/root',
      TERMINAL_ID: terminalId,
      CLAUDE_CODE_DISABLE_VIRTUAL_SCROLL: '1',
    };
    if (this.manual) {
      ptyEnv.MANUAL_TAB = '1';
    }
    return ptyEnv;
  }

  /**
   * Start the PTY process
   */
  start(cols = 80, rows = 24): void {
    if (this.ptyProcess) {
      return;
    }

    const [cmd, ...cmdArgs] = this._terminalCommand.split(' ');
    const extraArgs = this._terminalArgs ? this._terminalArgs.split(' ').filter(a => a) : [];
    const args = [...cmdArgs, ...extraArgs];

    this._log('info', 'Spawning PTY', { session: this.id.substring(0, 8), cmd, args });

    const cwd = this._getWorkingDirectory();
    const terminalId = this.id.includes('-') ? this.id.split('-').pop() : '1';

    this.ptyProcess = pty.spawn(cmd, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: this.buildPtyEnv(terminalId ?? '1'),
    });

    const display = (data: string) => {
      for (const client of this.clients) {
        if (client.readyState !== WebSocket.OPEN) continue;
        if (this.attachOnlyClients.has(client)) client.send(data, { binary: true });
        else client.send(data);
      }
    };

    this.ptyProcess.onData((data: string) => {
      this.headlessTerminal.write(data);

      if (this.terminalId === '1') {
        for (const kind of this.agentEventParser.push(data)) {
          this.enqueueAgentEvent(kind);
        }
      }
      display(data);
    });

    this.ptyProcess.onExit(({ exitCode, signal }: { exitCode: number; signal?: number }) => {
      this._log('info', 'PTY exited', { session: this.id, exitCode, signal, connectedClients: this.clients.size });
      this._logWsEvent(this.id, 'pty_exit', { exitCode, signal, connectedClients: this.clients.size });
      display(`\r\n[Process exited with code ${exitCode}]\r\n`);
      this.ptyProcess = null;
      if (this.processNameInterval) {
        clearInterval(this.processNameInterval);
        this.processNameInterval = null;
      }
      this.lastProcessName = null;
    });

    this.lastProcessName = this.resolveProcessName();
    this.processNameInterval = setInterval(() => {
      if (!this.ptyProcess) {
        clearInterval(this.processNameInterval!);
        this.processNameInterval = null;
        return;
      }
      this.emitProcessNameIfChanged();
    }, PROCESS_NAME_POLL_MS);

    this._log('info', 'PTY started', { session: this.id.substring(0, 8), pid: this.ptyProcess.pid });
  }

  /**
   * Attach a WebSocket client to this session
   */
  attach(ws: WebSocket, attachOnly = false): void {
    if (attachOnly) this.attachOnlyClients.add(ws);
    this.clients.add(ws);
    this.applyAgentEventActions(this.agentEventQueue.reconcileClient(ws).actions);
    if (!this.resizeAuthorityClient) {
      this.resizeAuthorityClient = ws;
    }
    this.lastAccessedAt = new Date().toISOString();
    if (this._activityTracker) {
      this._activityTracker.recordClientConnected();
    }

    if (this.keepAliveTimeout) {
      clearTimeout(this.keepAliveTimeout);
      this.keepAliveTimeout = null;
      this._log('info', 'Reconnected, cancelled keepalive timeout', { session: this.id.substring(0, 8) });
    }
    this.disconnectedAt = null;

    if (!this.ptyProcess) {
      this.start();
    }

    let state = this.serializeAddon.serialize();
    if (this.classicTheme !== undefined) state = `\x1b]6973;${Number(this.classicTheme)}\x07` + state;
    // SerializeAddon 0.14 omits mouse encoding. A browser reset otherwise turns
    // restored fullscreen wheels into onBinary reports instead of forwarded
    // onData input. Read the authoritative xterm/headless 6.0 mouse state; do
    // not infer SGR from tracking/fullscreen or force it on ordinary terminals.
    const encoding = (this.headlessTerminal as unknown as {
      _core: { coreMouseService: { activeEncoding: string } };
    })._core.coreMouseService.activeEncoding;
    if (encoding === 'SGR') state += '\x1b[?1006h';
    else if (encoding === 'SGR_PIXELS') state += '\x1b[?1016h';
    if (state) {
      ws.send(JSON.stringify({ type: 'restore', state }));
    }

    if (this.lastProcessName) {
      ws.send(JSON.stringify({ type: 'process-name', terminalId: this.id, processName: this.lastProcessName }));
    }

    this._log('info', 'Client attached', { session: this.id.substring(0, 8), totalClients: this.clients.size });
  }

  /**
   * Detach a WebSocket client from this session
   */
  detach(ws: WebSocket, sessionManager: SessionManagerLike | null = null): void {
    this.clients.delete(ws);
    this.attachOnlyClients.delete(ws);
    this.clientResizeRequests.delete(ws);
    if (this.resizeAuthorityClient === ws) {
      this.resizeAuthorityClient = this.clients.values().next().value ?? null;
      const requested = this.resizeAuthorityClient
        ? this.clientResizeRequests.get(this.resizeAuthorityClient)
        : undefined;
      if (requested) this.applyResize(requested.cols, requested.rows);
    }
    this._log('info', 'Client detached', { session: this.id.substring(0, 8), totalClients: this.clients.size });

    if (this._activityTracker && sessionManager && sessionManager.clients.size === 0) {
      this._activityTracker.recordAllClientsDisconnected();
    }

    if (this.clients.size === 0 && this.ptyProcess) {
      this.disconnectedAt = new Date().toISOString();
      // Vibe intentionally disconnects Code. Reaping its ticket consumer here
      // would strand the next switch after Chat releases the transcript.
      if (this.managedPiPrimary) {
        this._log('info', 'Retained the managed Pi primary after terminal detach');
        return;
      }
      this._log('info', 'No clients remaining, PTY kept alive', { session: this.id.substring(0, 8), keepAliveSec: this._ptyKeepaliveMs / 1000 });

      this.keepAliveTimeout = setTimeout(() => {
        if (this.clients.size === 0 && this.ptyProcess) {
          this._log('info', 'Keepalive timeout expired, killing PTY', { session: this.id.substring(0, 8) });
          this.kill();
          if (sessionManager) {
            sessionManager.sessions.delete(this.id);
            this._log('info', 'Removed orphaned session', { session: this.id });
          }
        }
      }, this._ptyKeepaliveMs);
    }
  }

  /**
   * Write data to the PTY, stripping terminal emulator responses that
   * xterm.js sent back through WebSocket (CPR, OSC, DA sequences).
   * Only counts as "user input" for idle detection if the data contains
   * actual keypresses/clicks (not terminal protocol chatter).
   */
  write(data: string): void {
    if (this.ptyProcess) {
      const filtered = stripTerminalResponses(data);
      if (filtered) {
        const isUserInput = containsUserInput(data);
        if (isUserInput) {
          this.applyAgentEventActions(this.agentEventQueue.cancelForPresence().actions);
        }
        this.ptyProcess.write(filtered);
        if (this._activityTracker && isUserInput) {
          this._activityTracker.recordInput();
        }
      }
    }
  }

  attachAttentionClient(ws: WebSocket): void {
    this.attentionClients.add(ws);
    ws.once('close', () => this.attentionClients.delete(ws));
    this.applyAgentEventActions(this.agentEventQueue.reconcileClient(ws).actions);
  }

  private hasAgentEventClient(ws: WebSocket): boolean {
    return this.clients.has(ws) || this.attentionClients.has(ws);
  }

  captureAgentEventCancellation(kind?: AgentEventKind): () => void {
    const ids = new Set(this.agentEventQueue.pendingIds(kind));
    return () => this.applyAgentEventActions(this.agentEventQueue.cancelForPresence(ids).actions);
  }

  submitAgentEventDisposition(
    eventId: string,
    ws: WebSocket,
    disposition: AgentEventDisposition,
  ): boolean {
    if (!this.hasAgentEventClient(ws)) return false;
    const result = this.agentEventQueue.submitDisposition(eventId, ws, disposition);
    this.applyAgentEventActions(result.actions);
    return result.accepted;
  }

  confirmAgentEventDisplay(eventId: string, ws: WebSocket): boolean {
    if (!this.hasAgentEventClient(ws)) return false;
    const result = this.agentEventQueue.confirmDisplay(eventId, ws);
    this.applyAgentEventActions(result.actions);
    return result.accepted;
  }

  enqueueAgentEvent(kind: AgentEventKind): void {
    const clients = [...this.clients, ...this.attentionClients].filter((client) => client.readyState === WebSocket.OPEN);
    this.applyAgentEventActions(this.agentEventQueue.enqueue(kind, clients).actions);
  }

  cancelAgentEvents(kind: AgentEventKind): void {
    this.applyAgentEventActions(this.agentEventQueue.cancelKind(kind).actions);
  }

  drainAgentEvents(request: { readonly ackEventIds: readonly string[]; readonly final?: true }): AgentEventDrainResult {
    return this.agentEventQueue.drain(request);
  }

  private applyAgentEventActions(actions: readonly AgentEventAction[]): void {
    for (const action of actions) {
      if (action.type === 'announce') {
        const message = JSON.stringify({
          type: 'agent-event',
          eventId: action.event.eventId,
          kind: action.event.kind,
        });
        this.sendAgentEventControl(action.clients, message);
      } else if (action.type === 'grant-display') {
        this.sendAgentEventControl([action.client], JSON.stringify({
          type: 'agent-event-display-granted',
          eventId: action.eventId,
          kind: action.kind,
        }));
      } else {
        this.sendAgentEventControl(action.clients, JSON.stringify({
          type: 'agent-event-cancelled',
          eventId: action.eventId,
        }));
      }
    }
  }

  private sendAgentEventControl(clients: readonly object[], message: string): void {
    for (const client of clients) {
      const ws = client as WebSocket;
      if (this.hasAgentEventClient(ws) && ws.readyState === WebSocket.OPEN) {
        ws.send(message);
      }
    }
  }

  /**
   * Mark a connected client as the only client allowed to resize this PTY.
   */
  claimResizeAuthority(ws: WebSocket): void {
    if (this.clients.has(ws)) {
      this.resizeAuthorityClient = ws;
    }
  }

  canResize(ws: WebSocket): boolean {
    return this.clients.has(ws)
      && (!this.resizeAuthorityClient || this.resizeAuthorityClient === ws);
  }

  /**
   * Resize the PTY. When the caller supplies a WebSocket, only the current
   * foreground resize owner may apply dimensions; this prevents stale hidden
   * panes in another browser from shrinking the shared PTY back to 80x24.
   */
  resize(cols: number, rows: number, ws?: WebSocket): boolean {
    if (!(cols > 0 && cols < 10000 && rows > 0 && rows < 10000)) return false;
    if (ws) {
      if (!this.clients.has(ws)) return false;
      this.clientResizeRequests.set(ws, { cols, rows });
      if (!this.canResize(ws)) return false;
      if (!this.resizeAuthorityClient) this.resizeAuthorityClient = ws;
    }

    this.applyResize(cols, rows);
    return true;
  }

  private applyResize(cols: number, rows: number): void {
    if (this.ptyProcess) {
      this.ptyProcess.resize(cols, rows);
    }
    this.headlessTerminal.resize(cols, rows);
  }

  /**
   * Kill the PTY process
   */
  kill(): void {
    if (this.keepAliveTimeout) {
      clearTimeout(this.keepAliveTimeout);
      this.keepAliveTimeout = null;
    }

    if (this.processNameInterval) {
      clearInterval(this.processNameInterval);
      this.processNameInterval = null;
    }
    this.lastProcessName = null;

    let runtimeStopError: unknown;
    try { this._stopTerminalRuntime?.(); }
    catch (error) { runtimeStopError = error; }

    if (this.ptyProcess) {
      this.ptyProcess.kill();
      this.ptyProcess = null;
    }
    this.headlessTerminal.dispose();
    for (const client of this.clients) {
      client.close(1000, 'Session terminated');
    }
    this.clients.clear();
    this.attachOnlyClients.clear();
    for (const client of this.attentionClients) client.close(1000, 'Session terminated');
    this.attentionClients.clear();
    this.resizeAuthorityClient = null;
    this.clientResizeRequests.clear();
    this.disconnectedAt = null;
    if (runtimeStopError) {
      this._log('warn', 'Terminal runtime stop unconfirmed', { session: this.id });
      throw runtimeStopError;
    }
    this._log('info', 'Session killed', { session: this.id });
  }

  /**
   * Check if PTY process is still running
   */
  isPtyAlive(): boolean {
    return this.ptyProcess !== null;
  }

  /**
   * Get session info
   */
  toJSON(): SessionJSON {
    return {
      id: this.id,
      name: this.name,
      pid: this.ptyProcess?.pid ?? null,
      clients: this.clients.size,
      createdAt: this.createdAt,
      lastAccessedAt: this.lastAccessedAt,
      disconnectedAt: this.disconnectedAt,
      ptyAlive: this.isPtyAlive(),
    };
  }
}
