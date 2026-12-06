/**
 * Vault routes - proxy from the Worker to the in-container SilverBullet
 * server that hosts the persistent vault at /home/user/Vault.
 *
 * Two responsibilities, mirroring src/routes/terminal.ts:
 *
 *   1. **Request intercept** (`validateVaultRoute` + `handleVaultRequest`):
 *      Called from `src/index.ts` BEFORE the Hono router so we can pass
 *      WebSocket upgrade requests through (Hono cannot handle them) and
 *      so that a path like `/api/vault/:sid/index.html` reaches the
 *      static file handler in SilverBullet instead of being rejected as
 *      "no Hono route matched".
 *
 *   2. **Hono status route** (`GET /api/vault/:sessionId/status`):
 *      Served through normal middleware (`authMiddleware`); returns a
 *      thin JSON blob describing whether SilverBullet is reachable.
 *
 * Auth chain is identical to terminal:
 *   authenticateRequest → origin allowlist → tier check → rate limit
 *   → session ownership → container health → container.fetch.
 *
 * Implements REQ-MEMORY-103.
 */
import { Hono } from 'hono';
import { getContainer } from '@cloudflare/containers';
import type { Env } from '../../types';
import { D1SessionRepository } from '../../lib/session-repository';
import {
  SESSION_ID_PATTERN,
  REQUEST_ID_LENGTH,
  REQUEST_ID_PATTERN,
  WS_RATE_LIMIT_WINDOW_MS,
  WS_RATE_LIMIT_MAX_CONNECTIONS,
  WS_RATE_LIMIT_TTL_SECONDS,
} from '../../lib/constants';
import { checkRateLimit } from '../../lib/rate-limit-core';
import { authMiddleware, AuthVariables } from '../../middleware/auth';
import { getContainerId, safeCheckContainerHealth, forwardExisting } from '../../lib/container-helpers';
import { createLogger } from '../../lib/logger';
import { NotFoundError, toError, toErrorMessage } from '../../lib/error-types';
import {
  maybeIssueCsrfCookie,
  isServiceWorkerRegistration,
  isServiceWorkerContextFetch,
  injectVaultEncryptionConfig,
  injectVaultBootstrapHopHtml,
  hasVaultBootstrapCookie,
  readVaultSidCookie,
  filterVaultFsListing,
  isAgentMemoryVaultPath,
  isFilteredVaultMutation,
  getVaultPrewarmRedirectSearch,
  rewriteVaultHtmlResponse,
} from '../../lib/vault-view';
import { VAULT_NATIVE_SERVICE_WORKER_JS } from './native-sw';
import { getVaultEncryptionKey } from './crypto';
import { getVaultBucketToken } from '../../lib/vault-bucket-token';
import { isBucketMigrating } from '../../lib/r2-migration';
import { validateVaultRoute, VaultRouteResult } from './validation';
import {
  checkVaultOrigin,
  authenticateVaultRequest,
  assertActiveTier,
} from './auth';
import { assertSessionOwnership } from './access';

// Re-export the route-parsing boundary so existing importers - notably
// src/index.ts and src/__tests__/routes/vault.test.ts - keep their
// `from '../../routes/vault'` paths working unchanged after the CF-024a split.
export { validateVaultRoute };
export type { VaultRouteResult };

// Re-export the HTML/JS-rewriting + SW-shim surface (now living in
// src/lib/vault-view.ts after the CF-002 split) so existing importers - notably
// src/__tests__/routes/vault.test.ts and src/index.ts - keep their
// `from '../../routes/vault'` paths working unchanged.
export {
  maybeSynthesizeCsrfHeader,
  maybeIssueCsrfCookie,
  isServiceWorkerRegistration,
  isServiceWorkerContextFetch,
  injectVaultEncryptionConfig,
  hasVaultBootstrapCookie,
  filterVaultFsListing,
  inferOriginValidated,
  rewriteVaultBaseHref,
  rewriteVaultHtmlResponse,
  VAULT_BOOTSTRAP_COOKIE,
} from '../../lib/vault-view';
export {
  VAULT_NATIVE_SERVICE_WORKER_JS,
  VAULT_NATIVE_SW_VERBATIM,
  VAULT_NATIVE_SW_SHA256,
  graftVaultKeyRecovery,
} from './native-sw';

