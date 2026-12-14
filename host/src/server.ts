/**
 * Codeflare Terminal Server
 *
 * WebSocket server that manages multiple PTY sessions.
 * One container serves multiple sessions (terminal tabs).
 *
 * Endpoints:
 * - WS  /terminal?session=<id> - Connect to terminal session
 * - GET  /health              - Health check with system metrics
 * - GET  /activity            - WebSocket connection activity (for idle detection)
 * - GET  /sessions            - List active sessions
 * - POST /sessions            - Create new session
 * - DELETE /sessions/:id      - Delete session
 * - GET  /ws-events           - Recent WebSocket event log (debugging)
 * - GET  /sync-log            - rclone sync log
 * - *    /internal/operator/pi/* - Parent-configured structured Pi operations
 *
 * This file is the composition root (CF-014): it owns process lifecycle,
 * environment config, the mutable readiness flags, and the pre-warm
 * sequence. The HTTP branches live in request-router.ts, the /terminal WS
 * protocol in terminal-ws.ts, and the vault/vscode WS bridges + upgrade
 * routing in upgrade-dispatcher.ts — each importable in unit tests without
 * booting a listening server.
 */

import http from 'node:http';
import { WebSocketServer } from 'ws';
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createActivityTracker } from './activity-tracker.js';
import { isPrewarmTimeoutReady, resolveHostTerminalConfig } from './terminal-mode.js';
import { transcriptAgent } from './transcript-binding.js';
import { getPrewarmConfig } from './prewarm-config.js';
import { handlePrewarmOrphanExpiry } from './prewarm-readiness.js';
import { createRequestHandler, type ProxyTarget } from './request-router.js';
import { shutdownPiMemoryOwners } from './pi-memory-shutdown.js';
import { createPiWebProxy } from './pi-web-proxy.js';
import { createPiWebRuntime } from './pi-web-runtime.js';
import { listenForPiWebAttention } from './pi-web-attention-ingress.js';
import { createCloneHandoverInbox, createPiWebTranscriptHandover, prepareNativeHandover } from './pi-web-transcript-handover.js';
import { createHermesShutdownRuntime } from './hermes-shutdown-runtime.js';
import { SYNC_RUNTIME_DIR } from './runtime-paths.js';
import { createOperatorPiService } from './operator-pi-service.js';
import { createOperatorInferenceOwnerResolver } from './operator-inference-owner.js';
import { createOperatorSyncService } from './operator-sync-service.js';
import { runApprovedPacket } from './operator-approved-packet.js';
import { AGENT_EVENT_LIMITS } from './agent-events.js';
import { attachTerminalConnectionHandler } from './terminal-ws.js';
import { createUpgradeDispatcher } from './upgrade-dispatcher.js';
import { Session } from './session.js';
import {
  HerdrAgentStatusMonitor,
  createHerdrAgentStatusCallbacks,
} from './herdr-agent-status.js';
import {
  EDITOR_WARMING_BUDGET_MS,
  resolveSessionWorkspace,
  startWorkspaceServices,
  workspaceStartupDecision,
  waitForEditorReady,
} from './workspace-readiness.js';
import { SessionManager, PREWARM_SESSION_ID } from './session-manager.js';
import type { LogLevel, Logger, WsEventLogger, WsEvent, TabConfigEntry, ActivityTracker, SessionOptions } from './types.js';

const WS_KEEPALIVE_PING_MS = 30000;

// Structured logger — replaces raw console.log/console.error calls
const log: Logger = (level: LogLevel, msg: string, meta?: Record<string, unknown>): void => {
  const entry = `[${level.toUpperCase()}] ${msg}`;
  if (meta) {
    const metaStr = JSON.stringify(meta);
    if (level === 'error') {
      console.error(entry, metaStr);
    } else {
      console.log(entry, metaStr);
    }
  } else {
    if (level === 'error') {
      console.error(entry);
    } else {
      console.log(entry);
    }
  }
};

// Start time for uptime calculation
const SERVER_START_TIME = Date.now();

const PORT = parseInt(process.env.TERMINAL_PORT ?? '8080', 10);
const HERDR_LAUNCHER = '/usr/local/bin/codeflare-herdr-terminal';
const TERMINAL_CONFIG = resolveHostTerminalConfig(process.env);
const TERMINAL_MODE = TERMINAL_CONFIG.mode;
const TERMINAL_COMMAND = TERMINAL_CONFIG.command;
const TERMINAL_ARGS = TERMINAL_CONFIG.args;
const WORKSPACE_DEFAULT = process.env.WORKSPACE ?? '/home/user/workspace';
const SESSION_WORKSPACE = resolveSessionWorkspace(process.env.CODEFLARE_SESSION_WORKSPACE);
const HERDR_SOCKET_PATH = TERMINAL_MODE === 'herdr' && /^[a-z0-9]{8,24}$/.test(process.env.SESSION_ID ?? '')
  ? `${process.env.CODEFLARE_RUNTIME_ROOT ?? '/run/codeflare'}/herdr-config/herdr/sessions/cf-${process.env.SESSION_ID}/herdr.sock`
  : null;

