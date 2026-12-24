import { useMatchingClient } from './pi-client';
import { getContainer } from '@cloudflare/containers';
import { z } from 'zod';
import { isPiWebEligible, isPiWebStopRequest, matchesPiWebGeneration, PI_WEB_FAILURE_HEADER, PI_WEB_GENERATION_HEADER, PI_WEB_ROOT, PiModeReceiptSchema, piWebAppPrefix, piWebSessionId } from '../container/pi-web';
import { PI_WEB_REQUEST_ID, piWebDiagnosticId, piWebDiagnosticKind, piWebDiagnosticOperation, piWebTransportEvidence } from '../container/pi-web-diagnostics';
import { authenticateRequest } from '../lib/access';
import { allowedAgents } from '../lib/agent-allowlist';
import { WS_RATE_LIMIT_MAX_CONNECTIONS, WS_RATE_LIMIT_TTL_SECONDS, WS_RATE_LIMIT_WINDOW_MS } from '../lib/constants';
import { forwardExisting, forwardPiWebRead, getContainerId, getPersonalPiSession } from '../lib/container-helpers';
import { isAllowedOrigin } from '../lib/cors-cache';
import { AppError } from '../lib/error-types';
import { createLogger } from '../lib/logger';
import { isSessionOidcMode } from '../lib/onboarding';
import { checkRateLimit } from '../lib/rate-limit-core';
import { D1SessionRepository } from '../lib/session-repository';
import { getEffectiveTier, isActiveTier, isEnterpriseMode } from '../lib/subscription';
import { maybeSynthesizeCsrfHeader } from '../lib/vault-view';
import { PiSurfaceSchema, type Env } from '../types';

const logger = createLogger('pi-web');
const CONTROL_BODY_LIMIT = 4096;
const PI_MODE_RECEIPT_HEADER = 'x-codeflare-pi-mode-receipt';
const PI_WEB_STOP_STAGE_HEADER = 'x-codeflare-pi-web-stop-stage';
const SwitchAttempt = z.object({ generation: z.number().int().positive(), requestId: z.uuid() }).strict();
const SwitchStatus = SwitchAttempt.partial({ requestId: true });
const StartSwitch = SwitchAttempt.extend({ target: PiSurfaceSchema });
const IntentBase = z.object({ generation: z.number().int().positive(), cwd: z.string().min(1).max(4096) }).strict();
const StartIntent = z.discriminatedUnion('action', [
  IntentBase.extend({ action: z.literal('new') }),
  IntentBase.extend({ action: z.literal('select'), id: z.string().regex(/^[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,126}[a-zA-Z0-9])?$/) }),
]);
const BrowserDiagnostic = z.object({ operation: z.enum(['navigation-load', 'navigation-save']), requestId: z.uuid() }).strict();
let browserLogMinute = -1;
let browserLogs = 0;

async function browserCorrelation(scope: string, owner: string, hint: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(['vibe-diagnostic-v1', owner, scope, hint]));
  const hex = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].slice(0, 16)
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Keep crypto failure local to diagnostics; never substitute the raw browser hint.
async function tryBrowserCorrelation(scope: string, owner: string, hint: string): Promise<string | undefined> {
  try { return await browserCorrelation(scope, owner, hint); }
  catch { return undefined; }
}

function reportBrowserDiagnostic(data: z.infer<typeof BrowserDiagnostic>): void {
  const minute = Math.floor(Date.now() / 60_000);
  if (minute !== browserLogMinute) { browserLogMinute = minute; browserLogs = 0; }
  if (browserLogs >= 60) return;
  browserLogs++;
  logger.warn('Pi Web browser failure', { ...data, hop: 'browser', kind: 'navigation-order', stage: 'request',
    cause: 'fetch-rejected', rootCause: 'unknown' });
}

const FORWARDED_HEADERS = [
  'Accept', 'Accept-Encoding', 'Accept-Language', 'Content-Type', 'Content-Length',
  'Range', 'If-Range', 'If-Match', 'If-None-Match', 'If-Modified-Since', 'If-Unmodified-Since',
  'Last-Event-ID', 'Origin',
] as const;
const WEBSOCKET_HEADERS = ['Sec-WebSocket-Key', 'Sec-WebSocket-Version', 'Sec-WebSocket-Protocol', 'Sec-WebSocket-Extensions'] as const;

