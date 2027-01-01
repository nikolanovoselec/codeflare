import { piClient } from './routes/pi-client';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { HTTPException } from 'hono/http-exception';
import { DESIGN_READY_CSP_HASH } from './lib/design-ready';
import type { Env } from './types';
import userRoutes from './routes/user-profile';
import containerRoutes from './routes/container/index';
import sessionRoutes from './routes/session/index';
import terminalRoutes, { validateWebSocketRoute, handleWebSocketUpgrade } from './routes/terminal';
import vaultRoutes, { validateVaultRoute, handleVaultRequest } from './routes/vault';
import { validateVscodeRoute, handleVscodeRequest, VSCODE_STANDALONE_RECOVERY_PATH } from './routes/vscode';
import { handlePiWebRequest } from './routes/pi-web';
import { isPiWebPath } from './container/pi-web';
import usersRoutes from './routes/users';
import setupRoutes from './routes/setup/index';
import storageRoutes from './routes/storage';
import preferenceRoutes from './routes/preferences';
import deployKeysRoutes from './routes/deploy-keys';
import githubRoutes from './routes/github';
import cloudflareRoutes from './routes/cloudflare';
import publicRoutes from './routes/public/index';
import operatorWebhookRoutes from './routes/operator-webhook';
import usageRoutes from './routes/usage';
import adminTiersRoutes from './routes/admin/tiers';
import operatorManagementRoutes from './routes/operator-management';
import operatorActivitiesRoutes from './routes/operator-activities';
import adminConfigurationRoutes from './routes/admin/configuration';
import { brandingIcons, mobileBrandIcon } from './routes/branding';
import { brandedDocument, brandedManifest } from './lib/branding';
import adminConfigurationPreviewRoutes from './routes/admin/configuration-previews';
import adminConfigurationRunRoutes from './routes/admin/configuration-runs';
import adminReasoningRoutes from './routes/admin/reasoning';
import adminUsageRoutes from './routes/admin/usage';
import adminUsageReportRoutes from './routes/admin/usage-reports';
import { runUsageReportScheduler } from './lib/usage-report-scheduler';
import billingRoutes from './routes/billing';
import notificationRoutes from './routes/notifications';
import stripeWebhookRoute from './routes/stripe-webhook';
import { REQUEST_ID_LENGTH, REQUEST_ID_PATTERN, CORS_MAX_AGE_SECONDS } from './lib/constants';
import { AppError, toError } from './lib/error-types';
import { isAllowedOrigin } from './lib/cors-cache';
import {
  getSetupCompleteCache,
  setSetupCompleteCache,
} from './lib/cache-reset';
import { createLogger, setLogLevel } from './lib/logger';
import type { LogLevel } from './lib/logger';
import { authenticateRequest, getCookieValue } from './lib/access';
import { SETUP_KEYS } from './lib/kv-keys';
import { verifySessionJWT, shouldRefreshJWT, signSessionJWT, SESSION_JWT_AUD, cookieDomainAttr } from './lib/session-jwt';
import { getOrImportKey, warnIfNoEncryptionKey } from './lib/kv-crypto';
import { isOnboardingLandingPageActive, isSaasModeActive, isSessionOidcMode } from './lib/onboarding';
import { buildRobotsTxt, buildSitemapXml, buildLlmsTxt, CANONICAL_ORIGIN, SITEMAP_PATHS } from './lib/seo';
import { isActiveUser } from './lib/access-tier';
import { getEffectiveTier, isEnterpriseMode } from './lib/subscription';
import authApiRoutes from './routes/auth';
import authRedirectRoutes from './routes/auth-redirects';
import githubAuthRoutes from './routes/github-auth';
import cloudflareAuthRoutes from './routes/cloudflare-auth';
import mcpOAuthRoutes, { createMcpPortalApiRoutes } from './routes/mcp-oauth';

// Type for app context with request ID
type AppVariables = {
  requestId: string;
};

/** Security headers applied to every response (middleware + SPA handler) */
const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'none'",
};

/**
 * CF-001: Apply SECURITY_HEADERS to a response built outside the Hono pipeline.
 * The module-level fetch handler returns early (vault/websocket routes) BEFORE
 * app.fetch, so those responses never hit the post-handler middleware that sets
 * SECURITY_HEADERS. Wrapping those early returns here closes the gap.
 *
 * No-op for 101 (WebSocket upgrade) responses, which cannot carry these headers.
 */
