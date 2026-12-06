/**
 * Vault HTML/JS rewriting + the service-worker request selectors.
 *
 * Extracted from src/routes/vault/index.ts (CF-002) so the routing/auth module
 * stays focused on the request chain. This module owns every byte the
 * Worker injects into, or serves to, the browser on behalf of the
 * in-container SilverBullet editor:
 *
 *   - isServiceWorkerRegistration / isServiceWorkerContextFetch: the
 *     SW-registration and SW-context request selectors. The worker bytes
 *     served for registration live in src/routes/vault/native-sw.ts (AD69).
 *   - injectVaultEncryptionConfig: authenticated BootConfig rewriting.
 *   - injectVaultBootstrapHopHtml + VAULT_BOOTSTRAP_COOKIE helpers.
 *   - rewriteVaultBaseHref / rewriteVaultHtmlResponse: base-href adapter.
 *   - filterVaultFsListing: /.fs listing filter.
 *
 * Behaviour is identical to the previous in-vault.ts definitions; these
 * are pure functions with no Worker-runtime dependencies (only the
 * SESSION_ID_PATTERN constant), which is what makes the extraction safe.
 */
import { SESSION_ID_PATTERN, CSRF_COOKIE_NAME, CSRF_HEADER_NAME } from './constants';
import { VAULT_BUCKET_TOKEN_PATTERN } from './vault-bucket-token';
import { toErrorMessage } from './error-types';
import {
  VAULT_COMPLETE_BOOTSTRAP_SOURCE,
  VAULT_CONTROLLED_RELOAD_SOURCE,
  VAULT_PREWARM_BRIDGE_SOURCE,
  VAULT_PREWARM_FOCUS_GUARD_SOURCE,
  VAULT_REGISTER_CANONICAL_WORKER_SOURCE,
  VAULT_UNREGISTER_STALE_WORKERS_SOURCE,
} from './vault-browser-scripts';

/** REQ-VAULT-021: the cookie that carries the real session id for bucket-stable
 * vault URLs (`/api/vault/<token>/...`). Set by the session-keyed open entry. */
const VAULT_SID_COOKIE_NAME = 'cf_vault_sid';

/**
 * The vault URL's first path segment is either a session id (the open/prewarm entry)
 * or a bucket-stable token (the SB-serving path, REQ-VAULT-021). Both are valid inputs
 * to the SB URL builders below, which only ever embed the segment into `/api/vault/<x>/`.
 */
function isValidVaultUrlSegment(segment: string): boolean {
  return SESSION_ID_PATTERN.test(segment) || VAULT_BUCKET_TOKEN_PATTERN.test(segment);
}

/** Read the REQ-VAULT-021 `cf_vault_sid` routing cookie value, or null. */
export function readVaultSidCookie(request: Request): string | null {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === VAULT_SID_COOKIE_NAME) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

/**
 * Synthesise `X-Requested-With: XMLHttpRequest` on a request clone when
 * (and ONLY when) the caller has already validated the request's Origin
 * against the codeflare CORS allowlist. The synthesis lets SilverBullet's
 * client.js writes (which never set the header) bypass the CSRF guard in
 * `authenticateRequest` without weakening protection: per the Fetch spec,
 * browsers always set Origin on cross-origin state-changing requests, so
 * once Origin is allowlist-validated, the X-Requested-With check is
 * redundant defence.
 *
 * Safety invariant (enforced by THIS function, not by call-site ordering):
 *   - If `originValidated` is false → return the original request unchanged.
 *   - If the request already carries `X-Requested-With` → unchanged.
 *   - If the method is not state-changing (GET/HEAD/OPTIONS) → unchanged.
 *   - Otherwise clone the FULL request (preserves body, signal, etc.) and
 *     set the synthesised header.
 *
 * CF-019: when an independent double-submit CSRF cookie is present, this
 * function ALSO echoes its value into the X-Vault-Csrf header on the clone.
 * The Worker reading the cookie and synthesising the matching header has the
 * SAME trust basis as the X-Requested-With synthesis above (originValidated),
 * so SilverBullet's client.js / SPA writes - which cannot set custom headers
 * themselves - satisfy the double-submit check in authenticateRequest. A
 * genuine cross-site attacker never reaches this branch: they cannot produce
 * an allowlisted Origin (or the same-origin no-Origin carve-out) for a
 * cross-site request, so originValidated is false and the request passes
 * through unchanged to hit the cookie/header layer directly.
 *
 * The full-clone form `new Request(request, { headers })` is critical:
 * `authenticateRequest` only reads method + headers today, but the next
 * change there could legitimately need the body (e.g. to verify a CSRF
 * token in the payload); a partial reconstruction would silently fail.
 *
 * Browser baseline this depends on: Origin set on every cross-origin
 * state-changing request. True in all major browsers since 2020
 * (Chrome 76+, Firefox 70+, Safari 13.1+). Older browsers fall through
 * the `originValidated=false` branch and hit the original CSRF guard.
 *
 * Exported solely so the unit test in src/__tests__/routes/vault.test.ts
 * can pin the behavioural cases (validated+write synthesises; validated
 * +read passes through; not-validated passes through; header-already-
 * present passes through; cloned body preserved; case-insensitive method).
 */