// PTY persistence settings - safety-net floor only. The authoritative idle
// policy lives in collectMetrics (container DO) keyed off `lastInputAt`. This
// reaper only fires if that policy gets stuck. See AD47.
const requestedPtyKeepaliveMs = parseInt(process.env.PTY_KEEPALIVE_MS ?? '43200000', 10);
const PTY_KEEPALIVE_MS = Number.isFinite(requestedPtyKeepaliveMs)
  ? Math.max(43_200_000, requestedPtyKeepaliveMs) : 43_200_000; // 12h safety floor (AD47)
const PTY_CLEANUP_INTERVAL_MS = parseInt(process.env.PTY_CLEANUP_INTERVAL_MS ?? '60000', 10); // Check every minute

// Named constants for magic numbers
const WS_MAX_PAYLOAD = 64 * 1024;        // 64KB WebSocket max payload
const MAX_CONTROL_MSG_LENGTH = AGENT_EVENT_LIMITS.maxFrameBytes;

// SilverBullet supervisor binds on 127.0.0.1:3030 inside the container
// (see entrypoint.sh:start_silverbullet_supervisor). The vault HTTP + WS
// branches proxy to it. Localhost-only by design — the auth boundary is
// the Worker proxy at /api/vault/:sid/.
const SILVERBULLET: ProxyTarget = {
  host: process.env.SILVERBULLET_HOST ?? '127.0.0.1',
  port: parseInt(process.env.SILVERBULLET_PORT ?? '3030', 10),
};

// The code-server supervisor binds on 127.0.0.1:13337 inside the container
// (see entrypoint.sh:start_openvscode_supervisor; private legacy name retained).
// The /api/vscode HTTP + WS branches strip only the exact current-session prefix
// before proxying. Localhost-only by design — the auth boundary is the Worker
// proxy and container bearer chain at /api/vscode/:sid/.
const OPENVSCODE: ProxyTarget = {
  host: process.env.OPENVSCODE_HOST ?? '127.0.0.1',
  port: parseInt(process.env.OPENVSCODE_PORT ?? '13337', 10),
};

// Parse TAB_CONFIG for expected process names per terminal tab.
// TAB_CONFIG is set by the Container DO before container start.
function buildTabConfigMap(): Record<string, string> {
  const map: Record<string, string> = {};
  try {
    const tabConfig: TabConfigEntry[] = JSON.parse(process.env.TAB_CONFIG ?? '[]');
    for (const tab of tabConfig) {
      if (tab.command) {
        map[tab.id] = tab.command;
      }
    }
  } catch {
    // Ignore parse errors, fall back to ptyProcess.process
  }
  return map;
}

// Determine actual working directory - fall back if WORKSPACE doesn't exist
// This handles the case where R2 mount fails or hasn't completed yet
let cachedWorkingDir: string | null = null;
function getWorkingDirectory(): string {
  if (cachedWorkingDir) return cachedWorkingDir;
  if (fs.existsSync(WORKSPACE_DEFAULT)) {
    cachedWorkingDir = WORKSPACE_DEFAULT;
    return cachedWorkingDir;
  }
  // Fall back to HOME or /tmp if workspace doesn't exist
  const fallback = process.env.HOME ?? '/tmp';
  log('warn', 'Workspace not found, falling back', { workspace: WORKSPACE_DEFAULT, fallback });
  cachedWorkingDir = fallback;
  return cachedWorkingDir;
}

// Ring buffer for recent WebSocket events (for debugging disconnects)
const WS_EVENT_BUFFER_SIZE = 100;

// Build a WsEventLogger that appends to the supplied ring buffer.
function createWsEventLogger(wsEventLog: WsEvent[]): WsEventLogger {
  return (sessionId: string, type: string, details?: Record<string, unknown>): void => {
    const event: WsEvent = {
      ts: new Date().toISOString(),
      session: sessionId.substring(0, 8),
      type,
      ...details,
    };
    wsEventLog.push(event);
    if (wsEventLog.length > WS_EVENT_BUFFER_SIZE) {
      wsEventLog.shift();
    }
  };
}

