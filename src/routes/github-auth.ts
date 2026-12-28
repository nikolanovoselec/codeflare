/**
 * GitHub OAuth routes for SaaS mode authentication.
 *
 * Replaces Cloudflare Access when SAAS_MODE=active and OAUTH_CLIENT_ID is set.
 * Mounts at /auth/github - login, callback, and logout.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { signSessionJWT, SESSION_JWT_AUD, cookieDomainAttr } from '../lib/session-jwt';
import { createLogger } from '../lib/logger';
import { toError } from '../lib/error-types';
import { parseUserRecord, updateUserRecord } from '../lib/user-record';
import { getBaseUrl, SETUP_KEYS } from '../lib/kv-keys';
import { isActiveTier, isEnterpriseMode } from '../lib/subscription';
import { isOnboardingLandingPageActive, isSaasModeActive } from '../lib/onboarding';
import { getAdminEmails } from '../lib/access-policy';
import { sendAccessRequestNotification, sendAccessRequestConfirmation } from '../lib/email';
import { signOauthState, verifyOauthState, parseOauthState, claimOauthNonce, connectReturnPath } from '../lib/oauth-state';
import { createRateLimiter } from '../middleware/rate-limit';
import { authenticateRequest } from '../lib/access';
import { connectGithub, connectStateSecret, getGithubProvider, CONNECT_CALLBACK_PATH } from '../lib/github-token';

const logger = createLogger('github-auth');

const app = new Hono<{ Bindings: Env }>();

/** Rate limit callback to prevent GitHub API exhaustion (10 req/min per IP) */
const callbackRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  keyPrefix: 'github-auth',
});

/**
 * Rate limit /login. Each call now performs an HMAC sign + redirect
 * response, so an unauthenticated attacker could otherwise drive
 * arbitrary HMAC ops. 30/min/IP is generous for legitimate retries
 * during 2FA setup or first-time GitHub registration.
 */
const loginRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 30,
  keyPrefix: 'github-login',
});

// ---------------------------------------------------------------------------
// GET /login - Redirect to GitHub OAuth authorize
// ---------------------------------------------------------------------------
app.get('/login', loginRateLimiter, async (c) => {
  const clientId = c.env.OAUTH_CLIENT_ID;
  if (!clientId || !c.env.OAUTH_CLIENT_SECRET || !c.env.OAUTH_JWT_SECRET) {
    // Return 404 instead of 500 on non-SaaS deployments so the route
    // looks unmounted to outside callers (no information disclosure
    // about misconfiguration).
    return c.notFound();
  }

  // Stateless HMAC-signed state. No cookie -> works on iOS WebKit
  // (Safari + Brave) where ITP suppressed the SameSite=Lax oauth_state
  // cookie on the github.com -> codeflare.ch redirect bounce-back.
  const state = await signOauthState(c.env.OAUTH_JWT_SECRET);
  const origin = await getBaseUrl(c.env.KV, c.req.url);
  const redirectUri = `${origin}/auth/github/callback`;

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'user:email',
    state,
  });

  return c.redirect(`https://github.com/login/oauth/authorize?${params.toString()}`);
});

// Sign-in is identity-only. Never pass these credentials to GitHub Connect or its store.
async function exchangeLoginToken(clientId: string, clientSecret: string,
  grant: { code: string } | { grant_type: 'refresh_token'; refresh_token: string }) {
  const response = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, ...grant }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error('GitHub login token exchange failed');
  const data = await response.json() as { access_token?: unknown; refresh_token?: unknown; error?: unknown } | null;
  const validToken = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && !/[^!-~]/.test(value);
  if (!data || data.error || !validToken(data.access_token)) throw new Error('Invalid GitHub login token response');
  return { accessToken: data.access_token, refreshToken: validToken(data.refresh_token) ? data.refresh_token : undefined };
}

function loadLoginProfile(accessToken: string) {
  const headers = { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'Codeflare' };
  return Promise.allSettled([
    fetch('https://api.github.com/user', { headers, signal: AbortSignal.timeout(10_000) }),
    fetch('https://api.github.com/user/emails', { headers, signal: AbortSignal.timeout(10_000) }),
  ]);
}

