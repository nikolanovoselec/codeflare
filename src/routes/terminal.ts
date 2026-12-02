/**
 * Terminal routes — dual responsibility by design.
 *
 * AUTH: WebSocket authentication for terminal connections.
 * See also: src/index.ts (WebSocket upgrade intercept), src/middleware/auth.ts (HTTP auth)
 *
 * 1. **WebSocket intercept** (`validateWebSocketRoute` + `handleWebSocketUpgrade`):
 *    Called from `src/index.ts` BEFORE the Hono router because Hono cannot
 *    handle WebSocket upgrade requests. These functions perform their
 *    own authentication by calling `authenticateRequest()` directly.
 *
 * 2. **Hono status route** (`GET /api/terminal/:sessionId/status`):
 *    Served through the normal Hono middleware chain with `authMiddleware`.
 *
 * Both paths live here because they are terminal-related concerns. Splitting
 * them into separate files would add indirection for no structural benefit.
 */
import { Hono } from 'hono';
import { isPiWebEligible } from '../container/pi-web';
import { getContainer } from '@cloudflare/containers';
import { resolveTerminalMode, type Env, type Session } from '../types';
import { D1SessionRepository } from '../lib/session-repository';
import { SESSION_ID_PATTERN, REQUEST_ID_LENGTH, REQUEST_ID_PATTERN, WS_RATE_LIMIT_WINDOW_MS, WS_RATE_LIMIT_MAX_CONNECTIONS, WS_RATE_LIMIT_TTL_SECONDS, CONTAINER_WS_FORWARD_TIMEOUT_MS } from '../lib/constants';
import { checkRateLimit } from '../lib/rate-limit-core';
import { authMiddleware, AuthVariables } from '../middleware/auth';
import { warnStressTestBypass } from '../middleware/rate-limit';
import { getContainerId, safeCheckContainerHealth, forwardExisting } from '../lib/container-helpers';
import { authenticateRequest, requireOperatorHumanContext } from '../lib/access';
import { isSaasModeActive } from '../lib/onboarding';
import { isActiveUser } from '../lib/access-tier';
import { getEffectiveTier, isEnterpriseMode } from '../lib/subscription';
import { createLogger } from '../lib/logger';
import { getContainerSessionsCB } from '../lib/circuit-breakers';
import { isAllowedOrigin } from '../lib/cors-cache';
import { AuthError, ForbiddenError, NotFoundError, toError, toErrorMessage } from '../lib/error-types';

const logger = createLogger('terminal');

export function isTerminalIdAllowed(session: Pick<Session, 'terminalMode'>, terminalId: string): boolean {
  return /^[1-6]$/.test(terminalId)
    && (resolveTerminalMode(session.terminalMode) === 'classic' || terminalId === '1');
}

/**
 * Result of WebSocket routing validation
 */
interface WebSocketRouteResult {
  /** Whether the request matches a WebSocket terminal route */
  isWebSocketRoute: boolean;
  /** The full session ID including terminal suffix (e.g., "abc123-1") */
  fullSessionId?: string;
  /** The base session ID without terminal suffix */
  baseSessionId?: string;
  /** Structurally valid outer terminal ID (1 through 6) */
  terminalId?: string;
  /** Error response if validation failed */
  errorResponse?: Response;
}

/**
 * Validate and parse a WebSocket terminal route
 * This extracts the routing logic from index.ts to keep it modular
 *
 * @param request - The incoming request
 * @param env - Environment bindings
 * @returns Routing result with validation status
 */
