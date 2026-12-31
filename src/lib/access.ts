import type { AccessTier, AccessUser, BillingStatus, Env, SubscriptionTier, UserRole } from '../types';
import { verifyAccessJWT, verifyHumanAccessJWT, type VerifiedHumanAccessClaims } from './jwt';
import { CSRF_COOKIE_NAME, CSRF_HEADER_NAME } from './constants';
import { verifySessionJWT, SESSION_JWT_AUD } from './session-jwt';
import { AuthError, ForbiddenError } from './error-types';
import { createLogger } from './logger';
import { isSaasModeActive, isSessionOidcMode } from './onboarding';
import { isEnterpriseMode } from './subscription';
import { parseUserRecord } from './user-record';
import { listAllKvKeys, SETUP_KEYS } from './kv-keys';
import { reactivateUsageUser } from './admin-usage';
import { canonicalHash, selectRuntimeReasoningLevel, parseRouteSettings, type PiReasoningLevel, type ProfileRevisionRef } from './reasoning-profiles';
import { getProfileForRef, getRouteReasoningProfile, parseReasoningConfiguration } from './reasoning-configuration';
import { getAigConfig } from './aig-config';
import { gatewayCoordinates, listCustomProviderSlugs, listNativeProviderConfigs, selectNativeProviderConfig, type GatewayConnection, type NativeProviderConfig } from './ai-gateway-management';
import { nativePromptCacheSupported, nativeTargetHandle, nativeVerificationMatches, parseNativeAiTargets } from './native-ai-targets';
import { connectionFingerprint, verificationMatches } from './reasoning-verification';
import { readBoundedResponse } from './bounded-stream';
import { resolvePersonalPiPolicy, type PiDefaultSource } from './personal-pi-policy';

const logger = createLogger('access');
const NATIVE_PROVIDER_CACHE_TTL_MS = 60_000;
interface NativeProviderState { configs: NativeProviderConfig[]; customProviders: Set<string> | null; checkedAt: number }
const nativeProviderCache = new Map<string, NativeProviderState>();

async function currentNativeProviders(connection: GatewayConnection): Promise<NativeProviderState | null> {
  const coordinates = gatewayCoordinates(connection);
  const fingerprint = connectionFingerprint(connection);
  if (!coordinates || !connection.token || !fingerprint) return null;
  const key = `${coordinates.accountId}\u001f${coordinates.gatewayId}\u001f${fingerprint}`;
  const cached = nativeProviderCache.get(key);
  if (cached && Date.now() - cached.checkedAt < NATIVE_PROVIDER_CACHE_TTL_MS) return cached;
  const configs = await listNativeProviderConfigs(coordinates.accountId, coordinates.gatewayId, connection.token);
  let customProviders: Set<string> | null = null;
  try { customProviders = await listCustomProviderSlugs(coordinates.accountId, connection.token); } catch { /* Built-in providers remain authorizable. */ }
  const state = { configs, customProviders, checkedAt: Date.now() };
  nativeProviderCache.set(key, state);
  return state;
}

// Internal provenance: only identities produced by successful cryptographic or
// edge-validated authentication are admitted to JIT provisioning. A WeakSet
// avoids exposing this trust marker on the public user shape.
const verifiedIdentities = new WeakSet<AccessUser>();
function markIdentityVerified(user: AccessUser): AccessUser {
  verifiedIdentities.add(user);
  return user;
}

// Module-level cache for auth config (avoids KV reads on every request)
const AUTH_CONFIG_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
// CF-149: pre-setup (negative/null) auth config is the spoofable-email trust
// window. Expire it after 30s instead of 5min so a freshly-configured
// instance stops trusting cf-access-authenticated-user-email much sooner.
const AUTH_CONFIG_NULL_TTL_MS = 30 * 1000; // 30 seconds
let cachedAuthConfig: { config: ResolvedAuthConfig; cachedAt: number } | null = null;
// CF-005: Tracks whether populated KV auth config has been fetched since reset.
let authConfigFetched = false;
let authConfigGeneration = 0;
let latestAuthConfigRead = 0;

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

// CF-019: vault CSRF token (defense-in-depth). The cookie is issued on the
// vault GET path (see src/routes/vault/index.ts) and compared header===cookie in
// authenticateRequest. NOTE: for an origin-validated request the Worker mints
// the X-Vault-Csrf header from the cookie (vault-view.ts), so this is NOT an
// independent second factor that proves client token knowledge - the Origin
// allowlist (checkVaultOrigin) remains the primary CSRF defense. The token
// layers on top and leaves room for a future client-echoed double-submit.

/** Constant-time string equality for the double-submit token compare. */
async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  if (ea.byteLength !== eb.byteLength) return false;
  return crypto.subtle.timingSafeEqual(ea, eb);
}

const VALID_ACCESS_TIERS = new Set<string>(['pending', 'standard', 'advanced', 'blocked']);
const VALID_SUBSCRIPTION_TIERS = new Set<string>([
  'blocked', 'pending', 'free', 'trial', 'standard', 'advanced', 'max', 'unlimited',
]);

/**
 * Reset cached auth config. Call when setup completes or config changes.
 */
export function resetAuthConfigCache(): void {
  cachedAuthConfig = null;
  authConfigFetched = false;
  authConfigGeneration++;
  latestAuthConfigRead++;
}

export function getCookieValue(cookieHeader: string | null, key: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const [rawKey, ...rest] = pair.trim().split('=');
    if (rawKey === key) {
      return rest.join('=') || null;
    }
  }
  return null;
}

/**
 * Extract user identity from the request.
 *
 * **Return value**: Returns `{ email, authenticated }` - the minimal identity
 * established by the auth provider (CF Access JWT, SaaS OIDC session, or
 * service token). The only exception is service-token auth, which also sets
 * `role: 'admin'` because the caller proved possession of the worker secret.
 *
 * For OIDC/SaaS and CF Access paths, the returned object does **not** include
 * `role`, `accessTier`, `subscriptionTier`, or billing fields. Those are
 * populated later by {@link authenticateRequest}, which calls
 * {@link resolveOrProvisionUser} (SaaS) or {@link resolveUserFromKV} (non-SaaS)
 * to hydrate the full {@link AccessUser} profile from KV.
 *
 * This partial return is intentional - it separates identity verification
 * (proving who the caller is) from authorization (determining what the caller
 * can do). Callers that only need to know "is there a valid session?" can use
 * this function directly; callers that need role/tier information must go
 * through `authenticateRequest`.
 *
 * Authentication methods (checked in order):
 *
 * 1. Service token (X-Service-Auth header) - for API/CLI/E2E clients.
 *    Constant-time comparison against SERVICE_AUTH_SECRET. Returns admin role.
 *
 * 2. App-owned GitHub OIDC (codeflare_session cookie) - when SAAS_MODE=active
 *    OR ONBOARDING_LANDING_PAGE=active, and OAUTH_CLIENT_ID is set. HMAC-SHA256
 *    JWT signed by OAUTH_JWT_SECRET. Replaces CF Access for SaaS and onboarding
 *    deployments (REQ-AUTH-020: the onboarding GitHub callback issues this same
 *    session, so onboarding must trust it here too).
 *
 * 3. CF Access JWT (cf-access-jwt-assertion header or CF_Authorization cookie) -
 *    default/non-SaaS mode. Verified via JWKS from the CF Access auth domain.
 *
 * 4. Pre-setup fallback (cf-access-authenticated-user-email header) -
 *    trusted only before setup is complete (auth_domain not yet configured).
 *
 */
/** Extract the CF Access JWT from the assertion header or CF_Authorization cookie. */
function extractAccessJwt(request: Request): string | null {
  const jwtAssertionHeader = request.headers.get('cf-access-jwt-assertion');
  const jwtCookie = getCookieValue(request.headers.get('Cookie'), 'CF_Authorization');
  return jwtAssertionHeader || jwtCookie;
}

/**
 * REQ-OPERATOR-001/002: Resolve a parent-only human credential using the existing
 * Access configuration/extraction path. No service, setup-header or session-JWT
 * fallback. Caller first authenticates/authorizes the current user; matching email
 * prevents combining a service/admin identity with another human's assertion.
 * Never serialize this result into public projections or child bindings.
 */