const logger = createLogger('vault');

/**
 * Forward a vault HTTP or WebSocket request to the in-container
 * SilverBullet server.
 *
 * Auth + rate limit chain is the same as `handleWebSocketUpgrade` in
 * terminal.ts. WebSocket upgrades share the same per-user rate-limit
 * key (`ws-connect:<email>`) - a vault edit session is the same kind
 * of long-lived browser WS as a terminal session and we do not want a
 * tab-spam attack to find a separate budget here.
 */

/**
 * REQ-VAULT-024 AC7: the bootstrap-hop is a one-time, GET-only page. Any other
 * method (or a WebSocket upgrade) must fall through to the proxy so the
 * encryption-key-bearing hop HTML is never rendered on an unexpected method.
 */
export function isBootstrapHopRequest(remainingPath: string, isWebSocket: boolean | undefined, method: string): boolean {
  return remainingPath === '/.codeflare-bootstrap' && !isWebSocket && method === 'GET';
}

function isSilverBulletPrecacheRequest(request: Request, remainingPath: string): boolean {
  if (request.method !== 'GET' || !isServiceWorkerContextFetch(request)) return false;
  if (remainingPath !== '/' && !remainingPath.startsWith('/.client/')) return false;
  const cacheVersion = new URL(request.url).searchParams.get('v');
  return cacheVersion !== null && /^cache-[0-9]+$/.test(cacheVersion);
}

let vaultWorkerDigest: Promise<string> | undefined;
function getVaultWorkerDigest(): Promise<string> {
  return vaultWorkerDigest ??= crypto.subtle.digest('SHA-256', new TextEncoder().encode(VAULT_NATIVE_SERVICE_WORKER_JS))
    .then(digest => Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''));
}

