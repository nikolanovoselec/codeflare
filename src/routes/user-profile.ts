// user-profile.ts = current user identity (GET /api/user). See users.ts for admin CRUD.
import { Hono } from 'hono';
import type { Env } from '../types';
import { authMiddleware, AuthVariables } from '../middleware/auth';
import { createRateLimiter } from '../middleware/rate-limit';
import { isOnboardingLandingPageActive, isSaasModeActive } from '../lib/onboarding';
import { getEffectiveTierForUser, getTierConfig, isEnterpriseMode } from '../lib/subscription';
import { getOrCreateScopedR2Token } from '../lib/r2-admin';
import { getOrImportKey } from '../lib/kv-crypto';
import { getGuidedSetupKey, SETUP_KEYS } from '../lib/kv-keys';
import { guidedSetupMarker, hasCompletedSetup } from '../lib/guided-setup';
import { isDownloadsDisabled } from '../lib/downloads-policy';
import { allowedAgents } from '../lib/agent-allowlist';
import { operatorRights } from '../lib/access';
import { operatorDeployment, requireOperatorPrincipal } from '../lib/operator-identity';

/**
 * Rate limiter for ensure-r2-token
 * Limits to 5 requests per minute per user
 */
const ensureR2TokenRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 5,
  keyPrefix: 'ensure-r2-token',
});

const app = new Hono<{ Bindings: Env; Variables: AuthVariables }>();

// Use shared auth middleware
app.use('*', authMiddleware);

/**
 * GET /api/user
 * Returns authenticated user info including access tier, onboarding status, and configuration
 *
 * Note: Bucket creation is handled by POST /api/container/start.
 * This endpoint does NOT create buckets — it only reads user metadata.
 */
app.get('/', async (c) => {
  const user = c.get('user');
  const bucketName = c.get('bucketName');

  const kvRaw = await c.env.KV.get(`user:${user.email}`, 'json') as Record<string, unknown> | null;
  const saasMode = isSaasModeActive(c.env.SAAS_MODE);
  // Outside SaaS, only explicit false means newly activated. An existing
  // unmarked account predates Guided Setup and may opt in through Settings.
  const completed = await hasCompletedSetup(c.env.KV, user.email, kvRaw);
  const unmarked = kvRaw !== null && kvRaw.onboardingComplete === undefined;
  const onboardingComplete = !completed && unmarked && (!saasMode || isEnterpriseMode(c.env))
    ? undefined : completed;
  const subscribedMode = kvRaw?.subscribedMode === 'advanced' ? 'advanced' : 'default';

  const subscriptionTier = user.subscriptionTier ?? user.accessTier;
  const hasSubscribed = subscriptionTier !== 'pending' && subscriptionTier !== 'blocked';
  // REQ-SUB-014 / REQ-AUTH-019: project the same billing-effective modes
  // used by preference saves, not the legacy subscribedMode metadata.
  const allowedModes = saasMode
    ? getEffectiveTierForUser(user, await getTierConfig(c.env.KV), c.env).allowedModes
    : undefined;
  let operatorManagementEligible = false;
  let operatorsAvailable = false;
  let operatorPermissions: Omit<ReturnType<typeof operatorRights>, 'sharedUse'> | undefined;
  if (c.env.OPERATOR_REGISTRY && operatorDeployment(c.env)) {
    try {
      const { human } = await requireOperatorPrincipal(c.req.raw, c.env, user.email);
      const controls = await c.env.OPERATOR_REGISTRY.getByName('registry').getManagementControls();
      const { sharedUse, ...permissions } = operatorRights(human, controls, operatorDeployment(c.env) === 'onboarding');
      operatorManagementEligible = user.role === 'admin' || permissions.manageShared;
      operatorPermissions = permissions;
      operatorsAvailable = sharedUse;
    } catch {
      // A failed Operator authorization must not prevent ordinary use of the app.
    }
  }

  return c.json({
    email: user.email,
    authenticated: user.authenticated,
    role: user.role,
    accessTier: user.accessTier,
    subscriptionTier,
    bucketName,
    workerName: c.env.CLOUDFLARE_WORKER_NAME || 'codeflare',
    onboardingActive: isOnboardingLandingPageActive(c.env.ONBOARDING_LANDING_PAGE),
    saasMode,
    ...(saasMode ? { allowedModes } : {}),
    onboardingComplete,
    hasSubscribed,
    subscribedMode,
    enterpriseMode: isEnterpriseMode(c.env),
    operatorManagementEligible,
    ...(c.env.OPERATOR_REGISTRY && { operatorsAvailable, operatorPermissions }),
    // View-only storage (enterprise anti-exfil): tells the client to hide the Download
    // action in the Storage Panel. Server-side download.ts is the actual enforcement.
    downloadsDisabled: await isDownloadsDisabled(c.env),
    // REQ-ENTERPRISE-003: the creation-selectable agent set. The CreateSession dialog
    // renders exactly this list in enterprise (wizard-chosen active agents + bash);
    // non-enterprise returns the full enum, leaving the dialog unchanged. The
    // session/preferences routes are the actual enforcement.
    allowedAgents: await allowedAgents(c.env),
  });
});

/**
 * POST /api/user/onboarding-complete
 * Marks the current user's onboarding as complete so they go to dashboard next time.
 */
app.post('/onboarding-complete', async (c) => {
  const user = c.get('user');
  const kvRaw = await c.env.KV.get(`user:${user.email}`, 'json') as Record<string, unknown> | null;
  // Never write a stale snapshot over an administrator's access change.
  if (kvRaw?.onboardingComplete !== true) {
    await c.env.KV.put(getGuidedSetupKey(user.email), guidedSetupMarker(kvRaw));
  }
  return c.json({ success: true });
});

/**
 * GET /api/user/r2-status
 * Returns whether a scoped R2 token exists for the current user
 */
app.get('/r2-status', async (c) => {
  const user = c.get('user');
  const token = await c.env.KV.get(`r2token:${user.email}`);
  return c.json({ ready: !!token });
});

/**
 * POST /api/user/ensure-r2-token
 * Eagerly creates a scoped R2 token for the current user if one doesn't exist.
 */
app.post('/ensure-r2-token', ensureR2TokenRateLimiter, async (c) => {
  const user = c.get('user');
  const bucketName = c.get('bucketName');
  const accountId = await c.env.KV.get(SETUP_KEYS.ACCOUNT_ID);

  if (!accountId || !c.env.CLOUDFLARE_API_TOKEN) {
    return c.json({ ready: false, error: 'Setup incomplete' }, 503);
  }

  try {
    const cryptoKey = await getOrImportKey(c.env);
    await getOrCreateScopedR2Token(user.email, accountId, c.env.CLOUDFLARE_API_TOKEN, bucketName, c.env.KV, cryptoKey);
    return c.json({ ready: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return c.json({ ready: false, error: msg }, 500);
  }
});

export default app;