export async function requireOperatorHumanContext(
  request: Request, env: Env, authenticatedEmail: string, includeRoutingGroups = false,
): Promise<{ human: VerifiedHumanAccessClaims; accessJwt: string; routingGroups?: string[] }> {
  if (!isEnterpriseMode(env)) throw new ForbiddenError();
  const accessJwt = extractAccessJwt(request);
  if (!accessJwt) {
    operatorHumanDenied('credential', 'missing');
    throw new ForbiddenError('Human Access authentication required');
  }
  const config = await loadAuthConfig(env);
  if (!config.authConfigured || !config.authDomain) {
    operatorHumanDenied('configuration', 'missing');
    throw new ForbiddenError('Human Access authentication required');
  }
  let stage: 'jwt' | 'principal' = 'jwt';
  let reason: 'invalid' | 'email' | 'expired' = 'invalid';
  for (const audience of config.accessAudList) {
    const human = await verifyHumanAccessJWT(accessJwt, config.authDomain, audience);
    if (!human) continue;
    if (normalizeEmail(human.email) !== normalizeEmail(authenticatedEmail)) {
      stage = 'principal'; reason = 'email';
      continue;
    }
    if (!(human.expiresAt * 1000 > Date.now())) {
      stage = 'principal'; reason = 'expired';
      continue;
    }
    // Routing labels and stable IDs must come from the same observation. Only
    // stable IDs enter the human's grants, never a display name or email label.
    const configured = includeRoutingGroups ? parseAccessGroups(await env.KV.get(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP)) : undefined;
    const observed = await observeOperatorAccessIdentity(human, accessJwt, configured);
    if (observed.status !== 'current') throw new ForbiddenError('Human Access authentication required');
    return { human: { ...human, groups: observed.groups }, accessJwt,
      ...(includeRoutingGroups && { routingGroups: observed.routingGroups }) };
  }
  operatorHumanDenied(stage, reason);
  throw new ForbiddenError('Human Access authentication required');
}

/** Closed diagnostics only: never accept credentials, identity data or exception text. */
function operatorHumanDenied(
  stage: 'credential' | 'configuration' | 'jwt' | 'principal' | 'identity',
  reason: 'missing' | 'invalid' | 'email' | 'expired' | 'http' | 'transport' | 'response' | 'subject' | 'groups',
  status?: number,
): null {
  logger.warn('Operator human authentication denied', { stage, reason,
    ...(status === undefined ? {} : { status }) });
  return null;
}

/**
 * Current operator membership uses the existing Access identity transport. Signed
 * JWT group claims may outlive revocation, so they are replaced, never merged.
 * This is deliberately separate from legacy display-name based enterprise gates.
 * Only the verified issuer receives the credential; redirects are never followed.
 */
export type OperatorAccessIdentityObservation =
  | { status: 'current'; groups: string[]; routingGroups?: string[] } | { status: 'unavailable' } | { status: 'denied' };

export async function observeOperatorAccessIdentity(human: VerifiedHumanAccessClaims, accessJwt: string,
  configuredRoutingGroups?: readonly string[]): Promise<OperatorAccessIdentityObservation> {
  const denied = (...args: Parameters<typeof operatorHumanDenied>): OperatorAccessIdentityObservation => {
    operatorHumanDenied(...args); return { status: 'denied' };
  };
  if (!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(human.issuer)
    || !accessJwt) return denied('identity', 'invalid');
  if (human.expiresAt * 1000 <= Date.now()) return denied('identity', 'expired');
  let failure: 'transport' | 'response' = 'transport';
  try {
    const signal = AbortSignal.timeout(5000);
    const response = await fetch(`${human.issuer}/cdn-cgi/access/get-identity`, {
      method: 'GET', headers: { Cookie: `CF_Authorization=${accessJwt}` },
      redirect: 'manual', signal,
    });
    if (response.status === 503) {
      let classification: 'cloudflare-1019' | 'cloudflare-1042' | 'unclassified' = 'unclassified';
      try {
        const bytes = await readBoundedResponse(response, 8192, 'Access identity', signal);
        const body = new TextDecoder().decode(bytes);
        // Public codes: https://developers.cloudflare.com/workers/observability/errors/#error-pages-generated-by-workers
        // Deliberately exact plain-code forms only; never search JSON/HTML or retain body data.
        if (body === 'error code: 1019') classification = 'cloudflare-1019';
        else if (body === 'error code: 1042') classification = 'cloudflare-1042';
      } catch { /* Inspection failure cannot replace the observed HTTP 503. */ }
      try {
        logger.warn('Operator Access identity unavailable', { stage: 'identity', reason: 'http', status: 503, classification });
      } catch { /* Logging is best-effort and cannot change availability. */ }
      return { status: 'unavailable' };
    }
    if (!response.ok) {
      denied('identity', 'http', response.status);
      return { status: [408, 429, 500, 502, 503, 504].includes(response.status) ? 'unavailable' : 'denied' };
    }
    failure = 'response';
    if (!response.body) return denied('identity', 'response');
    const bytes = await readBoundedResponse(response, 65536, 'Access identity');
    const identity: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!identity || typeof identity !== 'object' || Array.isArray(identity)) return denied('identity', 'response');
    const record = identity as Record<string, unknown>;
    const subject = record.user_uuid ?? record.id;
    if (subject !== human.subject) return denied('identity', 'subject');
    if (typeof record.email !== 'string' || normalizeEmail(record.email) !== normalizeEmail(human.email)) {
      return denied('identity', 'email');
    }
    // Cloudflare's documented identity has no required groups field. A verified
    // session without it asserts no memberships; malformed supplied groups still deny.
    if (!Object.hasOwn(record, 'groups')) return { status: 'current', groups: [],
      ...(configuredRoutingGroups === undefined ? {} : { routingGroups: [] }) };
    if (!Array.isArray(record.groups) || record.groups.length > 1024) return denied('identity', 'groups');
    const groups: string[] = [];
    const validLabel = (value: unknown): value is string =>
      typeof value === 'string' && value.length <= 256 && value.trim().length > 0;
    for (const value of record.groups) {
      // Supported IdP labels describe a valid live session but confer no stable-ID grant.
      if (typeof value === 'string') {
        if (!validLabel(value)) return denied('identity', 'groups');
        continue;
      }
      if (!value || typeof value !== 'object' || Array.isArray(value)) return denied('identity', 'groups');
      const member = value as Record<string, unknown>;
      if (!Object.hasOwn(member, 'id')) {
        if (!validLabel(member.name) && !validLabel(member.email)) return denied('identity', 'groups');
        continue;
      }
      const id = member.id;
      if (typeof id !== 'string' || !id || id.length > 256 || id.trim() !== id) return denied('identity', 'groups');
      groups.push(id);
    }
    return { status: 'current', groups: [...new Set(groups)],
      ...(configuredRoutingGroups === undefined ? {} : { routingGroups: configuredRoutingGroups.filter(configured =>
        (record.groups as unknown[]).some(value => typeof value === 'string' ? value === configured
          : !!value && typeof value === 'object' && ['id', 'name', 'email'].some(key =>
            (value as Record<string, unknown>)[key] === configured))) }) };
  } catch (error) {
    denied('identity', failure);
    const timeout = error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name);
    return { status: failure === 'transport' || timeout ? 'unavailable' : 'denied' };
  }
}

async function currentOperatorIdentity(human: VerifiedHumanAccessClaims, accessJwt: string): Promise<string[] | null> {
  const observed = await observeOperatorAccessIdentity(human, accessJwt);
  return observed.status === 'current' ? observed.groups : null;
}

/** An absent/revoked Access session cannot be treated as empty groups. */
export async function operatorAccessSessionCurrent(human: VerifiedHumanAccessClaims, accessJwt: string): Promise<boolean> {
  return await currentOperatorIdentity(human, accessJwt) !== null;
}

export async function resolveOperatorGroupIdentity(
  human: VerifiedHumanAccessClaims, accessJwt: string,
): Promise<VerifiedHumanAccessClaims> {
  const groups = await currentOperatorIdentity(human, accessJwt);
  if (groups === null) throw new ForbiddenError('Human Access authentication required');
  return { ...human, groups };
}

/** A persisted operator ACL. It is data, never an asserted current identity. */
export interface OperatorGrant {
  users: string[];
  groups: Array<{ issuer: string; id: string }>;
}

export type OperatorAudience = OperatorGrant & { mode: 'nobody' | 'everyone' | 'selected' };
export type OperatorPermissions = Record<'use' | 'createPrivate' | 'schedule' | 'manageShared', OperatorAudience>;

export interface OperatorGrants {
  managers: OperatorGrant;
  invokers: OperatorGrant;
  /** Parent-only gates on an execution selection, never an assignment from an operator. */
  useAudience?: OperatorAudience;
  scheduleAudience?: OperatorAudience;
  /** Only the registry may replace the central runner ACL on a personal Catalog pin. */
  catalogAudience?: OperatorAudience;
}

type OperatorGrantKind = 'manager' | 'invoker';