function forwardHeaders(request: Request, url: URL, generation: number, upgrade: boolean): Headers {
  // Positive transport list: browser identity, proxy/CSRF headers and cookies never reach the host.
  const headers = new Headers();
  for (const name of upgrade ? [...FORWARDED_HEADERS, ...WEBSOCKET_HEADERS] : FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  if (upgrade) {
    headers.set('Upgrade', 'websocket');
    headers.set('Connection', 'Upgrade');
  }
  headers.set('Host', url.host);
  headers.set('X-Forwarded-Host', url.host);
  headers.set('X-Forwarded-Proto', url.protocol.slice(0, -1));
  headers.set(PI_WEB_GENERATION_HEADER, String(generation));
  return headers;
}

/** Read only our tiny control messages; the stock app body streams unchanged. */
async function readControlBody(request: Request): Promise<{ bytes: Uint8Array<ArrayBuffer>; value: unknown }> {
  if (!request.body) throw new AppError('INVALID_PI_SWITCH', 400, 'Missing Pi switch body');
  const reader = request.body.getReader();
  const buffer = new Uint8Array(CONTROL_BODY_LIMIT);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (length + value.byteLength > buffer.length) {
        void reader.cancel().catch(() => {});
        throw new AppError('PI_SWITCH_TOO_LARGE', 413, 'Pi switch body too large');
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
    const bytes = buffer.subarray(0, length);
    return { bytes, value: JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)) };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('INVALID_PI_SWITCH', 400, 'Invalid Pi switch body');
  } finally {
    reader.releaseLock();
  }
}