// ---------------------------------------------------------------------------
// GET /callback - Exchange code for token, issue session JWT
// ---------------------------------------------------------------------------
app.get('/callback', callbackRateLimiter, async (c) => {
  const { OAUTH_CLIENT_ID: clientId, OAUTH_CLIENT_SECRET: clientSecret } = c.env;
  if (!clientId || !clientSecret || !c.env.OAUTH_JWT_SECRET) {
    // See /login: 404 instead of 500 on non-SaaS deployments.
    return c.notFound();
  }

  const url = new URL(c.req.url);

  // Read base URL once for all redirects in this handler
  const base = await getBaseUrl(c.env.KV, c.req.url);

  // GitHub returns ?error= when user denies or something goes wrong.
  // Allow-list known error codes to prevent reflected content in the redirect URL.
  const KNOWN_ERRORS = new Set(['access_denied', 'redirect_uri_mismatch', 'application_suspended']);
  const errorParam = url.searchParams.get('error');
  if (errorParam) {
    const safeError = KNOWN_ERRORS.has(errorParam) ? errorParam : 'oauth_error';
    return c.redirect(`${base}/?error=${encodeURIComponent(safeError)}`);
  }

  // Validate state - HMAC signature + 30-minute iat window (CSRF protection).
  // On failure, redirect to the login page with an error param so the user
  // gets a clean retry path instead of a raw JSON 403.
  const queryState = url.searchParams.get('state');
  if (!queryState || !(await verifyOauthState(queryState, c.env.OAUTH_JWT_SECRET))) {
    return c.redirect(`${base}/?error=session-expired`);
  }

  // Single-use enforcement: the nonce inside the verified state must not
  // have been redeemed before. Closes the OAuth-CSRF replay window where
  // an attacker who captures a state token (browser history, referrer
  // leak, server log) could otherwise race the legitimate user to
  // /callback within the 30-minute window using the attacker's own
  // GitHub authorization code. parseOauthState returns the nonce only
  // after verifyOauthState has already succeeded above, so we trust it.
  const parsed = parseOauthState(queryState);
  if (!parsed || !(await claimOauthNonce(c.env.KV, parsed.nonce, 1800))) {
    return c.redirect(`${base}/?error=session-expired`);
  }

  const code = url.searchParams.get('code');
  if (!code) {
    return c.json({ error: 'Missing authorization code' }, 400);
  }

  let grant: Awaited<ReturnType<typeof exchangeLoginToken>>;
  try {
    grant = await exchangeLoginToken(clientId, clientSecret, { code });
  } catch {
    logger.error('GitHub login token exchange failed');
    return c.json({ error: 'GitHub authentication failed' }, 502);
  }

  // Fetch user profile + emails
  let userId: number;
  let userLogin: string;
  let requesterName: string;
  let email: string | null = null;
  try {
    let profile = await loadLoginProfile(grant.accessToken);
    if (grant.refreshToken && profile.some(read => read.status === 'fulfilled' && read.value.status === 401)) {
      const refreshed = await exchangeLoginToken(clientId, clientSecret, {
        grant_type: 'refresh_token', refresh_token: grant.refreshToken,
      });
      // Verify both identity and email using the same refreshed bearer.
      profile = await loadLoginProfile(refreshed.accessToken);
    }

    const [user, emailsResult] = profile;
    if (user.status !== 'fulfilled' || emailsResult.status !== 'fulfilled' || !user.value.ok || !emailsResult.value.ok) {
      throw new Error('GitHub login identity lookup failed');
    }
    const userRes = user.value;
    const emailsRes = emailsResult.value;

    const userData = await userRes.json() as { id: number; login: string; name?: unknown };
    userId = userData.id;
    userLogin = userData.login;
    requesterName = (typeof userData.name === 'string' && userData.name.trim()) || userLogin;

    const emails = await emailsRes.json() as Array<{ email: string; primary: boolean; verified: boolean }>;
    const primary = emails.find(e => e.primary && e.verified);
    email = primary?.email ?? null;
  } catch {
    logger.error('GitHub login profile verification failed');
    return c.json({ error: 'Failed to fetch GitHub profile' }, 502);
  }

  // Reject if no verified email
  if (!email) {
    return c.redirect(`${base}/?error=no-verified-email`);
  }

  // Sign session JWT
  const jwt = await signSessionJWT(
    { email: email.toLowerCase().trim(), sub: String(userId), ghLogin: userLogin, aud: SESSION_JWT_AUD },
    c.env.OAUTH_JWT_SECRET,
  );

  // Determine redirect based on user state
  const normalizedEmail = email.toLowerCase().trim();
  const userRecord = parseUserRecord(await c.env.KV.get(`user:${normalizedEmail}`, 'json'));
  const isActive = userRecord ? isActiveTier(userRecord.subscriptionTier) : false;

  // Onboarding mode (no SaaS, non-enterprise): a non-active visitor who signs in
  // is submitting an access request, not subscribing. Idempotently record the
  // request, notify the admin, confirm to the user, and land on the login page's
  // "request submitted" confirmation state. SaaS / default modes are unchanged.
  const onboardingAccessRequest =
    !isActive &&
    isOnboardingLandingPageActive(c.env.ONBOARDING_LANDING_PAGE) &&
    !isSaasModeActive(c.env.SAAS_MODE) &&
    !isEnterpriseMode(c.env);

  let redirectTo: string;
  if (isActive) {
    redirectTo = `${base}/app/`;
  } else if (onboardingAccessRequest) {
    // Idempotency: only stamp + notify the first time. A user record with
    // requestedAt already set means the request was already submitted.
    if (!userRecord?.requestedAt) {
      const requestedAt = new Date().toISOString();
      // Mirror /request-access: ensure a pending user record exists carrying
      // requestedAt. updateUserRecord merges onto whatever exists (or {}),
      // so first-time onboarding users get a pending record provisioned here.
      await updateUserRecord(c.env.KV, normalizedEmail, {
        ...(userRecord ? {} : { addedBy: 'github-oauth', addedAt: requestedAt, role: 'user', accessTier: 'pending', subscriptionTier: 'pending' }),
        requestedAt, requesterName,
      });
      try {
        const adminEmails = await getAdminEmails(c.env.KV);
        await sendAccessRequestNotification({
          userEmail: normalizedEmail,
          requestedAt,
          remoteIp: null,
          adminEmails,
          env: c.env,
        });
      } catch (err) {
        logger.error('Failed to send onboarding access request notification', toError(err));
      }
      try {
        await sendAccessRequestConfirmation({ userEmail: normalizedEmail, env: c.env });
      } catch (err) {
        logger.error('Failed to send onboarding access request confirmation', toError(err));
      }
    }
    redirectTo = `${base}/login?status=requested`;
  } else {
    redirectTo = `${base}/app/subscribe`;
  }

  const domainAttr = cookieDomainAttr(await c.env.KV.get(SETUP_KEYS.CUSTOM_DOMAIN));
  c.header('Set-Cookie', `codeflare_session=${jwt}; HttpOnly; Secure; SameSite=Lax; Path=/${domainAttr}; Max-Age=3600`);
  logger.info('GitHub OAuth login successful', { email, ghLogin: userLogin });
  return c.redirect(redirectTo);
});

// ---------------------------------------------------------------------------
// GET /connect/callback - Connect GitHub (capture a repo-scoped token).
//
// Provider-driven (GitHub App in enterprise/EMU, OAuth App in SaaS) and distinct
// from the SaaS login /callback: it mints no session cookie. Identity is
// re-derived from the live session (same browser, cookies present on the
// bounce-back); the token is stored against that user's bucket. State is HMAC-
// signed (CSRF) + single-use (nonce), exactly like the login flow.
// ---------------------------------------------------------------------------
app.get('/connect/callback', callbackRateLimiter, async (c) => {
  const base = await getBaseUrl(c.env.KV, c.req.url);
  const dashboard = `${base}/app/`;
  const url = new URL(c.req.url);
  const queryState = url.searchParams.get('state');
  const providerError = url.searchParams.get('error');
  if (providerError && !queryState) {
    return c.redirect(`${dashboard}?github=denied`);
  }

  const secret = connectStateSecret(c.env);
  const provider = await getGithubProvider(c.env);
  if (!secret || !provider) {
    return c.redirect(`${dashboard}?github=unavailable`);
  }

  // Re-derive identity from the live session FIRST: the state is bound to the
  // initiating user's bucket, so the bucket must be known before the state can
  // be verified. This closes the OAuth token-fixation CSRF — a state minted for
  // another user (or by the unbound /login flow) cannot verify against this
  // session's bucket, so an attacker's code+state cannot plant their token here.
  let bucketName: string;
  try {
    ({ bucketName } = await authenticateRequest(c.req.raw, c.env));
  } catch {
    return c.redirect(`${base}/?error=session-expired`);
  }

  if (!queryState || !(await verifyOauthState(queryState, secret, 1800, bucketName))) {
    return c.redirect(`${dashboard}?github=expired`);
  }
  const parsed = parseOauthState(queryState);
  if (!parsed || !(await claimOauthNonce(c.env.KV, parsed.nonce, 1800))) {
    return c.redirect(`${dashboard}?github=expired`);
  }

  const appUrl = base + connectReturnPath(parsed.nonce);
  if (providerError) return c.redirect(`${appUrl}?github=denied`);

  const code = url.searchParams.get('code');
  if (!code) {
    return c.redirect(`${appUrl}?github=error`);
  }

  try {
    await connectGithub(c.env, bucketName, code, `${base}${CONNECT_CALLBACK_PATH}`);
  } catch (err) {
    logger.error('GitHub connect failed', toError(err));
    return c.redirect(`${appUrl}?github=error`);
  }

  return c.redirect(`${appUrl}?github=connected`);
});

// ---------------------------------------------------------------------------
// GET /logout - Clear session cookie
// ---------------------------------------------------------------------------
app.get('/logout', async (c) => {
  // Domain must match the set-cookie attributes or the browser won't clear it.
  const domainAttr = cookieDomainAttr(await c.env.KV.get(SETUP_KEYS.CUSTOM_DOMAIN));
  c.header('Set-Cookie', `codeflare_session=; HttpOnly; Secure; SameSite=Lax; Path=/${domainAttr}; Max-Age=0`);
  const base = await getBaseUrl(c.env.KV, c.req.url);
  return c.redirect(`${base}/`);
});

export default app;