/**
 * Resolve one current, cryptographically verified human against exactly one ACL.
 * Management and invocation have no hierarchy: a management grant never implies
 * invocation and vice versa. Missing/malformed persisted ACL data or unavailable
 * group claims deny rather than falling back to a cached identity or a role.
 */
function resolveOperatorGrant(
  human: VerifiedHumanAccessClaims,
  grants: Partial<OperatorGrants> | null | undefined,
  kind: OperatorGrantKind,
): boolean {
  if (!human.email.trim() || !human.subject || human.expiresAt * 1000 <= Date.now()) return false;
  const grant = kind === 'manager' ? grants?.managers : grants?.invokers;
  if (!grant || !Array.isArray(grant.users) || !Array.isArray(grant.groups)) return false;
  const email = normalizeEmail(human.email);
  if (grant.users.some(candidate => typeof candidate === 'string' && normalizeEmail(candidate) === email)) return true;

  // The Access issuer binds a group ID to its identity-provider namespace. Do
  // not accept group IDs from a different issuer, and do not infer membership
  // when Access omitted the signed group claim for this request.
  if (!Array.isArray(human.groups)) return false;
  const memberships = new Set(human.groups.filter(group => typeof group === 'string' && group.length > 0));
  return grant.groups.some(group => group !== null
    && typeof group === 'object'
    && typeof group.issuer === 'string'
    && typeof group.id === 'string'
    && group.issuer === human.issuer
    && memberships.has(group.id));
}

export function inOperatorAudience(human: VerifiedHumanAccessClaims, audience: OperatorAudience): boolean {
  if (!human.subject || !human.email.trim() || !(human.expiresAt * 1000 > Date.now())) return false;
  if (audience?.mode === 'everyone') return true;
  return audience?.mode === 'selected' && resolveOperatorGrant(human, { managers: audience }, 'manager');
}

/** Only pre-upgrade central Enterprise assignments can operate without global grants. */
export function operatorRights(human: VerifiedHumanAccessClaims, controls: { permissions?: OperatorPermissions; managers: OperatorGrant },
  onboarding: boolean) {
  const grants = controls.permissions;
  const use = !!grants && inOperatorAudience(human, grants.use);
  const legacy = grants === undefined && !onboarding;
  return { use, sharedUse: use || legacy,
    createPrivate: !!grants && inOperatorAudience(human, grants.createPrivate),
    schedule: legacy || !!grants && inOperatorAudience(human, grants.schedule),
    manageShared: legacy ? hasOperatorManagementEligibility(human, controls.managers)
      : !!grants && inOperatorAudience(human, grants.manageShared) };
}

/** Both independent gates must pass. Platform-admin bypass belongs to the route's verified admin boundary. */
export function canManageOperator(
  human: VerifiedHumanAccessClaims, grants: Partial<OperatorGrants> | null | undefined,
  eligibility: OperatorGrant | null | undefined,
): boolean {
  return hasOperatorManagementEligibility(human, eligibility) && resolveOperatorGrant(human, grants, 'manager');
}

/** Registration may use global eligibility, but must not derive it from a submitted operator ACL. */
export function hasOperatorManagementEligibility(human: VerifiedHumanAccessClaims, eligibility: OperatorGrant | null | undefined): boolean {
  return eligibility && 'mode' in eligibility ? inOperatorAudience(human, eligibility as OperatorAudience)
    : resolveOperatorGrant(human, { managers: eligibility ?? undefined }, 'manager');
}

export function canInvokeOperator(human: VerifiedHumanAccessClaims, grants: Partial<OperatorGrants> | null | undefined): boolean {
  if (grants?.catalogAudience !== undefined) {
    return !!grants.useAudience && inOperatorAudience(human, grants.useAudience) && inOperatorAudience(human, grants.catalogAudience);
  }
  return (grants?.useAudience === undefined || inOperatorAudience(human, grants.useAudience))
    && resolveOperatorGrant(human, grants, 'invoker');
}

/** Complete auth configuration owned by a request or a completed cache entry. */
interface ResolvedAuthConfig {
  accessAudList: string[];
  authConfigured: boolean;
  authDomain: string | null | undefined;
}

/**
 * Load auth config regardless of JWT presence (FIX-1). Only completed snapshots
 * cross requests: Workers I/O promises belong to the request that created them.
 * CF-149: negative config expires after 30s; a populated domain keeps 5min.
 */
async function loadAuthConfig(env?: Env): Promise<ResolvedAuthConfig> {
  const cached = cachedAuthConfig;
  if (cached) {
    const ttl = cached.config.authDomain ? AUTH_CONFIG_CACHE_TTL_MS : AUTH_CONFIG_NULL_TTL_MS;
    if (Date.now() - cached.cachedAt <= ttl) return cached.config;
  }
  if (!env?.KV) return { accessAudList: [], authConfigured: false, authDomain: undefined };

  const generation = authConfigGeneration;
  const read = ++latestAuthConfigRead;
  const authDomain = await env.KV.get(SETUP_KEYS.AUTH_DOMAIN);
  let audiences: string[] | null = null;
  const audListRaw = await env.KV.get(SETUP_KEYS.ACCESS_AUD_LIST);
  if (audListRaw) {
    try {
      const parsed = JSON.parse(audListRaw);
      if (Array.isArray(parsed) && parsed.every((value: unknown) => typeof value === 'string')) {
        audiences = parsed;
      }
    } catch {
      logger.warn('Failed to parse access_aud_list', { raw: audListRaw });
    }
  }
  const accessAud = await env.KV.get(SETUP_KEYS.ACCESS_AUD);
  const accessAudList = audiences?.length ? audiences : (accessAud ? [accessAud] : []);
  const config = { accessAudList, authConfigured: !!(authDomain && accessAudList.length), authDomain };

  // Return this request's complete snapshot even if another read or reset won.
  // An older read must not overwrite newer configuration or undo a reset.
  if (generation === authConfigGeneration) {
    if (config.authConfigured) authConfigFetched = true;
    if (read === latestAuthConfigRead) cachedAuthConfig = { config, cachedAt: Date.now() };
  }
  return config;
}

/**
 * Direct service auth validation via the X-Service-Auth header.
 *
 * Checked FIRST because CF Access may inject a JWT for service tokens whose
 * audience doesn't match our app's access_aud, AND CF Access strips
 * CF-Access-Client-Secret from forwarded requests. Uses custom X-Service-Auth
 * header to bypass both issues. Only active when SERVICE_AUTH_SECRET is set as
 * a worker secret.
 *
 * Returns an {@link AccessUser} when the header is present (whether it matches
 * or not - a present-but-wrong header is a hard rejection), or `null` to fall
 * through to other auth methods when the secret is unset or the header is absent.
 */
async function validateServiceAuthHeader(request: Request, env?: Env): Promise<AccessUser | null> {
  if (!env?.SERVICE_AUTH_SECRET) {
    // SERVICE_AUTH_SECRET not in env - note for diagnostics but continue to other auth methods
    return null;
  }
  const serviceAuth = request.headers.get('X-Service-Auth');
  if (!serviceAuth) {
    // SERVICE_AUTH_SECRET is set but header not sent - note this but continue to other auth methods
    // (caller might be using JWT auth instead)
    return null;
  }
  // Constant-time comparison to prevent timing attacks
  const expected = new TextEncoder().encode(env.SERVICE_AUTH_SECRET);
  const actual = new TextEncoder().encode(serviceAuth);
  if (expected.byteLength !== actual.byteLength) {
    // Length mismatch - fall through to normal rejection
    return { email: '', authenticated: false};
  }
  const match = await crypto.subtle.timingSafeEqual(expected, actual);
  if (match) {
    // Use SERVICE_TOKEN_EMAIL or fixed e2e identity.
    // CF Access may strip CF-Access-Client-Id, so we don't rely on it here.
    // Role is set to 'admin' - the caller proved they have the worker secret,
    // so they're trusted without a KV allowlist lookup.
    // SAST-false-positive: 'e2e-service@codeflare.local' is a test fixture,
    // not a hardcoded secret. The .local TLD is RFC 6762 reserved and
    // obviously non-production; the actual auth gate is the worker secret.
    const serviceEmail = env.SERVICE_TOKEN_EMAIL || 'e2e-service@codeflare.local';
    return markIdentityVerified({
      email: normalizeEmail(serviceEmail),
      authenticated: true,
      role: 'admin',
      accessTier: 'advanced',
    });
  }
  // timingSafeEqual failed
  return { email: '', authenticated: false};
}

