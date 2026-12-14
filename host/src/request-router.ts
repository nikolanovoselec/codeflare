/**
 * HTTP request router for the container host server (CF-014 companion).
 *
 * Owns every plain-HTTP branch the server exposes (health, activity,
 * sessions CRUD, sync triggers, git clone, vault + vscode proxies); server.ts
 * owns process lifecycle, readiness flags, and WebSocket wiring. Handlers
 * receive their collaborators through {@link RequestRouterDeps} so the router
 * is importable in unit tests without booting a listening server.
 */
import http from 'node:http';
import { parse as parseUrl } from 'node:url';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { checkContainerAuth } from './auth-check.js';
import type { PiWebProxy } from './pi-web-proxy.js';
import { ownerInference, OperatorInferenceRefusal, type OperatorInferenceOwner,
  type OperatorInferenceOwnerResolver } from './operator-inference.js';
import { emitRaw, type RawLogContext } from './operator-raw-logging.js';
import { transcriptSize, type TranscriptSource, getRestoreWarning, getSyncStatus, getSystemMetrics, collectWorkspaceRepos, isWorkspaceInventoryReady, getRepositoryRestoreStatus, getRepositoryRestoreRepos } from './metrics.js';
import { evaluateFinalSync } from './final-sync.js';
import type { PiMemoryShutdown } from './pi-memory-shutdown.js';
import type { createHermesShutdownService } from './hermes-shutdown-service.js';
import { AGENT_EVENT_LIMITS, type AgentEventDrainResult, type AgentEventKind } from './agent-events.js';
import type { HealthResponse } from './types.js';
import { resolveGitClone, resolveWorkspaceRoot, buildCloneArgs } from './git-clone.js';
import { stripVaultPrefix } from './vault-proxy.js';
import {
  isVscodePath,
  OPENVSCODE_WORKBENCH_MAX_BYTES,
  projectVscodeWorkbenchWorkspace,
  rewriteVscodeLocation,
  vscodeUpstreamPath,
  vscodeUpstreamRequestTarget,
  requestOpenvscodeStart,
  vscodeModeAllowed,
  vscodeWarmingResponse,
  vscodeDisabledResponse,
} from './vscode-proxy.js';
import type { SessionManager } from './session-manager.js';
import type { OperatorPiHttpController } from './operator-pi-http.js';
import type { OperatorSyncHttpController } from './operator-sync-http.js';
import type { ApprovedPacketInput } from './operator-approved-packet.js';
import type { ActivityTracker, Logger, WsEvent } from './types.js';
import { SYNC_DAEMON_PID_FILE, SYNC_LOG_FILE, SYNC_STATUS_FILE, SYNC_RUNTIME_DIR } from './runtime-paths.js';

/**
 * When the current Browser IDE warming episode started, so the warming page can
 * show elapsed time and eventually give up. Module-level because one container
 * serves exactly one session; cleared on the first successful upstream response.
 */
let vscodeWarmingSince: number | undefined;

const GIT_CLONE_TIMEOUT_MS = 120_000;
export const FINAL_SYNC_INTERNAL_TIMEOUT_MS = 125_000;
// Refuse an undispatched save before the Worker's 120s acknowledgement deadline.
const HERMES_SAVE_READINESS_TIMEOUT_MS = 110_000;
const FINAL_SYNC_POLL_MS = 500;
const AGENT_EVENT_DRAIN_BODY_MAX_BYTES = 4 * 1024;
const AGENT_EVENT_INGRESS_BODY_MAX_BYTES = 256;
const AGENT_EVENT_KINDS = new Set<AgentEventKind>(['input-required', 'goal-blocked']);
const AGENT_EVENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export interface AgentEventDrainRequest {
  readonly ackEventIds: readonly string[];
  readonly final?: true;
}

export interface AgentEventDrainer {
  drainAgentEvents(request: AgentEventDrainRequest): AgentEventDrainResult;
}

/** A localhost upstream the host proxies to (SilverBullet / code-server). */
export interface ProxyTarget {
  host: string;
  port: number;
}

/** Live readiness flags owned by server.ts's prewarm lifecycle. */
export interface ReadinessFlags {
  prewarmReady: boolean;
  nativeTerminalStartup?: HealthResponse['nativeTerminalStartup'];
  initFlagObserved: boolean;
  terminalServiceReady: boolean;
  editorReady: boolean;
  editorReadyTimedOut: boolean;
  startupPolicyError?: 'failed' | 'timeout';
}

export interface RequestRouterDeps {
  sessionManager: SessionManager;
  wsEventLog: WsEvent[];
  activityTracker: ActivityTracker;
  log: Logger;
  serverStartTime: number;
  /** Read the CURRENT readiness flags (they flip as server.ts warms up). */
  readiness(): ReadinessFlags;
  silverbullet: ProxyTarget;
  openvscode: ProxyTarget;
  piWeb?: PiWebProxy;
  transcript?: TranscriptSource;
  /** Present only for a parent-configured restricted operator session; container auth remains outermost. */
  operatorPi?: OperatorPiHttpController;
  /** Configured owner SDK services; never supplied by an HTTP caller or a restricted Conductor profile. */
  operatorInference?: OperatorInferenceOwner | OperatorInferenceOwnerResolver;
  /** Fixed explicit-upload service; presence also disables ordinary bisync endpoints. */
  operatorSync?: OperatorSyncHttpController;
  /** Installed only by a trusted parent configuration; no credential, command, URL or script in the request. */
  operatorPacket?: { run(input: ApprovedPacketInput, options: { signal: AbortSignal }): Promise<Uint8Array> };
  /** Production composition and focused router tests can provide the queue owner directly. */
  drainAgentEvents?: AgentEventDrainer['drainAgentEvents'];
  enqueueAgentEvent?: (kind: AgentEventKind) => boolean;
  workspaceReady?: () => Promise<boolean | 'restore-timeout'>;
  onRepositoryCloned?: (path: string) => void | Promise<void>;
  /** Quiesce registered foreground memory writers before the authoritative final sync. */
  prepareTranscriptSync?: () => Promise<void>;
  prepareFinalSync?: (deadline: number) => Promise<PiMemoryShutdown>;
  hermesShutdown?: ReturnType<typeof createHermesShutdownService>;
  /** Injectable final-sync I/O keeps endpoint tests deterministic; production uses host I/O below. */
  finalSync?: {
    now(): number;
    readStatus(): { status?: string; ts?: number };
    signalDaemon(): void;
    poll(delayMs: number): Promise<void>;
  };
}

// Hop-by-hop headers and any auth we injected for the container boundary
// must NOT be forwarded to the in-container app.
function filterProxyHeaders(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (lk === 'connection' || lk === 'keep-alive' || lk === 'transfer-encoding'
      || lk === 'upgrade' || lk === 'proxy-authenticate' || lk === 'proxy-authorization'
      || lk === 'te' || lk === 'trailer' || lk === 'authorization' || lk === 'host') continue;
    if (v !== undefined) out[k] = v as string | string[];
  }
  return out;
}

function singleHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * code-server enforces Origin against its externally visible host. The Worker
 * replaces all client forwarding metadata after auth; this hop accepts only
 * those canonical values, removes every spoofable forwarding/hop header, and
 * presents the canonical external Host while preserving the allowlisted caller
 * Origin for code-server's independent comparison.
 */
function vscodeProxyHeaders(
  headers: http.IncomingHttpHeaders,
  target: ProxyTarget,
): http.OutgoingHttpHeaders {
  const connectionTokens = new Set(
    (singleHeader(headers.connection) ?? '')
      .split(',')
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean),
  );
  const out: http.OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (connectionTokens.has(lower)
      || lower === 'connection' || lower === 'keep-alive' || lower === 'transfer-encoding'
      || lower === 'upgrade' || lower === 'proxy-authenticate' || lower === 'proxy-authorization'
      || lower === 'te' || lower === 'trailer' || lower === 'authorization' || lower === 'host'
      || lower === 'forwarded' || lower.startsWith('x-forwarded-') || lower === 'origin') continue;
    if (value !== undefined) out[name] = value as string | string[];
  }

  const suppliedHost = singleHeader(headers['x-forwarded-host']);
  const suppliedProto = singleHeader(headers['x-forwarded-proto']);
  let canonicalHost = `${target.host}:${target.port}`;
  let canonicalProto = 'http';
  if (suppliedHost && (suppliedProto === 'http' || suppliedProto === 'https')) {
    try {
      const external = new URL(`${suppliedProto}://${suppliedHost}`);
      if (external.pathname === '/' && !external.username && !external.password) {
        canonicalHost = external.host;
        canonicalProto = suppliedProto;
      }
    } catch {
      // The internal fallback keeps direct authenticated host probes usable;
      // production Worker requests always carry validated canonical values.
    }
  }

  out.Host = canonicalHost;
  out['X-Forwarded-Host'] = canonicalHost;
  out['X-Forwarded-Proto'] = canonicalProto;
  const suppliedOrigin = singleHeader(headers.origin);
  if (suppliedOrigin) out.Origin = suppliedOrigin;
  return out;
}

function rewriteVscodeResponseHeaders(
  headers: http.IncomingHttpHeaders,
  sessionId: string,
): http.OutgoingHttpHeaders {
  const prefix = `/api/vscode/${sessionId}`;
  const location = singleHeader(headers.location);
  const serviceWorkerAllowed = singleHeader(headers['service-worker-allowed']);
  const rewriteCookie = (cookie: string): string => cookie.replace(
    /(;\s*path=)(\/[^;]*)/i,
    (_, attr: string, value: string) => `${attr}${prefix}${value}`,
  );
  return {
    ...headers,
    ...(location?.startsWith('/') && !location.startsWith('//')
      ? { location: rewriteVscodeLocation(location, sessionId) }
      : {}),
    ...(headers['set-cookie']
      ? { 'set-cookie': headers['set-cookie'].map(rewriteCookie) }
      : {}),
    ...(serviceWorkerAllowed?.startsWith('/')
      ? { 'service-worker-allowed': `${prefix}${serviceWorkerAllowed}` }
      : {}),
  };
}

async function readBoundedBody(req: http.IncomingMessage, limit: number, signal?: AbortSignal): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let oversized = false;
    const cleanup = () => {
      req.removeListener('data', data);
      req.removeListener('end', end);
      req.removeListener('aborted', aborted);
      // Keep the one-shot error listener: an aborted IncomingMessage can emit
      // its connection error after 'aborted', even when this read has settled.
      signal?.removeEventListener('abort', aborted);
    };
    const data = (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) { oversized = true; chunks.length = 0; }
      else if (!oversized) chunks.push(chunk);
    };
    const end = () => { cleanup(); resolve(oversized ? new Uint8Array(limit + 1) : Buffer.concat(chunks)); };
    const error = (cause: Error) => { cleanup(); reject(cause); };
    const aborted = () => { error(new Error('Request aborted')); req.resume(); };
    req.on('data', data);
    req.once('end', end);
    req.once('aborted', aborted);
    req.once('error', error);
    signal?.addEventListener('abort', aborted, { once: true });
    if (signal?.aborted) aborted();
  });
}

const MAX_APPROVED_PACK = 32 * 1024 * 1024;
const MAX_APPROVED_OUTPUT = 8 * 1024 * 1024;
const APPROVED_PACKET_KEYS = ['acknowledgedHead', 'deadline', 'head', 'lane', 'maxCheckoutBytes',
  'maxOutputBytes', 'maxPackBytes'];
function approvedPacketMetadata(header: string | string[] | undefined): Omit<ApprovedPacketInput, 'pack'> | null {
  if (typeof header !== 'string' || header.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(header)) return null;
  try {
    const bytes = Buffer.from(header, 'base64url');
    if (bytes.toString('base64url') !== header) return null;
    const input: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const value = input as Record<string, unknown>;
    if (Object.keys(value).sort().join(',') !== [...APPROVED_PACKET_KEYS].sort().join(',')
      || typeof value.head !== 'string' || !/^[a-f0-9]{40}$/.test(value.head)
      || value.acknowledgedHead !== null && (typeof value.acknowledgedHead !== 'string'
        || !/^[a-f0-9]{40}$/.test(value.acknowledgedHead))
      || typeof value.lane !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(value.lane)
      || typeof value.deadline !== 'number' || !Number.isSafeInteger(value.deadline)
      || value.deadline <= Date.now() || value.deadline > Date.now() + 5 * 60_000
      || typeof value.maxPackBytes !== 'number' || !Number.isSafeInteger(value.maxPackBytes)
      || value.maxPackBytes < 1 || value.maxPackBytes > MAX_APPROVED_PACK
      || typeof value.maxCheckoutBytes !== 'number' || !Number.isSafeInteger(value.maxCheckoutBytes)
      || value.maxCheckoutBytes < 1 || value.maxCheckoutBytes > 128 * 1024 * 1024
      || typeof value.maxOutputBytes !== 'number' || !Number.isSafeInteger(value.maxOutputBytes)
      || value.maxOutputBytes < 1 || value.maxOutputBytes > MAX_APPROVED_OUTPUT) return null;
    return value as Omit<ApprovedPacketInput, 'pack'>;
  } catch { return null; }
}

function safeJsonResponseBody(body: string): string {
  // Operator observations may contain user-controlled text. Re-encode the
  // controller JSON and escape HTML-significant characters before reflecting it.
  const escapes: Record<string, string> = { '<': '\\u003c', '>': '\\u003e', '&': '\\u0026' };
  return JSON.stringify(JSON.parse(body)).replace(/[<>&]/g, character => escapes[character]);
}