export function maybeSynthesizeCsrfHeader(request: Request, originValidated: boolean): Request {
  if (!originValidated) return request;
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return request;
  // CF-019: echo the CSRF cookie into the X-Vault-Csrf header for origin-
  // validated writes when the client did not supply it. This is what makes the
  // token defense-in-depth rather than an independent factor (see access.ts):
  // the Origin allowlist is the primary CSRF defense.
  const csrfCookie = readCsrfCookie(request);
  const needsCsrfEcho = !!csrfCookie && !request.headers.has(CSRF_HEADER_NAME);
  const needsXrwEcho = !request.headers.has('X-Requested-With');
  if (!needsCsrfEcho && !needsXrwEcho) return request;
  const headers = new Headers(request.headers);
  if (needsXrwEcho) headers.set('X-Requested-With', 'XMLHttpRequest');
  if (needsCsrfEcho) headers.set(CSRF_HEADER_NAME, csrfCookie as string);
  return new Request(request, { headers });
}

/**
 * CF-019: append a Set-Cookie for the double-submit CSRF token to `headers`
 * when the request does not already carry one. Called on safe (GET) vault
 * responses so the browser holds a token before issuing any state-changing
 * write. Mutates the passed Headers in place (caller owns a fresh Headers).
 *
 *   - HttpOnly: the value never needs to be read by page JS; the Worker echoes
 *     it into the request header itself (maybeSynthesizeCsrfHeader). HttpOnly
 *     keeps it out of reach of XSS-based exfiltration.
 *   - SameSite=Lax + Secure: standard CSRF cookie hardening.
 *   - Path=/api/vault/<sid>/: scoped to the session's vault namespace.
 *
 * No-op when the cookie is already present (stable token across the session).
 */
export function maybeIssueCsrfCookie(request: Request, headers: Headers, sessionId: string): void {
  if (readCsrfCookie(request)) return;
  if (!isValidVaultUrlSegment(sessionId)) return;
  const token = crypto.randomUUID();
  headers.append(
    'Set-Cookie',
    `${CSRF_COOKIE_NAME}=${token}; Path=/api/vault/${sessionId}/; HttpOnly; SameSite=Lax; Secure`,
  );
}

/** Read the CF-019 double-submit CSRF cookie value, or null. */
function readCsrfCookie(request: Request): string | null {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    if (name === CSRF_COOKIE_NAME) return part.slice(idx + 1).trim() || null;
  }
  return null;
}

/**
 * Identify a browser-initiated Service Worker registration GET. The
 * `service-worker: script` request header is set by the user agent and is
 * a Fetch-spec forbidden header name today, so page JavaScript cannot
 * forge it via `fetch()`. The path-suffix check pins the SilverBullet-
 * served SW URL; any other path falls through to the normal auth chain.
 *
 * Cookie header is intentionally NOT checked. Chrome 76+ strips cookies
 * on SW registration fetches per spec, but Samsung Internet and other
 * Chromium forks may not. Serving the native worker (vault/native-sw.ts,
 * AD69) for this exact request regardless of cookie presence keeps
 * registration browser-agnostic; the response is open-source SilverBullet
 * frontend bytes plus the codeflare key-recovery graft, with no user data.
 * The `service-worker` header alone is sufficient security (forbidden
 * header, not forgeable by page JS).
 */
export function isServiceWorkerRegistration(request: Request, remainingPath: string | undefined): boolean {
  if (request.method !== 'GET') return false;
  if (remainingPath !== '/service_worker.js') return false;
  if (request.headers.get('service-worker') !== 'script') return false;
  return true;
}