/**
 * App-owned GitHub OIDC: verify the codeflare_session cookie (HMAC JWT). Active
 * in SaaS mode AND onboarding mode (REQ-AUTH-020) — both issue this session via
 * the GitHub callback. Replaces CF Access JWT verification when OAUTH_CLIENT_ID
 * is configured.
 *
 * Returns an {@link AccessUser} when app-owned OIDC is the active auth path (the
 * caller must NOT fall through to CF Access in that case), or `null` when it is
 * not configured. Throws when the mode is active but the JWT secret is missing.
 */
async function validateSessionOidc(request: Request, env?: Env): Promise<AccessUser | null> {
  if (!(env && isSessionOidcMode(env) && env.OAUTH_CLIENT_ID)) {
    return null;
  }
  if (!env.OAUTH_JWT_SECRET) {
    throw new AuthError('App-owned OIDC mode active but OAUTH_JWT_SECRET not configured');
  }
  const sessionToken = getCookieValue(request.headers.get('Cookie'), 'codeflare_session');
  if (!sessionToken) {
    return { email: '', authenticated: false };
  }
  const payload = await verifySessionJWT(sessionToken, env.OAUTH_JWT_SECRET, SESSION_JWT_AUD);
  if (!payload) {
    return { email: '', authenticated: false };
  }
  return markIdentityVerified({ email: normalizeEmail(payload.email), authenticated: true });
}

/**
 * CF Access JWT verification (non-SaaS mode or SaaS without GitHub OIDC).
 *
 * Returns an {@link AccessUser} when a JWT is present and auth is configured
 * (whether verification succeeds or fails - a present-but-invalid JWT is a hard
 * rejection), or `null` to fall through when no JWT/config is available.
 */
async function verifyCfAccessJwt(
  jwtToken: string | null,
  config: ResolvedAuthConfig,
): Promise<AccessUser | null> {
  if (!(jwtToken && config.authConfigured && config.authDomain)) {
    return null;
  }
  for (const expectedAud of config.accessAudList) {
    const verifiedEmail = await verifyAccessJWT(jwtToken, config.authDomain, expectedAud);
    if (verifiedEmail) {
      return markIdentityVerified({ email: normalizeEmail(verifiedEmail), authenticated: true });
    }
  }
  // JWT verification failed for all expected audiences
  return { email: '', authenticated: false };
}

/**
 * Pre-setup fallback: trust email header (allows setup wizard to work).
 *
 * CF-005: Only activate when auth is genuinely not configured (no domain + aud
 * in KV). Once auth HAS been configured and fetched, this path is permanently
 * disabled for the isolate's lifetime. Prevents KV transient errors from
 * degrading to header trust. Returns `null` when the fallback does not apply.
 */
function preSetupHeaderFallback(request: Request, config: ResolvedAuthConfig): AccessUser | null {
  if (config.authConfigured || authConfigFetched) {
    return null;
  }
  const email = request.headers.get('cf-access-authenticated-user-email');
  if (email) {
    logger.warn('Pre-setup auth fallback activated - trusting header', { email: normalizeEmail(email), path: request.url });
    return { email: normalizeEmail(email), authenticated: true };
  }
  return null;
}

export async function getUserFromRequest(request: Request, env?: Env): Promise<AccessUser> {
  // Extract CF Access JWT early - evaluated after service token and SaaS OIDC checks
  const jwtToken = extractAccessJwt(request);

  const serviceAuthResult = await validateServiceAuthHeader(request, env);
  if (serviceAuthResult) return serviceAuthResult;

  const config = await loadAuthConfig(env);

  const sessionResult = await validateSessionOidc(request, env);
  if (sessionResult) return sessionResult;

  const cfAccessResult = await verifyCfAccessJwt(jwtToken, config);
  if (cfAccessResult) return cfAccessResult;

  // Post-setup (auth configured) but NO JWT: reject even if header is present (FIX-1).
  // This prevents header spoofing when Cloudflare Access is configured.
  if (config.authConfigured && !jwtToken) {
    return { email: '', authenticated: false };
  }

  const preSetupResult = preSetupHeaderFallback(request, config);
  if (preSetupResult) return preSetupResult;

  // Service token authentication (fallback - non-SaaS only)
  // When CF Access validates a service token, it passes through cf-access-client-id header.
  // In SaaS mode there is no CF Access edge, so this header is attacker-controlled.
  const serviceTokenClientId = !isSaasModeActive(env?.SAAS_MODE)
    ? request.headers.get('cf-access-client-id')
    : null;

  if (serviceTokenClientId) {
    // Service token was validated by CF Access
    // Use SERVICE_TOKEN_EMAIL env var or fall back to a default based on client ID
    const serviceEmail = env?.SERVICE_TOKEN_EMAIL || `service-${serviceTokenClientId.split('.')[0]}@codeflare.local`;
    return markIdentityVerified({ email: normalizeEmail(serviceEmail), authenticated: true });
  }

  return { email: '', authenticated: false };
}

/** Strip trailing hyphens without regex (avoids CodeQL ReDoS false positive on /-+$/). */
function trimTrailingHyphens(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '-') end--;
  return end === s.length ? s : s.substring(0, end);
}

/**
 * Generate a bucket name from email.
 * Format: {workerName}-{sanitized-email}
 * Rules: lowercase, replace @ and . with -, truncate to 63 chars
 *
 * @param email - User email address
 * @param workerName - CLOUDFLARE_WORKER_NAME (defaults to 'codeflare')
 */