/**
 * The server's owned mutable state, hoisted out of module scope into a single
 * explicit object (CF-014). Handlers read and mutate these fields through
 * the `state` reference instead of bare module-level globals.
 *
 * Note: the original CF-014 brief listed a `pendingAuthCheck` field, but the
 * auth boundary is now the pure `checkContainerAuth()` function (no mutable
 * state), so that field is intentionally absent.
 */
interface ServerState {
  readonly sessionManager: SessionManager;
  readonly wsEventLog: WsEvent[];
  readonly tabConfigMap: Record<string, string>;
  readonly activityTracker: ActivityTracker;
  readonly prewarmSessionId: string;
  readonly logWsEvent: WsEventLogger;
  readonly sessionOptions: SessionOptions;
}

function stopTerminalRuntime(): void {
  if (TERMINAL_MODE !== 'herdr') return;
  const result = spawnSync(HERDR_LAUNCHER, ['stop'], {
    env: process.env,
    stdio: 'ignore',
    timeout: 6000,
  });
  if (result.error || result.status !== 0) {
    log('warn', 'Herdr runtime stop failed', { status: result.status });
    throw new Error('Herdr runtime stop failed');
  }
}

function createServerState(): ServerState {
  const tabConfigMap = buildTabConfigMap();
  const wsEventLog: WsEvent[] = [];
  const logWsEvent = createWsEventLogger(wsEventLog);
  // Activity tracking for smart hibernation (WebSocket disconnect tracking)
  const activityTracker = createActivityTracker();

  // Shared options for Session and SessionManager
  const sessionOptions: SessionOptions = {
    tabConfigMap,
    terminalCommand: TERMINAL_COMMAND,
    terminalArgs: TERMINAL_ARGS,
    getWorkingDirectory,
    log,
    logWsEvent,
    activityTracker,
    ptyKeepaliveMs: PTY_KEEPALIVE_MS,
    maxSessions: 20,
    ptyCleanupIntervalMs: PTY_CLEANUP_INTERVAL_MS,
    stopTerminalRuntime,
  };

  return {
    sessionManager: new SessionManager(sessionOptions),
    wsEventLog,
    tabConfigMap,
    activityTracker,
    prewarmSessionId: PREWARM_SESSION_ID,
    logWsEvent,
    sessionOptions,
  };
}

const state = createServerState();
const { sessionManager, logWsEvent } = state;

// Pre-warm state (module-level so the /health endpoint can read prewarmReady)
let prewarmReady = false;
let prewarmStartTime = 0;
// True after waitForInitFlag observes the flag file. Stays false if the
// 130s timeout fallback fires instead (entrypoint hung). Exposed via
// /health for production debugging: an `initFlagObserved=false`
// combined with `terminalServiceReady=true` means the host server is
// serving traffic from the timeout-fallback path after required restore
// was verified (or no restore was configured). `initFlagObserved=false` + `terminalServiceReady=false`
// is the cold-start warm-up window — normal and transient.
let initFlagObserved = false;
// True after the init flag is observed AND the pre-warm session is in the
// session map. Until then, /terminal WS upgrades are rejected with 1013 so
// the user's reconnect storm doesn't get a fresh PTY spawned against pre-sync
// state (no .claude.json yet, no .bashrc autostart yet — which would land
// the user in bare bash instead of their configured agent).
let terminalServiceReady = false;
let startupPolicyError: 'failed' | 'timeout' | undefined;
// VS Code workspaces have no host PTY readiness. This flips only after the
// eager editor answers its private loopback health probe.
let editorReady = false;
let editorReadyTimedOut = false;
let herdrAgentStatusMonitor: HerdrAgentStatusMonitor | null = null;

// Restricted sessions receive one immutable parent-authored config before PID1
// starts. Ordinary sessions have no config and therefore no structured Pi route.
const operatorPi = createOperatorPiService({
  allowedRoot: '/home/user/.codeflare/operators',
  ...(process.env.CODEFLARE_OPERATOR_PI_CONFIG
    ? { serializedConfig: process.env.CODEFLARE_OPERATOR_PI_CONFIG }
    : {}),
});
const operatorSync = createOperatorSyncService({
  allowedRoot: '/home/user/.codeflare/operators',
  outputRoot: '/home/user/Operators',
  rcloneConfig: '/home/user/.config/rclone/rclone.conf',
  ...(process.env.CODEFLARE_OPERATOR_SYNC_CONFIG
    ? { serializedConfig: process.env.CODEFLARE_OPERATOR_SYNC_CONFIG }
    : {}),
  ...(process.env.R2_BUCKET_NAME ? { bucket: process.env.R2_BUCKET_NAME } : {}),
});

