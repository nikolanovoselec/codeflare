import { createHash } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { PI_WEB_ATTACHMENT_BODY_LIMIT, PI_WEB_PORT } from './pi-web-services.js';
import type { Session } from './session.js';
import type { PiWebRuntime } from './pi-web-runtime.js';

const hostname = '127.0.0.1';
const root = `http://${hostname}:${PI_WEB_PORT}`;
const maxBody = 1024 * 1024;
// Fetch the pinned client’s late-discovered imports with its entry chunks.
// Relative hints retain the browser’s session, generation and attachment scope.
const startupLinks = [
  'icu/intl-messageformat.js', 'icu/@formatjs/icu-messageformat-parser.js',
  'icu/@formatjs/fast-memoize.js', 'icu/@formatjs/icu-skeleton-parser.js',
  'marked.esm.js', 'csstree.esm.js',
].map(path => `<./pi-web-dependencies/${path}>; rel=preload; as=script; crossorigin`).join(', ');
// Pinned stock unread catalog: 1,000 rows, up to 32 KiB cwd, 512-char ID,
// and 64-char timestamp per row. Allow six bytes per UTF-16 unit for JSON escaping.
const maxUnreadSnapshotBytes = 1000 * (6 * (32 * 1024 + 512 + 64) + 128) + 4096;
const maxAttachmentBytes = 50_000_000;
const detachedDialogDrainMs = 5_000;
class BodyTooLarge extends Error {}
const requestIdPattern = /^[a-f0-9-]{36}$/i;
const privateInputRoute = /^\/api\/paired-plugin-backends\/private-input\/projects\/([^/]+)\/workspaces\/([^/]+)\/(status|submit|cancel|notify)$/;
const privateInputBodyLimit = 260 * 1024; // Stock paired backend JSON plus its envelope.
const privateSecretLimit = 64 * 1024; // UTF-8 bytes accepted by stock Private input.
const providerLoginFlow = /^\/api\/auth\/oauth\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?:\/(respond|cancel))?$/;
// These pinned stock reads can create the native writer, unlike HTML and assets.
const writerReads = new Set(['transcript-snapshot', 'messages', 'stream-snapshot', 'status',
  'models', 'models/catalog', 'defaults', 'thinking-levels', 'commands']);
const settlers = new Set(['abort', 'ask/submit', 'ask/cancel', 'dialogs/answer', 'dialogs/cancel', 'commands/respond']);
const sessionMutations = new Set(['prompt', 'commands/run', ...settlers, 'queue/message', 'queue/clear', 'unread', 'unread/acknowledge',
  'warnings/dismiss', 'notifications/dismiss', 'notifications/dismiss-all', 'model', 'model/cycle',
  'models/enabled', 'models/scope', 'defaults', 'thinking-level', 'thinking-level/cycle', 'tree/navigate', 'attachments']);

const diagnosticTransportCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH']);
function logProxyFailure(req: IncomingMessage, path: string | undefined, stage: string, cause: string,
  status?: number, error?: unknown): void {
  const id = req.headers['x-codeflare-vibe-request-id'];
  const requestId = typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ? id : undefined;
  const operation = req.method && ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? req.method : 'other';
  const kind = operation === 'POST' && path && /^\/api\/sessions\/[^/]+\/abort$/.test(path) ? 'stop'
    : path && /^\/api\/(?:machines\/[^/]+\/)?navigation\/projects(?:\/|$)/.test(path) ? 'navigation-order'
    : path?.startsWith('/assets/') ? 'asset' : path?.endsWith('/transcript-snapshot') ? 'snapshot' : 'other';
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' && diagnosticTransportCodes.has(error.code)
    ? error.code : undefined;
  console.warn(JSON.stringify({ message: 'Pi Web upstream failure', hop: 'container-host', requestId,
    operation, kind, stage, cause, status, transportCode: code, ...(cause === 'http-status' && { rootCause: 'unknown' }) }));
}