/**
 * Identify a fetch issued from the Service Worker context rather than a
 * top-level browser navigation. SilverBullet's native service worker (now
 * served by the vault proxy, see VAULT_NATIVE_SERVICE_WORKER_JS) precaches
 * the shell `/` plus its `/.client/*` assets via `cache.addAll(...)` during
 * `install`. Those precache fetches carry `Sec-Fetch-Mode: no-cors` (or
 * `same-origin`), NOT `navigate` - the browser only sets `navigate` on
 * top-level document loads. The shell-path 302 to the bootstrap-hop is meant
 * for navigations; if it also fires on the SW precache fetch, `cache.addAll`
 * sees a redirect, rejects atomically, and `navigator.serviceWorker.ready`
 * hangs forever. Returning true here lets the dispatcher suppress that 302
 * for SW-context fetches so the precache resolves against the real shell.
 *
 * `Sec-Fetch-Mode` is a browser-set forbidden header (page JS cannot forge
 * it), the same trust basis already relied on at vault.ts for the WS Origin
 * gate. Fail-safe polarity: when the header is ABSENT (older browsers, exotic
 * WebViews, non-browser clients) this returns false, so the 302 still fires
 * and a real navigation is never accidentally served the raw shell without
 * the bootstrap hop. Only an explicit non-`navigate` mode suppresses it.
 *
 * Breadth is deliberate: every non-`navigate` mode (`no-cors`, `same-origin`,
 * `cors`, `websocket`) suppresses the 302, not just the `no-cors`/`same-origin`
 * the precache emits. This is safe because the suppression is applied AFTER the
 * full auth + session-ownership chain in handleVaultRequest, so it only changes
 * whether an already-authorized request is redirected to the hop vs. proxied -
 * it never exposes a path to an unauthenticated caller. The one functional
 * consequence is that a non-navigation same-origin GET to `/` (e.g. a prefetch)
 * would skip the hop; acceptable, since only top-level navigations need it.
 */
export function isServiceWorkerContextFetch(request: Request): boolean {
  const mode = request.headers.get('Sec-Fetch-Mode');
  if (!mode) return false;
  return mode !== 'navigate';
}

/**
 * Inject the per-session vault encryption key into a SilverBullet
 * BootConfig JSON body. The Worker is the canonical source of the key
 * (it lives in the container DO's ctx.storage and is RPC-fetched at
 * request time); any value the container might emit for this field is
 * stale or empty and is overridden here.
 *
 * Fail-loud contract: throws if `bootConfigJson` is not parseable JSON
 * or if `vaultEncryptionKey` is empty. A silently-broken /.config
 * response would still render the SB shell but client-side encryption
 * would fall back to plaintext IDB - a silent data-at-rest regression.
 *
 * Implements REQ-VAULT-008 AC3.
 */
export function injectVaultEncryptionConfig(bootConfigJson: string, vaultEncryptionKey: string): string {
  if (!vaultEncryptionKey) {
    throw new Error('injectVaultEncryptionConfig: vaultEncryptionKey must be non-empty');
  }
  const parsed = JSON.parse(bootConfigJson);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('injectVaultEncryptionConfig: BootConfig must be a JSON object');
  }
  const merged = {
    ...parsed,
    vaultEncryptionKey,
    enableClientEncryption: true,
  };
  return JSON.stringify(merged);
}

const VAULT_PREWARM_QUERY = 'codeflarePrewarm';
const VAULT_PREWARM_ID_QUERY = 'prewarmId';
export const VAULT_PREWARM_BRIDGE_MARKER = 'data-codeflare-vault-prewarm-bridge';
export const VAULT_PREWARM_FOCUS_GUARD_MARKER = 'data-codeflare-vault-prewarm-focus-guard';
export const VAULT_CONTROLLED_RELOAD_MARKER = 'data-codeflare-vault-controlled-reload';
const VAULT_PREWARM_REQUIRED_FILES = ['CONFIG.md', 'Index.md', 'STYLES.md'] as const;

function readVaultPrewarmId(request: Request): string | null {
  const url = new URL(request.url);
  if (url.searchParams.get(VAULT_PREWARM_QUERY) !== '1') return null;
  const prewarmId = url.searchParams.get(VAULT_PREWARM_ID_QUERY);
  if (!prewarmId || prewarmId.length > 128) return null;
  if (!/^[A-Za-z0-9._~-]+$/.test(prewarmId)) return null;
  return prewarmId;
}

export function getVaultPrewarmRedirectSearch(request: Request): string {
  const prewarmId = readVaultPrewarmId(request);
  if (!prewarmId) return '';
  const params = new URLSearchParams({
    [VAULT_PREWARM_QUERY]: '1',
    [VAULT_PREWARM_ID_QUERY]: prewarmId,
  });
  return `?${params.toString()}`;
}