// The source user's Enterprise host can execute only the image-baked fixed task.
// Restricted operator sessions never receive this route or a Git credential.
const operatorPacket = process.env.ENTERPRISE_MODE === 'active' && !process.env.CODEFLARE_OPERATOR_SESSION
  ? { run: (input: Parameters<typeof runApprovedPacket>[0], options: { signal: AbortSignal }) =>
    runApprovedPacket(input, { scriptPath: '/opt/codeflare/operator-approved-packet/build-review-packet.mjs',
      signal: options.signal }) }
  : null;

// Ordinary owner Hosts resolve current Activity authority through their
// container-bound parent egress. Startup captures paths, never run authority.
const operatorInference = !process.env.CODEFLARE_OPERATOR_SESSION
  ? createOperatorInferenceOwnerResolver({ cwd: WORKSPACE_DEFAULT,
    agentDir: process.env.PI_CODING_AGENT_DIR ?? '/home/user/.pi/agent' })
  : null;

const headlessHermesRetry = (process.env.ENTERPRISE_MODE === 'active' || process.env.CODEFLARE_HERMES_CONSOLIDATION === 'active')
  && !!(process.env.CODEFLARE_HERMES_RETRY_SOURCE_GENERATION || process.env.CODEFLARE_HERMES_RETRY_SNAPSHOT);
if (headlessHermesRetry) sessionManager.quiesceForHermesMerge();
let hermesShutdown: ReturnType<typeof createHermesShutdownRuntime>;
try { hermesShutdown = createHermesShutdownRuntime(process.env, SYNC_RUNTIME_DIR,
  diagnostic => log('warn', 'Hermes consolidation stage failed', diagnostic)); }
catch { log('warn', 'Hermes shutdown merge storage configuration is unavailable'); }

const initialPiSurface = process.env.CODEFLARE_PI_SURFACE;
const piGeneration = Number(process.env.CODEFLARE_PI_GENERATION);
const piSessionId = process.env.SESSION_ID ?? '';
const primaryTerminal = () => [...sessionManager.sessions.values()].find(session => session.terminalId === '1');
const piWebRuntime = !headlessHermesRetry && !process.env.CODEFLARE_OPERATOR_SESSION && SESSION_WORKSPACE === 'terminal' && TERMINAL_MODE === 'classic'
  && /^[a-z0-9]{8,24}$/.test(piSessionId) && Number.isSafeInteger(piGeneration) && piGeneration > 0
  && (initialPiSurface === 'chat' || initialPiSurface === 'terminal')
  ? createPiWebRuntime({
    sessionId: piSessionId, generation: piGeneration, initialSurface: initialPiSurface, terminalMode: TERMINAL_MODE,
    cwd: WORKSPACE_DEFAULT, home: process.env.HOME ?? '/home/user',
    runtimeDir: `${process.env.CODEFLARE_RUNTIME_ROOT ?? '/run/codeflare'}/pi-web`,
    profileRestored: () => initFlagObserved,
    cloneRestored: () => !!process.env.CODEFLARE_CLONE_RESTORE_FLAG_FILE
      && fs.existsSync(process.env.CODEFLARE_CLONE_RESTORE_FLAG_FILE),
    terminalPtyPid: () => primaryTerminal()?.toJSON().pid,
  }) : undefined;
const piHandover = piWebRuntime && process.env.SESSION_MODE === 'advanced' ? createPiWebTranscriptHandover(piWebRuntime,
  prepareNativeHandover(`${process.env.HOME ?? '/home/user'}/.pi/agent/sessions/--${WORKSPACE_DEFAULT.slice(1).replace(/[/:]/g, '-')}--`,
    WORKSPACE_DEFAULT, '/opt/codeflare/pi-agent/extensions/session-handover.ts'),
  () => log('warn', 'Pi transcript handover did not complete')) : undefined;
const nativeHandover = !piWebRuntime && !headlessHermesRetry && !process.env.CODEFLARE_OPERATOR_SESSION
  && SESSION_WORKSPACE === 'terminal' && TERMINAL_MODE === 'herdr' && process.env.SESSION_MODE === 'advanced'
  && /^[a-z0-9]{8,24}$/.test(piSessionId) ? createCloneHandoverInbox(WORKSPACE_DEFAULT) : undefined;