function send(res: ServerResponse, code: number, data: object, headers: http.OutgoingHttpHeaders = {}): void {
  res.writeHead(code, { ...headers, 'content-type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function readJson(stream: IncomingMessage, limit = maxBody): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  // An over-limit upload must be able to receive a 413 without destroying its socket.
  const input = limit === PI_WEB_ATTACHMENT_BODY_LIMIT ? stream.iterator({ destroyOnReturn: false }) : stream;
  for await (const part of input) {
    const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
    bytes += chunk.length;
    if (bytes > limit) throw new BodyTooLarge();
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')) as unknown;
}

// Observe small receipts without imposing the inspection bound on the stock response.
function observeSettlement(stream: IncomingMessage, field: 'result' | 'type', expected: string, confirm: () => void): void {
  const chunks: Buffer[] = [];
  let bytes = 0;
  stream.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes <= maxBody) chunks.push(chunk);
    else chunks.length = 0;
  });
  stream.once('end', () => {
    if (bytes > maxBody) return;
    let receipt: unknown;
    try { receipt = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')); }
    catch { return; }
    if (receipt && typeof receipt === 'object' && (receipt as Record<string, unknown>)[field] === expected) confirm();
  });
}

const privateInputStatuses = new Set(['waiting', 'writing', 'saved', 'cancelled', 'failed']);
const privateInputFailures = new Set(['exists', 'destination_changed', 'write_failed', 'write_uncertain']);

async function privateInputReceipt(result: IncomingMessage, expected: { sessionId: string; requestId: string; destination: string },
  operation: 'status' | 'submit') {
  const value = await readJson(result) as {
    record?: { sessionId?: string; requestId?: string; destination?: string; purpose?: string; status?: string; failure?: string };
    active?: boolean; delivered?: boolean; unavailable?: boolean;
  } | null;
  const record = value?.record;
  if (!value || !record || record.sessionId !== expected.sessionId || record.requestId !== expected.requestId
    || record.destination !== expected.destination || typeof record.purpose !== 'string' || !record.purpose.trim()
    || record.purpose.length > 2000 || record.purpose.includes('\0')
    || typeof record.status !== 'string' || !privateInputStatuses.has(record.status)
    || (record.status === 'failed' ? !record.failure || !privateInputFailures.has(record.failure) : record.failure !== undefined)) {
    throw new Error('Unconfirmed Private input acknowledgment');
  }
  const { active, delivered, unavailable } = value;
  const terminal = ['saved', 'cancelled', 'failed'].includes(record.status);
  // Stock shapes distinguish a status snapshot, a mutation that did not
  // start, and a durable outcome with a separate delivery acknowledgement.
  const valid = operation === 'status'
    ? typeof active === 'boolean' && delivered === undefined && unavailable === undefined
    : active === true && delivered === undefined && unavailable === undefined
      || active === undefined && unavailable === true && delivered === undefined && record.status === 'waiting'
      || active === undefined && unavailable === undefined && typeof delivered === 'boolean' && terminal;
  if (!valid) throw new Error('Unconfirmed Private input acknowledgment');
  return {
    record: { ...expected, purpose: record.purpose, status: record.status,
      ...(record.failure === undefined ? {} : { failure: record.failure }) },
    ...(typeof value.active === 'boolean' ? { active: value.active } : {}),
    ...(typeof value.delivered === 'boolean' ? { delivered: value.delivered } : {}),
    ...(typeof value.unavailable === 'boolean' ? { unavailable: value.unavailable } : {}),
  };
}

async function jsonBody(req: IncomingMessage, limit = maxBody): Promise<Record<string, unknown>> {
  const body = await readJson(req, limit);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('Invalid Pi web request');
  return body as Record<string, unknown>;
}

function validateAttachmentSize(attachments: unknown): void {
  if (!Array.isArray(attachments) || attachments.length > 16) throw new Error('Invalid attachments');
  let bytes = 0;
  for (const item of attachments) {
    const data: unknown = item?.data;
    if (typeof data !== 'string' || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
      throw new Error('Invalid base64 attachment');
    }
    const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    bytes += data.length / 4 * 3 - padding;
    if (bytes > maxAttachmentBytes) throw new BodyTooLarge();
  }
}

// REQ-AGENT-272 AC5: no scoped browser request owns a transcript or starts a runtime.
export function createPiWebProxy(options: { sessionId: string; runtime: PiWebRuntime; recordInput(): void; attentionSession?(): Session | undefined }) {
  const { sessionId, runtime } = options;
  const prefix = `/api/pi-web/${sessionId}/`;
  const appPrefix = `${prefix}g/${runtime.generation}/`;
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxBody });
  let closed = false;
  let sampledSnapshotAttachment: string | undefined;
  const privateInputMutations = new Set<string>();
  // Retain only request identities, never values. An attachment change is not settlement.
  const unconfirmedPrivateSaves = new Set<string>();
  const sockets = new Set<WebSocket>();
  runtime.onRevokeAttachment(() => {
    for (const socket of sockets) socket.terminate();
    for (const client of wss.clients) client.terminate();
  });

  // Keep only a digest per requester; task data stays in the validated writer view.
  const todoDigest = (tasks: unknown[]) => createHash('sha256').update(JSON.stringify(tasks)).digest('hex');
  type WorkflowVersion = 1 | 2;
  type TodoView = NonNullable<NonNullable<ReturnType<PiWebRuntime['workflowState']>>['todoView']>;
  const projectTasks = (tasks: NonNullable<TodoView['tasks']>, version: WorkflowVersion) => version === 2 ? tasks
    : tasks.map(({ id, subject, status, blockedBy }) => ({ id, subject, status, blockedBy }));
  type AttentionView = { version: WorkflowVersion; attachment: string | undefined; sent?: string; refreshPending?: boolean;
    todo?: { requestId: string; revision: string | null; branchEpoch?: string; digest?: string } };
  const attentionClients = new Map<WebSocket, AttentionView>();
  function updateWorkflowState(only?: WebSocket, refresh = false): void {
    if (!attentionClients.size) return;
    const attachment = runtime.attachment;
    const state = runtime.workflowState(attachment);
    const flags = state?.flags;
    const next = state?.todoView;
    const projections: Partial<Record<WorkflowVersion, { tasks: NonNullable<TodoView['tasks']>; digest: string }>> = {};
    const deliver = (client: WebSocket, view: AttentionView) => {
      if (client.readyState !== WebSocket.OPEN) return;
      if (view.attachment !== attachment || client.bufferedAmount > maxBody) {
        client.terminate();
        return;
      }
      const snapshot = flags && JSON.stringify({ type: 'workflow-state', todo: flags.todo,
        validator: view.version === 2 ? flags.validator : undefined,
        loop: flags.loop, goal: flags.goal, running: flags.running, queued: flags.queued });
      if (!snapshot) {
        // The requesting client already cleared its flags. A one-off refresh
        // must not turn a missing read into a second popup-driven reconnect.
        if (refresh) { view.refreshPending = true; return; }
        if (view.sent) { client.terminate(); return; }
      }
      let update: string | undefined;
      if (view.todo && (view.todo.revision !== (next?.revision ?? null) || view.todo.branchEpoch !== next?.branchEpoch
        || !!view.todo.digest !== !!next?.tasks)) {
        // Only a continuous, confirmed branch can update an existing observation.
        // Invalidate before any new flags when that authority is lost.
        if (view.todo.digest && next?.tasks && next.branchEpoch && view.todo.branchEpoch === next.branchEpoch
          && flags && flags.todo !== 'unavailable') {
          let projection = projections[view.version];
          if (!projection) {
            const tasks = projectTasks(next.tasks, view.version);
            projection = projections[view.version] = { tasks, digest: todoDigest(tasks) };
          }
          view.todo.revision = next.revision;
          if (view.todo.digest !== projection.digest) {
            view.todo.digest = projection.digest;
            update = JSON.stringify({ type: 'todo-list', requestId: view.todo.requestId, revision: next.revision, tasks: projection.tasks });
          }
        } else {
          client.send(JSON.stringify({ type: 'todo-invalidated', requestId: view.todo.requestId }));
          view.todo = undefined;
        }
      }
      if (snapshot && (snapshot !== view.sent || refresh || view.refreshPending)) {
        view.sent = snapshot;
        view.refreshPending = false;
        client.send(snapshot);
      }
      // The wrapper checks validation fields against the current workflow flags.
      if (update) client.send(update);
    };
    if (only) {
      const view = attentionClients.get(only);
      if (view) deliver(only, view);
    } else for (const [client, view] of attentionClients) deliver(client, view);
  }
  runtime.onWorkflowChange(() => updateWorkflowState());

  function route(req: IncomingMessage): URL | undefined {
    const raw = req.url;
    if (closed || req.headers['x-codeflare-pi-generation'] !== String(runtime.generation) || !raw?.startsWith(prefix)) return;
    const control = raw.slice(prefix.length).split('?')[0];
    const scoped = runtime.attachment && `${appPrefix}a/${runtime.attachment}/`;
    const target = control === '_switch' || control === '_cancel' ? raw.slice(prefix.length)
      : scoped && raw.startsWith(scoped) ? raw.slice(scoped.length) : undefined;
    if (target === undefined) return;
    const path = target.split('?')[0];
    if (path.startsWith('/') || /%2f|%5c|%2e|[\\\x00-\x20\x7f]|(?:^|\/)\.{1,2}(?:\/|$)/i.test(path)) return;
    // URL parsing is only for route and query matching. Downstream dials use
    // a fixed authority, never a request-derived URL.
    return new URL(`/${target}`, root);
  }

  function publicOrigin(req: IncomingMessage): string | undefined {
    const host = req.headers['x-forwarded-host'];
    const proto = req.headers['x-forwarded-proto'];
    if (typeof host !== 'string' || (proto !== 'https' && proto !== 'http')) return;
    try {
      const url = new URL(`${proto}://${host}`);
      if (url.host === host && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash) {
        return url.origin;
      }
    } catch { /* Refuse damaged canonical forwarding metadata. */ }
  }

  const browserPath = (pathname: string) => pathname.replace(/^\/api\/machines\/local(?=\/)/, '/api');

  const unreadCatalogPath = '/api/sessions/unread';

  function isScoped(path: string, url: URL, unreadCatalog = false): boolean {
    if (path === unreadCatalogPath) return unreadCatalog;
    if (/^\/api\/machines\/[^/]+\//.test(path) || path === '/api/sessions/') return false;
    if (url.searchParams.has('cwd') && (url.searchParams.getAll('cwd').length !== 1 || url.searchParams.get('cwd') !== runtime.cwd)) return false;
    const matched = /^\/api\/sessions\/([^/]+)(?:\/|$)/.exec(path);
    if (matched && (matched[1] !== runtime.binding?.id && !(matched[1] === 'events' && path === '/api/sessions/events'))) return false;
    // Catalog discovery must not disclose an unrelated workspace or past row.
    const catalog = /^(\/api\/plugin-catalog\/projects\/[^/]+\/workspaces\/[^/]+\/sessions)(?:\/([^/]+))?\/?$/.exec(path);
    return !catalog || path === runtime.catalogPath || path === catalog[1] && runtime.catalogPath?.startsWith(`${catalog[1]}/`) === true;
  }

  async function control(req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<void> {
    if (req.method === 'GET' && path === '/_switch') {
      if (url.searchParams.get('generation') !== String(runtime.generation)) { send(res, 409, { error: 'Stale Pi workspace' }); return; }
      let status = runtime.status();
      if (req.headers.prefer === 'wait=2' && status.phase === 'opening' && !status.chatUrl && !status.startupQuestion
        && (status.target ?? status.surface) === 'chat') {
        // One bounded observation on the existing generation-fenced read. A
        // publication is only a wakeup, never authority to deliver a stale URL.
        await new Promise<void>(resolve => {
          const finish = () => {
            clearTimeout(deadline);
            res.off('close', finish);
            runtime.attachmentEvents.removeEventListener('published', finish);
            resolve();
          };
          const deadline = setTimeout(finish, 2000);
          res.once('close', finish);
          runtime.attachmentEvents.addEventListener('published', finish);
        });
        if (res.destroyed) return;
        status = runtime.status();
      }
      const receipt = runtime.handoff.modeReceipt();
      const receiptHeaders = status.phase === 'complete' && receipt && receipt.surface === status.surface
        ? { 'x-codeflare-pi-mode-receipt': JSON.stringify(receipt) } : {};
      send(res, 200, status, receiptHeaders);
      return;
    }
    if (req.method !== 'POST' || url.search) { send(res, 405, { error: 'Unsupported Pi handoff request' }); return; }
    const { generation, requestId, target } = await jsonBody(req);
    if (generation !== runtime.generation || typeof requestId !== 'string' || !requestIdPattern.test(requestId)) {
      send(res, 409, { error: 'Invalid Pi handoff identity' }); return;
    }
    if (path === '/_cancel') {
      const cancelled = runtime.handoff.cancel({ generation, requestId });
      send(res, cancelled ? 200 : 409, runtime.status());
      return;
    }
    if (target !== 'terminal' && target !== 'chat') { send(res, 400, { error: 'Unknown Pi surface' }); return; }
    const status = runtime.status();
    if (runtime.legacyHerdr || (status.phase === 'opening' || status.phase === 'failed') && !status.requestId) {
      send(res, 409, status); return;
    }
    let rejected = false;
    // The switch keeps running if the browser disconnects. Admission changes
    // synchronously; wait one microtask for an immediate validation failure.
    void runtime.handoff.switchWorkspace({ generation, target, requestId }).catch(() => { rejected = true; });
    await Promise.resolve();
    send(res, rejected ? 409 : 202, runtime.status());
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const receivedAt = performance.now();
    const url = route(req);
    const origin = publicOrigin(req);
    const logPath = url && browserPath(url.pathname);
    let failureLogged = false;
    const report = (stage: string, cause: string, status?: number, error?: unknown) => {
      failureLogged = true;
      logProxyFailure(req, logPath, stage, cause, status, error);
    };
    res.once('finish', () => {
      if (!failureLogged && res.statusCode >= 400) report('host-response', 'http-status', res.statusCode);
    });
    if (!url || !origin) {
      report('host-admission', !url ? 'attachment-or-path-rejected' : 'origin-unavailable', 409);
      send(res, 409, { error: 'Pi workspace unavailable' }); return;
    }
    const path = browserPath(url.pathname);
    if (path === '/_switch' || path === '/_cancel') {
      if (req.url?.startsWith(appPrefix)) { send(res, 409, { error: 'Pi workspace unavailable' }); return; }
      try { await control(req, res, path, url); }
      catch { send(res, 400, { error: 'Invalid Pi handoff request' }); }
      return;
    }
    if (path === '/_intent') {
      if (req.method !== 'POST' || url.search || !runtime.attachment || req.headers.origin !== origin) {
        send(res, 405, { error: 'Unsupported Chat intent' }); return;
      }
      const attachment = runtime.attachment;
      try {
        const data = await jsonBody(req, 4096);
        const { generation, cwd, action, id } = data;
        if (generation !== runtime.generation || cwd !== runtime.cwd) {
          send(res, 409, { error: 'Workspace does not match the Chat attachment' }); return;
        }
        let result;
        if (action === 'new' && Object.keys(data).length === 3) result = await runtime.chatIntent(attachment, { action });
        else if (action === 'select' && typeof id === 'string' && Object.keys(data).length === 4) {
          result = await runtime.chatIntent(attachment, { action, id });
        } else { send(res, 400, { error: 'Invalid Chat intent' }); return; }
        if (result === 'unchanged') res.writeHead(204).end();
        else send(res, 202, { accepted: true });
      } catch { send(res, 409, { error: 'Chat conversation is unavailable' }); }
      return;
    }
    const read = req.method === 'GET' || req.method === 'HEAD';
    const unreadCatalog = req.method === 'GET' && path === unreadCatalogPath && !url.search;
    const endpoint = /^\/api\/sessions\/[^/]+\/(.+)$/.exec(path)?.[1];
    const preference = path === '/api/config' && req.method === 'PATCH';
    // The stock provider dialog is profile-scoped, not a transcript mutation.
    const loginFlow = providerLoginFlow.exec(path);
    const login = req.method === 'POST' && (path === '/api/auth/oauth' || path === '/api/auth/api-key/interactive'
      ? 'start' : loginFlow?.[1]);
    if (login && (req.headers.origin !== origin || url.search)) {
      send(res, 403, { error: 'Provider login requires the same origin and an exact route' }); return;
    }
    // A Private input form is part of the bound transcript, not authority to
    // invoke the generic paired backend API or operate on a different writer.
    const privateInput = req.method === 'POST' ? privateInputRoute.exec(path) : null;
    const binding = runtime.binding;
    if (privateInput && (!binding || !runtime.ready || req.headers.origin !== origin || url.search
      || runtime.catalogPath !== `/api/plugin-catalog/projects/${privateInput[1]}/workspaces/${privateInput[2]}/sessions/${encodeURIComponent(binding.id)}`)) {
      send(res, 409, { error: 'Request is outside the active Chat conversation' }); return;
    }
    const kind = read ? 'read' : endpoint && settlers.has(endpoint) ? 'settle' : 'work';
    // Stock can open a writer on these reads. Use a fresh socket on the first
    // dispatch instead of replaying an operation that may already be admitted.
    const writerDispatch = !!privateInput || !!endpoint && (!read || writerReads.has(endpoint));
    // Status and notification metadata don't acquire or settle the writer.
    const writerUncertainty = writerDispatch && privateInput?.[3] !== 'status'
      && endpoint !== 'unread' && endpoint !== 'unread/acknowledge'
      && endpoint !== 'notifications/dismiss' && endpoint !== 'notifications/dismiss-all';
    const opening = runtime.opening;
    const startup = runtime.chatStartupSignal;
    if ((!runtime.ready && (!opening || kind === 'work')) || !isScoped(path, url, unreadCatalog)
      || (!read && !preference && !login && !privateInput && (req.method !== 'POST' || !endpoint || !sessionMutations.has(endpoint)))) {
      send(res, 409, { error: 'Request is outside the active Chat conversation' }); return;
    }
    const finish = runtime.handoff.admit('chat', kind);
    if (!finish) { send(res, 409, { error: 'Chat is releasing its conversation' }); return; }
    const attachment = runtime.attachment;
    const unreadSnapshot = unreadCatalog || (!read && (endpoint === 'unread' || endpoint === 'unread/acknowledge'));
    const unreadBinding = unreadSnapshot ? runtime.binding?.id : undefined;
    const measureSnapshot = req.method === 'GET' && endpoint === 'transcript-snapshot'
      && attachment !== undefined && sampledSnapshotAttachment !== attachment;
    if (measureSnapshot) sampledSnapshotAttachment = attachment;
    const elapsed = () => Math.round(performance.now() - receivedAt);
    let snapshotDispatchMs: number | null = null;
    let snapshotStockReceivedMs: number | null = null;
    let snapshotHeadersMs: number | null = null;
    let dispatched = false;
    let stockHeadersReceived = false;
    let upstreamSettled = false;
    let detachedDeadlineReached = false;
    let privateDeadline: AbortSignal | undefined;
    let cleanupDetachedDialog: (() => void) | undefined;
    let privateInputLock: string | undefined;
    let privateSaveKey: string | undefined;
    try {
      let body: string | undefined;
      let commandName: string | undefined;
      let privateSave: { sessionId: string; requestId: string; destination: string; statusBody: string } | undefined;
      if (privateInput) {
        const data = await jsonBody(req, privateInputBodyLimit).catch(() => undefined);
        const input = data?.input as Record<string, unknown> | undefined;
        const submit = privateInput[3] === 'submit';
        if (!data || !input || typeof input !== 'object' || Array.isArray(input)
          || data.scope !== 'workspace' || typeof data.revision !== 'string' || Object.keys(data).length !== 5
          || data.projectId !== decodeURIComponent(privateInput[1]) || data.workspaceId !== decodeURIComponent(privateInput[2])
          || typeof input.requestId !== 'string' || !requestIdPattern.test(input.requestId)
          || Object.keys(input).length !== (submit ? 4 : 2)
          || (submit && (typeof input.confirmedDestination !== 'string' || typeof input.secret !== 'string'
            || input.secret.length === 0 || Buffer.byteLength(input.secret) > privateSecretLimit))) {
          send(res, 400, { error: 'Invalid Private input request' }); return;
        }
        if (input.sessionId !== binding?.id || runtime.binding?.id !== binding?.id || runtime.attachment !== attachment) {
          send(res, 409, { error: 'Request is outside the active Chat conversation' }); return;
        }
        if (privateInput[3] !== 'status') {
          // Reject overlapping work on the same record; do not queue a secret.
          const key = `${attachment}:${input.requestId.toLowerCase()}`;
          if (privateInputMutations.has(key)) {
            send(res, 409, { error: 'Private input request is already in progress' }); return;
          }
          privateInputMutations.add(key);
          privateInputLock = key;
        }
        if (submit && typeof input.confirmedDestination === 'string' && typeof input.sessionId === 'string') {
          const { sessionId, requestId } = input;
          privateSaveKey = `${sessionId}:${requestId.toLowerCase()}`;
          if (unconfirmedPrivateSaves.has(privateSaveKey)) {
            send(res, 409, { error: 'Private input Save is unconfirmed; check status instead' }); return;
          }
          privateSave = { sessionId, requestId, destination: input.confirmedDestination,
            statusBody: JSON.stringify({ ...data, input: { sessionId, requestId } }) };
        }
        body = JSON.stringify(data);
      } else if (login) {
        if (login === 'cancel') {
          // The stock client cancels with a bodyless POST.
          req.resume();
        } else {
          const data = await jsonBody(req).catch(() => undefined);
          const valid = data && (login === 'start'
            ? Object.keys(data).length === 1 && typeof data.providerId === 'string' && data.providerId.trim().length > 0
            : Object.keys(data).length === 2 && typeof data.requestId === 'string' && requestIdPattern.test(data.requestId)
              && typeof data.value === 'string');
          if (!valid) { send(res, 400, { error: 'Invalid provider login request' }); return; }
          body = JSON.stringify(data);
        }
      } else if (!read) {
        let data: Record<string, unknown>;
        if (endpoint === 'attachments' || endpoint === 'prompt') {
          try {
            data = await jsonBody(req, PI_WEB_ATTACHMENT_BODY_LIMIT);
            const { attachments, ...metadata } = data;
            if (endpoint === 'prompt' && Buffer.byteLength(JSON.stringify(metadata)) > maxBody) throw new BodyTooLarge();
            if (endpoint === 'attachments' || attachments !== undefined) validateAttachmentSize(attachments);
          } catch (error) {
            if (error instanceof BodyTooLarge) {
              req.resume(); // Discard unread bytes; do not forward any portion of the batch.
              send(res, 413, { error: 'Chat request exceeds the size limit (50 MB of attachments or 1 MiB of prompt metadata)' });
            } else {
              send(res, 400, { error: 'Invalid Chat request body or attachments' });
            }
            return;
          }
        } else {
          data = await jsonBody(req);
        }
        if (preference) {
          const set = data.set as Record<string, unknown> | undefined;
          if (!set || Object.keys(data).length !== 1 || Object.keys(set).length !== 1 || typeof set.quietMode !== 'boolean') {
            send(res, 400, { error: 'Only the Chat display preference can be changed here' }); return;
          }
        } else if (data.cwd !== runtime.cwd) {
          send(res, 400, { error: 'Workspace does not match the Chat conversation' }); return;
        }
        if (endpoint === 'commands/run') {
          if (typeof data.text !== 'string' || !data.text.trim()) {
            send(res, 400, { error: 'Chat command text is required' }); return;
          }
          // These stock commands create another transcript outside the bound session.
          [commandName] = data.text.trim().replace(/^\//, '').split(/\s+/, 1);
          if (commandName === 'clone' || commandName === 'fork') {
            send(res, 409, { error: 'Command would leave the active Chat conversation' }); return;
          }
          if (commandName === 'validator') {
            if (url.search || Object.keys(data).length !== 2 || (data.text !== '/validator resume' && data.text !== '/validator pause')) {
              send(res, 400, { error: 'Invalid Validator command' }); return;
            }
            const flags = req.headers.origin === origin && runtime.handoff.permits('chat', 'work')
              ? runtime.workflowState(attachment)?.flags : undefined;
            // A private repair still looks paused in Chat, but the user can cancel it.
            const allowed = data.text === '/validator resume' ? flags?.validator === 'paused'
              : flags?.validator === 'enabled' || (flags?.validator === 'paused' && flags.validatorRepairPending);
            if (!allowed) {
              send(res, 409, { error: 'Validator state is not current' }); return;
            }
          }
        }
        body = JSON.stringify(data);
      }
      startup?.throwIfAborted();
      // Shell preload is passive. Track possible writer creation before the
      // scoped request reaches stock, even if the browser later disconnects.
      if (opening && endpoint && (read ? writerReads.has(endpoint) : endpoint !== 'abort' && settlers.has(endpoint))) {
        runtime.beginChatAttachment();
      }
      const settlement = endpoint && settlers.has(endpoint) ? endpoint : undefined;
      const dialogSettlement = settlement === 'dialogs/answer' || settlement === 'dialogs/cancel';
      const cancelPending = settlement
        ? options.attentionSession?.()?.captureAgentEventCancellation(dialogSettlement ? 'input-required' : undefined)
        : undefined;
      const settlementAttachment = runtime.attachment;
      const cancelOnSettlement = () => {
        if (runtime.attachment === settlementAttachment) cancelPending?.();
      };
      if (!opening || !endpoint) privateDeadline = AbortSignal.timeout(25_000);
      const upstreamSignal = privateDeadline
        ? AbortSignal.any([privateDeadline, ...(startup ? [startup] : [])]) : startup;
      const detached = dialogSettlement ? new AbortController() : undefined;
      let dialogResponse: IncomingMessage | undefined;
      if (detached) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const startDeadline = () => {
          timeout = setTimeout(() => {
            detachedDeadlineReached = true;
            // Preserve writer uncertainty before releasing admission: aborting the
            // private request does not prove stock rejected the mutation.
            if (!upstreamSettled && !startup?.aborted) runtime.markWebRequestUnconfirmed();
            finish();
            detached.abort();
            dialogResponse?.destroy();
          }, detachedDialogDrainMs);
        };
        if (res.destroyed) startDeadline();
        else res.once('close', startDeadline);
        cleanupDetachedDialog = () => {
          res.off('close', startDeadline);
          clearTimeout(timeout);
        };
      }
      const signal = detached && upstreamSignal ? AbortSignal.any([upstreamSignal, detached.signal])
        : detached?.signal ?? upstreamSignal;
      // Node fetch can replace Host with the loopback authority. Stock checks
      // Host and Origin as a pair, so use Node HTTP with the verified public Host.
      let reusedSocket = false;
      const dispatch = (fresh: boolean, upstreamPath = `${url.pathname}${url.search}`, payload = body) =>
        new Promise<IncomingMessage>((resolve, reject) => {
          const upstream = http.request({ hostname, port: PI_WEB_PORT, path: upstreamPath,
            method: req.method,
            signal,
            ...(fresh ? { agent: false } : {}),
            headers: { Host: new URL(origin).host, ...(req.headers.origin && { Origin: req.headers.origin }),
              ...(payload !== undefined && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }) },
          }, resolve);
          upstream.once('error', (error) => {
            reusedSocket = upstream.reusedSocket;
            reject(error);
          });
          upstream.end(payload);
        });
      if (privateSave) {
        // Stock returns identical receipts for fresh and historical saves. Read
        // the record under the mutation fence before ever forwarding the value.
        const prior = await dispatch(true, `${url.pathname.slice(0, -'submit'.length)}status`, privateSave.statusBody);
        if (prior.statusCode !== 200) { prior.resume(); throw new Error('Private input status unavailable'); }
        const receipt = await privateInputReceipt(prior, { sessionId: privateSave.sessionId,
          requestId: privateSave.requestId, destination: privateSave.destination }, 'status');
        signal?.throwIfAborted();
        if (res.destroyed) return;
        if (attachment !== runtime.attachment) {
          send(res, 409, { error: 'Request is outside the active Chat conversation' }); return;
        }
        if (receipt.active || receipt.record.status !== 'waiting') {
          send(res, 200, receipt);
          return;
        }
      }
      dispatched = true;
      if (measureSnapshot) snapshotDispatchMs = elapsed();
      const result = await dispatch(writerDispatch).catch((error: unknown) => {
        // An idle keep-alive connection can close just as Node reuses it. Only
        // replay passive reads that cannot open a writer, on a fresh connection.
        if (reusedSocket && error instanceof Error && 'code' in error && error.code === 'ECONNRESET'
          && read && (unreadCatalog || path.startsWith('/assets/')) && !signal?.aborted && !res.destroyed
          && attachment === runtime.attachment && runtime.handoff.permits('chat', 'read')) {
          return dispatch(true);
        }
        throw error;
      });
      stockHeadersReceived = true;
      if (detached) dialogResponse = result;
      if (measureSnapshot) {
        snapshotHeadersMs = elapsed();
        const stamp = result.headers['x-codeflare-stock-transcript-received'];
        if (typeof stamp === 'string' && /^\d{13}$/.test(stamp)) {
          const stockElapsed = Math.round(Number(stamp) - (performance.timeOrigin + receivedAt));
          const dispatch = snapshotDispatchMs!;
          // A millisecond of tolerance covers independent process-clock rounding.
          if (stockElapsed >= dispatch - 1 && stockElapsed <= snapshotHeadersMs + 1) {
            snapshotStockReceivedMs = Math.max(dispatch, Math.min(stockElapsed, snapshotHeadersMs));
          }
        }
      }
      if (!result.statusCode) throw new Error('Missing stock Chat HTTP status');
      const headers: http.OutgoingHttpHeaders = { 'Cache-Control': 'no-store' };
      if (result.headers['content-type']) headers['content-type'] = result.headers['content-type'];
      if (req.method === 'GET' && url.pathname === '/' && result.statusCode === 200
        && result.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'text/html') {
        headers.link = startupLinks;
      }
      const policy = result.headers['content-security-policy'];
      if (policy) headers['content-security-policy'] = Array.isArray(policy) ? policy.join(', ') : policy;
      const framing = result.headers['x-frame-options'];
      // X-Frame-Options is singular. Do not let conflicting values turn an
      // upstream DENY into SAMEORIGIN at the public hop.
      if (framing) {
        const values = (Array.isArray(framing) ? framing : [framing]).flatMap(value => value.split(','));
        headers['x-frame-options'] = values.length > 0 && values.every(value => value.trim().toUpperCase() === 'SAMEORIGIN')
          ? 'SAMEORIGIN' : 'DENY';
      }
      const status = result.statusCode;
      if (status >= 400) report('stock-response', 'http-status', status);
      const ok = status >= 200 && status < 300;
      if (privateSave) {
        // After Submit dispatch an HTTP error alone cannot settle the write.
        if (!ok) {
          result.resume();
          throw new Error('Unconfirmed Private input acknowledgment');
        }
        const acknowledgment = await privateInputReceipt(result, { sessionId: privateSave.sessionId,
          requestId: privateSave.requestId, destination: privateSave.destination }, 'submit');
        upstreamSettled = true;
        if (acknowledgment.record.status === 'saved' && acknowledgment.delivered !== undefined && attachment === runtime.attachment) {
          options.recordInput();
        }
        send(res, status, acknowledgment, headers);
        return;
      }
      if (writerUncertainty && status >= 500 && !startup?.aborted) runtime.markWebRequestUnconfirmed();
      if (endpoint === 'prompt' && ok) {
        const acknowledgment = await readJson(result);
        if (!acknowledgment || typeof acknowledgment !== 'object' || !('accepted' in acknowledgment)
          || acknowledgment.accepted !== true) throw new Error('Unconfirmed stock prompt acknowledgment');
        // Acceptance is not settlement. The exact catalog row is checked
        // only after all admitted requests, including this one, finish.
        upstreamSettled = true;
        options.recordInput();
        send(res, status, acknowledgment, headers);
        return;
      }
      // /tree is a read-only result and may carry a large tree snapshot.
      if (ok && endpoint === 'commands/run' && commandName !== 'tree') {
        const resultBody = await readJson(result);
        if (!resultBody || typeof resultBody !== 'object' || !('type' in resultBody)
          || (resultBody.type !== 'done' && resultBody.type !== 'unsupported')) {
          throw new Error('Unconfirmed stock Chat command result');
        }
        upstreamSettled = true;
        if (resultBody.type === 'done') options.recordInput();
        send(res, status, resultBody, headers);
        return;
      }
      upstreamSettled = true;
      const confirmedSettlement = () => {
        if (detachedDeadlineReached) return;
        options.recordInput();
        cancelOnSettlement();
      };
      const inspectSettlement = ok && (dialogSettlement || settlement === 'commands/respond');
      // Stock ask acknowledgements confirm acceptance; abort returns aborted:true.
      if (ok && settlement && !inspectSettlement) confirmedSettlement();
      if (ok && unreadSnapshot) {
        const snapshot = await readJson(result, maxUnreadSnapshotBytes) as Record<string, unknown> | null;
        if (!snapshot || typeof snapshot.catalogId !== 'string' || !Number.isSafeInteger(snapshot.catalogRevision)
          || !Array.isArray(snapshot.sessions)) throw new Error('Invalid stock unread catalog');
        const sessions = unreadBinding && attachment === runtime.attachment && unreadBinding === runtime.binding?.id
          ? snapshot.sessions.filter(row => row?.sessionId === unreadBinding && row.cwd === runtime.cwd) : [];
        send(res, status, { catalogId: snapshot.catalogId, catalogRevision: snapshot.catalogRevision, sessions }, headers);
        return;
      }
      const catalog = runtime.catalogPath;
      if (ok && read && req.method !== 'HEAD' && (path === '/api/sessions' || catalog && path === catalog.slice(0, catalog.lastIndexOf('/')))) {
        const rows = await readJson(result);
        const filtered = Array.isArray(rows) ? rows.filter(row => path === '/api/sessions' ? runtime.eligibleRow(row)
          : row?.cwd === runtime.cwd && row?.archived === false && runtime.hasSavedMember(row.id)) : [];
        send(res, status, filtered, headers);
        return;
      }
      if (!res.destroyed) res.writeHead(status, headers);
      await new Promise<void>((resolve, reject) => {
        const disconnect = () => {
          if (!inspectSettlement || !dialogSettlement) { result.destroy(); return; }
          result.unpipe(res);
          result.resume();
        };
        result.once('error', reject);
        result.once('close', () => {
          res.off('close', disconnect);
          resolve();
        });
        if (inspectSettlement) observeSettlement(result, dialogSettlement ? 'result' : 'type',
          dialogSettlement ? 'closed' : 'done', confirmedSettlement);
        if (res.destroyed) disconnect();
        else {
          res.once('close', disconnect);
          result.pipe(res);
        }
      });
    } catch (error) {
      if (privateSaveKey && dispatched && !upstreamSettled) unconfirmedPrivateSaves.add(privateSaveKey);
      // Cancelling fetch is not proof that sessiond cancelled getOrOpen or
      // accepted work. Preserve exclusivity even if the private hop timed out.
      if (!detachedDeadlineReached && writerUncertainty && dispatched && !upstreamSettled && !startup?.aborted) {
        runtime.markWebRequestUnconfirmed();
      }
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      const cause = startup?.aborted || detachedDeadlineReached ? 'cancelled'
        : privateDeadline?.aborted ? 'timeout'
        : code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EPIPE' ? 'connection'
        : 'unclassified';
      const stage = !dispatched ? 'before-stock-dispatch' : stockHeadersReceived ? 'after-stock-headers' : 'awaiting-stock-headers';
      if (cause !== 'cancelled' && !res.destroyed) {
        report(stage, cause === 'unclassified' ? 'unknown' : cause, res.headersSent ? res.statusCode : 503, error);
      } else if (cause === 'cancelled') failureLogged = true;
      if (!res.destroyed && !res.headersSent) {
        send(res, 503, { error: 'Chat service unavailable' }, { 'x-codeflare-pi-web-failure': cause,
          ...(endpoint === 'abort' && req.method === 'POST' && { 'x-codeflare-pi-web-stop-stage': stage }) });
      } else res.destroy();
    } finally {
      if (privateInputLock) privateInputMutations.delete(privateInputLock);
      cleanupDetachedDialog?.();
      finish();
      if (measureSnapshot) console.info(`[pi-web] initial transcript timing ${JSON.stringify({
        dispatchMs: snapshotDispatchMs, stockReceivedMs: snapshotStockReceivedMs, headersMs: snapshotHeadersMs, finishedMs: elapsed(),
      })}`);
    }
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = route(req);
    const origin = publicOrigin(req);
    const path = url && browserPath(url.pathname);
    if (path === '/_attention') {
      const session = options.attentionSession?.();
      const version = url?.search === '?cfWorkflow=2' ? 2 : 1;
      if (!session || !origin || req.headers.origin !== origin || (url?.search && version !== 2) || !runtime.ready
        || !runtime.handoff.permits('chat', 'read')) {
        socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n');
        return;
      }
      const attachment = runtime.attachment;
      wss.handleUpgrade(req, socket, head, client => {
        client.on('error', () => client.terminate());
        client.on('message', (frame, binary) => {
          if (attachment !== runtime.attachment || !runtime.handoff.permits('chat', 'read')) { client.close(); return; }
          if (binary || Buffer.byteLength(frame.toString()) > 256) { client.close(1008); return; }
          try {
            const message = JSON.parse(frame.toString());
            const refreshWorkflow = message?.type === 'todo-close' && message.refreshWorkflow === true;
            if (message && (message.type === 'todo-open' || message.type === 'todo-close')
              && Object.keys(message).length === (refreshWorkflow ? 3 : 2)
              && typeof message.requestId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(message.requestId)) {
              const view = attentionClients.get(client);
              if (!view || client.readyState !== WebSocket.OPEN) return;
              if (message.type === 'todo-close') {
                if (view.todo?.requestId === message.requestId) view.todo = undefined;
                if (refreshWorkflow) updateWorkflowState(client, true);
                return;
              }
              if (client.bufferedAmount > maxBody) { client.terminate(); return; }
              const todo = runtime.workflowState(attachment)?.todoView;
              const revision = todo?.revision ?? null;
              const tasks = todo?.tasks ? projectTasks(todo.tasks, view.version) : null;
              view.todo = { requestId: message.requestId, revision, branchEpoch: todo?.branchEpoch,
                digest: tasks ? todoDigest(tasks) : undefined };
              client.send(JSON.stringify({ type: 'todo-list', requestId: message.requestId, revision, tasks }));
              return;
            }
            if (!message || typeof message.eventId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(message.eventId)) return;
            const fields = Object.keys(message).length;
            if (message.type === 'agent-event-displayed' && fields === 2) session.confirmAgentEventDisplay(message.eventId, client);
            if (message.type === 'agent-event-disposition' && fields === 3
              && (message.disposition === 'suppress' || message.disposition === 'display-request')) {
              session.submitAgentEventDisposition(message.eventId, client, message.disposition);
            }
          } catch { /* Invalid frames do not affect the queue. */ }
        });
        session.attachAttentionClient(client);
        attentionClients.set(client, { attachment, version });
        client.once('close', () => attentionClients.delete(client));
        updateWorkflowState(client);
      });
      return;
    }
    if (!url || !origin || !path || (!runtime.ready && !runtime.opening) || !runtime.handoff.permits('chat', 'read') || !isScoped(path, url)
      || !/^\/api\/(?:events|sessions\/(?:events|[^/]+\/events))$/.test(path)) {
      logProxyFailure(req, path, 'websocket-admission', 'attachment-or-route-rejected', 409);
      socket.end('HTTP/1.1 409 Conflict\r\nConnection: close\r\n\r\n'); return;
    }
    const startup = runtime.chatStartupSignal;
    const attachment = runtime.attachment;
    const global = path === '/api/events' || path === '/api/sessions/events';
    const current = () => !closed && attachment === runtime.attachment && !startup?.aborted && runtime.handoff.permits('chat', 'read');
    const upstream = new URL(`ws://${hostname}:${PI_WEB_PORT}`);
    upstream.pathname = url.pathname;
    upstream.search = url.search;
    const ws = new WebSocket(upstream, { headers: { Host: new URL(origin).host, Origin: origin }, handshakeTimeout: 5000, maxPayload: 8 * maxBody });
    sockets.add(ws);
    let upgraded = false;
    ws.once('close', () => { sockets.delete(ws); if (!upgraded) socket.destroy(); });
    socket.once('close', () => ws.terminate());
    let handshakeRejected = false;
    ws.once('unexpected-response', (request, response) => {
      handshakeRejected = true;
      if (current() && !socket.destroyed) {
        logProxyFailure(req, path, 'websocket-handshake', 'http-status', response.statusCode);
      }
      // A listener takes over ws's default rejection handling. Discard the response
      // and terminate both ends rather than keeping a rejected upgrade alive.
      response.destroy();
      request.destroy();
      ws.terminate();
      socket.destroy();
    });
    ws.once('error', error => {
      if (!handshakeRejected && current() && !socket.destroyed) logProxyFailure(req, path, upgraded ? 'websocket-stream' : 'websocket-handshake', 'unknown', undefined, error);
      socket.destroy();
    });
    ws.once('open', () => {
      if (socket.destroyed || !current()) { ws.terminate(); socket.destroy(); return; }
      wss.handleUpgrade(req, socket, head, client => {
        upgraded = true;
        client.on('error', () => ws.terminate());
        client.on('close', () => ws.terminate());
        ws.on('close', () => client.close());
        ws.on('message', (frame, binary) => {
          if (!current() || client.bufferedAmount > 8 * maxBody) {
            client.close(); ws.close(); return;
          }
          if (!global || isBoundGlobalEvent(frame.toString(), runtime.binding?.id, runtime.cwd)) client.send(frame, { binary });
        });
      });
    });
  }

  let closing: Promise<void> | undefined;
  return { handle, upgrade, modeReceipt: runtime.handoff.modeReceipt, close() {
    closing ??= runtime.close().finally(() => {
      closed = true;
      wss.close();
    });
    return closing;
  } };
}

// Pinned stock global event shapes. Per-session streams stay receive-only and
// are already scoped by the exact URL. Unknown broadcast shapes fail closed.
function isBoundGlobalEvent(raw: string, id: string | undefined, cwd: string): boolean {
  if (!id) return false;
  try {
    const event = JSON.parse(raw);
    switch (event?.type) {
      case 'status.update': return event.status?.sessionId === id;
      case 'activity.update':
      case 'session.startup': return event.activity?.sessionId === id;
      case 'session.name': return event.sessionId === id;
      case 'session.created': return event.session?.id === id && event.session.cwd === cwd;
      case 'notifications.summary': return event.summary?.sessionId === id && event.summary.cwd === cwd;
      case 'sessions.unread': return event.sessionId === id && event.cwd === cwd;
      case 'models.changed':
      case 'machine.status': return true;
      default: return false;
    }
  } catch { return false; }
}

export type PiWebProxy = ReturnType<typeof createPiWebProxy>;