export async function handleVaultRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  routeResult: VaultRouteResult,
): Promise<Response> {
  const clientRequestId = request.headers.get('X-Request-ID');
  const requestId = (clientRequestId && REQUEST_ID_PATTERN.test(clientRequestId))
    ? clientRequestId
    : crypto.randomUUID().slice(0, REQUEST_ID_LENGTH);

  const { sessionId: pathSessionId, bucketToken, remainingPath, isWebSocket } = routeResult;
  const jsonHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Request-ID': requestId,
  };

  if (!remainingPath || (!pathSessionId && !bucketToken)) {
    return new Response(
      JSON.stringify({ error: 'Invalid routing result', code: 'INVALID_ROUTING' }),
      { status: 500, headers: jsonHeaders },
    );
  }

  // REQ-VAULT-015 AC1: machine-owned session captures and derived graph output
  // are hidden from the SB client listing. A client that stops
  // seeing them on refresh could emit a sync-delete; reject client mutations to
  // those paths so the on-disk memory the capture pipeline owns is never removed
  // through the editor proxy (the pipeline writes them via the container FS, not
  // this proxy). Reads pass through untouched.
  if (isFilteredVaultMutation(request.method, remainingPath)) {
    return new Response(
      JSON.stringify({ error: 'Not found', code: 'FILTERED_PATH' }),
      { status: 404, headers: jsonHeaders },
    );
  }

  // Service Worker registration fetches arrive without the session cookie
  // (Chrome 76+ omits credentials on the SW script fetch even for same-
  // origin same-site requests), so the normal auth chain would return 401
  // and registration would fail forever. Serve SilverBullet's native SW
  // directly from the Worker to satisfy the browser's registration handshake
  // without round-tripping to the container; the SW bytes are identical for
  // every session (version-locked to the SB binary) and the per-session
  // encryption key arrives later via postMessage from the auth-gated
  // bootstrap-hop page, which the native worker handles natively. Serving the
  // native worker (not the former key-shim) is what restores the persistent
  // sb_files_* sync store and incremental indexing (AD69, issue #445). See
  // VAULT_NATIVE_SERVICE_WORKER_JS for context.
  if (isServiceWorkerRegistration(request, remainingPath)) {
    return new Response(VAULT_NATIVE_SERVICE_WORKER_JS, {
      status: 200,
      headers: {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Service-Worker-Allowed': '/',
        'Cache-Control': 'no-cache',
        'X-Request-ID': requestId,
        'X-Codeflare-Vault-Worker': await getVaultWorkerDigest(),
      },
    });
  }

  // Browser WS upgrade requires Origin; CLI clients without Sec-Fetch-Mode
  // are exempted (matches terminal.ts behaviour).
  if (isWebSocket) {
    const isBrowserClient = !!request.headers.get('Sec-WebSocket-Key')
      && !!request.headers.get('Sec-Fetch-Mode');
    if (isBrowserClient && !request.headers.get('Origin')) {
      return new Response('Origin header required for browser WebSocket connections', {
        status: 403,
        headers: jsonHeaders,
      });
    }
  }

  // Hoisted out of the inner try so the container.fetch below can forward
  // the same body-owning Request that authenticateRequest received. The
  // original `request` body is a one-shot ReadableStream; once the CSRF
  // synthesiser builds a clone via `new Request(request, { headers })`,
  // the original is disturbed and any later `new Request(url, request)`
  // throws "This ReadableStream is disturbed". Forwarding `requestForAuth`
  // instead means a PUT body is read exactly once: by the container fetch.
  // For GETs and unvalidated-origin requests, the helper returns `request`
  // unchanged, so this is a no-op there.
  let requestForAuth = request;

  // Origin allowlist runs outside the try (matching the pre-refactor
  // placement): an isAllowedOrigin throw should surface, not be folded
  // into the generic 500 the inner catch produces for proxy failures.
  const originResult = await checkVaultOrigin(request, env, jsonHeaders);
  if ('errorResponse' in originResult) return originResult.errorResponse;

  try {
    const authResult = await authenticateVaultRequest(
      request, originResult.originValidated, env, jsonHeaders,
    );
    if ('errorResponse' in authResult) return authResult.errorResponse;
    const { user, bucketName } = authResult;
    requestForAuth = authResult.requestForAuth;

    const tierRejection = assertActiveTier(user, env, jsonHeaders);
    if (tierRejection) return tierRejection;

    // Block stale direct reads and mutations before any file access, after auth.
    if (isAgentMemoryVaultPath(remainingPath)) {
      return new Response(request.method === 'HEAD' ? null : JSON.stringify({ error: 'Not found', code: 'FILTERED_PATH' }),
        { status: 404, headers: { ...jsonHeaders, 'Cache-Control': 'no-store' } });
    }

    // REQ-VAULT-021: resolve the URL segment used for all SB URL-building (base-href,
    // SW scope, bootstrap hop, CSRF cookie) and the effective session id used only for
    // container routing. Two path shapes reach here:
    //   * Session-keyed ENTRY (`/api/vault/<sid>/...`) — the open/prewarm entry. We set
    //     the `cf_vault_sid` routing cookie and 302 to the bucket-stable path so the SB
    //     app loads from a URL with no session id (stable IndexedDB names across sessions).
    //   * Bucket-stable SERVING path (`/api/vault/<token>/...`) — the session id comes
    //     from the cookie, never the URL, so `location.href` stays bucket-stable. The
    //     token is what every SB URL builder sees (so it builds `/api/vault/<token>/`),
    //     while container routing uses the cookie session id.
    let effectiveSessionId: string;
    let vaultUrlSegment: string;
    if (bucketToken) {
      const expectedToken = await getVaultBucketToken(bucketName);
      if (bucketToken !== expectedToken) {
        return new Response(
          JSON.stringify({ error: 'Vault bucket mismatch', code: 'VAULT_BUCKET_MISMATCH' }),
          { status: 403, headers: jsonHeaders },
        );
      }
      const cookieSid = readVaultSidCookie(request);
      if (!cookieSid || !SESSION_ID_PATTERN.test(cookieSid)) {
        return new Response(
          JSON.stringify({ error: 'Vault session not selected', code: 'VAULT_NO_SESSION' }),
          { status: 409, headers: jsonHeaders },
        );
      }
      effectiveSessionId = cookieSid;
      vaultUrlSegment = bucketToken;
    } else {
      const token = await getVaultBucketToken(bucketName);
      const entryHeaders = new Headers({
        Location: `/api/vault/${token}${remainingPath}${new URL(request.url).search}`,
        'Set-Cookie': `cf_vault_sid=${pathSessionId}; Path=/api/vault/${token}/; HttpOnly; Secure; SameSite=Lax`,
        'Cache-Control': 'no-store',
        'X-Request-ID': requestId,
      });
      return new Response(null, { status: 302, headers: entryHeaders });
    }

    const containerId = getContainerId(bucketName, effectiveSessionId);

    const ownershipResult = await assertSessionOwnership(env, bucketName, effectiveSessionId, jsonHeaders);
    if ('errorResponse' in ownershipResult) return ownershipResult.errorResponse;
    const { session } = ownershipResult;

    const container = getContainer(env.CONTAINER, containerId);
    const warmProbe = await safeCheckContainerHealth(container, containerId);
    if (!warmProbe.healthy) {
      return new Response(JSON.stringify({ error: 'Container not ready', code: 'CONTAINER_NOT_READY' }),
        { status: 503, headers: jsonHeaders });
    }

    if (env.STRESS_TEST_MODE !== 'active') {
      // Vault edits use long-lived WS for sync. Share the WS rate-limit
      // bucket with terminal so the per-user budget is single-keyed
      // (`ws-connect:<email>`) instead of fragmenting across tab types.
      // Apply the rate-limit only to WS upgrades; static HTTP fetches
      // for the SilverBullet shell would otherwise burn the budget on
      // page load (~30 asset requests).
      if (isWebSocket) {
        const wsRateResult = await checkRateLimit({
          kv: env.KV,
          key: `ws-connect:${user.email}`,
          limit: WS_RATE_LIMIT_MAX_CONNECTIONS,
          windowMs: WS_RATE_LIMIT_WINDOW_MS,
          ttlSeconds: WS_RATE_LIMIT_TTL_SECONDS,
        });
        if (!wsRateResult.allowed) {
          logger.warn('Vault WS rate limit exceeded', { email: user.email, count: wsRateResult.count });
          return new Response(null, {
            status: 429,
            headers: { ...jsonHeaders, 'Retry-After': String(wsRateResult.retryAfterSec) },
            webSocket: undefined,
          });
        }
      }
    }

    // Bump session lastAccessedAt out of band for user activity. SilverBullet's
    // service-worker install issues a parallel cache-busted GET for every client
    // asset; touching the same session KV key for that burst violates KV's
    // same-key write limit without representing 52 distinct user interactions.
    if (!isSilverBulletPrecacheRequest(request, remainingPath)) {
      ctx.waitUntil(new D1SessionRepository(env.USAGE_DB).updateMutable(bucketName, session.sessionId, {
        lastAccessedAt: new Date().toISOString(),
      }).catch((err) => logger.warn('Failed to update lastAccessedAt', { error: toErrorMessage(err) })));
    }

    // REQ-VAULT-024 AC1: the codeflare bootstrap-hop short-circuit. This
    // route is auth-gated by the chain above but never reaches the
    // container - we render the hop HTML with the encryption key embedded
    // and return it directly. The hop registers the key-shim service
    // worker, posts the key, sets the bootstrap cookie, and redirects to
    // /api/vault/<sid>/ so SB can boot with encryption already wired.
    if (isBootstrapHopRequest(remainingPath, isWebSocket, request.method)) {
      try {
        const vaultEncryptionKey = await getVaultEncryptionKey(env, bucketName);
        const html = injectVaultBootstrapHopHtml(
          vaultUrlSegment,
          vaultEncryptionKey,
          getVaultPrewarmRedirectSearch(request),
        );
        const hopHeaders = new Headers({
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Request-ID': requestId,
        });
        // CF-019: this GET navigation is the SPA entry point - seed the
        // double-submit CSRF cookie here so the token exists before any write.
        maybeIssueCsrfCookie(request, hopHeaders, vaultUrlSegment);
        return new Response(html, { status: 200, headers: hopHeaders });
      } catch (err) {
        logger.error('vault bootstrap-hop render failed', toError(err));
        return new Response(
          JSON.stringify({ error: 'Vault bootstrap failed', code: 'VAULT_BOOTSTRAP_FAILED' }),
          { status: 500, headers: jsonHeaders },
        );
      }
    }

    if (remainingPath === '/.vault-key' && !isWebSocket && request.method === 'GET') {
      try {
        const vaultEncryptionKey = await getVaultEncryptionKey(env, bucketName);
        return new Response(JSON.stringify({ key: vaultEncryptionKey }), {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'X-Request-ID': requestId,
          },
        });
      } catch (err) {
        logger.error('vault key recovery failed', toError(err));
        return new Response(JSON.stringify({ error: 'Key recovery failed' }),
          { status: 500, headers: jsonHeaders });
      }
    }

    // REQ-VAULT-024 AC3: on the SB shell paths (`/` and `/index.html`),
    // redirect to the bootstrap-hop when the per-session bootstrap cookie
    // is absent. The hop sets the cookie before redirecting back here, so
    // subsequent shell-path requests fall straight through to the proxy.
    // Without this redirect SB boots, finds no SW key, and silently runs
    // unencrypted -- the exact regression REQ-VAULT-024 AC1 forbids.
    //
    // REQ-VAULT-013 AC9: the native SW precaches the shell `/` via
    // cache.addAll during install, BEFORE the hop sets the bootstrap cookie.
    // That precache fetch is SW-context (Sec-Fetch-Mode != navigate), so a
    // 302 here would make cache.addAll reject atomically and hang the SW
    // install. Suppress the redirect for SW-context fetches; top-level
    // navigations and clients with no Sec-Fetch-Mode still get the hop
    // (fail-safe), so a real first navigation never boots without the key.
    const isShellPathPre =
      remainingPath === '/' || remainingPath === '/index.html';
    if (
      isShellPathPre && !isWebSocket && request.method === 'GET'
      && !hasVaultBootstrapCookie(request) && !isServiceWorkerContextFetch(request)
    ) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: `/api/vault/${vaultUrlSegment}/.codeflare-bootstrap${getVaultPrewarmRedirectSearch(request)}`,
          'Cache-Control': 'no-store',
          'X-Request-ID': requestId,
        },
      });
    }

    // Rewrite the URL: strip the `/api/vault/<sid>` prefix so the
    // container's HTTP server sees `/vault/<remaining>`. The in-container
    // handler at host/src/server.ts strips the `/vault` prefix once more
    // before proxying to 127.0.0.1:3030, leaving SilverBullet to handle
    // a clean `/<remaining>` path.
    const vaultUrl = new URL(request.url);
    vaultUrl.pathname = '/vault' + remainingPath;

    logger.info('Forwarding vault request to container', {
      email: user.email,
      containerId,
      pathname: vaultUrl.pathname,
      method: request.method,
      isWebSocket: !!isWebSocket,
    });

    // Forward the auth-validated request (NOT the original `request`): see
    // the `let requestForAuth = request` comment above. Using `request`
    // here triggers "ReadableStream is disturbed" on PUT/POST/PATCH because
    // the CSRF synthesiser has already consumed the body to build its
    // header-rewritten clone. WebSocket upgrades flow through this same
    // line: `maybeSynthesizeCsrfHeader` is a no-op for GET (and WS upgrades
    // are always GET), so `requestForAuth === request` for the WS case and
    // the Upgrade / Sec-WebSocket-* headers are preserved verbatim.
    const response = await forwardExisting(container, new Request(vaultUrl.toString(), requestForAuth));

    // SilverBullet 2.8.0 emits `<base href="/" />` in its index HTML so
    // every relative asset reference (e.g. `.client/client.js`) resolves
    // against the worker root, where the Worker has no route handler and
    // returns 404 - producing the "white screen" symptom under the
    // /api/vault/:sid/ subpath proxy. SilverBullet supports `SB_URL_PREFIX`
    // to render `<base href="<prefix>/" />`, but the prefix is per-session
    // (the worker knows :sid, the container does not), so the container
    // can't bake it in at supervisor start. Rewriting the response here
    // is the per-session adapter: replace the bare `<base href="/" />`
    // with the session-prefixed equivalent so the browser resolves
    // assets back through `/api/vault/<sid>/.client/...`.
    //
    // Scope: any text/html response is eligible. SilverBullet 2.8 serves
    // its SPA shell as a catch-all (every non-API path returns the same
    // shell HTML), so a `location.reload()` from the SB client lands on
    // whatever page path the user was viewing (`/Notes/Today`, not `/`),
    // and the rewrite MUST fire there too. Previously the rewrite was
    // gated to `/` and `/index.html` only, which meant a reload at any
    // deeper path returned the shell with the bare `<base href="/" />`,
    // every relative fetch from client.js then resolved to the Worker
    // root, and the tab went blank with all subsequent writes 404'ing.
    // The text/html guard alone is sufficient: SilverBullet's API
    // endpoints (`.fs/`, `index.json`, `.attachment/`) return
    // text/markdown / application/json / image-mime / etc., never
    // text/html, so we never rewrite an API payload.
    //
    // Header hygiene on rewrite: drop both Content-Length (body length
    // changed) and Content-Encoding (response.text() auto-decompresses
    // gzip/br upstream, so the rewritten body is plain text - leaving
    // the original encoding header would trigger ERR_CONTENT_DECODING
    // _FAILED in the browser).
    //
    // Observability: log a warning when the rewrite runs on a body
    // that did NOT contain `<base href="/" />` (i.e. the replace was a
    // no-op), so a future SilverBullet template change (single-quoted
    // href, added attribute, etc.) surfaces as a logged signal instead
    // of a silent white-screen regression.
    const contentType = response.headers.get('content-type') ?? '';

    // REQ-VAULT-008 AC3: inject the per-session vault encryption key into
    // SilverBullet's BootConfig response. The DO is the canonical key
    // source - SB sees the key through this same authenticated channel
    // and uses it as the IDB encryption key without ever showing the
    // user a passphrase prompt. We treat any 2xx /.config response as
    // injection-eligible regardless of upstream content-type because
    // SB's Go server has shipped both application/json and text/plain
    // for this endpoint across versions; the JSON.parse inside
    // injectVaultEncryptionConfig fails loud if the body is not JSON.
    if (remainingPath === '/.config' && response.ok) {
      try {
        const vaultEncryptionKey = await getVaultEncryptionKey(env, bucketName);
        const body = await response.text();
        const rewritten = injectVaultEncryptionConfig(body, vaultEncryptionKey);
        const headers = new Headers(response.headers);
        // Drop body-shape headers (we rewrote the body so length/encoding
        // no longer apply) AND cache-validators (etag, last-modified)
        // because they describe the upstream un-rewritten body. A
        // browser SW with a stored copy would otherwise serve the WRONG
        // body on a 304 hit (the un-injected variant, missing the
        // encryption key).
        headers.delete('content-length');
        headers.delete('content-encoding');
        headers.delete('etag');
        headers.delete('last-modified');
        headers.set('content-type', 'application/json');
        return new Response(rewritten, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      } catch (err) {
        logger.error('vault /.config injection failed', toError(err));
        return new Response(JSON.stringify({
          error: 'Vault config injection failed',
          code: 'VAULT_CONFIG_INJECT_FAILED',
        }), { status: 500, headers: jsonHeaders });
      }
    }

    // REQ-VAULT-015 AC1: strip graphify-out/** entries from SB's space
    // listing. SB 2.x serves the listing as `index.json` (legacy) and
    // `/.fs/` (newer); both endpoints return a JSON array of file
    // metadata. The filter is a no-op for any other JSON shape.
    if (
      response.ok &&
      (remainingPath === '/index.json' || remainingPath === '/.fs' || remainingPath === '/.fs/')
    ) {
      const body = await response.text();
      const filtered = filterVaultFsListing(body);
      const headers = new Headers(response.headers);
      headers.delete('content-length');
      headers.delete('content-encoding');
      return new Response(filtered, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }

    if (contentType.includes('text/html')) {
      // REQ-VAULT-021: base-href + CSRF cookie use the bucket token (vaultUrlSegment);
      // the boot recorder/prewarm bridge key their markers by the real session id.
      return rewriteVaultHtmlResponse(response, vaultUrlSegment, remainingPath, vaultUrl.pathname, contentType, logger, request);
    }
    return response;
  } catch (err) {
    logger.error('Vault request error', toError(err));
    return new Response(JSON.stringify({
      error: 'Vault request failed',
      code: 'VAULT_REQUEST_FAILED',
    }), { status: 500, headers: jsonHeaders });
  }
}