const piWebAttention = (piWebRuntime || nativeHandover) && listenForPiWebAttention(
  `${process.env.CODEFLARE_RUNTIME_ROOT ?? '/run/codeflare'}/pi-web-attention.sock`,
  () => piWebRuntime?.ready && piWebRuntime.handoff.permits('chat', 'work') ? piWebRuntime.binding?.id : undefined,
  kind => primaryTerminal()?.enqueueAgentEvent(kind),
  piHandover?.request ?? (nativeHandover && (async (message: unknown) => {
    // Legacy Herdr only receives the checkout path; its native Pi owns consent and writes.
    const request = message as { op?: unknown; session?: unknown } | null;
    if (request?.op === 'next-native-clone' && request.session === piSessionId) return nativeHandover.take();
  })),
);
piWebAttention?.on('error', () => log('warn', 'Vibe attention ingress unavailable'));

const piWeb = piWebRuntime && createPiWebProxy({
  sessionId: piSessionId, runtime: piWebRuntime, attentionSession: primaryTerminal,
  recordInput: () => state.activityTracker.recordInput(),
});

async function publishReadyWorkspaceGraphs(): Promise<boolean | 'restore-timeout'> {
  const runtime = process.env.CODEFLARE_RUNTIME_ROOT ?? '/run/codeflare';
  const home = process.env.HOME ?? '/home/user';
  await fs.promises.writeFile(`${runtime}/services/workspace-ready`, '', { mode: 0o600 });
  const cloneFlag = process.env.CODEFLARE_CLONE_RESTORE_FLAG_FILE;
  return new Promise(resolve => {
    const child = spawn('nice', ['-n', '19', 'bash', '/opt/codeflare/scripts/publish-workspace-graphs.sh', home, WORKSPACE_DEFAULT], {
      stdio: 'ignore',
      env: { HOME: home, PATH: process.env.PATH, CODEFLARE_RUNTIME_ROOT: runtime,
        CODEFLARE_CLONE_RESTORE_FLAG_FILE: cloneFlag,
        GIT_CLONE_TOTAL_BUDGET_SECONDS: process.env.GIT_CLONE_TOTAL_BUDGET_SECONDS,
        GIT_CLONE_PER_REPO_TIMEOUT_SECONDS: process.env.GIT_CLONE_PER_REPO_TIMEOUT_SECONDS, GRAPHIFY_NO_AUTO_REFRESH: '1' },
    });
    child.once('error', () => resolve(false));
    child.once('close', code => resolve(code === 124 ? 'restore-timeout' : code === 0));
  });
}

const parsedTabConfig: TabConfigEntry[] = (() => {
  try { return JSON.parse(process.env.TAB_CONFIG ?? '[]') as TabConfigEntry[]; } catch { return []; }
})();
const prewarmConfig = getPrewarmConfig(parsedTabConfig);
const primaryAgent = process.env.TAB_CONFIG ? transcriptAgent(parsedTabConfig) : 'claude';

// Create HTTP server; all plain-HTTP branches live in request-router.ts.
const server = http.createServer(createRequestHandler({
  piWeb,
  transcript: !headlessHermesRetry && !process.env.CODEFLARE_OPERATOR_SESSION && SESSION_WORKSPACE === 'terminal'
    && primaryAgent ? {
      home: process.env.HOME ?? '/home/user', cwd: WORKSPACE_DEFAULT, sessionId: piSessionId,
      mode: TERMINAL_MODE, agent: primaryAgent,
    } : undefined,
  ...(operatorInference ? { operatorInference } : {}),
  ...(operatorPacket ? { operatorPacket } : {}),
  ...(operatorPi ? { operatorPi } : {}),
  ...(operatorSync ? { operatorSync } : {}),
  hermesShutdown,
  ...(!headlessHermesRetry && !process.env.CODEFLARE_OPERATOR_SESSION && { workspaceReady: publishReadyWorkspaceGraphs }),
  onRepositoryCloned: piHandover?.enqueue ?? nativeHandover?.enqueue,
  sessionManager,
  wsEventLog: state.wsEventLog,
  activityTracker: state.activityTracker,
  log,
  serverStartTime: SERVER_START_TIME,
  prepareTranscriptSync: piWeb?.close,
  prepareFinalSync: deadline => shutdownPiMemoryOwners('/home/user/.cache/pi-hermes-memory/owners', deadline),
  readiness: () => ({ prewarmReady, initFlagObserved, terminalServiceReady, editorReady, editorReadyTimedOut, startupPolicyError,
    ...(piWebRuntime && initialPiSurface === 'terminal' && { nativeTerminalStartup: {
      generation: piGeneration,
      status: piWebRuntime.initialTerminalStartup(prewarmStartTime, CODE_STARTUP_PROMPT_MS),
    } }),
  }),
  silverbullet: SILVERBULLET,
  openvscode: OPENVSCODE,
  enqueueAgentEvent: (kind) => {
    const primarySession = [...sessionManager.sessions.values()]
      .find((session) => session.terminalId === '1');
    if (!primarySession) return false;
    primarySession.enqueueAgentEvent(kind);
    return true;
  },
  drainAgentEvents: (request) => {
    const primarySession = [...sessionManager.sessions.values()]
      .find((session) => session.terminalId === '1');
    return primarySession?.drainAgentEvents(request) ?? { hostNow: Date.now(), events: [] };
  },
}));