export function validateWebSocketRoute(request: Request): WebSocketRouteResult {
  const url = new URL(request.url);

  // Check if this matches the WebSocket terminal route pattern
  const wsMatch = url.pathname.match(/^\/api\/terminal\/([^/]+)\/ws$/);
  const upgradeHeader = request.headers.get('Upgrade');

  // Not a WebSocket terminal route
  if (!wsMatch || upgradeHeader?.toLowerCase() !== 'websocket') {
    return { isWebSocketRoute: false };
  }

  const fullSessionId = wsMatch[1];

  // Parse the full classic route range. Herdr's ID-1 restriction is authorized
  // only after authentication and persisted session lookup below.
  const compoundMatch = fullSessionId.match(/^(.+)-([1-6])$/);
  const baseSessionId = compoundMatch?.[1] ?? '';
  const terminalId = compoundMatch?.[2] ?? '';

  // Validate the required compound shape and base session identity.
  if (!compoundMatch || !SESSION_ID_PATTERN.test(baseSessionId)) {
    return {
      isWebSocketRoute: true,
      errorResponse: new Response(JSON.stringify({ error: 'Invalid session ID format', code: 'INVALID_SESSION' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      })
    };
  }

  return {
    isWebSocketRoute: true,
    fullSessionId,
    baseSessionId,
    terminalId,
  };
}

/**
 * Handle WebSocket upgrade for terminal connections
 * This must be called from index.ts BEFORE Hono because Hono doesn't handle WebSocket upgrades correctly
 *
 * @param request - The incoming request
 * @param env - Environment bindings
 * @param ctx - Execution context
 * @param routeResult - Pre-validated routing result
 * @returns WebSocket upgrade response or error response
 */
export async function handleWebSocketUpgrade(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  routeResult: WebSocketRouteResult
): Promise<Response> {
  // Extract or generate X-Request-ID for tracing
  const clientRequestId = request.headers.get('X-Request-ID');
  const requestId = (clientRequestId && REQUEST_ID_PATTERN.test(clientRequestId))
    ? clientRequestId
    : crypto.randomUUID().slice(0, REQUEST_ID_LENGTH);

  const { fullSessionId, baseSessionId, terminalId } = routeResult;

  if (!fullSessionId || !baseSessionId || !terminalId) {
    return new Response(JSON.stringify({ error: 'Invalid routing result', code: 'INVALID_ROUTING' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'X-Request-ID': requestId }
    });
  }

  const jsonHeaders: Record<string, string> = { 'Content-Type': 'application/json', 'X-Request-ID': requestId };

  const incomingUrl = new URL(request.url);
  const attachmentGenerations = incomingUrl.searchParams.getAll('attachGeneration');
  const attachOnly = attachmentGenerations.length !== 0;
  const attachGeneration = attachmentGenerations.length === 1 && /^[1-9][0-9]*$/.test(attachmentGenerations[0] ?? '')
    ? Number(attachmentGenerations[0]) : NaN;
  if (attachOnly && request.headers.get('Origin') !== incomingUrl.origin) {
    return new Response('Same origin required for IDE attachment', { status: 403, headers: jsonHeaders });
  }

  // Browser clients send Sec-WebSocket-Key + Sec-Fetch-Mode; require Origin for these (FIX-16).
  // CLI clients (e.g., websocat, wscat) don't send Sec-Fetch-Mode — intentionally allowed without Origin.
  const isBrowserClient = !!request.headers.get('Sec-WebSocket-Key') &&
                          !!request.headers.get('Sec-Fetch-Mode');
  if (isBrowserClient && !request.headers.get('Origin')) {
    return new Response('Origin header required for browser WebSocket connections', {
      status: 403,
      headers: jsonHeaders,
    });
  }

  // Validate Origin header for WebSocket upgrade (S5-14)
  const origin = request.headers.get('Origin');
  if (origin) {
    const originAllowed = await isAllowedOrigin(origin, env);
    if (!originAllowed) {
      logger.warn('WebSocket upgrade rejected: origin not allowed', { origin });
      return new Response(JSON.stringify({ error: 'Origin not allowed', code: 'ORIGIN_NOT_ALLOWED' }), {
        status: 403,
        headers: jsonHeaders,
      });
    }
  }

  try {
    // Authenticate user (shared logic with authMiddleware)
    let user;
    let bucketName;
    try {
      ({ user, bucketName } = await authenticateRequest(request, env));
    } catch (err) {
      if (err instanceof AuthError) {
        return new Response(JSON.stringify({ error: err.message, code: 'AUTH_FAILED' }), { status: 401, headers: jsonHeaders });
      }
      if (err instanceof ForbiddenError) {
        return new Response(JSON.stringify({ error: err.message, code: 'FORBIDDEN' }), { status: 403, headers: jsonHeaders });
      }
      throw err;
    }

    // SaaS mode: enforce access tier on WebSocket connections (mirrors requireActiveUser)
    // CF-006: Use getEffectiveTier with all args instead of raw field read
    const effectiveTier = getEffectiveTier(user.subscriptionTier, user.accessTier, user.billingStatus, user.billingPeriodEnd, env);
    if (isSaasModeActive(env.SAAS_MODE) && !isActiveUser(effectiveTier)) {
      const code = effectiveTier === 'blocked' ? 'BLOCKED' : 'PENDING';
      return new Response(JSON.stringify({ error: 'Access denied', code }), { status: 403, headers: jsonHeaders });
    }

    const containerId = getContainerId(bucketName, baseSessionId);

    logger.info('User authenticated for WebSocket', { email: user.email, containerId, terminalId });

    // Validate session from the owner-scoped D1 authority.
    const repository = new D1SessionRepository(env.USAGE_DB);
    const session = await repository.getSession(bucketName, baseSessionId);

    if (!session) {
      return new Response(JSON.stringify({ error: 'Session not found', code: 'SESSION_NOT_FOUND' }), {
        status: 404,
        headers: jsonHeaders,
      });
    }

    if (attachOnly && (!Number.isSafeInteger(attachGeneration) || attachGeneration !== session.lifecycleGeneration
      || terminalId !== '1' || session.lifecycleState !== 'running' || session.terminationIntentId
      || session.boundaryActivityId || !isPiWebEligible(session))) {
      return new Response('Running Code terminal unavailable', { status: 409, headers: jsonHeaders });
    }

    if (!isTerminalIdAllowed(session, terminalId)) {
      return new Response(JSON.stringify({ error: 'Herdr sessions expose terminal 1 only', code: 'INVALID_TERMINAL' }), {
        status: 400,
        headers: jsonHeaders,
      });
    }

    // Only the owner-scoped D1 lifecycle can confirm a stop. The SDK may
    // transiently report stopped while the same session's process is alive.
    if (session.lifecycleState === 'stopping' || session.lifecycleState === 'stopped') {
      const pair = new WebSocketPair();
      pair[1].accept();
      pair[1].close(4503, 'container-stopped');
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    // Container is up but may still be initializing: port 8080 binds at
    // ~1.5s while the entrypoint continues R2 sync + .bashrc autostart
    // writes (~10s). The host server gates /terminal WS upgrades on a
    // `terminalServiceReady` flag during this window; reconnects that
    // land before the flag flips would spawn fresh PTYs against pre-sync
    // state (bare bash, no agent autostart) — see PR #365.
    //
    // Probe the existing runtime without SDK auto-start before spending the
    // rate-limit budget. A missing process remains retryable, never definitive.
    const container = getContainer(env.CONTAINER, containerId);
    const warmProbe = await safeCheckContainerHealth(container, containerId);
    if (!warmProbe.healthy || warmProbe.data?.terminalServiceReady === false) {
      logger.info('Rejecting WS upgrade: container not ready', {
        email: user.email,
        containerId,
        containerStatus: warmProbe.status,
      });
      const pair = new WebSocketPair();
      pair[1].accept();
      pair[1].close(1013, 'container-warming-up');
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    if (env.STRESS_TEST_MODE === 'active') {
      warnStressTestBypass();
    } else {
      // WebSocket connection rate limiting: 30 connections/min per user (FIX-21)
      // Runs AFTER D1 stop and SDK readiness gates so failed reconnects to a
      // hibernated container do not count against the limit.
      // Fail-open on KV errors via shared rate-limit-core (AD35).
      const wsRateResult = await checkRateLimit({
        kv: env.KV,
        key: `ws-connect:${user.email}`,
        limit: WS_RATE_LIMIT_MAX_CONNECTIONS,
        windowMs: WS_RATE_LIMIT_WINDOW_MS,
        ttlSeconds: WS_RATE_LIMIT_TTL_SECONDS,
      });

      if (!wsRateResult.allowed) {
        logger.warn('WebSocket rate limit exceeded', { email: user.email, count: wsRateResult.count });
        return new Response(null, {
          status: 429,
          headers: { ...jsonHeaders, 'Retry-After': String(wsRateResult.retryAfterSec) },
          webSocket: undefined,
        });
      }
    }

    // A warm reconnect carries fresh browser authority even when Start is not
    // called. Refresh only after owner/lifecycle/readiness/rate-limit gates;
    // the parent RPC retains immutable-principal and generation enforcement.
    if (isEnterpriseMode(env)) {
      const parent = container as unknown as {
        bindReviewHuman(input: Awaited<ReturnType<typeof requireOperatorHumanContext>> & {
          bucket: string; sessionId: string; generation: number;
        } | null, expected?: { bucket: string; sessionId: string; email: string; generation: number }): Promise<void>;
      };
      let stage: 'human-context' | 'parent-bind' = 'human-context';
      try {
        const human = await requireOperatorHumanContext(request, env, user.email);
        stage = 'parent-bind';
        await parent.bindReviewHuman({ ...human, bucket: bucketName,
          sessionId: baseSessionId, generation: session.lifecycleGeneration });
      } catch (error) {
        // Ordinary terminal access remains independent of optional native
        // provider permission. Revoke credentials, never the session principal.
        try { await parent.bindReviewHuman(null, { bucket: bucketName, sessionId: baseSessionId,
          email: user.email, generation: session.lifecycleGeneration }); } catch {
          logger.warn('Native Pi human authority revocation unavailable on terminal reconnect');
          const pair = new WebSocketPair();
          pair[1].accept();
          pair[1].close(1011, 'Session authority unavailable');
          return new Response(null, { status: 101, webSocket: pair[0] });
        }
        const reason = stage === 'parent-bind' && error instanceof Error
          ? error.message === 'Session human mismatch' ? 'principal-mismatch'
            : error.message === 'Session is shutting down' ? 'shutdown' : 'unclassified'
          : 'unclassified';
        logger.warn('Native Pi human authority unavailable on terminal reconnect', { stage, reason });
      }
    }

    // Update last accessed timestamp (don't await)
    // Re-read session inside waitUntil to avoid stale read-modify-write race (FIX-23)
    ctx.waitUntil(repository.updateMutable(bucketName, baseSessionId, {
      lastAccessedAt: new Date().toISOString(),
    }).catch(err => logger.warn('Failed to update lastAccessedAt', { error: toErrorMessage(err) })));

    // (container already resolved above for the warming-up /health probe)

    // Build terminal WebSocket URL
    const terminalUrl = new URL(request.url);
    terminalUrl.pathname = '/terminal';
    terminalUrl.searchParams.set('session', fullSessionId);  // Pass full compound ID to container
    terminalUrl.searchParams.set('name', session.name);
    terminalUrl.searchParams.set('terminalId', terminalId);
    // Forward manual flag so container can skip .bashrc autostart for user-created tabs
    if (attachOnly) terminalUrl.searchParams.delete('manual');
    else if (incomingUrl.searchParams.get('manual') === '1') {
      terminalUrl.searchParams.set('manual', '1');
    }

    logger.info('Forwarding WebSocket to container', { pathname: terminalUrl.pathname, search: terminalUrl.search });

    // Forward WebSocket request directly to container, bounded by a timeout.
    // Using the original request preserves WebSocket upgrade headers. A healthy
    // container answers the upgrade in <1s (warming-up containers are already
    // short-circuited above with a 1013 close), but a hung/unreachable container
    // leaves this await pending for tens of seconds (~34s observed in prod) while
    // the browser silently drops the connection ("WebSocket is closed before the
    // connection is established"). Race a timeout so the client fails fast with the
    // same retryable 1013 the warming-up path uses, letting its reconnect backoff
    // recover once the container is reachable again instead of freezing.
    // A dead container REJECTS the forward ('Network connection lost.') rather
    // than hanging, and the race above only covers the hang. An unhandled reject
    // falls through to the generic 500 handler below, and a handshake answered by
    // anything other than a 101 reaches the browser as an abnormal closure
    // (1006) — which is in the client's retryable set but never opens a socket,
    // so its backoff stays pinned at the 500ms base and the tab reconnects ~1/s
    // indefinitely. Observed in prod: a destroyed session whose persisted-state
    // gate could not complete drew ~1 upgrade/second for 20+ minutes. Map the reject onto the same
    // retryable 1013 the timeout uses, so the client's existing backoff runs.
    const TIMED_OUT = Symbol('container-ws-forward-timeout');
    const FORWARD_FAILED = Symbol('container-ws-forward-failed');
    let forwardError: unknown;
    let forwardTimer: ReturnType<typeof setTimeout> | undefined;
    const response = await Promise.race([
      // Native DO fetch transports a 101 WebSocket response; an RPC method
      // returning that response fails serialization before it reaches the Worker.
      container.fetch(new Request(terminalUrl.toString(), request)).catch((err: unknown) => {
        forwardError = err;
        return FORWARD_FAILED;
      }),
      new Promise<typeof TIMED_OUT>((resolve) => {
        forwardTimer = setTimeout(() => resolve(TIMED_OUT), CONTAINER_WS_FORWARD_TIMEOUT_MS);
      }),
    ]);
    if (forwardTimer !== undefined) clearTimeout(forwardTimer);

    // Narrow on the Response side, not the symbols: a Symbol() bound inside a
    // function widens to plain `symbol`, so both sentinels collapse into one type
    // and an equality check narrows nothing. instanceof does, and the sentinels
    // still distinguish the two reasons below.
    if (!(response instanceof Response)) {
      logger.warn('Container WS forward failed — returning retryable close', {
        fullSessionId,
        terminalId,
        containerId,
        timeoutMs: CONTAINER_WS_FORWARD_TIMEOUT_MS,
        reason: response === TIMED_OUT ? 'timeout' : 'rejected',
        error: response === FORWARD_FAILED ? toErrorMessage(forwardError) : undefined,
      });
      const pair = new WebSocketPair();
      pair[1].accept();
      pair[1].close(1013, 'container-unreachable');
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    if (response.status === 503) {
      const pair = new WebSocketPair();
      pair[1].accept();
      pair[1].close(1013, 'container-unreachable');
      return new Response(null, { status: 101, webSocket: pair[0] });
    }

    logger.info('Container WebSocket response', {
      status: response.status,
      fullSessionId,
      terminalId,
      containerId,
    });
    return response;
  } catch (err) {
    logger.error('WebSocket upgrade error', toError(err));
    // Don't expose internal error details to client
    return new Response(JSON.stringify({
      error: 'WebSocket connection failed',
      code: 'WS_CONNECTION_FAILED',
    }), {
      status: 500,
      headers: jsonHeaders,
    });
  }
}

const app = new Hono<{ Bindings: Env; Variables: AuthVariables & { requestId: string } }>();

// Use shared auth middleware
app.use('*', authMiddleware);

/**
 * GET /api/terminal/:sessionId/status
 * Get terminal connection status for a session
 *
 * Uses :sessionId (not :id) because the path /api/terminal/:sessionId/status
 * refers to a terminal's session, not the terminal resource itself
 */
app.get('/:sessionId/status', async (c) => {
  const bucketName = c.get('bucketName');
  const sessionId = c.req.param('sessionId');

  if (!SESSION_ID_PATTERN.test(sessionId)) {
    return c.json({ error: 'Invalid session ID format', code: 'INVALID_SESSION' }, 400);
  }

  // Validate session from D1 authority.
  const session = await new D1SessionRepository(c.env.USAGE_DB).getSession(bucketName, sessionId);

  if (!session) {
    throw new NotFoundError('Session');
  }

  // Check container status
  try {
    const containerId = getContainerId(bucketName, sessionId);
    const container = getContainer(c.env.CONTAINER, containerId);

    // Check terminal server health (runs on default port 8080)
    // Uses safeCheckContainerHealth to avoid auto-starting stopped containers
    const healthResult = await safeCheckContainerHealth(container, containerId);

    if (!healthResult.healthy) {
      return c.json({
        session,
        containerRunning: false,
        terminalServerReady: false,
      });
    }

    // Only fetch sessions if the existing container is healthy; never auto-start.
    let ptyActive = false;
    try {
      const sessionsResponse = await getContainerSessionsCB(containerId).execute(() =>
        forwardExisting(container, new Request('http://container/sessions', { method: 'GET' }))
      );

      if (sessionsResponse.ok) {
        const data = (await sessionsResponse.json()) as {
          sessions: { id: string }[];
        };
        ptyActive = data.sessions.some((s) => s.id === sessionId);
      }
    } catch {
      // Sessions fetch failed, but container is healthy
    }

    return c.json({
      session,
      containerRunning: true,
      terminalServerReady: true,
      ptyActive,
      wsUrl: `/api/terminal/${sessionId}/ws`,
    });
  } catch (_err) {
    // Container not running
    return c.json({
      session,
      containerRunning: false,
      terminalServerReady: false,
      ptyActive: false,
      wsUrl: `/api/terminal/${sessionId}/ws`,
    });
  }
});

export default app;