export function withSecurityHeaders(
  response: Response,
  opts?: { csp?: boolean | 'preserve'; frame?: 'deny' | 'sameorigin' },
): Response {
  if (response.status === 101) return response;
  const secured = new Response(response.body, response);
  secured.headers.delete('X-Powered-By');
  const frameMode = opts?.frame ?? 'deny';
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    // The vault path proxies SilverBullet, which serves its own HTML with
    // inline scripts/styles, web workers and eval; a `default-src 'none'`
    // CSP blocks all of it. Callers serving proxied vault content pass
    // `csp: false` to drop the restrictive script/style policy. When the
    // vault is prewarmed in a hidden same-origin iframe, keep framing locked
    // to this origin via X-Frame-Options plus a narrow frame-ancestors CSP.
    if (key === 'Content-Security-Policy' && opts?.csp === 'preserve') {
      // Keep restrictive stock policies on previews and other app responses.
      secured.headers.append(key, frameMode === 'sameorigin' ? "frame-ancestors 'self'" : "frame-ancestors 'none'");
      continue;
    }
    if (key === 'Content-Security-Policy' && opts?.csp === false) {
      if (frameMode === 'sameorigin') secured.headers.set(key, "frame-ancestors 'self'");
      continue;
    }
    if (key === 'X-Frame-Options' && frameMode === 'sameorigin') {
      if (opts?.csp !== 'preserve' || secured.headers.get(key)?.toUpperCase() !== 'DENY') {
        secured.headers.set(key, 'SAMEORIGIN');
      }
      continue;
    }
    secured.headers.set(key, value);
  }
  return secured;
}

/**
 * Create a redirect response that includes security headers (HSTS, etc.).
 * Wraps the bare `new Response(null, { status, headers: { Location } })` pattern
 * so redirect responses aren't missing security headers.
 */
export function redirectWithHeaders(location: string, status: 301 | 302 | 307 | 308 = 302): Response {
  const headers: Record<string, string> = {
    Location: location,
    ...SECURITY_HEADERS,
  };
  return new Response(null, { status, headers });
}

const app = new Hono<{ Bindings: Env; Variables: AppVariables }>();

const logger = createLogger('index');
const ownerRawReadPath = /^\/api\/operator-activities\/diagnostics\/v2\/raw(?:\/export)?$/;

// Raw archives must remain uncached even when outer middleware rejects the request.
app.use('*', async (c, next) => {
  const rawRead = ownerRawReadPath.test(c.req.path);
  if (rawRead) c.header('Cache-Control', 'no-store');
  await next();
  if (rawRead) c.header('Cache-Control', 'no-store');
});

// ============================================================================
// Request Tracing Middleware
// ============================================================================
app.use('*', async (c, next) => {
  // CF-017: Warn on first request if credentials will be stored as plaintext
  warnIfNoEncryptionKey(c.env.ENCRYPTION_KEY);

  const clientId = c.req.header('X-Request-ID');
  const requestId = (clientId && REQUEST_ID_PATTERN.test(clientId))
    ? clientId
    : crypto.randomUUID().slice(0, REQUEST_ID_LENGTH);
  c.header('X-Request-ID', requestId);
  c.set('requestId', requestId);

  const start = Date.now();
  await next();
  const duration = Date.now() - start;

  if (c.res.status !== 101) c.header('X-Powered-By', undefined);
  const mcpOAuthReturn = c.req.path === '/auth/mcp/callback';
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    c.header(key, key === 'Referrer-Policy' && mcpOAuthReturn ? 'no-referrer' : value);
  }

  logger.info('Request completed', {
    requestId,
    method: c.req.method,
    path: c.req.path,
    status: c.res.status,
    durationMs: duration,
  });
});

// CORS middleware - restrict to trusted origins (configurable via ALLOWED_ORIGINS env var)
app.use('*', async (c, next) => {
  const origin = c.req.header('Origin');

  // Determine allowed origin for this request
  let allowedOrigin: string | null = null;
  if (!origin) {
    // No origin header (same-origin, curl, etc.) - skip CORS headers entirely
    allowedOrigin = null;
  } else if (await isAllowedOrigin(origin, c.env)) {
    // Check against configurable allowed patterns
    allowedOrigin = origin;
  }

  // Handle preflight OPTIONS requests
  if (c.req.method === 'OPTIONS') {
    const headers: Record<string, string> = {};
    if (allowedOrigin) {
      headers['Access-Control-Allow-Origin'] = allowedOrigin;
      headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, DELETE, OPTIONS';
      headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-Requested-With, X-Vault-Csrf';
      headers['Access-Control-Allow-Credentials'] = 'true';
      headers['Access-Control-Max-Age'] = CORS_MAX_AGE_SECONDS.toString();
    }
    // Apply HSTS to preflight responses (not covered by post-handler middleware)
    headers['Strict-Transport-Security'] = SECURITY_HEADERS['Strict-Transport-Security'];
    return new Response(null, { status: 204, headers });
  }

  // Continue to next handler
  await next();

  // Set CORS headers on response
  if (allowedOrigin) {
    c.res.headers.set('Access-Control-Allow-Origin', allowedOrigin);
    c.res.headers.set('Access-Control-Allow-Credentials', 'true');
  }
});

// The default API limit is 64 KiB. Storage routes define their own limits.
app.use('/api/*', async (c, next) => {
  // Private package intake authenticates first and bounds the stream and each expanded asset.
  if (c.req.path.startsWith('/api/storage/') || c.req.method === 'POST' && c.req.path === '/api/operator-activities/packages') {
    return next();
  }
  // Base64 envelope for one validated 64 KiB icon plus title and color.
  const maxSize = c.req.method === 'PUT' && c.req.path === '/api/admin/configuration/branding' ? 88 * 1024 : 64 * 1024;
  return bodyLimit({ maxSize, onError: context => context.text('Payload Too Large', 413) })(c, next);
});

// Health check. There is no unauthenticated `/health`: the only consumer was a
// post-deploy smoke that could not detect the failure it existed for (a 200
// proves some version is serving, not that the deployed one is live), and
// keeping it reachable meant carving a permanent hole through edge bot
// mitigation. The container's own /health (host/src/server.ts) is unrelated and
// still load-bearing for collectMetrics and the warming-up gate.
app.get('/api/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));

// Static assets are served by Cloudflare Workers Assets at /
// Frontend SPA handles all non-API routes via its own routing

// Auth routes (mounted before setup routes)
app.route('/api/auth', authApiRoutes);
app.route('/auth/github', githubAuthRoutes);
app.route('/auth/cloudflare', cloudflareAuthRoutes);
app.route('/auth/mcp', mcpOAuthRoutes);
app.route('/api/mcp-portals', createMcpPortalApiRoutes());
app.route('/auth', authRedirectRoutes);

// Public auth providers endpoint (outside /api/* to bypass CF Access).
// SaaS mode: show GitHub only + any custom IdPs listed by UUID in SAAS_EXTRA_IDPS.
// Default/onboarding: show social IdPs + extra IdPs; Enterprise sign-in stays with Access.
const SOCIAL_IDP_TYPES = new Set(['google', 'github', 'facebook', 'linkedin']);
app.get('/public/auth/providers', async (c) => {
  if (isEnterpriseMode(c.env)) return c.json({ providers: [] });
  const saas = isSaasModeActive(c.env.SAAS_MODE);

  // SaaS mode with GitHub OIDC: return hardcoded provider with direct login URL
  if (saas && c.env.OAUTH_CLIENT_ID) {
    return c.json({
      providers: [{ id: 'github', type: 'github', name: 'GitHub', loginUrl: '/auth/github/login' }],
    });
  }

  // CF Access mode: fetch IdP list from KV
  const idpList = await c.env.KV.get<Array<{ id: string; type: string; name: string }>>(SETUP_KEYS.IDP_LIST, 'json');
  const extraIds = new Set(
    (c.env.SAAS_EXTRA_IDPS || '').split(',').map(s => s.trim()).filter(Boolean)
  );
  const filtered = (idpList || []).filter(p => {
    if (extraIds.has(p.id)) return true;
    return saas ? p.type === 'github' : SOCIAL_IDP_TYPES.has(p.type);
  });
  return c.json({ providers: filtered });
});

// Setup routes (public - no auth required)
app.route('/api/setup', setupRoutes);
// CF-004: Stripe is mounted outside /api/*, so the /api/* bodyLimit doesn't cover it.
// The webhook reads the raw body before signature verification - cap it (1 MiB).
app.use('/public/stripe/*', bodyLimit({ maxSize: 1024 * 1024 }));
app.route('/public/stripe', stripeWebhookRoute);  // Must be before /public catch-all
app.route('/public', publicRoutes);
// This fixed route is outside /api because its narrow Access application is the
// only interactive-Access bypass; Worker capability authentication remains mandatory.
app.route('/', operatorWebhookRoutes);

// API routes
app.route('/', piClient);
app.route('/api/user', userRoutes);
app.route('/api/container', containerRoutes);
app.route('/api/sessions', sessionRoutes);
app.route('/api/terminal', terminalRoutes);
app.route('/api/vault', vaultRoutes);
app.route('/api/users', usersRoutes);
app.route('/api/storage', storageRoutes);
app.route('/api/preferences', preferenceRoutes);
app.route('/api/deploy-keys', deployKeysRoutes);
app.route('/api/github', githubRoutes);
app.route('/api/cloudflare', cloudflareRoutes);
app.route('/api/usage', usageRoutes);
app.route('/api/admin/tiers', adminTiersRoutes);
app.route('/api/operator-management', operatorManagementRoutes);
app.route('/api/operator-activities', operatorActivitiesRoutes);
app.route('/api/branding', brandingIcons);
app.route('/api/admin/configuration', adminConfigurationRoutes);
app.route('/api/admin/configuration-previews', adminConfigurationPreviewRoutes);
app.route('/api/admin/configuration-runs', adminConfigurationRunRoutes);
app.route('/api/admin/reasoning', adminReasoningRoutes);
app.route('/api/admin/usage', adminUsageRoutes);
// The retired test registry must not fall through the broader /api/admin auth routes.
app.all('/api/admin/operators', c => c.notFound());
app.all('/api/admin/operators/*', c => c.notFound());
app.route('/api/admin', adminUsageReportRoutes);
app.route('/api/billing', billingRoutes);
app.route('/api/notifications', notificationRoutes);

// 404 fallback - only for API routes
app.notFound((c) => c.json({ error: 'Not found' }, 404));

// ============================================================================
// Global Error Handler
// ============================================================================
// Convention: Routes should throw AppError subclasses for error handling.
// Exception: Routes with domain-specific error response shapes (e.g., startup-status)
// may catch and return directly when the shape differs from AppError.toJSON().
type AppStatusCode = 400 | 401 | 402 | 403 | 404 | 409 | 429 | 500 | 503;

app.onError((err, c) => {
  if (ownerRawReadPath.test(c.req.path)) {
    // Do not serialize or log private auth/storage failures on this read surface.
    if (err instanceof HTTPException) return err.getResponse();
    const status = err instanceof AppError && (err.statusCode === 400 || err.statusCode === 401
      || err.statusCode === 403 || err.statusCode === 404) ? err.statusCode : 503;
    return c.json({ code: 'RAW_CAPTURE_UNAVAILABLE' }, status);
  }
  const requestId = c.get('requestId') || 'unknown';
  const lifecycleFailure = c.req.method === 'POST' && c.req.path === '/api/container/start' ? 'start_failed'
    : c.req.method === 'DELETE' && /^\/api\/sessions\/[^/]+$/.test(c.req.path) ? 'native_destroy_failed' : undefined;

  if (err instanceof AppError) {
    logger.warn(lifecycleFailure ? 'Lifecycle request failed' : err.message, {
      requestId,
      code: err.code,
      statusCode: err.statusCode,
      ...(lifecycleFailure ? { errorClass: lifecycleFailure } : {}),
    });
    return c.json(err.toJSON(), err.statusCode as AppStatusCode);
  }

  // Hono throws HTTPException for framework-level rejections (e.g. bodyLimit ->
  // 413). Preserve its real status instead of masking it as a generic 500.
  if (err instanceof HTTPException) {
    return err.getResponse();
  }

  if (lifecycleFailure) logger.error('Unexpected lifecycle error', undefined, { requestId, errorClass: lifecycleFailure });
  else logger.error('Unexpected error', toError(err), { requestId });
  return c.json({ error: 'An unexpected error occurred' }, 500);
});

/** REQ-AUTH-008: renew on ordinary Worker responses, including those outside Hono. */
async function renewSessionCookie(request: Request, env: Env, response: Response): Promise<Response> {
  if (response.status === 101 || isEnterpriseMode(env) || !isSessionOidcMode(env)
    || !env.OAUTH_CLIENT_ID || !env.OAUTH_JWT_SECRET) return response;

  const token = getCookieValue(request.headers.get('Cookie'), 'codeflare_session');
  if (!token) return response;

  try {
    // An explicit session cookie (including logout's empty value) takes precedence.
    if (response.headers.getAll('Set-Cookie').some((cookie) => cookie.trimStart().startsWith('codeflare_session='))) {
      return response;
    }
    const payload = await verifySessionJWT(token, env.OAUTH_JWT_SECRET, SESSION_JWT_AUD);
    if (!payload || !shouldRefreshJWT(payload)) return response;

    const refreshed = await signSessionJWT(
      { email: payload.email, sub: payload.sub, ghLogin: payload.ghLogin, aud: SESSION_JWT_AUD },
      env.OAUTH_JWT_SECRET,
    );
    const domainAttr = cookieDomainAttr(await env.KV.get(SETUP_KEYS.CUSTOM_DOMAIN));
    const renewed = new Response(response.body, response);
    renewed.headers.append('Set-Cookie', `codeflare_session=${refreshed}; HttpOnly; Secure; SameSite=Lax; Path=/${domainAttr}; Max-Age=3600`);
    renewed.headers.set('Cache-Control', 'no-store');
    renewed.headers.delete('CDN-Cache-Control');
    renewed.headers.delete('Cloudflare-CDN-Cache-Control');
    return renewed;
  } catch {
    // Renewal failure is non-fatal; preserve the original response.
    return response;
  }
}

function missingReadingDocument(request: Request) {
  return withSecurityHeaders(new Response(request.method === 'HEAD' ? null : 'Not found', {
    status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  }));
}

// These are build artifacts, not arbitrary paths supplied by the requester. Fetch
// only anonymous full responses: the SPA fallback must never become an AI source.
async function readingDocument(env: Env, request: Request, source: string | undefined, negotiated = false) {
  const path = source ? `${source}index.md` : '/llms-full.txt';
  const asset = await env.ASSETS.fetch(new Request(new URL(path, request.url)));
  if (asset.status !== 200 || asset.headers.get('Content-Type')?.startsWith('text/html')) {
    return missingReadingDocument(request);
  }
  const headers = new Headers({
    'Content-Type': source ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8',
    'Content-Language': 'en',
    'Cache-Control': negotiated ? 'private, no-store' : 'public, max-age=0, must-revalidate',
  });
  if (source) headers.set('Link', `<${CANONICAL_ORIGIN}${source}>; rel="canonical"`);
  if (negotiated) headers.set('Vary', 'Accept');
  else headers.set('X-Robots-Tag', 'noindex');
  return withSecurityHeaders(new Response(request.method === 'HEAD' ? null : asset.body, { headers }));
}

/**
 * Dispatches proxy routes before Hono, which cannot handle WebSocket upgrades.
 * See: https://github.com/cloudflare/workerd/issues/2319
 */
const requestRouter = {
  async dispatch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (env.LOG_LEVEL) {
      setLogLevel(env.LOG_LEVEL as LogLevel);
    }
    const url = new URL(request.url);
    // REQ-OPS-164 AC3: refuse mixed mode before any early proxy or asset dispatch.
    if (isSaasModeActive(env.SAAS_MODE) && env.STRESS_TEST_MODE === 'active') {
      logger.error('BLOCKED: STRESS_TEST_MODE active in SaaS production', undefined, { path: url.pathname });
      return withSecurityHeaders(Response.json({ error: 'Misconfiguration: stress test mode cannot be active in SaaS production' }, {
        status: 503,
        headers: ownerRawReadPath.test(url.pathname) ? { 'Cache-Control': 'no-store' } : undefined,
      }));
    }
    if (env.ENCRYPTION_KEY) await getOrImportKey(env);

    const onboardingLandingActive = isOnboardingLandingPageActive(env.ONBOARDING_LANDING_PAGE);

    // AUTH: WebSocket upgrade handled here before Hono middleware.
    // See also: src/routes/terminal.ts (WebSocket auth), src/middleware/auth.ts (HTTP auth)
    const wsRouteResult = validateWebSocketRoute(request);

    if (wsRouteResult.isWebSocketRoute) {
      // Return early error if validation failed
      if (wsRouteResult.errorResponse) {
        return withSecurityHeaders(wsRouteResult.errorResponse);
      }

      // Handle WebSocket upgrade (101 responses are passed through unchanged)
      return withSecurityHeaders(await handleWebSocketUpgrade(request, env, ctx, wsRouteResult));
    }

    // Vault proxy (HTTP + WS) - intercept BEFORE Hono so SilverBullet's
    // static assets and live-sync WS URLs are not filtered by Hono
    // routes. `/api/vault/:sid/status` falls through to Hono for the
    // small JSON status endpoint; everything else is proxied to the
    // in-container SilverBullet server.
    const vaultRouteResult = validateVaultRoute(request);
    if (vaultRouteResult.isVaultRoute) {
      if (vaultRouteResult.errorResponse) {
        return withSecurityHeaders(vaultRouteResult.errorResponse);
      }
      if (vaultRouteResult.remainingPath !== '/status') {
        const response = withSecurityHeaders(await handleVaultRequest(request, env, ctx, vaultRouteResult), {
          csp: false,
          frame: 'sameorigin',
        });
        const destination = request.headers.get('Sec-Fetch-Dest');
        const document = /^text\/html(?:;|$)/i.test(response.headers.get('Content-Type') ?? '');
        if (response.ok && (document || destination === 'worker' || destination === 'sharedworker'
          || destination === 'serviceworker' || vaultRouteResult.remainingPath === '/service_worker.js')) {
          // Distinguish application policy from a header added after Worker exit.
          // Report only presence, never the policy, request URL or report destination.
          const reportOnly = response.headers.has('Content-Security-Policy-Report-Only') ? 'present' : 'absent';
          response.headers.append('Server-Timing', `vault-csp;desc="worker-exit-report-only-${reportOnly}"`);
        }
        return response;
      }
    }

    // Browser IDE proxy (HTTP + WS) - intercept BEFORE Hono, like the vault,
    // so OpenVSCode's static assets and its client WebSocket (the VS Code
    // server protocol) are not filtered by Hono routes. Session-keyed only:
    // the sessionId in the URL is the sole container selector, so each session
    // gets an isolated editor (REQ-IDE-001, REQ-IDE-002).
    const vscodeRouteResult = validateVscodeRoute(request);
    if (vscodeRouteResult.isVscodeRoute) {
      if (vscodeRouteResult.errorResponse) {
        return withSecurityHeaders(vscodeRouteResult.errorResponse);
      }
      const response = await handleVscodeRequest(request, env, ctx, vscodeRouteResult);
      if (vscodeRouteResult.remainingPath === VSCODE_STANDALONE_RECOVERY_PATH && response.ok) {
        return withSecurityHeaders(response, { csp: 'preserve' });
      }
      return withSecurityHeaders(response, { csp: false, frame: 'sameorigin' });
    }

    if (isPiWebPath(url.pathname)) {
      const response = await handlePiWebRequest(request, env);
      if (!response.ok && !response.headers.has('Content-Security-Policy')) return withSecurityHeaders(response);
      // Enforced CSP frame-ancestors supersedes X-Frame-Options in modern browsers.
      const deny = !response.ok || response.headers.get('X-Frame-Options') === 'DENY';
      return withSecurityHeaders(response, { csp: 'preserve', frame: deny ? 'deny' : 'sameorigin' });
    }

    // Route API and the fixed public webhook family through Hono.
    // Other non-API routes fall through to static assets (SPA).
    if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/') || url.pathname.startsWith('/public/')
      || url.pathname.startsWith('/operator-webhook/v1/activities/')) {
      return app.fetch(request, env, ctx);
    }

    const path = url.pathname;
    const publicLanding = isSaasModeActive(env.SAAS_MODE) || onboardingLandingActive;
    const source = SITEMAP_PATHS.find(page => path === `${page}index.md`);
    if (source || path === '/llms-full.txt') {
      if (!publicLanding || (request.method !== 'GET' && request.method !== 'HEAD')) {
        return missingReadingDocument(request);
      }
      return readingDocument(env, request, source);
    }
    // Only the curated Markdown URLs above are public documents. Application
    // routes can contain filenames or user keys ending in .md.
    if (publicLanding && (request.method === 'GET' || request.method === 'HEAD')
      && /\.md$/i.test(path) && !/^\/(app|admin|setup|operators)\//.test(path)) {
      return missingReadingDocument(request);
    }

    // Discoverability documents (REQ-LANDING-003) served at the deployment root,
    // before the setup gate so crawlers reach them on a fresh instance. They are
    // mode-aware: the public marketing landing (SaaS or onboarding) advertises an
    // indexable robots.txt + sitemap.xml + llms.txt; default and enterprise
    // deployments are private apps and return a disallow-all robots with no
    // sitemap or llms manifest.
    if (path === '/robots.txt' || path === '/sitemap.xml' || path === '/llms.txt') {
      if (path === '/robots.txt') {
        return withSecurityHeaders(new Response(buildRobotsTxt(publicLanding), {
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
        }));
      }
      if (!publicLanding) {
        return withSecurityHeaders(new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
      }
      if (path === '/sitemap.xml') {
        return withSecurityHeaders(new Response(buildSitemapXml(), {
          headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
        }));
      }
      return withSecurityHeaders(new Response(buildLlmsTxt(), {
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
      }));
    }

    // Setup redirect: if setup is not complete, redirect non-setup pages to /setup
    if (path !== '/setup' && !path.startsWith('/setup/')) {
      // Check setup status (with in-memory cache)
      if (getSetupCompleteCache() === null) {
        const status = await env.KV.get(SETUP_KEYS.COMPLETE);
        setSetupCompleteCache(status === 'true');
      }
      if (!getSetupCompleteCache()) {
        return redirectWithHeaders('/setup');
      }
    }

    if (request.method === 'GET' && path.startsWith('/branding/')) {
      return withSecurityHeaders(await mobileBrandIcon(path, env.USAGE_DB));
    }

    // Root behavior is mode-dependent (REQ-LANDING-001):
    // - SaaS mode: redirect active users to /app/; unauthenticated visitors
    //   get the prerendered marketing landing (assets under /landing/)
    // - default mode: redirect / to /app/
    // - onboarding mode: unauthenticated visitors get the same landing
    // If the landing build is absent, ASSETS not_found_handling falls back to
    // the SPA index.html (LoginPage / OnboardingLanding) — graceful degrade.
    let assetRequest = request;
    const landingRequest = () => new Request(new URL('/landing/', url).toString(), request);
    if (path === '/') {
      const saasActive = isSaasModeActive(env.SAAS_MODE);
      if (saasActive) {
        try {
          const { user } = await authenticateRequest(request, env);
          // HIGH-1: Use billing-aware tier resolution, not raw tier field.
          // Enterprise resolves to unlimited (active), so enterprise users land on
          // /app/ and are never redirected to the hidden subscribe page.
          const effectiveTier = getEffectiveTier(user.subscriptionTier, user.accessTier, user.billingStatus, user.billingPeriodEnd, env);
          if (isActiveUser(effectiveTier)) {
            return redirectWithHeaders('/app/');
          }
          // Authenticated but pending/blocked - redirect to subscribe page
          return redirectWithHeaders('/app/subscribe');
        } catch {
          // Not authenticated - serve the static landing
          assetRequest = landingRequest();
        }
      } else if (!onboardingLandingActive) {
        return redirectWithHeaders('/app/');
      } else {
        try {
          await authenticateRequest(request, env);
          return redirectWithHeaders('/app/');
        } catch {
          // Unauthenticated - serve the static landing
          assetRequest = landingRequest();
        }
      }
    }

    // Onboarding mode: serve the prerendered Astro login page at /login
    // (assets under /landing/login/). In SaaS mode /login falls through to the
    // SPA unchanged. If the landing build is absent, ASSETS not_found_handling
    // falls back to the SPA index.html — graceful degrade.
    if ((path === '/login' || path === '/login/') && onboardingLandingActive && !isSaasModeActive(env.SAAS_MODE)) {
      assetRequest = new Request(new URL('/landing/login/', url).toString(), request);
    }

    // Negotiate only on public pages, after the authenticated root redirects.
    const publicPage = publicLanding && SITEMAP_PATHS.includes(path);
    if (publicPage && (request.method === 'GET' || request.method === 'HEAD')
      && request.headers.get('Accept')?.trim().toLowerCase() === 'text/markdown') {
      return readingDocument(env, request, path, true);
    }

    // For all other routes, serve from static assets
    // With not_found_handling = "single-page-application", missing routes get index.html
    // A cached asset validator knows nothing about a branding update.
    if (request.method === 'GET' && (assetRequest.headers.has('If-None-Match') || assetRequest.headers.has('If-Modified-Since'))
      && (path === '/manifest.webmanifest' || request.headers.get('Accept')?.includes('text/html') || request.headers.get('Sec-Fetch-Dest') === 'document')) {
      assetRequest = new Request(assetRequest);
      assetRequest.headers.delete('If-None-Match');
      assetRequest.headers.delete('If-Modified-Since');
    }
    const assetResponse = await env.ASSETS.fetch(assetRequest);
    const secureResponse = new Response(assetResponse.body, assetResponse);
    secureResponse.headers.delete('X-Powered-By');
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
      secureResponse.headers.set(key, value);
    }
    if (publicPage) secureResponse.headers.append('Vary', 'Accept');
    if (path === '/login' || path === '/login/' ||
      (secureResponse.headers.get('Content-Type')?.startsWith('text/html') &&
        (!publicPage || url.origin !== CANONICAL_ORIGIN))) {
      secureResponse.headers.set('X-Robots-Tag', 'noindex, nofollow');
    }
    // Content-hashed build assets (Astro emits under /_astro/; Vite under
    // /assets/) are immutable for a given URL. Workers Assets otherwise serves
    // them `max-age=0, must-revalidate`; after an Access session expires, a
    // restored page can revalidate CSS/JS and receive login HTML instead of the
    // asset, leaving the live DOM partially styled. Long-cache fingerprinted
    // assets immutably; HTML keeps its revalidating default so content stays fresh.
    // Guard against caching the SPA fallback: with not_found_handling =
    // "single-page-application", a request to a non-existent /_astro/ URL (a stale
    // hashed reference after a deploy, or a crafted request) resolves to index.html
    // (200, text/html). Stamping that immutable would cache the shell forever under
    // an asset URL, so only a real, non-HTML 200 asset is long-cached.
    if (
      (path.includes('/_astro/') || path.startsWith('/assets/')) &&
      assetResponse.status === 200 &&
      secureResponse.headers.get('Content-Type')?.startsWith('text/html') !== true
    ) {
      secureResponse.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    }
    // CSP includes Turnstile origins (challenges.cloudflare.com) because the SPA
    // renders the onboarding landing page with Turnstile widget when onboarding is active.
    // style-src retains 'unsafe-inline' (CF-016): the React SPA renders many inline
    // style={{...}} attributes across components, which CSP nonces/hashes cannot cover
    // (those apply to <style> elements, not the style= attribute). Removing it would break
    // rendering and require rewriting every call site. script-src is already nonce-free and
    // tight; this residual is style-injection-only (low blast radius).
    // Cloudflare Web Analytics is injected manually by the landing layout (so the strict
    // CSP can allow it explicitly instead of weakening to 'unsafe-inline'): its loader origin
    // static.cloudflareinsights.com is added to script-src, and its beacon telemetry endpoint
    // cloudflareinsights.com is added to connect-src.
    secureResponse.headers.set('Content-Security-Policy',
      `default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; connect-src 'self' wss: https://cloudflareinsights.com https://www.gravatar.com; img-src 'self' data: https://www.gravatar.com; script-src 'self' '${DESIGN_READY_CSP_HASH}' 'sha256-6JvomLcj24WT5QuVW1Ir5CvY087vMxpNIO5h/yj/eac=' https://challenges.cloudflare.com https://static.cloudflareinsights.com; frame-src 'self' https://challenges.cloudflare.com; frame-ancestors 'none'; base-uri 'self'; form-action 'self'`
    );
    // The terminal voice control uses the browser microphone only from the
    // authenticated SPA. Keep every other Worker response microphone-denied.
    const isSpaDocument = assetResponse.status === 200
      && secureResponse.headers.get('Content-Type')?.startsWith('text/html') === true
      && (path === '/app' || path.startsWith('/app/'));
    if (isSpaDocument) {
      secureResponse.headers.set('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    }
    if (request.method === 'GET' && path === '/manifest.webmanifest' && assetResponse.status === 200
      && !secureResponse.headers.get('Content-Type')?.startsWith('text/html')) {
      return brandedManifest(secureResponse, env.USAGE_DB);
    }
    if (request.method === 'GET' && assetResponse.status === 200 && assetRequest.url === request.url
      && secureResponse.headers.get('Content-Type')?.startsWith('text/html') && !path.startsWith('/landing/')) {
      return brandedDocument(secureResponse, env.USAGE_DB);
    }
    return secureResponse;
  },
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return renewSessionCookie(request, env, await requestRouter.dispatch(request, env, ctx));
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(runUsageReportScheduler(env));
  },
};

// Export Durable Objects
// Export container class for Durable Objects
export { container } from './container';
export { Timekeeper as timekeeper } from './timekeeper/index';
export { OperatorRegistry } from './operators/registry';
export { OperatorActivity, OperatorDispatcherCapability } from './operators/activity';
export { OperatorRuntimeCapability } from './operators/operator-runtime-capability';
export { OperatorOwnerInferenceAuthority } from './operators/dispatcher-owner-inference';

// Enterprise-mode LLM interceptor (REQ-ENTERPRISE-004). A WorkerEntrypoint the
// container DO wires into container egress via ctx.exports.LlmInterceptor +
// ctx.container.interceptOutboundHttps. Exported here (the Worker entry module)
// so ctx.exports resolves it. Inert unless ENTERPRISE_MODE=active.
export { LlmInterceptor } from './llm-interceptor';

// Enterprise-mode GitHub credential interceptor (REQ-GITHUB-003). A WorkerEntrypoint
// the container DO wires into container egress via ctx.exports.GitHubInterceptor +
// ctx.container.interceptOutboundHttps for the github.com / api.github.com hosts.
// Strips the container's placeholder GH_TOKEN and stamps the real per-user token at
// the boundary, so the real token never enters the container. Inert unless
// ENTERPRISE_MODE=active.
export { GitHubInterceptor } from './github-interceptor';