export function getBucketName(email: string, workerName?: string): string {
  const sanitized = email
    .toLowerCase()
    .trim()
    .replace(/@/g, '-')
    .replace(/\./g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');

  const prefix = `${workerName || 'codeflare'}-`;
  const maxLength = 63;
  const maxSanitizedLength = maxLength - prefix.length;

  // Strip trailing hyphens AFTER truncation - substring can reintroduce them.
  // Also strip from the final result - long workerName can make prefix end with "-" and truncated be empty.
  // Uses iterative trim instead of regex to satisfy CodeQL ReDoS analysis.
  const truncated = trimTrailingHyphens(sanitized.substring(0, Math.max(0, maxSanitizedLength)));
  return trimTrailingHyphens(`${prefix}${truncated}`);
}

type BucketClaimResult = 'owned' | 'conflict' | 'ambiguous';
interface BucketOwnerStub extends Pick<import('../container/index').container,
  'mcpPortalRead' | 'mcpPortalImport' | 'mcpPortalSavePending' | 'mcpPortalConsumePending' | 'mcpPortalPublish'
  | 'mcpPortalClaimRefresh' | 'mcpPortalReleaseRefresh' | 'mcpPortalDisconnect' | 'mcpPortalBeginOffboarding' | 'mcpPortalCompleteOffboarding' | 'cleanupOwnedUser' | 'admitHermesStore'
  | 'hermesStoreRetained' | 'putHermesObject'> {
  claimBucketOwner(email: string, allowInitialClaim: boolean): Promise<BucketClaimResult>;
}

async function getVersionedBucketName(email: string, workerName?: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizeEmail(email))));
  const suffix = `-v2-${Array.from(digest.slice(0, 10), (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
  const legacy = getBucketName(email, workerName);
  return `${trimTrailingHyphens(legacy.substring(0, 63 - suffix.length))}${suffix}`;
}

export function getBucketOwnerStub(env: Env, bucketName: string): BucketOwnerStub {
  const id = env.CONTAINER.idFromName(`bucket-owner:${bucketName}`);
  return env.CONTAINER.get(id) as unknown as BucketOwnerStub;
}

async function claimVersionedBucket(env: Env, email: string, workerName?: string): Promise<string> {
  const versioned = await getVersionedBucketName(email, workerName);
  const result = await getBucketOwnerStub(env, versioned).claimBucketOwner(email, true);
  if (result !== 'owned') throw new ForbiddenError('Bucket ownership conflict');
  return versioned;
}

/**
 * Resolve a collision-safe bucket identity. Durable Object storage is the
 * authoritative serialization point. Ownership is not projected into the request-path
 * KV namespace: same-key projection writes are rate-limited and are not authoritative.
 */
export async function resolveBucketName(env: Env, email: string, workerName = env.CLOUDFLARE_WORKER_NAME): Promise<string> {
  const normalizedEmail = normalizeEmail(email);
  const legacy = getBucketName(normalizedEmail, workerName);
  const legacyStub = getBucketOwnerStub(env, legacy);
  const existingClaim = await legacyStub.claimBucketOwner(normalizedEmail, false);

  if (existingClaim === 'owned') {
    return legacy;
  }
  if (existingClaim === 'conflict') {
    return claimVersionedBucket(env, normalizedEmail, workerName);
  }

  const userKeys = await listAllKvKeys(env.KV, 'user:');
  const collidingEmails = [...new Set(userKeys
    .map(({ name }) => normalizeEmail(name.substring('user:'.length)))
    .filter((candidate) => getBucketName(candidate, workerName) === legacy))];
  if (collidingEmails.length > 1) {
    throw new ForbiddenError('Ambiguous legacy bucket ownership');
  }

  const existingIdentity = collidingEmails[0];
  if (existingIdentity && existingIdentity !== normalizedEmail) {
    const legacyClaim = await legacyStub.claimBucketOwner(existingIdentity, true);
    if (legacyClaim !== 'owned') {
      throw new ForbiddenError('Ambiguous legacy bucket ownership');
    }
    return claimVersionedBucket(env, normalizedEmail, workerName);
  }

  const claim = await legacyStub.claimBucketOwner(normalizedEmail, true);
  if (claim === 'conflict') return claimVersionedBucket(env, normalizedEmail, workerName);
  if (claim !== 'owned') throw new ForbiddenError('Ambiguous legacy bucket ownership');

  return legacy;
}

/**
 * Resolve a user entry from KV, returning role and access tier information.
 * Defaults missing role to 'user' for backward compatibility with
 * entries created before role support was added.
 */
export async function resolveUserFromKV(
  kv: KVNamespace,
  email: string
): Promise<{ addedBy: string; addedAt: string; role: UserRole; accessTier?: AccessTier; subscriptionTier?: SubscriptionTier; subscribedMode?: 'default' | 'advanced'; billingStatus?: BillingStatus; billingPeriodEnd?: string } | null> {
  const normalizedEmail = normalizeEmail(email);
  const raw = await kv.get(`user:${normalizedEmail}`, 'json');
  // CF-010/CF-017: Use parseUserRecord for validated, typed parsing
  const record = parseUserRecord(raw);
  if (!record) return null;
  const rawTier = record.accessTier;
  const rawSubTier = record.subscriptionTier;
  const subscriptionTier = rawSubTier && VALID_SUBSCRIPTION_TIERS.has(rawSubTier)
    ? (rawSubTier as SubscriptionTier)
    : undefined;
  return {
    addedBy: record.addedBy,
    addedAt: record.addedAt,
    role: record.role === 'admin' ? 'admin' : 'user',
    accessTier: rawTier && VALID_ACCESS_TIERS.has(rawTier) ? (rawTier as AccessTier) : undefined,
    subscriptionTier,
    subscribedMode: record.subscribedMode === 'advanced' ? 'advanced' : 'default',
    billingStatus: record.billingStatus,
    billingPeriodEnd: record.billingPeriodEnd,
  };
}

async function queueWelcomeEmail(
  kv: KVNamespace,
  env: Env,
  bucketName: string | undefined,
  userEmail: string,
): Promise<void> {
  if (!bucketName || !env.TIMEKEEPER) return;
  const customDomain = await kv.get(SETUP_KEYS.CUSTOM_DOMAIN);
  const body = {
    userEmail,
    ...(customDomain ? { instanceUrl: `https://${customDomain}` } : {}),
  };
  const id = env.TIMEKEEPER.idFromName(bucketName);
  const timekeeper = env.TIMEKEEPER.get(id);
  try {
    const response = await timekeeper.fetch(new Request('https://timekeeper/welcome', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }));
    if (!response.ok) {
      logger.warn('Welcome email claim failed', { status: response.status });
    }
  } catch (err) {
    logger.warn('Welcome email claim failed', { error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Resolve an existing user from KV, or auto-provision a new one in SaaS mode.
 * New users are created with 'pending' tier and can self-subscribe via /api/auth/subscribe.
 *
 * Throws ForbiddenError when the user is not in KV and SaaS mode is off.
 */
async function retryUsageReactivation(env: Env, email: string): Promise<void> {
  if (!env.USAGE_DB) return;
  try {
    await reactivateUsageUser(env.USAGE_DB, email);
  } catch (error) {
    logger.warn('Historical usage reactivation will retry on a later login', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function resolveOrProvisionUser(
  kv: KVNamespace,
  email: string,
  env: Env,
  bucketName?: string,
): Promise<{ role: UserRole; accessTier: AccessTier; subscriptionTier?: SubscriptionTier; subscribedMode?: 'default' | 'advanced'; billingStatus?: BillingStatus; billingPeriodEnd?: string }> {
  const normalizedEmail = normalizeEmail(email);
  const kvEntry = await resolveUserFromKV(kv, normalizedEmail);

  if (kvEntry) {
    await retryUsageReactivation(env, normalizedEmail);
    if (kvEntry.addedBy === 'jit') {
      await queueWelcomeEmail(kv, env, bucketName, normalizedEmail);
    }
    return {
      role: kvEntry.role,
      accessTier: kvEntry.accessTier ?? 'advanced',
      subscriptionTier: kvEntry.subscriptionTier,
      subscribedMode: kvEntry.subscribedMode,
      billingStatus: kvEntry.billingStatus,
      billingPeriodEnd: kvEntry.billingPeriodEnd,
    };
  }

  if (isSaasModeActive(env.SAAS_MODE)) {
    // Note: concurrent first-login requests may both reach this point and write
    // identical records. This is benign - both produce the same {role:'user',
    // accessTier:'pending', subscriptionTier:'pending'} entry.
    await kv.put(`user:${normalizedEmail}`, JSON.stringify({
      addedBy: 'jit',
      addedAt: new Date().toISOString(),
      role: 'user',
      accessTier: 'pending',
      subscriptionTier: 'pending',
    }));

    await retryUsageReactivation(env, normalizedEmail);

    // The caller awaits the existing per-user Timekeeper delivery claim; the
    // Timekeeper serializes acceptance and retries rejected sends on later login.
    await queueWelcomeEmail(kv, env, bucketName, normalizedEmail);

    return { role: 'user', accessTier: 'pending', subscriptionTier: 'pending', subscribedMode: 'default' };
  }

  throw new ForbiddenError('User not in allowlist');
}

/**
 * Parse the configured codeflare Access groups from the setup value. Several
 * groups may be configured (comma- or newline-separated); a user in ANY of them
 * may use the deployment. A single value parses to a one-element list, so the
 * historical single-group configuration keeps working unchanged.
 */
export function parseAccessGroups(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw.split(/[,\n]/).map((g) => g.trim()).filter((g) => g.length > 0);
}

/**
 * Resolve which configured Access groups the user belongs to, by calling the
 * Access get-identity endpoint with the user's CF_Authorization token and
 * intersecting the user's group membership with `configuredGroups`. Returns ALL
 * matched groups in configured order, or [] if the user is in none. Fails CLOSED
 * (returns []) on any missing input or error — an enterprise group gate must
 * never admit, nor attribute, on uncertainty.
 *
 * get-identity lives on the team auth domain
 * (`https://<team>.cloudflareaccess.com/cdn-cgi/access/get-identity`) and returns
 * the full identity including group membership. The exact shape of the groups
 * field can vary by IdP, so membership is matched defensively against a group's
 * name, id, or email (and against a plain string element).
 */
export async function resolveUserAccessGroup(
  accessToken: string | null,
  authDomain: string | null | undefined,
  configuredGroups: string[],
): Promise<string[]> {
  if (configuredGroups.length === 0) return [];
  if (!accessToken || !authDomain) {
    logger.warn('Enterprise group gate: missing token or auth domain — denying', {
      hasToken: !!accessToken,
      hasDomain: !!authDomain,
    });
    return [];
  }
  // Defense in depth: authDomain is sourced from setup KV (not the request), but
  // validate it matches the Cloudflare Access team-domain shape before interpolating
  // it into an outbound URL so a corrupted/misconfigured KV value cannot redirect the
  // get-identity call to an arbitrary host.
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/i.test(authDomain)) {
    logger.warn('Enterprise group gate: auth domain is not a *.cloudflareaccess.com host — denying');
    return [];
  }
  try {
    const response = await fetch(`https://${authDomain}/cdn-cgi/access/get-identity`, {
      method: 'GET',
      headers: { Cookie: `CF_Authorization=${accessToken}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      logger.warn('Enterprise group gate: get-identity returned non-OK — denying', { status: response.status });
      return [];
    }
    const identity = (await response.json()) as { groups?: unknown };
    const userGroups = Array.isArray(identity?.groups) ? identity.groups : [];
    const isMember = (configured: string): boolean =>
      userGroups.some((g) => {
        if (typeof g === 'string') return g === configured;
        if (g && typeof g === 'object') {
          const rec = g as { id?: unknown; name?: unknown; email?: unknown };
          return rec.id === configured || rec.name === configured || rec.email === configured;
        }
        return false;
      });
    // Return ALL matched configured groups (configured order preserved). A user
    // may legitimately belong to several codeflare groups; each becomes one
    // cf-aig-metadata tag downstream (REQ-ENTERPRISE-004 revised). No collapse,
    // no IdP-misconfiguration warning — multi-membership is now expected.
    return configuredGroups.filter(isMember);
  } catch (err) {
    logger.warn('Enterprise group gate: get-identity call failed — denying', {
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

/**
 * Resolve the Cloudflare Access groups (among the configured codeflare groups)
 * that the current request's user belongs to, for per-group gateway attribution
 * (each stamped as a cf-aig-metadata group tag). Enterprise-mode only; returns []
 * when not enterprise, when no groups are configured, or when the user matches
 * none. Issues at most one get-identity call — invoke it ONCE per session start
 * (see the container /start route), never per request. REQ-ENTERPRISE-004.
 */
export async function resolveSessionAccessGroup(request: Request, env: Env): Promise<string[]> {
  if (!isEnterpriseMode(env)) return [];
  const configuredGroups = parseAccessGroups(await env.KV.get(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP));
  if (configuredGroups.length === 0) return [];
  const { authDomain } = await loadAuthConfig(env);
  const accessToken = extractAccessJwt(request);
  return resolveUserAccessGroup(accessToken, authDomain, configuredGroups);
}

/**
 * Resolve which configured ADMIN Access groups the current request's user belongs
 * to. Parallel to {@link resolveSessionAccessGroup} but reads
 * SETUP_KEYS.ENTERPRISE_ADMIN_ACCESS_GROUP — membership grants admin (= Setup
 * access in enterprise). Enterprise-mode only; returns [] when not enterprise,
 * when no admin groups are configured, or when the user matches none. Live (no
 * caching) so removing a user from the admin group revokes their Setup access on
 * the very next request. Fails CLOSED. Invoked only from {@link requireAdmin}, so
 * the at-most-one get-identity fetch is confined to admin-gated routes (rare) and
 * every non-admin request stays byte-identical. REQ-ENTERPRISE-014.
 */
export async function resolveAdminAccessGroup(request: Request, env: Env): Promise<string[]> {
  if (!isEnterpriseMode(env)) return [];
  const adminGroups = parseAccessGroups(await env.KV.get(SETUP_KEYS.ENTERPRISE_ADMIN_ACCESS_GROUP));
  if (adminGroups.length === 0) return [];
  const { authDomain } = await loadAuthConfig(env);
  const accessToken = extractAccessJwt(request);
  return resolveUserAccessGroup(accessToken, authDomain, adminGroups);
}

/**
 * Resolve the enterprise dynamic-route config from Setup→KV for the container:
 * the full route catalog (Pi models.json lists all routes), the resolved default
 * route (Copilot COPILOT_MODEL + Pi defaultModel), and its reasoning grade (Pi
 * defaultThinkingLevel). Read ONCE at session start (buildEnvVars is synchronous
 * and cannot await KV) and threaded into the DO alongside userGroups.
 *
 * Both startup and interception use the same server-verified catalog. Legacy
 * evidence alone grants no routes. Unmatched users need explicitly enabled
 * fallback routing in the atomic reasoning document; a stale group policy never
 * falls through to another group. Default drift prefers Medium, then Off, then
 * the first supported level of the first eligible route.
 * Returns empty fields when not enterprise so a non-enterprise body is unchanged.
 * REQ-ENTERPRISE-005 (revised: the route name + reasoning grade ARE fanned now).
 */
/** REQ-ENTERPRISE-088: permission selection is independent of model eligibility. */
export async function resolvePersonalPiPermission(kv: KVNamespace, groups: string[] = []): Promise<boolean> {
  return (await resolvePersonalPiPolicy(kv, groups)).allowPersonalPiProviders;
}

export async function loadEnterpriseRouteConfig(
  env: Env,
  groups?: string[],
  exactDefault = false,
): Promise<{
  routeCatalog: string[];
  defaultRoute: string;
  defaultReasoning: string;
  routeContextWindows: Record<string, number>;
  routeReasoningLevels: Record<string, PiReasoningLevel[]>;
  modelDisplayNames: Record<string, string>;
  promptCacheTargets?: string[];
  allowPersonalPiProviders?: boolean;
  piDefaultSource?: PiDefaultSource;
}> {
  if (!isEnterpriseMode(env)) {
    return { routeCatalog: [], defaultRoute: '', defaultReasoning: '', routeContextWindows: {}, routeReasoningLevels: {}, modelDisplayNames: {} };
  }
  const personalPolicy = await resolvePersonalPiPolicy(env.KV, groups);
  const personal = { piDefaultSource: personalPolicy.piDefaultSource,
    ...(personalPolicy.allowPersonalPiProviders ? { allowPersonalPiProviders: true as const } : {}) };
  const resolved = await resolveRouteCatalog(env.KV, groups, await getAigConfig(env), exactDefault);
  if (resolved.routeCatalog.length === 0) return { ...personal, routeCatalog: [], defaultRoute: '', defaultReasoning: '', routeContextWindows: {}, routeReasoningLevels: {}, modelDisplayNames: {} };
  const [rawConfiguration, rawLegacyRouteSettings] = await Promise.all([
    env.KV.get(SETUP_KEYS.REASONING_CONFIGURATION),
    env.KV.get(SETUP_KEYS.ROUTE_CONTEXT_WINDOWS),
  ]);
  const configuration = parseReasoningConfiguration(rawConfiguration);
  const routeReasoningLevels: Record<string, PiReasoningLevel[]> = {};
  const modelDisplayNames: Record<string, string> = {};
  for (const route of resolved.routeCatalog) {
    const assignment = configuration.routeAssignments[route];
    if (assignment) {
      const profile = getRouteReasoningProfile(configuration, route);
      // Publish executable levels; older client preferences still normalize in the Worker.
      routeReasoningLevels[route] = [...profile.supportedLevels];
    } else {
      const target = resolved.nativeTargets[route];
      if (target) { routeReasoningLevels[route] = [...target.reasoningLevels]; modelDisplayNames[route] = target.label.trim() || target.model; }
    }
  }
  const routeContextWindows = (() => {
    try {
      const windows = parseRouteSettings(rawLegacyRouteSettings ? JSON.parse(rawLegacyRouteSettings) : null).contextWindows;
      return Object.fromEntries(resolved.routeCatalog.flatMap((route) => {
        const native = resolved.nativeTargets[route];
        return native ? [[route, native.contextWindow]] : windows[route] ? [[route, windows[route]]] : [];
      }));
    } catch {
      return {};
    }
  })();
  // Publish capability only, never provider/model/credential coordinates. Compat
  // and Dynamic Routes have no certified block-level cache forwarding contract.
  const promptCacheTargets = resolved.routeCatalog.filter((handle) => resolved.nativeTargets[handle]?.promptCacheSupported === true);
  return { ...personal, routeCatalog: resolved.routeCatalog, defaultRoute: resolved.defaultRoute, defaultReasoning: resolved.defaultReasoning, routeContextWindows, routeReasoningLevels, modelDisplayNames,
    ...(promptCacheTargets.length && { promptCacheTargets }) };
}

/** Per-group routing entry persisted under SETUP_KEYS.GROUP_ROUTING (REQ-ENTERPRISE-013). */
type RoutingTargetRef = { kind: 'dynamic-route'; route: string } | { kind: 'native-target'; targetId: string };
interface GroupRoutingEntry {
  routes: string[];
  defaultRoute: string;
  reasoning: string;
  targets?: RoutingTargetRef[];
  defaultTarget?: RoutingTargetRef;
}

/**
 * Apply the locked default-route rule to a (catalog, configuredDefault, reasoning)
 * triple: the explicit default when it is in the catalog (keeping its reasoning grade);
 * else the first catalog route with no inherited level (the caller chooses its
 * supported preference); else '' for an empty catalog.
 */
function applyDefaultDrift(
  routeCatalog: string[],
  configuredDefault: string | null,
  defaultReasoning: string,
): { routeCatalog: string[]; defaultRoute: string; defaultReasoning: string } {
  if (configuredDefault !== null && routeCatalog.includes(configuredDefault)) {
    return { routeCatalog, defaultRoute: configuredDefault, defaultReasoning };
  }
  return { routeCatalog, defaultRoute: routeCatalog[0] ?? '', defaultReasoning: '' };
}

/**
 * Shared route-catalog resolver — the SINGLE source of truth used by both the
 * container env fan ({@link loadEnterpriseRouteConfig}) and the interceptor's
 * per-request mapping ({@link LlmInterceptor} `loadRouteCatalog`), so the two can
 * never drift. NOT enterprise-gated (callers gate); reads KV directly.
 *
 * REQ-ENTERPRISE-013/-043/-044: the first matching policy is selected before
 * eligibility filtering. Only server-verified routes matching the effective
 * connection can be returned. Topology is revalidated by admin Verify/Save, not
 * runtime management requests. No matching group uses
 * explicitly enabled fallback, never the historical global default mirror.
 */
interface ResolvedNativeTarget {
  model: string; provider: string; customProvider: boolean; byokAlias?: string; targetId: string; adapter: string;
  transport: 'aig-legacy-compat' | 'aig-bedrock-anthropic-invoke' | 'aig-bedrock-anthropic-eventstream' | 'aig-bedrock-anthropic-auto'; region?: string;
  profileRef: ProfileRevisionRef; reasoningLevels: PiReasoningLevel[]; label: string; contextWindow: number;
  promptCacheSupported: boolean; replayBinding: string;
}

export async function resolveRouteCatalog(
  kv: KVNamespace,
  groups?: string[],
  effectiveGateway?: GatewayConnection,
  exactDefault = false,
): Promise<{ routeCatalog: string[]; defaultRoute: string; defaultReasoning: string; nativeTargets: Record<string, ResolvedNativeTarget> }> {
  const empty = { routeCatalog: [] as string[], defaultRoute: '', defaultReasoning: '', nativeTargets: {} as Record<string, ResolvedNativeTarget> };
  try {
    const [rawConfiguration, rawGroups, rawCatalog, rawNative] = await Promise.all([
      kv.get(SETUP_KEYS.REASONING_CONFIGURATION), kv.get(SETUP_KEYS.GROUP_ROUTING), kv.get(SETUP_KEYS.DYNAMIC_ROUTES), kv.get(SETUP_KEYS.NATIVE_AI_TARGETS),
    ]);
    // Legacy evidence is advisory, never an implicit eligibility migration.
    if (!rawConfiguration) return empty;
    const configuration = parseReasoningConfiguration(rawConfiguration);
    const policies = JSON.parse(rawGroups ?? '{}') as Record<string, GroupRoutingEntry>;
    const activeRoutes: unknown = JSON.parse(rawCatalog ?? '[]');
    if (!policies || typeof policies !== 'object' || Array.isArray(policies) || !Array.isArray(activeRoutes)) return empty;
    const first = groups?.find((group) => Object.hasOwn(policies, group));
    const fallback = configuration.fallbackRouting;
    // Select the policy BEFORE filtering. Empty, malformed or ineligible first
    // matches deny; they cannot grant a later group's or unmatched user's routes.
    const policy = (first !== undefined ? policies[first] : fallback?.enabled ? fallback : undefined) as GroupRoutingEntry | undefined;
    if (!policy || !Array.isArray(policy.routes)) return empty;
    const connection = effectiveGateway ?? await getAigConfig({ KV: kv } as Env);
    const refs: RoutingTargetRef[] = Array.isArray(policy.targets)
      ? policy.targets
      : policy.routes.map((route) => ({ kind: 'dynamic-route' as const, route }));
    const eligible: string[] = [];
    const nativeTargets: Record<string, ResolvedNativeTarget> = {};
    let nativeDocument: ReturnType<typeof parseNativeAiTargets> = { schemaVersion: 1, targets: [] };
    try { nativeDocument = parseNativeAiTargets(rawNative); } catch { /* Malformed native state cannot deny valid Dynamic Routes. */ }
    let currentProviderState: NativeProviderState | null | undefined;
    for (const ref of refs) {
      if (ref?.kind === 'dynamic-route') {
        const route = ref.route;
        if (typeof route !== 'string' || !activeRoutes.includes(route)) continue;
        const assignment = configuration.routeAssignments[route];
        if (!assignment?.verification) continue;
        try {
          const profile = getRouteReasoningProfile(configuration, route);
          if (!verificationMatches(assignment.verification, profile, connection)) continue;
          eligible.push(route);
        } catch { /* Invalid or unverified saved assignments never activate. */ }
      } else if (ref?.kind === 'native-target' && typeof ref.targetId === 'string') {
        const target = nativeDocument.targets.find((candidate) => candidate.id === ref.targetId);
        if (!target?.enabled) continue;
        let profile;
        try { profile = getProfileForRef(configuration, target.profileRef); } catch { continue; }
        if (!nativeVerificationMatches(target, connection, profile)) continue;
        if (currentProviderState === undefined) {
          try { currentProviderState = await currentNativeProviders(connection); } catch { currentProviderState = null; }
        }
        if (!currentProviderState) continue;
        let selected;
        try { selected = selectNativeProviderConfig(currentProviderState.configs, target.provider); } catch { continue; }
        const alias = selected?.alias;
        const customCurrent = currentProviderState.customProviders?.has(target.provider);
        const builtInProvider = ['aws-bedrock', 'google-ai-studio', 'openai'].includes(target.provider);
        if (!selected || selected.id !== target.providerConfigId || alias !== target.providerConfigAlias
          || (target.customProvider ? customCurrent !== true : (customCurrent === true || (!currentProviderState.customProviders && !builtInProvider)))) continue;
        const handle = nativeTargetHandle(target.id);
        eligible.push(handle);
        nativeTargets[handle] = {
          model: target.model, provider: target.provider, customProvider: Boolean(target.customProvider), ...(alias && { byokAlias: alias }),
          targetId: target.id, adapter: target.provider === 'aws-bedrock'
            ? target.transport === 'aig-legacy-compat' ? 'bedrock-anthropic-compat' : 'bedrock-anthropic-native'
            : target.provider === 'google-ai-studio' ? 'gemini-openai-compat' : 'native-openai-compat',
          transport: target.transport, ...(target.region && { region: target.region }),
          profileRef: target.profileRef, reasoningLevels: [...profile.supportedLevels], label: target.label, contextWindow: target.contextWindow,
          promptCacheSupported: nativePromptCacheSupported(target, profile),
          // Internal authority only: never publish this or provider bindings to Pi.
          // checkedAt is deliberately excluded so an identical reverification
          // does not discard authentic state for an unchanged protocol identity.
          replayBinding: canonicalHash({ connection: connectionFingerprint(connection), provider: target.provider,
            providerConfigId: target.providerConfigId, alias: target.providerConfigAlias, model: target.model,
            region: target.region, transport: target.transport, profile: target.profileRef,
            adapter: target.verification!.adapterVersion }),
        };
      }
    }
    const defaultRef = policy.defaultTarget;
    const configuredDefault = defaultRef?.kind === 'native-target' ? nativeTargetHandle(defaultRef.targetId)
      : defaultRef?.kind === 'dynamic-route' ? defaultRef.route : typeof policy.defaultRoute === 'string' ? policy.defaultRoute : null;
    if (exactDefault && (!configuredDefault || !eligible.includes(configuredDefault))) return empty;
    const resolved = applyDefaultDrift(eligible, configuredDefault, typeof policy.reasoning === 'string' ? policy.reasoning : '');
    if (!resolved.defaultRoute) return empty;
    const nativeDefault = nativeTargets[resolved.defaultRoute];
    const profile = nativeDefault ? getProfileForRef(configuration, nativeDefault.profileRef)
      : getRouteReasoningProfile(configuration, resolved.defaultRoute);
    const level = selectRuntimeReasoningLevel(profile, resolved.defaultReasoning);
    if (profile.reasoningMode !== 'provider-default' && level === undefined) return empty;
    return { ...resolved, nativeTargets, defaultReasoning: level ?? '' };
  } catch { return empty; }
}

/**
 * Resolve an existing user from KV, or JIT-provision a new ENTERPRISE user.
 *
 * Enterprise deployments delegate identity to the customer's Cloudflare Access:
 * any Access-authenticated user entitled to the deployment is provisioned
 * automatically on first access as a custom `unlimited` user. Entitlement is the
 * presence of a valid Access JWT (verified upstream by {@link getUserFromRequest});
 * when `ENTERPRISE_ACCESS_GROUP` configures one or more groups at setup,
 * membership in ANY of them is additionally verified via
 * {@link resolveUserAccessGroup} and non-members are rejected with the standard
 * `ForbiddenError` (the same response a non-allowlisted user gets in non-SaaS mode).
 *
 * Existing records (a setup admin or a prior JIT user) are returned unchanged —
 * JIT never overwrites a role or downgrades an admin. No welcome email is sent
 * (the customer's directory owns admission). REQ-ENTERPRISE-010.
 */
export async function resolveOrProvisionEnterpriseUser(
  kv: KVNamespace,
  email: string,
  accessToken: string | null,
  authDomain: string | null | undefined
): Promise<{ role: UserRole; accessTier: AccessTier; subscriptionTier?: SubscriptionTier; subscribedMode?: 'default' | 'advanced'; billingStatus?: BillingStatus; billingPeriodEnd?: string }> {
  const normalizedEmail = normalizeEmail(email);
  const kvEntry = await resolveUserFromKV(kv, normalizedEmail);

  if (kvEntry) {
    // Existing record (setup admin or prior enterprise-jit user) — return as-is,
    // never overwrite the role or downgrade an admin. Every enterprise user is
    // implicitly Pro/advanced (REQ-ENTERPRISE-008 AC3), so force subscribedMode to
    // 'advanced' here. Note: resolveUserFromKV already coerces a missing field to
    // 'default', so a `?? 'advanced'` fallback would be dead code — records that
    // predate the field (older JIT records, setup admins) come back as 'default'
    // and must still resolve advanced. This function only ever runs in enterprise
    // mode, so unconditionally returning 'advanced' is correct.
    return {
      role: kvEntry.role,
      accessTier: kvEntry.accessTier ?? 'advanced',
      subscriptionTier: kvEntry.subscriptionTier,
      subscribedMode: 'advanced',
      billingStatus: kvEntry.billingStatus,
      billingPeriodEnd: kvEntry.billingPeriodEnd,
    };
  }

  // Unknown user. Optional group gate against customer-managed Access groups: a
  // user in ANY configured group may use the deployment (REQ-ENTERPRISE-010).
  const configuredGroups = parseAccessGroups(await kv.get(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP));
  if (configuredGroups.length > 0) {
    // REQ-ENTERPRISE-014: an admin-group member must be admitted even when they
    // belong to no user-access group, so the gate tests membership against the union
    // of user + admin groups. Admin groups never turn the gate ON by themselves —
    // that stays conditioned on a non-empty ENTERPRISE_ACCESS_GROUP above, so a deploy
    // with only admin groups configured leaves entry open (byte-identical to before).
    const adminGroups = parseAccessGroups(await kv.get(SETUP_KEYS.ENTERPRISE_ADMIN_ACCESS_GROUP));
    const gateGroups = adminGroups.length > 0 ? [...configuredGroups, ...adminGroups] : configuredGroups;
    const matchedGroups = await resolveUserAccessGroup(accessToken, authDomain, gateGroups);
    if (matchedGroups.length === 0) {
      throw new ForbiddenError('User not in allowlist');
    }
  }

  // Provision a custom unlimited user. Concurrent first-logins write identical
  // records (benign). accessTier 'advanced' is the highest real access tier
  // ('unlimited' is a subscription tier, not an access tier). subscribedMode
  // 'advanced' is persisted so returning users read it back (REQ-ENTERPRISE-008
  // AC3) instead of degrading to 'default'. No welcome email.
  await kv.put(`user:${normalizedEmail}`, JSON.stringify({
    addedBy: 'enterprise-jit',
    onboardingComplete: false,
    addedAt: new Date().toISOString(),
    role: 'user',
    accessTier: 'advanced',
    subscriptionTier: 'unlimited',
    subscribedMode: 'advanced',
  }));

  return { role: 'user', accessTier: 'advanced', subscriptionTier: 'unlimited', subscribedMode: 'advanced' };
}

/**
 * Authenticate a request and resolve user identity + bucket name.
 * Shared between authMiddleware (Hono routes) and handleWebSocketUpgrade (raw handler).
 *
 * Throws AuthError if not authenticated, ForbiddenError if user not in allowlist.
 */
export async function authenticateRequest(
  request: Request,
  env: Env
): Promise<{ user: AccessUser; bucketName: string }> {
  // CSRF protection on state-changing methods. Two layers:
  //
  //   1. CF-019 vault CSRF token (defense-in-depth, NOT an independent factor).
  //      If the request carries both the CSRF cookie and the X-Vault-Csrf
  //      header they MUST match. For an origin-validated vault request the
  //      Worker itself mints the header from the cookie (vault-view.ts), so a
  //      match does not prove independent client knowledge - the Origin
  //      allowlist (checkVaultOrigin, applied before auth) is the real CSRF
  //      defense and a cross-site request is already 403'd there. A present-
  //      cookie/missing-header (or vice-versa) falls THROUGH to layer 2 rather
  //      than hard-rejecting, so non-vault routes and clients that predate the
  //      token (SilverBullet client.js, CLI) keep working. When both are
  //      present and EQUAL we skip layer 2.
  //   2. X-Requested-With requirement (defense-in-depth, unchanged).
  const method = request.method.toUpperCase();
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
    const csrfCookie = getCookieValue(request.headers.get('Cookie'), CSRF_COOKIE_NAME);
    const csrfHeader = request.headers.get(CSRF_HEADER_NAME);
    let doubleSubmitSatisfied = false;
    if (csrfCookie && csrfHeader) {
      if (!(await timingSafeEqualStrings(csrfCookie, csrfHeader))) {
        throw new ForbiddenError('CSRF token mismatch');
      }
      doubleSubmitSatisfied = true;
    }
    // Fall back to the legacy X-Requested-With gate only when the double-submit
    // token did not already establish CSRF safety.
    if (!doubleSubmitSatisfied && !request.headers.get('X-Requested-With')) {
      throw new ForbiddenError('Missing X-Requested-With header');
    }
  }

  const rawUser = await getUserFromRequest(request, env);
  if (!rawUser.authenticated) {
    throw new AuthError('Not authenticated');
  }
  const normalizedEmail = normalizeEmail(rawUser.email);
  if (!normalizedEmail) {
    throw new AuthError('Not authenticated');
  }
  // Only cryptographically verified identities may create a new JIT record.
  // The pre-setup email header remains usable for setup and existing allowlisted
  // users, but cannot persist a new identity by itself.
  const jitIdentityVerified = verifiedIdentities.has(rawUser);

  // Service auth users already have a role - skip KV allowlist lookup
  if (rawUser.role) {
    const bucketName = await resolveBucketName(env, normalizedEmail);
    return { user: { ...rawUser, email: normalizedEmail }, bucketName };
  }

  // Enterprise mode: JIT-provision the Access-authenticated user (optionally gated
  // by ENTERPRISE_ACCESS_GROUP). Gated entirely on ENTERPRISE_MODE=active, so the
  // SaaS and non-SaaS branches below are byte-identical when the flag is unset.
  // REQ-ENTERPRISE-010.
  if (isEnterpriseMode(env)) {
    if (!jitIdentityVerified && !(await resolveUserFromKV(env.KV, normalizedEmail))) {
      throw new ForbiddenError('Verified identity required for JIT provisioning');
    }
    const accessToken = extractAccessJwt(request);
    const { authDomain } = await loadAuthConfig(env);
    const { role, accessTier, subscriptionTier, subscribedMode, billingStatus, billingPeriodEnd } = await resolveOrProvisionEnterpriseUser(env.KV, normalizedEmail, accessToken, authDomain);
    const bucketName = await resolveBucketName(env, normalizedEmail);
    return { user: { ...rawUser, email: normalizedEmail, role, accessTier, subscriptionTier, subscribedMode, billingStatus, billingPeriodEnd }, bucketName };
  }

  // SaaS mode: use resolveOrProvisionUser for JIT provisioning + accessTier
  if (isSaasModeActive(env.SAAS_MODE)) {
    if (!jitIdentityVerified && !(await resolveUserFromKV(env.KV, normalizedEmail))) {
      throw new ForbiddenError('Verified identity required for JIT provisioning');
    }
    const bucketName = await resolveBucketName(env, normalizedEmail);
    const { role, accessTier, subscriptionTier, subscribedMode, billingStatus, billingPeriodEnd } = await resolveOrProvisionUser(env.KV, normalizedEmail, env, bucketName);
    return { user: { ...rawUser, email: normalizedEmail, role, accessTier, subscriptionTier, subscribedMode, billingStatus, billingPeriodEnd }, bucketName };
  }

  // Non-SaaS mode: existing allowlist behavior
  const kvEntry = await resolveUserFromKV(env.KV, normalizedEmail);
  if (!kvEntry) {
    throw new ForbiddenError('User not in allowlist');
  }
  const { role, accessTier, subscriptionTier, subscribedMode, billingStatus, billingPeriodEnd } = kvEntry;
  const bucketName = await resolveBucketName(env, normalizedEmail);
  return { user: { ...rawUser, email: normalizedEmail, role, accessTier, subscriptionTier, subscribedMode, billingStatus, billingPeriodEnd }, bucketName };
}