// Create WebSocket server.
//
// We deliberately use `noServer: true` (not the `{server, path}` form): when
// the `ws` library is given a `server` it attaches its own internal
// 'upgrade' listener that unconditionally calls handleUpgrade for every
// upgrade and `abortHandshake(socket, 400)` on path mismatch — which
// would destroy `/vault/*` upgrades before the vault WSS could claim
// them. Routing both /terminal and /vault from a single
// `server.on('upgrade')` (the upgrade dispatcher) gives each WSS exclusive
// control over its own paths.
const wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD });

attachTerminalConnectionHandler(wss, {
  sessionManager,
  log,
  logWsEvent,
  readiness: () => ({ initFlagObserved, terminalServiceReady }),
  // useTerminal claims focus only after OPEN, not on the prewarm attachment.
  onTerminalFocus: id => { if (id === `${piSessionId}-1`) piHandover?.terminalOpened(); },
  primaryAttachment: (id, generation) => id === `${piSessionId}-1` && generation === piGeneration
    ? piWebRuntime?.codeAttachmentTicket() : undefined,
  keepalivePingMs: WS_KEEPALIVE_PING_MS,
  maxControlMsgLength: MAX_CONTROL_MSG_LENGTH,
});

const upgradeDispatcher = createUpgradeDispatcher({
  terminalWss: wss,
  piWeb,
  activityTracker: state.activityTracker,
  log,
  silverbullet: SILVERBULLET,
  openvscode: OPENVSCODE,
  wsMaxPayload: WS_MAX_PAYLOAD,
});

server.on('upgrade', (req, socket, head) => upgradeDispatcher.handleUpgrade(req, socket, head));

const PREWARM_TIMEOUT_MS = 20000;     // Classic fallback; Herdr still requires bootstrap proof
const CODE_STARTUP_PROMPT_MS = 120000;
const PREWARM_ORPHAN_MS = 120000;     // Kill pre-warmed session if not adopted within 2min
// Init-flag wait must exceed entrypoint's SYNC_TIMEOUT (120s in initial_sync_from_r2)
// + slack, so a legitimately-slow R2 sync never trips the fallback. If the
// entrypoint dies before writing the flag, the fallback releases pre-warm against
// image-default state (intentional — fail-open keeps the terminal reachable).
const PREWARM_INIT_WAIT_MS = 130000;
const PREWARM_INIT_POLL_MS = 250;

// Wait for the entrypoint to write its init-complete flag file before pre-warming.
// Allows the entrypoint to start the HTTP server early (so port 8080 binds inside
// Cloudflare's container port-wait window) without spawning the tab-1 PTY before
// the user's R2-restored state (.claude.json, .bashrc, MCP server registrations)
// is in place. Required R2 restore must be verified even on the prewarm timeout
// path. Startup with no R2 configuration retains its existing fallback.
// No-ops in tests and dev mode where CODEFLARE_INIT_FLAG_FILE is unset.
function waitForInitFlag(): Promise<void> {
  const flagPath = process.env.CODEFLARE_INIT_FLAG_FILE;
  const restoreFlag = process.env.CODEFLARE_R2_RESTORE_FLAG_FILE;
  const protectedStartup = process.env.MANAGED_RESOURCE_POLICY === 'immutable'
    || process.env.MANAGED_RESOURCE_POLICY === 'exclusive';
  if (!flagPath && !protectedStartup && !restoreFlag) return Promise.resolve();
  const start = Date.now();
  return new Promise((resolve) => {
    const tick = (): void => {
      let policyStatus: string | undefined;
      if (protectedStartup && process.env.CODEFLARE_POLICY_STATUS_FILE) {
        try { policyStatus = fs.readFileSync(process.env.CODEFLARE_POLICY_STATUS_FILE, 'utf8').trim(); }
        catch { /* A missing or unreadable marker is not proof. */ }
      }
      const decision = workspaceStartupDecision(protectedStartup, policyStatus,
        !!flagPath && fs.existsSync(flagPath), Date.now() - start >= PREWARM_INIT_WAIT_MS, !restoreFlag || fs.existsSync(restoreFlag));
      if (decision === 'failed' || decision === 'timeout') {
        startupPolicyError = decision;
        log('warn', 'Managed resource policy not verified; workspace startup blocked', { decision });
        resolve();
        return;
      }
      if (decision === 'initialized' || decision === 'degraded') {
        initFlagObserved = decision === 'initialized';
        if (initFlagObserved) log('info', 'Init-complete flag observed, starting pre-warm', { flagPath, waitedMs: Date.now() - start });
        else log('warn', 'Init-complete flag not seen within timeout, starting pre-warm anyway', { flagPath, timeoutMs: PREWARM_INIT_WAIT_MS });
        resolve();
        return;
      }
      setTimeout(tick, PREWARM_INIT_POLL_MS);
    };
    tick();
  });
}