// Enterprise-mode strict Gateway egress controller (REQ-ENTERPRISE-016). A
// WorkerEntrypoint the container DO wires as a catch-all (interceptOutboundHttps('*', …))
// when the strict-egress toggle is ON, forcing all other-host egress through the
// env.EGRESS Workers VPC binding. Transparent proxy — stamps no identity, preserves
// caller credentials, fails closed. Inert unless ENTERPRISE_MODE=active and the toggle is on.
export { EgressController } from './egress-controller';

// Enterprise-mode Browser Rendering credential interceptor (REQ-BROWSER-008). A
// WorkerEntrypoint the container DO wires for api.cloudflare.com (interceptOutboundHttps)
// whenever an admin Browser Rendering token is configured. Strips the container's placeholder
// CLOUDFLARE_API_TOKEN and injects the real admin token, but ONLY for the wizard-configured
// browser account's /browser-rendering/* path (REST + CDP WebSocket); everything else on
// api.cloudflare.com is routed to the Gateway. The real token never enters the container.
// Inert unless ENTERPRISE_MODE=active.
export { CloudflareBrowserInterceptor } from './cloudflare-browser-interceptor';

// REQUIRED for container outbound interception to function. The @cloudflare/containers
// runtime routes intercepted container HTTPS (interceptOutboundHttps) THROUGH this
// ContainerProxy WorkerEntrypoint to our handlers (LlmInterceptor / GitHubInterceptor /
// EgressController). Per the SDK egress contract: "Without this export, outbound
// interception will not work" — i.e. intercepted requests black-hole. Inert unless the
// container DO actually registers an interceptor (enterprise mode).
export { ContainerProxy } from '@cloudflare/containers';

export { McpPortalInterceptor } from './mcp-portal-interceptor';