function scopedResponse(response: Response, url: URL, prefix: string): Response {
  const location = response.headers.get('Location');
  if (response.status >= 300 && response.status < 400 && location !== null) {
    let target: URL | undefined;
    try { target = new URL(location, url); } catch { /* Invalid upstream location. */ }
    if (!target || target.origin !== url.origin || target.username || target.password || !target.pathname.startsWith(prefix)) {
      return Response.json({ error: 'Invalid Pi web redirect' }, { status: 502 });
    }
  }
  const headers = new Headers(response.headers);
  for (const name of ['Set-Cookie', 'Set-Cookie2', 'Clear-Site-Data', 'Service-Worker-Allowed',
    'Access-Control-Allow-Origin', 'Access-Control-Allow-Credentials', 'CDN-Cache-Control', 'Cloudflare-CDN-Cache-Control',
    PI_MODE_RECEIPT_HEADER, PI_WEB_FAILURE_HEADER, PI_WEB_STOP_STAGE_HEADER, PI_WEB_REQUEST_ID]) headers.delete(name);
  if (response.webSocket) return new Response(null, { status: 101, headers, webSocket: response.webSocket });
  headers.set('Cache-Control', 'no-store');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

type StopFailure = 'timeout' | 'connection' | 'unclassified' | 'cancelled' | 'upstream-503'
  | 'worker-admission' | 'worker-forward' | 'container-not-ready' | 'container-authority' | 'container-port';

function reportStopFailure(response: Response, cause: StopFailure, dispatchMs: number | null, privateStage: string | null = null,
  requestId: string = crypto.randomUUID()): Response {
  const stage = privateStage === 'before-stock-dispatch' || privateStage === 'awaiting-stock-headers'
    || privateStage === 'after-stock-headers' ? privateStage : null;
  logger.warn('Pi Web Stop failed', { requestId, cause, hop: 'worker', kind: 'stop', operation: 'POST', status: response.status,
    stage: stage ?? (cause === 'worker-admission' ? 'admission' : cause === 'worker-forward' ? 'upstream-dispatch' : 'upstream-response'),
    dispatchMs, ...(['upstream-503', 'unclassified', 'worker-admission', 'worker-forward'].includes(cause) && { rootCause: 'unknown' }) });
  const headers = new Headers(response.headers);
  headers.set('X-Request-ID', requestId);
  headers.set('Cache-Control', 'no-store');
  // Production may sample out this invocation. Keep the same bounded
  // classification in DevTools without exposing the private Host headers.
  headers.set('Server-Timing', `pi-web-stop;desc="${cause}${stage ? `:${stage}` : ''}"${dispatchMs === null ? '' : `;dur=${dispatchMs}`}`);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const diagnosticPath = /^g\/[1-9][0-9]*\/a\/[a-f0-9-]{36}\/_diagnostic$/;
const reportedCauses = new Set(['timeout', 'connection', 'unclassified', 'cancelled',
  'container-not-ready', 'container-authority', 'container-port']);

/** Authenticated same-origin proxy; neither an app read nor an upgrade starts a container. */
export async function handlePiWebRequest(request: Request, env: Env): Promise<Response> {
  const pathname = new URL(request.url).pathname;
  const kind = piWebDiagnosticKind(pathname, request.method);
  const evidence: ProxyEvidence = { requestId: crypto.randomUUID(), stage: 'admission' };
  const response = await dispatchPiWebRequest(request, env, evidence);
  const sid = piWebSessionId(pathname);
  const path = sid && pathname.slice(`${PI_WEB_ROOT}/${sid}/`.length);
  if (response.status >= 400 && !request.signal.aborted && evidence.cause !== 'cancelled'
      && !(response.status === 503 && isPiWebStopRequest(pathname, request.method)) && !(path && diagnosticPath.test(path))) {
    logger.warn('Pi Web proxy failure', { hop: 'worker', kind,
      operation: piWebDiagnosticOperation(request.method), ...evidence, cause: evidence.cause ?? 'http-status', status: response.status,
      ...(!evidence.cause && { rootCause: 'unknown' }) });
  }
  return response;
}

type ProxyEvidence = { requestId: string; stage: string; cause?: string; transportCode?: string; dispatchMs?: number };

async function dispatchPiWebRequest(request: Request, env: Env, evidence: ProxyEvidence): Promise<Response> {
  const url = new URL(request.url);
  const sessionId = piWebSessionId(url.pathname);
  if (!sessionId) return Response.json({ error: 'Pi web route not found' }, { status: 404 });
  const prefix = `${PI_WEB_ROOT}/${sessionId}/`;
  const path = url.pathname.slice(prefix.length);
  const upgrade = request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
  const passive = request.method === 'GET' || request.method === 'HEAD';
  const origin = request.headers.get('Origin');
  const site = request.headers.get('Sec-Fetch-Site');
  if ((site && site !== 'same-origin' && site !== 'none')
    || (origin === null ? !passive || upgrade : origin !== url.origin || !await isAllowedOrigin(origin, env))) {
    return Response.json({ error: 'Pi web requires the same origin' }, { status: 403 });
  }
  if ((!passive && !['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method))
    || (request.headers.has('Upgrade') && (!upgrade || request.method !== 'GET'))) {
    return Response.json({ error: 'Unsupported Pi web method' }, { status: 405 });
  }

  let stop = false;
  let stopDispatchStartedAt: number | undefined;
  try {
    const startedAt = performance.now();
    // The stock app does not set Codeflare's request marker. Synthesize it
    // only after exact Origin validation, preserving any submitted CSRF token.
    const authenticatedRequest = maybeSynthesizeCsrfHeader(request, origin !== null);
    const { user, bucketName } = await authenticateRequest(authenticatedRequest, env);
    stop = isPiWebStopRequest(url.pathname, request.method);
    const authenticatedAt = performance.now();
    if (isSessionOidcMode(env) && !isEnterpriseMode(env)
      && !isActiveTier(getEffectiveTier(user.subscriptionTier, user.accessTier, user.billingStatus, user.billingPeriodEnd, env))) {
      return Response.json({ error: 'Access denied' }, { status: 403 });
    }
    const repository = new D1SessionRepository(env.USAGE_DB);
    const session = await repository.getSession(bucketName, sessionId);
    if (!session) return Response.json({ error: 'Session not found' }, { status: 404 });
    if (session.boundaryActivityId || !isPiWebEligible(session) || !(await allowedAgents(env)).includes('pi')) {
      return Response.json({ error: 'Pi web requires an ordinary Pi Terminal workspace' }, { status: 403 });
    }
    const generation = session.lifecycleGeneration;
    if (session.lifecycleState !== 'running' || session.terminationIntentId || !Number.isSafeInteger(generation) || generation < 1) {
      return Response.json({ error: 'Pi web session is not running' }, { status: 409 });
    }

    if (!matchesPiWebGeneration(url.pathname, sessionId, generation)) {
      return Response.json({ error: 'Pi web generation changed' }, { status: 409 });
    }
    if (diagnosticPath.test(path)) {
      if (request.method !== 'POST' || upgrade || url.search) return new Response(null, { status: 405 });
      const report = BrowserDiagnostic.safeParse((await readControlBody(authenticatedRequest)).value);
      if (!report.success) return new Response(null, { status: 400 });
      const scope = url.pathname.slice(0, -'_diagnostic'.length);
      const requestId = await tryBrowserCorrelation(scope, bucketName, report.data.requestId);
      if (requestId) reportBrowserDiagnostic({ operation: report.data.operation, requestId });
      return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    }
    let controlBody: Uint8Array<ArrayBuffer> | undefined;
    const intent = /^g\/[1-9][0-9]*\/a\/[a-f0-9-]{36}\/_intent$/.test(path);
    const control = path === '_switch' || path === '_cancel' || intent;
    if (control) {
      if (upgrade || (request.method !== 'POST' && !(request.method === 'GET' && path === '_switch'))) {
        return Response.json({ error: 'Unsupported Pi switch method' }, { status: 405 });
      }
      let attempt;
      if (request.method === 'GET') {
        const [generations, ids] = [url.searchParams.getAll('generation'), url.searchParams.getAll('requestId')];
        const value = generations[0];
        attempt = SwitchStatus.safeParse({
          generation: generations.length === 1 && /^[1-9][0-9]*$/.test(value) ? Number(value) : undefined,
          requestId: ids.length > 1 ? null : ids[0],
        });
      } else {
        const { bytes, value } = await readControlBody(authenticatedRequest);
        controlBody = bytes;
        attempt = (intent ? StartIntent : path === '_switch' ? StartSwitch : SwitchAttempt).safeParse(value);
      }
      if (!attempt.success) return Response.json({ error: 'Invalid Pi switch request' }, { status: 400 });
      if (attempt.data.generation !== generation) return Response.json({ error: 'Pi web generation changed' }, { status: 409 });
    }

    const container = getContainer(env.CONTAINER, getContainerId(bucketName, sessionId));
    const eligibilityCheckedAt = performance.now();
    const owner = { bucket: bucketName, sessionId, email: user.email };
    const appRead = passive && !control && !upgrade;
    if (!appRead) {
      const ordinary = await getPersonalPiSession(container, owner, true);
      if (ordinary.generation !== generation) return Response.json({ error: 'Pi web generation changed' }, { status: 409 });
    }

    if (upgrade && env.STRESS_TEST_MODE !== 'active') {
      const rate = await checkRateLimit({ kv: env.KV, key: `ws-connect:${user.email}`, limit: WS_RATE_LIMIT_MAX_CONNECTIONS,
        windowMs: WS_RATE_LIMIT_WINDOW_MS, ttlSeconds: WS_RATE_LIMIT_TTL_SECONDS });
      if (!rate.allowed) return new Response(null, { status: 429, headers: { 'Retry-After': String(rate.retryAfterSec) } });
    }

    const headers = forwardHeaders(authenticatedRequest, url, generation, upgrade);
    if (path === '_switch' && request.method === 'GET' && request.headers.get('Prefer') === 'wait=2') {
      headers.set('Prefer', 'wait=2');
    }
    const scopedNavigation = /^(g\/[1-9][0-9]*\/a\/[a-f0-9-]{36}\/)api\/machines\/[^/]+\/navigation\/projects(?:\/|$)/.exec(path);
    const hint = scopedNavigation && piWebDiagnosticId(request.headers.get(PI_WEB_REQUEST_ID));
    if (scopedNavigation && hint) {
      evidence.requestId = await tryBrowserCorrelation(prefix + scopedNavigation[1], bucketName, hint) ?? evidence.requestId;
    }
    headers.set(PI_WEB_REQUEST_ID, evidence.requestId);
    // Control reads consumed the original stream; rebuild with exactly those bytes.
    if (controlBody) headers.delete('Content-Length');
    const forwarded = controlBody
      ? new Request(url, { method: request.method, headers, body: controlBody, redirect: 'manual', signal: request.signal })
      : new Request(authenticatedRequest, { headers, redirect: 'manual' });
    // 101 responses require native Stub.fetch rather than DO RPC serialization.
    const dispatchStartedAt = performance.now();
    if (stop) stopDispatchStartedAt = dispatchStartedAt;
    evidence.stage = 'upstream-dispatch';
    const response = appRead ? await forwardPiWebRead(container, forwarded, { ...owner, generation })
      : upgrade ? await container.fetch(forwarded) : await forwardExisting(container, forwarded);
    const headersReceivedAt = performance.now();
    evidence.stage = 'upstream-response';
    evidence.dispatchMs = Math.round(headersReceivedAt - dispatchStartedAt);
    const upstreamCause = response.headers.get(PI_WEB_FAILURE_HEADER);
    if (upstreamCause && reportedCauses.has(upstreamCause)) evidence.cause = upstreamCause;
    if (path === '_switch' && request.method === 'GET' && response.ok) {
      const header = response.headers.get(PI_MODE_RECEIPT_HEADER);
      if (header && header.length <= 128) {
        let value: unknown;
        try { value = JSON.parse(header); } catch { /* Ignore invalid private receipts. */ }
        const receipt = PiModeReceiptSchema.safeParse(value);
        // Publish the confirmed mode before announcing it to the browser. The
        // monitor and normal Stop still reconcile when no browser is watching.
        if (receipt.success && receipt.data.generation === generation) {
          const { sequence, surface } = receipt.data;
          const observedSequence = session.piSurfaceReceiptSequence ?? 0;
          if (sequence < observedSequence || (sequence === observedSequence && session.effectivePiSurface !== surface)) {
            void response.body?.cancel().catch(() => {});
            return Response.json({ error: 'Pi web generation or mode changed' }, { status: 409 });
          }
          const recorded = sequence > observedSequence
            && await repository.recordPiSurface(bucketName, sessionId, generation, sequence, surface);
          if (!recorded) {
            // Recheck after the Host response even for a duplicate receipt:
            // the generation or mode may have changed while it was in flight.
            const latest = await repository.getSession(bucketName, sessionId);
            if (latest?.lifecycleGeneration !== generation || latest.lifecycleState !== 'running'
              || latest.terminationIntentId || latest.boundaryActivityId
              || latest.piSurfaceReceiptSequence !== sequence || latest.effectivePiSurface !== surface) {
              void response.body?.cancel().catch(() => {});
              return Response.json({ error: 'Pi web generation or mode changed' }, { status: 409 });
            }
          }
        }
      }
    }
    const appPrefix = piWebAppPrefix(sessionId, generation);
    const scoped = scopedResponse(response, url, control ? prefix : appPrefix);
    if (scoped.status === 502 && response.status !== 502) {
      evidence.stage = 'redirect-validation';
      evidence.cause = 'invalid-upstream-redirect';
    }
    if (stop && scoped.status === 503) {
      const cause = evidence.cause;
      return reportStopFailure(scoped,
        cause === 'timeout' || cause === 'connection' || cause === 'unclassified' || cause === 'cancelled'
          || cause === 'container-not-ready' || cause === 'container-authority' || cause === 'container-port' ? cause : 'upstream-503',
        evidence.dispatchMs, response.headers.get(PI_WEB_STOP_STAGE_HEADER), evidence.requestId);
    }
    if (!control && !upgrade && request.method === 'GET' && scoped.ok) {
      const appPath = url.pathname.slice(appPrefix.length).replace(/^a\/[a-f0-9-]{36}\//, '');
      const kind = !appPath ? 'document' : appPath.endsWith('/transcript-snapshot') ? 'snapshot'
        : appPath.startsWith('assets/') ? 'asset' : 'metadata';
      // Always measure navigation; sample the higher-volume stock subrequests.
      if (kind === 'document' || Math.random() < 0.25) {
        logger.info('Pi Web proxy timing', {
          kind,
          authMs: Math.round(authenticatedAt - startedAt),
          eligibilityMs: Math.round(eligibilityCheckedAt - authenticatedAt),
          dispatchMs: Math.round(headersReceivedAt - dispatchStartedAt),
        });
      }
      if (kind === 'document') return useMatchingClient(scoped, url, env);
    }
    return scoped;
  } catch (error) {
    const response = error instanceof AppError ? Response.json(error.toJSON(), { status: error.statusCode })
      : Response.json({ error: 'Pi web unavailable' }, { status: 503 });
    if (stop && response.status === 503) {
      return stopDispatchStartedAt === undefined ? reportStopFailure(response, 'worker-admission', null, null, evidence.requestId)
        : reportStopFailure(response, 'worker-forward', Math.round(performance.now() - stopDispatchStartedAt), null, evidence.requestId);
    }
    if (!(error instanceof AppError)) Object.assign(evidence, piWebTransportEvidence(error));
    return response;
  }
}