// Start server
server.listen(PORT, '0.0.0.0', async () => {
  const address = server.address();
  log('info', 'Terminal server listening', { port: address && typeof address !== 'string' ? address.port : PORT });
  if (headlessHermesRetry) return;
  log('info', 'Workspace config', { workspace: WORKSPACE_DEFAULT, workingDir: getWorkingDirectory(), keepAliveSec: PTY_KEEPALIVE_MS / 1000 });

  // Start periodic cleanup of dead sessions
  sessionManager.startCleanup();

  await waitForInitFlag();
  if (startupPolicyError) return;

  let prewarmSession: Session | undefined;
  while (!prewarmSession) {
    const startup = await startWorkspaceServices(SESSION_WORKSPACE, {
      createTerminalSession: () => new Session(state.prewarmSessionId, 'Terminal', false, state.sessionOptions),
      insertTerminalSession: (session) => sessionManager.sessions.set(state.prewarmSessionId, session),
      startTerminalSession: (session) => {
        prewarmStartTime = Date.now();
        return session.start();
      },
      beginEditorProbe: () => {
        editorReady = false;
        prewarmReady = false;
        editorReadyTimedOut = false;
      },
      waitForEditor: () => waitForEditorReady({ host: '127.0.0.1', port: OPENVSCODE.port }),
    });
    if (startup.kind === 'terminal') {
      prewarmSession = startup.session;
      break;
    }

    editorReady = startup.ready;
    prewarmReady = editorReady;
    editorReadyTimedOut = !editorReady;
    log(editorReady ? 'info' : 'warn', editorReady
      ? 'Browser IDE ready'
      : 'Browser IDE did not become ready within warming budget');
    if (editorReady) return;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  // Open the /terminal WS gate AFTER prewarm.start() returns so any client
  // that gets through finds a Session with ptyProcess already spawned (no
  // TOCTOU window where adoption races against the PTY fork). Fresh
  // (non-tab-1) sessions created from here on also read the final .bashrc
  // because waitForInitFlag has already resolved.
  terminalServiceReady = true;
  void piWebRuntime?.initialize().catch(() => log('warn', 'Chat startup not confirmed'));
  if (HERDR_SOCKET_PATH) {
    herdrAgentStatusMonitor = new HerdrAgentStatusMonitor({
      socketPath: HERDR_SOCKET_PATH,
      ...createHerdrAgentStatusCallbacks(() => sessionManager.sessions.values()),
    });
    herdrAgentStatusMonitor.start();
  }
  log('info', 'Pre-warming tab 1 PTY', { startedAt: prewarmStartTime, command: prewarmConfig.command, ptyAlive: prewarmSession.ptyProcess !== null, ptyPid: prewarmSession.ptyProcess?.pid ?? null });

  // Classic test/dev shells settle after first output. Production Herdr also
  // requires the launcher's atomic bootstrap marker, so the client repaint
  // cannot make the session ready before its configured command is started.
  const PREWARM_SETTLE_MS = 1500;
  const herdrBootstrapDone = `${process.env.CODEFLARE_RUNTIME_ROOT ?? '/run/codeflare'}/herdr/${process.env.SESSION_ID ?? ''}/bootstrap.done`;
  const requiresHerdrBootstrap = TERMINAL_MODE === 'herdr';
  let prewarmDataListener: { dispose(): void } | null = null;
  let readinessPoll: ReturnType<typeof setInterval> | null = null;
  let outputSeen = false;
  let settlementStarted = false;
  const beginSettlementWhenReady = (): void => {
    if (settlementStarted || !outputSeen) return;
    if (requiresHerdrBootstrap && !fs.existsSync(herdrBootstrapDone)) return;
    settlementStarted = true;
    if (prewarmDataListener) {
      prewarmDataListener.dispose();
      prewarmDataListener = null;
    }
    if (readinessPoll) {
      clearInterval(readinessPoll);
      readinessPoll = null;
    }
    log('info', 'Pre-warm runtime ready, settling', {
      elapsedSec: ((Date.now() - prewarmStartTime) / 1000).toFixed(1),
      command: prewarmConfig.command,
    });
    setTimeout(() => {
      if (!prewarmReady) {
        prewarmReady = true;
        log('info', 'Pre-warm ready (settled)', { elapsedSec: ((Date.now() - prewarmStartTime) / 1000).toFixed(1) });
      }
    }, PREWARM_SETTLE_MS);
  };
  if (prewarmSession.ptyProcess) {
    prewarmDataListener = prewarmSession.ptyProcess.onData(() => {
      outputSeen = true;
      beginSettlementWhenReady();
    });
    if (requiresHerdrBootstrap) {
      readinessPoll = setInterval(beginSettlementWhenReady, 100);
    }
  } else {
    log('warn', 'Pre-warm: ptyProcess is null after start(), relying on timeout only');
  }

  // Classic retains the hard timeout safety net. Herdr may keep waiting through
  // its bounded agent-detection window, but never reports ready without proof.
  setTimeout(() => {
    if (!prewarmReady) {
      const bootstrapDone = !requiresHerdrBootstrap || fs.existsSync(herdrBootstrapDone);
      if (!isPrewarmTimeoutReady(TERMINAL_MODE, bootstrapDone)) {
        log('warn', 'Pre-warm timeout reached before Herdr bootstrap completed', {
          elapsedSec: (PREWARM_TIMEOUT_MS / 1000).toFixed(1),
          command: prewarmConfig.command,
        });
        return;
      }
      prewarmReady = true;
      log('info', 'Pre-warm ready (timeout)', { elapsedSec: (PREWARM_TIMEOUT_MS / 1000).toFixed(1), command: prewarmConfig.command });
      if (prewarmDataListener) {
        prewarmDataListener.dispose();
        prewarmDataListener = null;
      }
      if (readinessPoll) {
        clearInterval(readinessPoll);
        readinessPoll = null;
      }
    }
  }, PREWARM_TIMEOUT_MS);

  prewarmSession.orphanTimeout = setTimeout(() => {
    if (sessionManager.sessions.has(state.prewarmSessionId)) {
      const bootstrapDone = !requiresHerdrBootstrap || fs.existsSync(herdrBootstrapDone);
      // Chat intentionally has no terminal browser to adopt the managed
      // primary. Keep its live ticket consumer without recording activity.
      const retainManagedPrimary = !!piWebRuntime && !piWebRuntime.legacyHerdr && prewarmSession.isPtyAlive();
      if (requiresHerdrBootstrap && !bootstrapDone) {
        log('error', 'Expired Herdr pre-warm never completed bootstrap; terminating terminal server');
      }
      const expiry = handlePrewarmOrphanExpiry(TERMINAL_MODE, bootstrapDone, {
        disposeDataListener: () => {
          if (prewarmDataListener) {
            prewarmDataListener.dispose();
            prewarmDataListener = null;
          }
        },
        clearReadinessPoll: () => {
          if (readinessPoll) {
            clearInterval(readinessPoll);
            readinessPoll = null;
          }
        },
        deleteSession: () => {
          log('warn', 'Pre-warm session expired without adoption, killing');
          sessionManager.delete(state.prewarmSessionId);
        },
      }, retainManagedPrimary);
      if (expiry === 'retained') log('info', 'Retained the managed Pi primary for surface handoff');
      prewarmReady = true;
    }
  }, PREWARM_ORPHAN_MS);
});

// Graceful shutdown helper
async function shutdown(signal: string): Promise<void> {
  log('info', `Received ${signal}, shutting down`);
  piWebAttention?.close();
  // Fence private Pi authentication before awaiting owned SDK cancellation.
  try { await operatorPi?.stop(); }
  catch { log('warn', 'Owned Pi shutdown cancellation uncertain'); }
  try { await piWeb?.close(); }
  catch { log('warn', 'Chat shutdown not confirmed'); }
  herdrAgentStatusMonitor?.stop();
  herdrAgentStatusMonitor = null;
  // M2: Kill all active sessions before exit to avoid orphaned PTY processes
  let exitCode = 0;
  try { sessionManager.killAll(); }
  catch {
    exitCode = 1;
    log('warn', 'Terminal runtime shutdown unconfirmed');
  }
  sessionManager.stopCleanup();
  wss.close();
  upgradeDispatcher.close();
  server.close();
  process.exit(exitCode);
}

// Handle shutdown
process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });
