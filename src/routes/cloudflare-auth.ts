/**
 * Cloudflare Connect OAuth callback (mounted at /auth/cloudflare).
 *
 * Mirror of the GitHub connect callback (routes/github-auth.ts). Mints no session
 * cookie: identity is re-derived from the live session (same browser, cookies
 * present on the bounce-back) and the token is stored against that user's bucket.
 * State is HMAC-signed (CSRF) + single-use (nonce) + bound to the initiating
 * bucket, exactly like the GitHub connect flow.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { createLogger } from '../lib/logger';
import { getBaseUrl } from '../lib/kv-keys';
import { verifyOauthState, parseOauthState, claimOauthNonce, connectReturnPath } from '../lib/oauth-state';
import { createRateLimiter } from '../middleware/rate-limit';
import { authenticateRequest } from '../lib/access';
import {
  CloudflareAccountPolicyError,
  CloudflareNoAccountsError,
  CloudflareTokenEndpointError,
  connectCloudflare,
  getCloudflareProvider,
  connectStateSecret,
  CONNECT_CALLBACK_PATH,
} from '../lib/cloudflare-token';

const logger = createLogger('cloudflare-auth');

function providerFailureOutcome(code: string | undefined) {
  if (code === 'invalid_scope') return 'invalid-scope';
  if (code === 'temporarily_unavailable') return 'provider-unavailable';
  return 'error';
}

const app = new Hono<{ Bindings: Env; Variables: { requestId?: string } }>();

/** Rate limit the callback to prevent token-endpoint exhaustion (10 req/min per IP). */
const callbackRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 10,
  keyPrefix: 'cloudflare-auth',
});

// GET /connect/callback — capture an account-scoped Cloudflare token.
app.get('/connect/callback', callbackRateLimiter, async (c) => {
  const base = await getBaseUrl(c.env.KV, c.req.url);
  const dashboard = `${base}/app/`;
  const url = new URL(c.req.url);
  const queryState = url.searchParams.get('state');
  const providerError = url.searchParams.get('error');
  const failure = providerError === 'access_denied' ? 'denied' : providerFailureOutcome(providerError ?? undefined);
  if (providerError && !queryState) {
    return c.redirect(`${dashboard}?cloudflare=${failure}`);
  }

  const secret = connectStateSecret(c.env);
  const provider = await getCloudflareProvider(c.env);
  if (!secret || !provider) {
    return c.redirect(`${dashboard}?cloudflare=unavailable`);
  }

  // Re-derive identity from the live session FIRST so the bucket is known before
  // the bucket-bound state can be verified (OAuth token-fixation CSRF defense).
  let bucketName: string;
  try {
    ({ bucketName } = await authenticateRequest(c.req.raw, c.env));
  } catch {
    return c.redirect(`${base}/?error=session-expired`);
  }

  if (!queryState || !(await verifyOauthState(queryState, secret, 1800, bucketName))) {
    return c.redirect(`${dashboard}?cloudflare=expired`);
  }
  const parsed = parseOauthState(queryState);
  if (!parsed || !(await claimOauthNonce(c.env.KV, parsed.nonce, 1800))) {
    return c.redirect(`${dashboard}?cloudflare=expired`);
  }

  const appUrl = base + connectReturnPath(parsed.nonce);
  if (providerError) return c.redirect(`${appUrl}?cloudflare=${failure}`);

  const code = url.searchParams.get('code');
  if (!code) {
    return c.redirect(`${appUrl}?cloudflare=error`);
  }

  try {
    const { accountId } = await connectCloudflare(c.env, bucketName, code, `${base}${CONNECT_CALLBACK_PATH}`);
    // A selected account is valid for the new grant; otherwise prompt for selection.
    return c.redirect(`${appUrl}?cloudflare=${accountId ? 'connected' : 'select-account'}`);
  } catch (err) {
    if (err instanceof CloudflareAccountPolicyError) return c.redirect(`${appUrl}?cloudflare=account-not-allowed`);
    if (err instanceof CloudflareNoAccountsError) return c.redirect(`${appUrl}?cloudflare=no-accounts`);
    const requestId = c.get('requestId');
    logger.error('Cloudflare connect failed', undefined, {
      ...(requestId ? { requestId } : {}),
      ...(err instanceof CloudflareTokenEndpointError
        ? { outcome: 'token_exchange_failed', providerCode: err.providerCode, providerStatus: err.providerStatus }
        : { outcome: 'connection_failed' }),
    });
    const outcome = providerFailureOutcome(err instanceof CloudflareTokenEndpointError ? err.providerCode : undefined);
    return c.redirect(`${appUrl}?cloudflare=${outcome}`);
  }
});

export default app;