export function createRequestHandler(deps: RequestRouterDeps): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void> {
  const { sessionManager, log } = deps;
  let graphPublication: 'idle' | 'pending' | 'complete' | 'restore-timeout' = 'idle';

  return async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const { pathname, search } = parseUrl(req.url ?? '');
    const method = req.method;

    // REQ-SEC-022: the legacy exemptions apply only to a minimal startup
    // health signal, not inventory reads or heartbeat mutation. Reuse the
    // existing protected observation policy before any route effects.
    const authPath = pathname === '/activity'
      || (pathname === '/health' && req.headers.authorization !== undefined)
      ? '/internal/runtime-observation' : pathname ?? '';
    const authOutcome = checkContainerAuth(
      authPath,
      req.headers['authorization'],
      process.env.CONTAINER_AUTH_TOKEN,
    );
    if (!authOutcome.allowed) {
      res.writeHead(authOutcome.status, { 'Content-Type': 'application/json' });
      res.end(authOutcome.body);
      return;
    }

    if (deps.piWeb && pathname?.startsWith('/api/pi-web/')) {
      await deps.piWeb.handle(req, res);
      return;
    }

    if (pathname === '/internal/workspace-ready') {
      const publish = deps.workspaceReady;
      if (!publish || method !== 'POST' || search) { res.writeHead(404).end(); return; }
      const readyToPublish = () => {
        const ready = deps.readiness();
        return ready.initFlagObserved && !ready.startupPolicyError && (ready.terminalServiceReady || ready.editorReady);
      };
      if (!readyToPublish()) { res.writeHead(409).end(); return; }
      if (graphPublication === 'idle') {
        graphPublication = 'pending';
        const attempt = () => Promise.resolve().then(publish).catch(() => false as const);
        void (async () => {
          let result = await attempt();
          if (result === false) {
            await new Promise<void>(resolve => setTimeout(resolve, 1000).unref());
            // Retry the accepted job, including a failed marker write or spawn.
            if (readyToPublish()) result = await attempt();
          }
          // Restore expiry is terminal for this Host even if readiness is redelivered.
          graphPublication = result === true ? 'complete' : result || 'idle';
          if (result !== true) log('warn', 'Workspace graph publication did not complete');
        })();
      }
      res.writeHead(204).end();
      return;
    }

    if (pathname === '/internal/startup-clone-complete') {
      if (!deps.onRepositoryCloned || method !== 'POST' || search) { res.writeHead(404).end(); return; }
      const path = req.headers['x-codeflare-clone-path'];
      if (typeof path !== 'string' || path.length > 1024 || !path.startsWith('/')) { res.writeHead(400).end(); return; }
      res.writeHead(204).end();
      void Promise.resolve().then(() => deps.onRepositoryCloned?.(path)).catch(() => {
        log('warn', 'Could not deliver startup clone completion');
      });
      return;
    }

    if (pathname === '/internal/hermes-saved-snapshot') {
      if (method !== 'POST' || !deps.hermesShutdown) { res.writeHead(404); res.end(); return; }
      const cancelled = new AbortController();
      const abort = () => cancelled.abort();
      res.once('close', abort);
      try {
        const snapshotId = await deps.hermesShutdown.saved(
          AbortSignal.any([cancelled.signal, AbortSignal.timeout(20_000)]), true);
        if (!res.destroyed) {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ snapshotId }));
        }
      } catch {
        if (!res.destroyed) { res.writeHead(503); res.end(); }
      } finally { res.removeListener('close', abort); }
      return;
    }

    if (pathname === '/internal/hermes-merge') {
      if (method !== 'POST' || !deps.hermesShutdown) { res.writeHead(404); res.end(); return; }
      const cancelled = new AbortController();
      const abort = () => cancelled.abort();
      res.once('close', abort);
      req.once('aborted', abort);
      try {
        const body = await readBoundedBody(req, 4096, AbortSignal.any([cancelled.signal, AbortSignal.timeout(5000)]));
        if (body.byteLength > 4096) throw new Error('Oversized merge request');
        const result = await deps.hermesShutdown.merge(JSON.parse(Buffer.from(body).toString('utf8')), cancelled.signal);
        if (!cancelled.signal.aborted) {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify(result));
        }
      } catch {
        if (!cancelled.signal.aborted) { res.writeHead(409); res.end(); }
      } finally {
        res.removeListener('close', abort);
        req.removeListener('aborted', abort);
      }
      return;
    }

    if (deps.operatorInference && (pathname === '/operator-inference' || pathname === '/operator-inference/profile')) {
      const controller = new AbortController();
      const cancelled = () => controller.abort();
      req.once('aborted', cancelled);
      res.once('close', cancelled);
      let loggingContext: RawLogContext | undefined;
      try {
        let response: { status: number; body: string };
        if (method !== 'POST') {
          req.resume();
          response = { status: 405, body: JSON.stringify({ error: 'Method not allowed' }) };
        } else {
          const configured = deps.operatorInference;
          const activity = req.headers['x-codeflare-operator-activity'];
          const generation = req.headers['x-codeflare-operator-generation'];
          let owner: OperatorInferenceOwner;
          let bytes: Uint8Array;
          if (typeof configured === 'function' && (activity !== undefined || generation !== undefined)) {
            // The parent sends lookup identifiers separately so a finite configured
            // transcript allowance is not reduced to the metadata admission limit.
            if (typeof activity !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(activity)
              || typeof generation !== 'string' || !/^[1-9][0-9]{0,15}$/.test(generation)
              || !Number.isSafeInteger(Number(generation))) throw new OperatorInferenceRefusal(400);
            const decision = req.headers['x-codeflare-operator-logging'];
            if (decision === 'on' || decision === 'off') loggingContext = {
              activityId: activity, generation: Number(generation), loggingEnabled: decision === 'on',
              credentials: process.env.CONTAINER_AUTH_TOKEN ? [process.env.CONTAINER_AUTH_TOKEN] : [],
            };
            owner = await configured(Buffer.from(JSON.stringify({ activityId: activity, generation: Number(generation) })), controller.signal, loggingContext);
            bytes = await readBoundedBody(req, owner.maxRequestBytes, AbortSignal.any([controller.signal,
              AbortSignal.timeout(Math.max(1, Math.min(2_147_483_647, owner.deadline - Date.now())))]));
          } else {
            const dynamic = typeof configured === 'function';
            const limit = dynamic ? 64 * 1024 : configured.maxRequestBytes;
            const readMs = dynamic ? 10_000 : Math.max(1, Math.min(2_147_483_647, configured.deadline - Date.now()));
            bytes = await readBoundedBody(req, limit, AbortSignal.any([controller.signal, AbortSignal.timeout(readMs)]));
            if (bytes.byteLength > limit) throw new OperatorInferenceRefusal(413);
            owner = dynamic ? await configured(bytes, controller.signal) : configured;
          }
          emitRaw(loggingContext, 'owner-inference-request', () => ({ profile: pathname.endsWith('/profile'),
            body: new TextDecoder().decode(bytes) }));
          response = await ownerInference(owner, pathname.endsWith('/profile'), bytes, controller.signal, loggingContext);
        }
        if (!res.destroyed) {
          res.writeHead(response.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(response.body);
        }
      } catch (error) {
        emitRaw(loggingContext, 'owner-inference-failed', () => error);
        if (!res.destroyed) {
          res.writeHead(error instanceof OperatorInferenceRefusal ? error.status : 503,
            { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: 'Configured inference unavailable' }));
        }
      } finally {
        req.removeListener('aborted', cancelled);
        res.removeListener('close', cancelled);
      }
      return;
    }

    // This route is absent unless a trusted host composition installs the fixed runner.
    // Authentication above always precedes body reads and protected effects.
    if (deps.operatorPacket && pathname === '/internal/operator/approved-packet') {
      const reply = (status: number): void => {
        if (res.destroyed) return;
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff' });
        res.end(JSON.stringify({ error: 'Approved packet unavailable' }));
      };
      if (method !== 'POST') { req.resume(); reply(405); return; }
      if (singleHeader(req.headers['content-type']) !== 'application/x-git-packed-objects') {
        req.resume(); reply(415); return;
      }
      const metadata = approvedPacketMetadata(req.headers['x-codeflare-packet-input']);
      if (!metadata) { req.resume(); reply(400); return; }
      const declared = Number(singleHeader(req.headers['content-length']) ?? NaN);
      if (Number.isFinite(declared) && declared > metadata.maxPackBytes) { req.resume(); reply(413); return; }
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });
      req.setTimeout(30_000, () => req.destroy());
      try {
        const pack = await readBoundedBody(req, metadata.maxPackBytes);
        if (pack.byteLength > metadata.maxPackBytes) { reply(413); return; }
        if (pack.byteLength === 0 || controller.signal.aborted || Date.now() >= metadata.deadline) {
          reply(400); return;
        }
        const output = await deps.operatorPacket.run({ ...metadata, pack }, { signal: controller.signal });
        if (controller.signal.aborted || Date.now() >= metadata.deadline
          || !(output instanceof Uint8Array) || output.byteLength < 1
          || output.byteLength > metadata.maxOutputBytes) { reply(503); return; }
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff' });
        res.end(Buffer.from(output));
      } catch { reply(503); }
      return;
    }

    // Restricted sessions never enter ordinary whole-home final sync. Their
    // authenticated Sync now path is handled below by the scoped operator
    // controller; ordinary sessions retain the existing daemon trigger.
    if (deps.operatorSync && pathname === '/internal/final-sync') {
      req.resume();
      res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: 'Ordinary bisync is unavailable to operator sessions', code: 'OPERATOR_BISYNC_DENIED' }));
      return;
    }

    if (deps.operatorSync && (pathname === '/internal/bisync-trigger' || pathname?.startsWith('/internal/operator/sync/'))) {
      const url = new URL(req.url ?? '/', 'http://container');
      const response = await deps.operatorSync.handle({ method: method ?? '', pathname, query: url.searchParams,
        body: await readBoundedBody(req, 64 * 1024) });
      if (response) {
        // Controller payloads are JSON contracts, but their header object must
        // never become response-header authority. Fixed headers also prevent
        // browser content sniffing of reflected operation data.
        res.writeHead(response.status, { 'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(safeJsonResponseBody(response.body));
        return;
      }
    }

    // The structured adapter exists only when trusted parent startup supplied an
    // operator profile. Authentication above is intentionally evaluated first;
    // the controller then owns its narrower path/method/body contract.
    if (deps.operatorPi && pathname?.startsWith('/internal/operator/pi/')) {
      const url = new URL(req.url ?? '/', 'http://container');
      const response = await deps.operatorPi.handle({
        method: method ?? '', pathname, query: url.searchParams,
        body: await readBoundedBody(req, 64 * 1024),
      });
      if (response) {
        res.writeHead(response.status, { 'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        res.end(safeJsonResponseBody(response.body));
        return;
      }
    }

    if (pathname === '/internal/pi-mode-receipt' && method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(deps.piWeb?.modeReceipt() ?? null));
      return;
    }

    // One authenticated runtime observation for the metrics projection. Keep the
    // existing /activity and /health endpoints for their established callers.
    if (pathname === '/internal/runtime-observation' && method === 'GET') {
      const inventory = new URLSearchParams(search ?? '').get('inventory');
      const inventoryReady = isWorkspaceInventoryReady();
      if (inventory === 'only') {
        const workspaceRepos = inventoryReady ? await collectWorkspaceRepos(resolveWorkspaceRoot(process.env), log) : undefined;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ workspaceRepos }));
        return;
      }
      // Only report the launch's exact receipt once the replacement is verified in R2.
      const receipt = process.env.CODEFLARE_HERMES_MERGED_SNAPSHOT;
      const hermesRestoredSnapshot = receipt && /^[a-f0-9]{64}$/.test(receipt)
        && await fs.promises.readFile(`${SYNC_RUNTIME_DIR}/hermes-restore-synced`, 'utf8').catch(() => '') === `${receipt}\n`
        ? receipt : undefined;
      const syncInfo = getSyncStatus();
      const [sysMetrics, transcriptBytes] = await Promise.all([
        getSystemMetrics(log), deps.transcript && transcriptSize(deps.transcript),
      ]);
      const activity = deps.activityTracker.getActivityInfo(sessionManager);
      const inventoryFields = inventory === 'defer' ? { workspaceInventoryReady: inventoryReady }
        : { workspaceRepos: inventoryReady ? await collectWorkspaceRepos(resolveWorkspaceRoot(process.env), log) : undefined };
      const { terminalServiceReady, editorReady, editorReadyTimedOut } = deps.readiness();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        lastInputAt: activity.lastInputAt ?? null,
        cpu: sysMetrics.cpu,
        transcriptBytes,
        memory: sysMetrics.mem,
        disk: sysMetrics.hdd,
        syncStatus: syncInfo.status,
        terminalReady: terminalServiceReady,
        editorReady,
        editorReadyError: editorReadyTimedOut,
        ...inventoryFields,
        ...(hermesRestoredSnapshot ? { hermesRestoredSnapshot } : {}),
        piModeReceipt: deps.piWeb?.modeReceipt(),
        observedAt: new Date().toISOString(),
      }));
      return;
    }

    // Anonymous entrypoint probes need only proof that the listener is bound.
    // Do not collect metrics, inspect workspace inventory or read session state.
    if (pathname === '/health' && method === 'GET' && req.headers.authorization === undefined) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'healthy' }));
      return;
    }

    // Health check with full metrics requires the lifecycle bearer above.
    if (pathname === '/health' && method === 'GET') {
      const syncInfo = getSyncStatus();
      const sysMetrics = await getSystemMetrics(log);
      // REQ-GITHUB-015 AC1: report the workspace repository inventory so the
      // Worker can restore all of them when the session resumes. Omitted while
      // the startup restore is still in progress (see isWorkspaceInventoryReady)
      // so a partial workspace never prunes tracking on the session record.
      // Startup only needs readiness; the metrics alarm owns inventory collection.
      const deferInventory = new URLSearchParams(search ?? '').get('inventory') === 'defer';
      const workspaceRepos = !deferInventory && isWorkspaceInventoryReady()
        ? await collectWorkspaceRepos(resolveWorkspaceRoot(process.env), log)
        : undefined;
      const { prewarmReady, nativeTerminalStartup, initFlagObserved, terminalServiceReady, editorReady, editorReadyTimedOut, startupPolicyError } = deps.readiness();

      const repositoryRestore = getRepositoryRestoreStatus();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'healthy',
          sessions: sessionManager.size,
          uptime: Math.floor((Date.now() - deps.serverStartTime) / 1000),
          syncStatus: syncInfo.status,
          syncError: syncInfo.error,
          restoreWarning: getRestoreWarning(),
          userPath: syncInfo.userPath,
          prewarmReady,
          nativeTerminalStartup,
          initFlagObserved,
          requiredRestoreVerified: !!process.env.CODEFLARE_R2_RESTORE_FLAG_FILE
            && fs.existsSync(process.env.CODEFLARE_R2_RESTORE_FLAG_FILE),
          terminalServiceReady,
          editorReady,
          editorReadyTimedOut,
          startupPolicyError,
          repositoryRestore,
          ...(repositoryRestore ? { repositoryRestoreRepos: getRepositoryRestoreRepos() } : {}),
          cpu: sysMetrics.cpu,
          mem: sysMetrics.mem,
          hdd: sysMetrics.hdd,
          workspaceRepos,
          timestamp: new Date().toISOString(),
        } satisfies HealthResponse)
      );
      return;
    }

    // WebSocket event log for debugging disconnects
    if (pathname === '/ws-events' && method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ events: deps.wsEventLog }));
      return;
    }

    // Activity endpoint for smart hibernation (WS connection-based)
    if (pathname === '/activity' && method === 'GET') {
      deps.activityTracker.recordHeartbeat();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(deps.activityTracker.getActivityInfo(sessionManager)));
      return;
    }

    // List sessions
    if (pathname === '/sessions' && method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sessions: sessionManager.list() }));
      return;
    }

    // Create session
    if (pathname === '/sessions' && method === 'POST') {
      if ((process.env.CODEFLARE_R2_RESTORE_FLAG_FILE || process.env.MANAGED_RESOURCE_POLICY === 'immutable'
        || process.env.MANAGED_RESOURCE_POLICY === 'exclusive') && !deps.readiness().terminalServiceReady) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Terminal is not ready' }));
        return;
      }
      const MAX_BODY_SIZE = 64 * 1024; // 64KB
      let body = '';
      let bodySize = 0;
      req.on('data', (chunk: Buffer) => {
        bodySize += chunk.length;
        if (bodySize > MAX_BODY_SIZE) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Request body too large' }));
          req.destroy();
          return;
        }
        body += chunk;
      });
      req.on('end', () => {
        if (bodySize > MAX_BODY_SIZE) return;
        try {
          const { id, name } = JSON.parse(body || '{}') as { id?: string; name?: string };
          if (!id) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Session ID required' }));
            return;
          }

          const session = sessionManager.getOrCreate(id, name ?? 'Terminal');
          if (!session) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Session limit reached' }));
            return;
          }
          res.writeHead(201, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ session: session.toJSON() }));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON' }));
        }
      });
      return;
    }

    // Delete session
    const deleteMatch = (pathname ?? '').match(/^\/sessions\/([^/]+)$/);
    if (deleteMatch && method === 'DELETE') {
      const id = deleteMatch[1];
      const deleted = sessionManager.delete(id);
      if (deleted) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ deleted: true, id }));
      } else {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Session not found' }));
      }
      return;
    }

    if (pathname === '/internal/agent-events/enqueue' && method === 'POST') {
      const remoteAddress = req.socket.remoteAddress;
      if (remoteAddress && remoteAddress !== '127.0.0.1' && remoteAddress !== '::1' && remoteAddress !== '::ffff:127.0.0.1') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Loopback required' }));
        return;
      }
      if ((req.headers['content-type'] ?? '').split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
        res.writeHead(415, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'application/json required' }));
        return;
      }

      let body = '';
      let bodySize = 0;
      let tooLarge = false;
      req.on('data', (chunk: Buffer) => {
        if (tooLarge) return;
        bodySize += chunk.length;
        if (bodySize > AGENT_EVENT_INGRESS_BODY_MAX_BYTES) {
          tooLarge = true;
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Request body too large' }));
          return;
        }
        body += chunk.toString('utf8');
      });
      req.on('end', () => {
        if (tooLarge) return;
        try {
          const duplicateKind = (body.match(/"kind"\s*:/g) ?? []).length !== 1;
          const duplicateTerminal = (body.match(/"terminalId"\s*:/g) ?? []).length !== 1;
          const parsed = JSON.parse(body) as Record<string, unknown>;
          const keys = Object.keys(parsed);
          const kind = parsed.kind;
          if (
            duplicateKind
            || duplicateTerminal
            || keys.length !== 2
            || !keys.includes('kind')
            || !keys.includes('terminalId')
            || typeof kind !== 'string'
            || !AGENT_EVENT_KINDS.has(kind as AgentEventKind)
            || parsed.terminalId !== '1'
          ) {
            throw new Error('invalid');
          }
          if (!deps.enqueueAgentEvent) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Primary terminal unavailable' }));
            return;
          }
          if (!deps.enqueueAgentEvent(kind as AgentEventKind)) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Primary terminal unavailable' }));
            return;
          }
          res.writeHead(202, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ accepted: true }));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid agent event' }));
        }
      });
      return;
    }

    if (pathname === '/internal/agent-events/drain' && method === 'POST') {
      let body = '';
      let bodySize = 0;
      let tooLarge = false;
      req.on('data', (chunk: Buffer) => {
        if (tooLarge) return;
        bodySize += chunk.length;
        if (bodySize > AGENT_EVENT_DRAIN_BODY_MAX_BYTES) {
          tooLarge = true;
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Request body too large' }));
          req.destroy();
          return;
        }
        body += chunk;
      });
      req.on('end', () => {
        if (tooLarge) return;

        let parsed: unknown;
        try {
          parsed = JSON.parse(body);
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON' }));
          return;
        }

        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid agent event drain request' }));
          return;
        }

        const candidate = parsed as Record<string, unknown>;
        const keys = Object.keys(candidate);
        const ackEventIds = candidate.ackEventIds;
        const valid = keys.every((key) => key === 'ackEventIds' || key === 'final')
          && Array.isArray(ackEventIds)
          && ackEventIds.length <= AGENT_EVENT_LIMITS.drainMax
          && ackEventIds.every((eventId) => typeof eventId === 'string'
            && AGENT_EVENT_ID_PATTERN.test(eventId))
          && new Set(ackEventIds).size === ackEventIds.length
          && (candidate.final === undefined || candidate.final === true);
        if (!valid) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid agent event drain request' }));
          return;
        }

        const managerDrainer = sessionManager as SessionManager & Partial<AgentEventDrainer>;
        const drainAgentEvents = deps.drainAgentEvents
          ?? managerDrainer.drainAgentEvents?.bind(sessionManager);
        if (!drainAgentEvents) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Agent event drain unavailable' }));
          return;
        }

        const request: AgentEventDrainRequest = candidate.final === true
          ? { ackEventIds: [...ackEventIds], final: true }
          : { ackEventIds: [...ackEventIds] };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(drainAgentEvents(request)));
      });
      return;
    }

    // Manual bisync trigger (REQ-STOR-015 AC1). Sends SIGUSR1 to the
    // bisync daemon, which interrupts its sleep and runs an immediate
    // bisync cycle. Idempotent: signals during a running bisync coalesce
    // to exactly one rerun (see entrypoint.sh trap).
    //
    // Hibernation note: daemon PID lives under protected process-lifetime state.
    // at every call, never cached. If the container is sleeping or the
    // daemon has not yet written its PID file, the call returns 503; the
    // Worker fan-out treats 503 as "session not active, skip" rather
    // than propagating a user-visible error.
    if (pathname === '/internal/bisync-trigger' && method === 'POST') {
      try {
        const pidStr = fs.readFileSync(SYNC_DAEMON_PID_FILE, 'utf8').trim();
        const pid = Number(pidStr);
        if (!Number.isFinite(pid) || pid <= 0) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'not-running', error: 'invalid daemon PID' }));
          return;
        }
        try {
          // Automatic upload/final-sync triggers must not lift a disk-full block.
          process.kill(pid, req.headers['x-codeflare-sync-recovery'] === 'retry' ? 'SIGUSR2' : 'SIGUSR1');
        } catch {
          // ESRCH: process gone (daemon crashed or container restarting).
          // Treat as not-running; the next container wake forces a
          // baseline bisync per REQ-STOR-004 AC4, absorbing this trigger.
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'not-running', error: 'daemon process not found' }));
          return;
        }
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'triggered' }));
      } catch {
        // PID file missing: daemon has not started yet (container still
        // running initial sync) or has been torn down (shutdown trap).
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'not-running', error: 'sync daemon not started' }));
      }
      return;
    }

    // REQ-GITHUB-004: live clone into a running container's workspace. Mirrors the
    // new-session entrypoint clone, but for an already-running session reached via
    // POST /api/github/clone -> DO -> here. Already behind the REQ-SEC-022 auth
    // gate above. The repo/ref validation + dir computation are the pure
    // resolveGitClone() helper (git-clone.ts) so this handler owns only fs/spawn
    // I/O. git runs as an argv (never a shell string) and auth flows through the
    // container's existing credential helper ($GH_TOKEN / enterprise interceptor).
    if (pathname === '/internal/git-clone' && method === 'POST') {
      const MAX_BODY_SIZE = 8 * 1024;
      let body = '';
      let bodySize = 0;
      let tooLarge = false;
      req.on('data', (chunk: Buffer) => {
        bodySize += chunk.length;
        if (bodySize > MAX_BODY_SIZE) {
          tooLarge = true;
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Request body too large' }));
          req.destroy();
          return;
        }
        body += chunk;
      });
      req.on('end', () => {
        if (tooLarge) return;
        let parsed: { repo?: unknown; ref?: unknown };
        try {
          parsed = JSON.parse(body || '{}') as { repo?: unknown; ref?: unknown };
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON', code: 'INVALID_BODY' }));
          return;
        }
        const resolution = resolveGitClone(parsed.repo, parsed.ref, resolveWorkspaceRoot(process.env));
        if (!resolution.ok) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: resolution.error, code: 'INVALID_REQUEST' }));
          return;
        }
        // Collision refuse: never overwrite an existing path.
        if (fs.existsSync(resolution.dir)) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Clone target already exists', code: 'CLONE_TARGET_EXISTS', path: resolution.dir }));
          return;
        }
        const args = buildCloneArgs(resolution.repo, resolution.ref, resolution.dir, process.env.GITHUB_HOST || 'github.com');
        const child = spawn('git', args);
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          child.kill('SIGKILL');
          res.writeHead(504, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Clone timed out', code: 'CLONE_TIMEOUT' }));
        }, GIT_CLONE_TIMEOUT_MS);
        child.on('error', () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Clone failed to start', code: 'CLONE_FAILED' }));
        });
        child.on('close', (code) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (code === 0) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: 'cloned', path: resolution.dir }));
            // Handover is optional and must not extend or change the clone response.
            if (deps.onRepositoryCloned) {
              void Promise.resolve().then(() => deps.onRepositoryCloned?.(resolution.dir)).catch(() => {
                log('warn', 'Could not deliver repository clone completion');
              });
            }
          } else {
            res.writeHead(502, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Clone failed', code: 'CLONE_FAILED' }));
          }
        });
      });
      return;
    }

    // Awaited final sync (REQ-SESSION-011 AC2). Triggers a fresh bisync (SIGURG
    // to the daemon, the same proven path as /internal/bisync-trigger) and BLOCKS
    // until that bisync reaches a terminal status, so the Durable Object can drain
    // the workspace to R2 while the container is still fully alive instead of
    // relying on the post-SIGTERM kill grace (far too short for a bisync). The DO
    // calls this before stopping the container and bounds it with its own budget.
    //
    // Completion detection (REQ-SESSION-011 AC3): record the trigger time, then
    // wait for a `syncing` transition stamped at/after the trigger (our run
    // started), then for that run's `success`/`failed` transition (newer ts). The
    // two-phase wait ignores a bisync that was already in flight when we
    // triggered - the daemon coalesces our SIGURG into a rerun whose `syncing`
    // ts lands after our trigger.
    if (pathname === '/internal/final-sync' && method === 'POST') {
      const mergeSave = req.headers['x-codeflare-hermes-merge'] === '1';
      const { SESSION_ID: sessionId, CODEFLARE_HERMES_GENERATION: generation, CODEFLARE_HERMES_PERSISTENCE: persistence } = process.env;
      if (mergeSave) {
        if ((process.env.ENTERPRISE_MODE !== 'active' && process.env.CODEFLARE_HERMES_CONSOLIDATION !== 'active')
            || process.env.SESSION_MODE !== 'advanced'
            || process.env.CODEFLARE_OPERATOR_SESSION || process.env.CODEFLARE_HERMES_RETRY_SOURCE_GENERATION
            || process.env.CODEFLARE_HERMES_RETRY_SNAPSHOT
            || (persistence !== 'new' && persistence !== 'existing')
            || !/^[a-z0-9]{8,24}$/.test(sessionId ?? '') || !/^[1-9][0-9]{0,15}$/.test(generation ?? '')
            || !Number.isSafeInteger(Number(generation))) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ synced: false, reason: 'invalid-hermes-launch' }));
          return;
        }
        sessionManager.quiesceForHermesMerge();
      }
      const reportDiskBlock = (confirmNoDispatch = false): boolean => {
        if (!fs.existsSync(`${SYNC_RUNTIME_DIR}/disk-space-blocked`)) return false;
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ synced: false, reason: 'disk-space-blocked',
          ...(confirmNoDispatch ? { syncDispatched: false } : {}),
        }));
        return true;
      };
      if (!mergeSave && reportDiskBlock()) return;
      const finalSync = deps.finalSync ?? {
        now: () => Date.now(),
        readStatus: (): { status?: string; ts?: number } => {
          try { return JSON.parse(fs.readFileSync(SYNC_STATUS_FILE, 'utf8')); }
          catch { return {}; }
        },
        signalDaemon: () => {
          const pid = Number(fs.readFileSync(SYNC_DAEMON_PID_FILE, 'utf8').trim());
          if (!Number.isFinite(pid) || pid <= 0) throw new Error('invalid daemon PID');
          process.kill(pid, 'SIGURG');
        },
        poll: (delayMs: number) => new Promise<void>((resolve) => setTimeout(resolve, delayMs)),
      };
      const startedAt = finalSync.now();
      const deadline = startedAt + FINAL_SYNC_INTERNAL_TIMEOUT_MS;
      if (mergeSave) {
        // The Host binds before restore, and the daemon starts after it. A
        // disabled launch can be acknowledged even when no sync can run.
        const readStartup = (file: string) => fs.promises.readFile(`${SYNC_RUNTIME_DIR}/${file}`, 'utf8').catch(() => '');
        // A malformed or unreadable ready entry is not proof of absence.
        const readinessAbsent = () => fs.promises.lstat(`${SYNC_RUNTIME_DIR}/hermes-ready`).then(
          () => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
        );
        let readyToSave = false;
        while (!req.aborted && !res.destroyed && finalSync.now() < startedAt + HERMES_SAVE_READINESS_TIMEOUT_MS) {
          const opened = await readStartup('hermes-ready') === `direct:${sessionId}\n`;
          if (!opened && await readStartup('hermes-disabled-at-startup') === `${sessionId}:${generation}\n`
              && await readinessAbsent()) {
            res.writeHead(409, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ synced: false, reason: 'hermes-disabled-at-startup', generation: Number(generation) }));
            return;
          }
          if (reportDiskBlock(true)) return;
          if (opened) {
            if (!deps.hermesShutdown) {
              res.writeHead(503, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ synced: false, reason: 'hermes-merge-unavailable' }));
              return;
            }
            if (fs.existsSync(SYNC_DAEMON_PID_FILE)) {
              readyToSave = true;
              break;
            }
          }
          await finalSync.poll(FINAL_SYNC_POLL_MS);
        }
        if (req.aborted || res.destroyed) return;
        if (!readyToSave) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ synced: false, reason: 'hermes-save-not-started' }));
          return;
        }
      }
      let transcriptPrepared = true;
      try { await deps.prepareTranscriptSync?.(); }
      catch { transcriptPrepared = false; log('warn', 'Managed Pi transcript release incomplete'); }
      let memoryShutdown: PiMemoryShutdown = { status: 'exited', count: 0 };
      try {
        if (deps.prepareFinalSync) memoryShutdown = await deps.prepareFinalSync(deadline);
      } catch {
        memoryShutdown = { status: 'unconfirmed' };
      }
      if (memoryShutdown.status !== 'exited') log('warn', 'Foreground Pi shutdown incomplete', { status: memoryShutdown.status });
      if (mergeSave && reportDiskBlock(true)) return;
      // A periodic scan that ran while Pi was draining cannot satisfy this request.
      const triggerTs = finalSync.now();
      try {
        finalSync.signalDaemon();
      } catch {
        // No daemon: container is mid-init or already tearing down. Nothing to
        // drain; let the caller proceed to stop.
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ synced: false, reason: 'daemon-not-running' }));
        return;
      }
      // For ordinary teardown, stay strictly ABOVE the DO's drain budget (FINAL_SYNC_BUDGET_MS =
      // 120_000 in src/container/container-metrics.ts). The DO calls this endpoint
      // with AbortSignal.timeout(120s) and that abort is the authoritative
      // ceiling. Hermes uses its own shared budget across attempts. If the ordinary host loop gives up FIRST it returns 504 while rclone is
      // still flushing, the DO records 'incomplete', and the session deletes with
      // the last edits unsynced. The previous value (115_000, < 120s) inverted
      // exactly that: every final bisync landing in the 115-120s band was lost -
      // the root cause behind ~10 failed "raise the budget" fixes. Keep host > DO.
      const pollMs = FINAL_SYNC_POLL_MS;
      // Two-phase completion detection lives in the pure evaluateFinalSync state
      // machine (final-sync.ts) so the syncing->success/failed discrimination is
      // unit-testable without spawning the daemon; this loop owns only the I/O.
      let runStartedTs = -1;
      while (finalSync.now() < deadline) {
        if (reportDiskBlock()) return;
        const ev = evaluateFinalSync(finalSync.readStatus(), triggerTs, runStartedTs);
        runStartedTs = ev.runStartedTs;
        if (ev.result === 'success') {
          if (!mergeSave && !transcriptPrepared) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ synced: false, reason: 'pi-transcript-unconfirmed' }));
          } else if (!mergeSave && memoryShutdown.status !== 'exited') {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ synced: false, reason: `pi-shutdown-${memoryShutdown.status}` }));
          } else {
            let snapshotId: string | null = null;
            if (mergeSave && deps.hermesShutdown) {
              const remaining = deadline - finalSync.now();
              if (remaining > 0) {
                snapshotId = await deps.hermesShutdown.saved(AbortSignal.timeout(remaining), !transcriptPrepared || memoryShutdown.status !== 'exited').catch(() => null);
              }
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ synced: true, ...(snapshotId === 'hermes-legacy-baseline-absent'
              ? { reason: snapshotId, generation: Number(generation) } : snapshotId ? { snapshotId } : {}) }));
          }
          return;
        }
        if (ev.result === 'failed') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ synced: false, reason: 'bisync-failed' }));
          return;
        }
        await finalSync.poll(pollMs);
      }
      res.writeHead(504, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ synced: false, reason: 'timeout' }));
      return;
    }

    // Sync log endpoint
    if (pathname === '/sync-log' && method === 'GET') {
      try {
        const MAX_LOG_SIZE = 100 * 1024; // 100KB
        const stat = fs.statSync(SYNC_LOG_FILE);
        let logContent: string;
        if (stat.size > MAX_LOG_SIZE) {
          // Read only the last 100KB
          const buffer = Buffer.alloc(MAX_LOG_SIZE);
          const fd = fs.openSync(SYNC_LOG_FILE, 'r');
          fs.readSync(fd, buffer, 0, MAX_LOG_SIZE, stat.size - MAX_LOG_SIZE);
          fs.closeSync(fd);
          logContent = '... (truncated)\n' + buffer.toString('utf8');
        } else {
          logContent = fs.readFileSync(SYNC_LOG_FILE, 'utf8');
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ log: logContent }));
      } catch {
        res.writeHead(404);
        res.end('No sync log found');
      }
      return;
    }

    // Vault HTTP proxy → SilverBullet at SILVERBULLET_HOST:SILVERBULLET_PORT.
    // Strip the `/vault` prefix; the worker already strips its own
    // `/api/vault/:sid` prefix before forwarding. SilverBullet sees a
    // clean `/<remaining>` path.
    if (pathname && (pathname === '/vault' || pathname.startsWith('/vault/'))) {
      let upstreamPath = stripVaultPrefix(pathname);
      // SilverBullet 2.8.0 serves the service worker only at the root path
      // (/service_worker.js, with Content-Type text/javascript). Requests
      // routed under /.client/service_worker.js fall through to the
      // catch-all SPA handler and come back as text/html, which the
      // browser then rejects with "ServiceWorker: bad MIME type" and the
      // user sees the registration error from screenshot 1. The base-href
      // rewrite in src/routes/vault/index.ts already makes SB client.js compute
      // the URL via document.baseURI so first-time clients hit
      // /api/vault/:sid/service_worker.js (which maps to root after both
      // prefix-strips and works), but browsers with a stale ServiceWorker
      // scope from a pre-rewrite session, or any future SB build that
      // changes the URL composition, can still arrive at /.client/...
      // Map both shapes to the canonical root path so the JS bundle is
      // always served with the correct MIME.
      if (upstreamPath === '/.client/service_worker.js') {
        upstreamPath = '/service_worker.js';
      } else if (
        upstreamPath !== '/service_worker.js'
        && upstreamPath.endsWith('/service_worker.js')
      ) {
        // Future SilverBullet build emitted a service-worker URL the proxy
        // does not recognise. Log so a version-bump regression surfaces in
        // structured logs instead of as a user-reported white-screen.
        log('warn', 'Vault service worker path unexpected shape', { upstreamPath });
      }
      const search = (req.url ?? '').includes('?') ? '?' + (req.url ?? '').split('?').slice(1).join('?') : '';
      const upstreamReq = http.request({
        host: deps.silverbullet.host,
        port: deps.silverbullet.port,
        method,
        path: upstreamPath + search,
        headers: filterProxyHeaders(req.headers),
      }, (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      });
      upstreamReq.on('error', (err) => {
        log('warn', 'Vault proxy upstream error', { error: err.message, path: upstreamPath });
        if (!res.headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Vault editor unreachable', code: 'VAULT_UPSTREAM_UNREACHABLE' }));
        } else {
          res.end();
        }
      });
      req.pipe(upstreamReq);
      return;
    }

    // Browser IDE HTTP proxy -> code-server at OPENVSCODE_HOST:OPENVSCODE_PORT.
    // The public session path remains visible in the browser; this trusted hop
    // strips only the exact current-session prefix and canonicalizes the proxy
    // identity code-server uses for Origin enforcement.
    if (isVscodePath(pathname)) {
      // Advanced-mode only (REQ-IDE-003): a non-advanced session never arms the
      // supervisor, so return a clear NON-refreshing page instead of triggering a
      // lazy start that will never complete and looping on the warming page.
      if (!vscodeModeAllowed(process.env.SESSION_MODE)) {
        const disabled = vscodeDisabledResponse();
        res.writeHead(disabled.status, { 'Content-Type': disabled.contentType });
        res.end(disabled.body);
        return;
      }
      const sessionId = process.env.SESSION_ID;
      const upstreamPath = vscodeUpstreamPath(pathname, sessionId);
      if (upstreamPath === null || !sessionId) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid Browser IDE session path', code: 'INVALID_VSCODE_PATH' }));
        return;
      }
      const upstreamTarget = vscodeUpstreamRequestTarget(req.url, upstreamPath);
      if (upstreamTarget === null) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Browser IDE workspace selectors are not allowed', code: 'VSCODE_WORKSPACE_SELECTOR_FORBIDDEN' }));
        return;
      }
      requestOpenvscodeStart();
      const projectRootWorkbench = method === 'GET' && upstreamPath === '/';
      const upstreamHeaders = vscodeProxyHeaders(req.headers, deps.openvscode);
      const browserAuthority = typeof upstreamHeaders.Host === 'string' ? upstreamHeaders.Host : '';
      if (projectRootWorkbench) delete upstreamHeaders['accept-encoding'];
      const upstreamReq = http.request({
        host: deps.openvscode.host,
        port: deps.openvscode.port,
        method,
        path: upstreamTarget,
        headers: upstreamHeaders,
      }, (upstreamRes) => {
        // Reached the server, so this warming episode is over. Clearing it means
        // a later cold start (supervisor restart) gets its own full clock rather
        // than inheriting an expired one and giving up immediately.
        vscodeWarmingSince = undefined;
        const responseHeaders = rewriteVscodeResponseHeaders(upstreamRes.headers, sessionId);
        if (!projectRootWorkbench || upstreamRes.statusCode !== 200) {
          res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders);
          upstreamRes.pipe(res);
          return;
        }

        let settled = false;
        let size = 0;
        const chunks: Buffer[] = [];
        const failProjection = (): void => {
          if (settled) return;
          settled = true;
          log('warn', 'Vscode workbench configuration projection failed');
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            error: 'Browser IDE workbench configuration unavailable',
            code: 'VSCODE_WORKBENCH_CONFIGURATION_INVALID',
          }));
        };
        const contentType = singleHeader(upstreamRes.headers['content-type']);
        if (!contentType?.toLowerCase().startsWith('text/html') || upstreamRes.headers['content-encoding']) {
          upstreamRes.resume();
          failProjection();
          return;
        }
        upstreamRes.on('data', (chunk: Buffer) => {
          if (settled) return;
          size += chunk.length;
          if (size > OPENVSCODE_WORKBENCH_MAX_BYTES) {
            upstreamRes.destroy();
            failProjection();
            return;
          }
          chunks.push(chunk);
        });
        upstreamRes.on('error', failProjection);
        upstreamRes.on('end', () => {
          if (settled) return;
          const projected = projectVscodeWorkbenchWorkspace(
            Buffer.concat(chunks).toString('utf8'),
            browserAuthority,
          );
          if (projected === null) {
            failProjection();
            return;
          }
          settled = true;
          const body = Buffer.from(projected, 'utf8');
          delete responseHeaders['content-encoding'];
          delete responseHeaders['transfer-encoding'];
          delete responseHeaders.etag;
          responseHeaders['content-length'] = body.length;
          res.writeHead(200, responseHeaders);
          res.end(body);
        });
      });
      upstreamReq.on('error', (err) => {
        log('warn', 'Vscode proxy upstream error', { error: err.message, path: upstreamPath });
        if (!res.headersSent) {
          vscodeWarmingSince ??= Date.now();
          const warming = vscodeWarmingResponse(Date.now() - vscodeWarmingSince);
          res.writeHead(warming.status, { 'Content-Type': warming.contentType });
          res.end(warming.body);
        } else {
          res.end();
        }
      });
      req.pipe(upstreamReq);
      return;
    }

    // 404 for unknown paths
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  };
}