const app = new Hono<{ Bindings: Env; Variables: AuthVariables & { requestId: string } }>();

app.use('*', authMiddleware);

/**
 * GET /api/vault/:sessionId/status
 *
 * Thin status check. Returns whether the container is up and whether
 * SilverBullet is reachable on its in-container port. The Header.tsx
 * "Open vault" button can call this to disable itself when SilverBullet
 * is still warming up rather than opening a tab to a 503.
 */
app.get('/:sessionId/status', async (c) => {
  const bucketName = c.get('bucketName');
  const sessionId = c.req.param('sessionId');

  if (!SESSION_ID_PATTERN.test(sessionId)) {
    return c.json({ error: 'Invalid session ID format', code: 'INVALID_SESSION' }, 400);
  }

  const session = await new D1SessionRepository(c.env.USAGE_DB).getSession(bucketName, sessionId);
  if (!session) {
    throw new NotFoundError('Session');
  }

  // REQ-ENTERPRISE-020: while the bucket's encryption regime is migrating the container is
  // drained and the vault is served from a re-encrypting bucket — report not-ready with an
  // explicit reason instead of probing a torn-down container.
  if (await isBucketMigrating(c.env, bucketName)) {
    return c.json({ session, containerRunning: false, vaultReady: false, bucketMigrating: true, url: `/api/vault/${sessionId}/` });
  }

  try {
    const containerId = getContainerId(bucketName, sessionId);
    const container = getContainer(c.env.CONTAINER, containerId);
    const healthResult = await safeCheckContainerHealth(container, containerId);

    if (!healthResult.healthy) {
      return c.json({
        session,
        containerRunning: false,
        vaultReady: false,
      });
    }

    let vaultReady = false;
    try {
      const probe = await forwardExisting(container, new Request('http://container/vault/', { method: 'GET' }));
      vaultReady = probe.ok;
    } catch {
      // Container is healthy but SilverBullet supervisor may still be
      // starting up - report not-ready rather than 500.
    }

    return c.json({
      session,
      containerRunning: true,
      vaultReady,
      url: `/api/vault/${sessionId}/`,
    });
  } catch (_err) {
    return c.json({
      session,
      containerRunning: false,
      vaultReady: false,
      url: `/api/vault/${sessionId}/`,
    });
  }
});

export default app;