export function injectVaultPrewarmFocusGuard(html: string, prewarmId?: string): string {
  if (html.includes(VAULT_PREWARM_FOCUS_GUARD_MARKER)) return html;
  const headMatch = /<head\b[^>]*>/i.exec(html);
  if (!headMatch || headMatch.index === undefined) return html;
  if (prewarmId !== undefined && (!prewarmId || prewarmId.length > 128 || !/^[A-Za-z0-9._~-]+$/.test(prewarmId))) {
    throw new Error('injectVaultPrewarmFocusGuard: prewarmId must be a safe non-empty token');
  }
  const escapedId = prewarmId === undefined
    ? 'null'
    : JSON.stringify(prewarmId)
      .replace(/<\//g, '<\\/')
      .replace(/<!--/g, '<\\!--')
      .replace(/[\u2028\u2029]/g, (m) => '\\u' + m.charCodeAt(0).toString(16));
  const focusGuardSource = VAULT_PREWARM_FOCUS_GUARD_SOURCE
    .replace(/<\//g, '<\\/')
    .replace(/<!--/g, '<\\!--')
    .replace(/[\u2028\u2029]/g, (m) => '\\u' + m.charCodeAt(0).toString(16));
  const script = '<script ' + VAULT_PREWARM_FOCUS_GUARD_MARKER + '="1">(function () {(' +
    focusGuardSource + ')(window, document, ' + escapedId + ');})();</script>';
  const insertAt = headMatch.index + headMatch[0].length;
  return html.slice(0, insertAt) + script + html.slice(insertAt);
}

export function injectVaultPrewarmBridge(html: string, prewarmId?: string): string {
  if (html.includes(VAULT_PREWARM_BRIDGE_MARKER)) return html;
  if (!html.includes('</head>')) return html;
  if (prewarmId !== undefined && (!prewarmId || prewarmId.length > 128 || !/^[A-Za-z0-9._~-]+$/.test(prewarmId))) {
    throw new Error('injectVaultPrewarmBridge: prewarmId must be a safe non-empty token');
  }
  const escapedId = prewarmId === undefined
    ? 'null'
    : JSON.stringify(prewarmId)
      .replace(/<\//g, '<\\/')
      .replace(/<!--/g, '<\\!--')
      .replace(/[\u2028\u2029]/g, (m) => '\\u' + m.charCodeAt(0).toString(16));
  const requiredFilesJson = JSON.stringify(VAULT_PREWARM_REQUIRED_FILES);
  const runtimeSource = VAULT_PREWARM_BRIDGE_SOURCE
    .replace(/<\//g, '<\\/')
    .replace(/<!--/g, '<\\!--')
    .replace(/[\u2028\u2029]/g, (m) => '\\u' + m.charCodeAt(0).toString(16));
  const script = '<script ' + VAULT_PREWARM_BRIDGE_MARKER + '="1">(function () {(' +
    runtimeSource + ')(window, document, navigator, fetch, ' + escapedId + ', ' + requiredFilesJson + ');})();</script>';
  return html.replace('</head>', `${script}</head>`);
}

/**
 * REQ-VAULT-022 AC5 (open-path safety net): a one-time controlled reload for the real,
 * top-level vault tab. When an already-warmed vault is opened, the browser can load
 * this navigation BEFORE the vault-scoped service worker controls the client
 * (`navigator.serviceWorker.controller` is null on first paint), so SilverBullet
 * boots without the SW-backed local space and renders an empty / partial editor
 * until a manual reload. This reloads the page exactly once -- gated by a
 * verified `sessionStorage` one-shot (no reload if storage fails) -- when a vault SW is active but
 * not yet controlling this client. Inert in the headless prewarm iframe
 * (`window.parent !== window`), on a genuine first boot (no vault SW yet), and when
 * the SW already controls the page (the one-shot is cleared then so a later in-tab
 * navigation can self-heal again). The injected browser-realm source is authored
 * explicitly in vault-browser-scripts.ts and exercised after production-like bundling.
 */
export function injectVaultControlledReload(html: string): string {
  const source = VAULT_CONTROLLED_RELOAD_SOURCE
    .replace(/<\//g, '<\\/')
    .replace(/<!--/g, '<\\!--')
    .replace(/[\u2028\u2029]/g, (m) => '\\u' + m.charCodeAt(0).toString(16));
  const script = '<script ' + VAULT_CONTROLLED_RELOAD_MARKER + '="1">(function () {(' +
    source + ')(window, navigator);})();</script>';
  return html.replace('</head>', `${script}</head>`);
}

/**
 * Render the codeflare bootstrap-hop HTML page. Served from
 * `GET /api/vault/<sid>/.codeflare-bootstrap` and from the shell-path
 * fallback when no `codeflare_vault_bootstrap` cookie is present.
 *
 * The page registers the canonical native worker, prefers an installing or
 * waiting replacement over an old active worker, and waits for activation and
 * exact controller identity. It posts the bucket-stable encryption key via
 * `{type: "set-encryption-key"}` with a private MessagePort, awaiting the native
 * acknowledgement of asynchronous key import before completing. Activation,
 * control and acknowledgement each have a bounded wait. Only then does it set
 * `localStorage["enableEncryption"]`, the bootstrap cookie and the redirect.
 * Controller replacement before completion aborts instead of booting the editor
 * without an armed worker. SilverBullet uses the key for its encrypted IDB stores.
 *
 * Security:
 *   - Throws on empty `vaultEncryptionKey` so a misconfigured DO key
 *     never silently degrades to plaintext IDB.
 *   - Throws on session-id format mismatch.
 *   - The key is embedded as a JSON-literal string, escaping all break-out
 *     vectors (</script>, <!--, U+2028/U+2029).
 *   - The page itself is auth-gated (served by handleVaultRequest only
 *     after authenticateRequest). The native SW URL is auth-bypassed for
 *     the registration GET only; the SW's get-encryption-key message
 *     handler returns the key only to same-origin `event.source` clients.
 *
 * Implements REQ-VAULT-024 AC1/AC2.
 */
export const VAULT_BOOTSTRAP_COOKIE = 'codeflare_vault_bootstrap';
const VAULT_SW_ACTIVATION_TIMEOUT_MS = 10_000;

export function injectVaultBootstrapHopHtml(sessionId: string, vaultEncryptionKey: string, redirectSearch = ''): string {
  if (!vaultEncryptionKey) {
    throw new Error('injectVaultBootstrapHopHtml: vaultEncryptionKey must be non-empty');
  }
  if (!isValidVaultUrlSegment(sessionId)) {
    throw new Error('injectVaultBootstrapHopHtml: sessionId must be a valid vault URL segment');
  }
  if (redirectSearch && !/^\?codeflarePrewarm=1&prewarmId=[A-Za-z0-9._%~-]+$/.test(redirectSearch)) {
    throw new Error('injectVaultBootstrapHopHtml: redirectSearch must be a sanitized prewarm query');
  }
  // Defence-in-depth escapes for the JS-string-literal boundary inside
  // <script>...</script>; keep the embedded values within JSON string literals.
  const escape = (s: string): string =>
    JSON.stringify(s)
      .replace(/<\//g, '<\\/')
      .replace(/<!--/g, '<\\!--')
      .replace(/[\u2028\u2029]/g, (m) => '\\u' + m.charCodeAt(0).toString(16));
  const escapedKey = escape(vaultEncryptionKey);
  const escapedSid = escape(sessionId);
  const escapedCookie = escape(VAULT_BOOTSTRAP_COOKIE);
  const escapedRedirectSearch = escape(redirectSearch);
  const completeBootstrapSource = VAULT_COMPLETE_BOOTSTRAP_SOURCE
    .replace(/<\//g, '<\\/')
    .replace(/<!--/g, '<\\!--')
    .replace(/[\u2028\u2029]/g, (m) => '\\u' + m.charCodeAt(0).toString(16));
  const unregisterStaleWorkersSource = VAULT_UNREGISTER_STALE_WORKERS_SOURCE
    .replace(/<\//g, '<\\/')
    .replace(/<!--/g, '<\\!--')
    .replace(/[\u2028\u2029]/g, (m) => '\\u' + m.charCodeAt(0).toString(16));
  const registerCanonicalWorkerSource = VAULT_REGISTER_CANONICAL_WORKER_SOURCE
    .replace(/<\//g, '<\\/')
    .replace(/<!--/g, '<\\!--')
    .replace(/[\u2028\u2029]/g, (m) => '\\u' + m.charCodeAt(0).toString(16));
  // The cookie and redirect run ONLY inside the SW-success branch.
  // If SW registration or the postMessage handoff fails (private mode,
  // SW disabled, exotic browser), we must NOT set the cookie or redirect
  // - falling through to SB without a key in the SW would silently boot
  // unencrypted IDB, the exact regression this REQ exists to prevent.
  // Instead, show an inline failure UI so the user sees the problem
  // and can retry instead of getting opaquely-plaintext storage.
  return '<!doctype html>\n' +
    '<html><head><meta charset="utf-8"><title>Codeflare vault loading</title>' +
    '<style>html,body{height:100%;margin:0;background:#1e1e1e;color:#ccc;' +
    'font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;' +
    'align-items:center;justify-content:center;text-align:center;padding:1em}</style>' +
    '</head><body><div id="status">Loading vault\u2026</div><script>' +
    '(async function () {' +
    'var sid = ' + escapedSid + ';' +
    'var key = ' + escapedKey + ';' +
    'var cookieName = ' + escapedCookie + ';' +
    'var scope = "/api/vault/" + sid + "/";' +
    'var completeBootstrap = ' + completeBootstrapSource + ';' +
    'var unregisterStaleVaultServiceWorkers = ' + unregisterStaleWorkersSource + ';' +
    'var registerCanonicalWorker = ' + registerCanonicalWorkerSource + ';' +
    'var el = document.getElementById("status");' +
    'function fail(msg) {' +
    'if (el) el.textContent = "Vault could not start encryption: " + msg + ". Reload to retry.";' +
    'console.warn("Codeflare vault bootstrap:", msg);' +
    '}' +
    'function step(msg) { if (el) el.textContent = msg; console.log("vault-hop:", msg); }' +
    'if (!navigator.serviceWorker) { fail("browser does not support service workers"); return; }' +
    'try {' +
    'step("Removing old service workers...");' +
    'var reg = await registerCanonicalWorker(navigator.serviceWorker, scope, new URL(scope, location.origin).href, unregisterStaleVaultServiceWorkers);' +
    'step("Registered service worker...");' +
    'try { reg = await reg.update(); } catch (_) {}' +
    'step("Registered. SW state: " + (reg.active ? "active" : reg.installing ? "installing" : reg.waiting ? "waiting" : "none"));' +
    'var sw = reg.installing || reg.waiting || reg.active;' +
    'if (!sw) { fail("no service worker instance after registration"); return; }' +
    'if (sw.scriptURL !== new URL(scope + "service_worker.js", location.origin).href) throw new Error("unexpected service worker script");' +
    'if (sw.state !== "activated") {' +
    'step("Waiting for activation (state: " + sw.state + ")...");' +
    'await new Promise(function (resolve, reject) {' +
    'var timer = setTimeout(function () { sw.removeEventListener("statechange", check); reject(new Error("activation timed out after " + (' + VAULT_SW_ACTIVATION_TIMEOUT_MS + ' / 1000) + " s (state: " + sw.state + ")")); }, ' + VAULT_SW_ACTIVATION_TIMEOUT_MS + ');' +
    'function check() {' +
    'if (sw.state === "activated") { clearTimeout(timer); sw.removeEventListener("statechange", check); resolve(); return; }' +
    'if (sw.state === "redundant") { clearTimeout(timer); sw.removeEventListener("statechange", check); reject(new Error("service worker became redundant")); return; }' +
    '}' +
    'sw.addEventListener("statechange", check);' +
    'check();' +
    '});' +
    '}' +
    'var serviceWorker = navigator.serviceWorker;' +
    'if (serviceWorker.controller !== sw) {' +
    'await new Promise(function (resolve, reject) {' +
    'var timer = setTimeout(function () { finish(new Error("service worker control timed out")); }, ' + VAULT_SW_ACTIVATION_TIMEOUT_MS + ');' +
    'function finish(error) {' +
    'clearTimeout(timer); serviceWorker.removeEventListener("controllerchange", check); sw.removeEventListener("statechange", check);' +
    'if (error) reject(error); else resolve();' +
    '}' +
    'function check() {' +
    'if (sw.state === "redundant") { finish(new Error("service worker became redundant")); return; }' +
    'if (serviceWorker.controller === sw && sw.state === "activated") finish();' +
    '}' +
    'serviceWorker.addEventListener("controllerchange", check); sw.addEventListener("statechange", check); check();' +
    '});' +
    '}' +
    'step("Posting encryption key...");' +
    'await new Promise(function (resolve, reject) {' +
    'var channel = new MessageChannel();' +
    'var settled = false;' +
    'var timer = setTimeout(function () { finish(new Error("encryption key acknowledgement timed out")); }, ' + VAULT_SW_ACTIVATION_TIMEOUT_MS + ');' +
    'function finish(error) {' +
    'if (settled) return; settled = true; clearTimeout(timer);' +
    'serviceWorker.removeEventListener("controllerchange", check); sw.removeEventListener("statechange", check);' +
    'channel.port1.onmessage = null; channel.port1.close(); channel.port2.close();' +
    'if (error) reject(error); else resolve();' +
    '}' +
    'function check() {' +
    'if (serviceWorker.controller !== sw || sw.state !== "activated") finish(new Error("service worker changed during encryption handoff"));' +
    '}' +
    'channel.port1.onmessage = function (event) {' +
    'if (event.data && event.data.type === "encryption-key-set") { check(); if (!settled) finish(); }' +
    '};' +
    'serviceWorker.addEventListener("controllerchange", check); sw.addEventListener("statechange", check); check();' +
    'if (!settled) {' +
    'try { sw.postMessage({ type: "set-encryption-key", key: key }, [channel.port2]); } catch (error) { finish(error); }' +
    '}' +
    '});' +
    'if (serviceWorker.controller !== sw || sw.state !== "activated") throw new Error("service worker changed before bootstrap completion");' +
    'step("Redirecting...");' +
    'completeBootstrap(localStorage, document, location, cookieName, scope, ' + escapedRedirectSearch + ');' +
    '} catch (e) {' +
    'fail(e && e.message ? e.message : String(e));' +
    'return;' +
    '}' +
    '})();' +
    '</script></body></html>';
}

/**
 * Check if the request carries the `codeflare_vault_bootstrap` cookie,
 * which the bootstrap-hop page sets after the current canonical controller
 * acknowledges importing the encryption key. Used by `handleVaultRequest` shell-path dispatch
 * to decide whether to serve the bootstrap-hop or proceed to the real
 * SB shell.
 *
 * Cookies are matched by name only - the value is always "1" set by the
 * hop page. A missing cookie or any other value returns false.
 */
export function hasVaultBootstrapCookie(request: Request): boolean {
  const cookieHeader = request.headers.get('Cookie');
  if (!cookieHeader) return false;
  const cookies = cookieHeader.split(';');
  for (const cookie of cookies) {
    const idx = cookie.indexOf('=');
    if (idx === -1) continue;
    const name = cookie.slice(0, idx).trim();
    const value = cookie.slice(idx + 1).trim();
    if (name === VAULT_BOOTSTRAP_COOKIE && value === '1') return true;
  }
  return false;
}

/**
 * Filter a SilverBullet `/.fs` JSON listing response, removing entries
 * whose `name` starts with `graphify-out/` plus generated
 * `Raw/Graphs/*.html` visualisations. The vault contains agent-derived
 * graph artifacts (sometimes multi-MB graph.html) that must not appear
 * in the SB UI's space listing - they would clutter the tree, slow
 * initial sync, trigger useless document indexing, and confuse the user.
 *
 * Server-side filter (here) is the canonical enforcement point because
 * the SB binary embeds its own listing logic and we cannot reach in
 * to add an exclude pattern. Treeview UI exclusion (AC7) is a parallel
 * surface guard for the editor's tree pane.
 *
 * Fail-safe: returns the input string unchanged on any parse error or
 * if the body is not a JSON array - never breaks a 200 response just
 * because the upstream shape drifted.
 *
 * Implements REQ-VAULT-015 AC1.
 */
function isAgentMemoryName(name: string): boolean {
  return name === 'Memory' || name.startsWith('Memory/');
}

/** Root agent memory is not part of the browser's Vault space, even for stale clients. */
export function isAgentMemoryVaultPath(remainingPath: string): boolean {
  let path: string;
  try { path = decodeURIComponent(remainingPath); }
  catch { return false; } // The upstream file router rejects invalid path escapes.
  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '..') segments.pop();
    else if (segment && segment !== '.') segments.push(segment);
  }
  const offset = segments[0] === '.fs' ? 1 : 0;
  return isAgentMemoryName(segments.slice(offset).join('/'));
}

function isGeneratedVaultListingName(name: string): boolean {
  if (name.startsWith('graphify-out/')) return true;
  // Machine-owned session-capture memory. The capture pipeline rewrites
  // Raw/Sessions/ every ~15 messages; leaving it in the SB client listing made
  // the browser perpetually re-sync + re-index hundreds of logs the user never
  // opens, so a long session's IndexedDB went stale and was slow to refresh.
  // The files stay on disk for R2 + the memory graph; they just never enter the
  // client's space sync/index.
  if (name.startsWith('Raw/Sessions/')) return true;
  return /^Raw\/Graphs\/[^/]+\.html$/i.test(name);
}

/**
 * Guard for client-originated mutations to filtered (machine-owned) paths.
 * Those paths are hidden from the client listing (isGeneratedVaultListingName),
 * so a client that stops seeing them on refresh could emit a sync-delete;
 * rejecting mutating methods to them keeps the on-disk memory the capture
 * pipeline owns safe. Reads (GET/HEAD) pass through untouched. The capture
 * pipeline itself writes Raw/Sessions/ via the container filesystem, never
 * through this proxy, so it is unaffected. Implements REQ-VAULT-015 AC1.
 */
export function isFilteredVaultMutation(method: string, remainingPath: string): boolean {
  const m = method.toUpperCase();
  if (m !== 'PUT' && m !== 'DELETE' && m !== 'PATCH' && m !== 'POST') return false;
  return isGeneratedVaultListingName(remainingPath.replace(/^\/+/, ''));
}

export function filterVaultFsListing(body: string): string {
  try {
    const parsed = JSON.parse(body);
    if (!Array.isArray(parsed)) return body;
    const filtered = parsed.filter((entry) => {
      if (entry == null || typeof entry !== 'object') return true;
      const name = (entry as { name?: unknown }).name;
      if (typeof name !== 'string') return true;
      return !isAgentMemoryName(name) && !isGeneratedVaultListingName(name);
    });
    // Pass through the original body byte-for-byte when nothing was
    // filtered so any upstream ETag / cache-validation key the SB
    // binary may rely on stays intact (no-op safety).
    if (filtered.length === parsed.length) return body;
    return JSON.stringify(filtered);
  } catch {
    // CF-026: fail-safe - never break a 200 listing because the upstream
    // shape drifted; return the body untouched (see JSDoc fail-safe note).
    return body;
  }
}

/**
 * Same-origin fallback for the CSRF synthesis gate. Returns true when
 * the request is a state-changing method (POST/PUT/PATCH/DELETE) AND
 * the Origin header is absent. SilverBullet's attachment upload path
 * (PUT `/api/vault/<sid>/Inbox/<file>`) lands at the Worker without an
 * Origin header in some browser configurations; treating it as
 * same-origin closes the 401 gap. Returns false on safe methods and on
 * any state-changing method that supplied an Origin (the caller still
 * runs the allowlist check on the Origin).
 *
 * Implements REQ-VAULT-009 AC1+AC4.
 */
export function inferOriginValidated(request: Request): boolean {
  if (request.headers.get('Origin')) return false;
  // Defence-in-depth note (code-reviewer 1st report H4): per Fetch spec,
  // modern browsers always set Origin on state-changing requests, so an
  // attacker browser cannot forge "no Origin" to bypass CSRF. If a
  // future hardening pass wants belt-and-braces, also require
  // `Sec-Fetch-Site: same-origin` here (Chromium/Firefox/Safari all set
  // it). We do NOT require it today because some embedded WebViews
  // omit Sec-Fetch-Site, and SilverBullet's PUT path needs to remain
  // reachable from those.
  const method = request.method.toUpperCase();
  return method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
}

export interface RewriteResult {
  readonly rewritten: string;
  readonly wasNoOp: boolean;
}

export function rewriteVaultBaseHref(html: string, sessionId: string): RewriteResult {
  const prefix = `/api/vault/${sessionId}`;
  const rewritten = html.replace(
    /<base\s+href="\/"\s*\/?>/gi,
    `<base href="${prefix}/" />`,
  );
  return { rewritten, wasNoOp: rewritten === html };
}

export async function rewriteVaultHtmlResponse(
  response: Response,
  urlSegment: string,
  remainingPath: string,
  pathname: string,
  contentType: string,
  logger: { warn: (msg: string, meta?: Record<string, unknown>) => void },
  request?: Request,
): Promise<Response> {
  const body = await response.text();
  const { rewritten: baseRewritten, wasNoOp } = rewriteVaultBaseHref(body, urlSegment);
  let rewritten = baseRewritten;

  const isShellPath = remainingPath === '/' || remainingPath === '/index.html';
  if (response.status === 200 && isShellPath) {
    try {
      const prewarmId = request ? readVaultPrewarmId(request) ?? undefined : undefined;
      rewritten = injectVaultPrewarmFocusGuard(rewritten, prewarmId);
      rewritten = injectVaultPrewarmBridge(rewritten, prewarmId);
      // Only the real top-level open gets the controlled-reload safety net; the
      // headless prewarm iframe must never reload itself (it self-excludes anyway).
      if (prewarmId === undefined) {
        rewritten = injectVaultControlledReload(rewritten);
      }
    } catch (err) {
      logger.warn('vault boot-script injection skipped', { error: toErrorMessage(err) });
    }
  }
  // Warn for every successful editor document whose base rewrite was a no-op,
  // including deep SPA reloads. A body without a document head is an upstream
  // error fragment rather than a successfully served editor page.
  if (wasNoOp && response.status === 200 && (isShellPath || /<head\b/i.test(body))) {
    logger.warn('vault base-href rewrite no-op', { pathname, contentType });
  }
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  // CF-019: issue the double-submit CSRF cookie on this safe (GET) HTML
  // response so the SPA holds a token before it issues any write. `request`
  // is optional only for the existing unit tests that call this helper
  // without it; the production call site (handleVaultRequest) always passes it.
  if (request && request.method === 'GET') {
    maybeIssueCsrfCookie(request, headers, urlSegment);
  }
  return new Response(rewritten, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
