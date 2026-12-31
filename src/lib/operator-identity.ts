/** Human authority at the Operator boundary. A login session is never an Access assertion. */
import type { Env, UserRole } from '../types';
import type { VerifiedHumanAccessClaims } from './jwt';
import { getCookieValue, loadEnterpriseRouteConfig, observeOperatorAccessIdentity, requireOperatorHumanContext, resolveUserFromKV } from './access';
import { AuthError, ForbiddenError } from './error-types';
import { isOnboardingLandingPageActive, isSaasModeActive } from './onboarding';
import { getEffectiveTier, isActiveTier, isEnterpriseMode } from './subscription';
import { SESSION_JWT_AUD, verifySessionJWT } from './session-jwt';

export type OperatorCredential = { accessJwt: string; sessionJwt?: never } | { sessionJwt: string; accessJwt?: never };
export type OperatorPrincipal = OperatorCredential & { human: VerifiedHumanAccessClaims; routingGroups?: string[] };

export function operatorDeployment(env: Env): 'enterprise' | 'onboarding' | null {
  if (isSaasModeActive(env.SAAS_MODE)) return null;
  if (isEnterpriseMode(env)) return 'enterprise';
  return isOnboardingLandingPageActive(env.ONBOARDING_LANDING_PAGE) && env.OAUTH_CLIENT_ID && env.OAUTH_JWT_SECRET
    ? 'onboarding' : null;
}

/** The same default at preview, activation and execution. Policy must still approve the source. */
export async function loadDispatcherRoutes(env: Env, groups: string[]): ReturnType<typeof loadEnterpriseRouteConfig> {
  const mode = operatorDeployment(env);
  if (mode === 'enterprise') return loadEnterpriseRouteConfig(env, groups, true);
  if (mode !== 'onboarding' || groups.length) throw new ForbiddenError();
  return { piDefaultSource: 'pi-native', allowPersonalPiProviders: true, routeCatalog: [], defaultRoute: '',
    defaultReasoning: '', routeContextWindows: {}, routeReasoningLevels: {}, modelDisplayNames: {} };
}

/** Resolve only existing, approved users. No role, group or account provisioning from the request. */
async function onboardingAccount(sessionJwt: string, env: Env, expectedEmail?: string) {
  if (operatorDeployment(env) !== 'onboarding' || !env.OAUTH_JWT_SECRET || !env.OAUTH_CLIENT_ID
    || !sessionJwt || sessionJwt.length > 65536) throw new ForbiddenError();
  const session = await verifySessionJWT(sessionJwt, env.OAUTH_JWT_SECRET, SESSION_JWT_AUD);
  const now = Math.floor(Date.now() / 1000);
  if (!session || typeof session.sub !== 'string' || !/^[1-9]\d{0,15}$/.test(session.sub)
    || !Number.isSafeInteger(Number(session.sub)) || typeof session.email !== 'string'
    || !Number.isSafeInteger(session.iat) || session.iat < 0 || session.iat > now
    || !Number.isSafeInteger(session.exp) || session.exp <= now) throw new ForbiddenError();
  const email = session.email.trim().toLowerCase();
  if (!email || email.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(email)
    || (expectedEmail !== undefined && email !== expectedEmail.trim().toLowerCase())) throw new ForbiddenError();
  const account = await resolveUserFromKV(env.KV, email);
  if (!account || !isActiveTier(getEffectiveTier(account.subscriptionTier, account.accessTier,
    account.billingStatus, account.billingPeriodEnd, env)) || session.exp * 1000 <= Date.now()) throw new ForbiddenError();
  // GitHub numeric IDs survive login renames. Scope the subject to the deployment's login app.
  const human: VerifiedHumanAccessClaims = { subject: `github:${session.sub}`, email, issuer: 'https://github.com',
    audiences: [`onboarding:${env.OAUTH_CLIENT_ID}`], groups: [], issuedAt: session.iat, expiresAt: session.exp };
  return { human, role: account.role };
}

export async function requireOperatorPrincipal(request: Request, env: Env, authenticatedEmail?: string,
  includeRoutingGroups = false): Promise<OperatorPrincipal> {
  const mode = operatorDeployment(env);
  if (!mode || request.headers.has('x-service-auth')) throw new ForbiddenError();
  if (mode === 'enterprise') {
    const email = authenticatedEmail ?? request.headers.get('cf-access-authenticated-user-email')?.trim();
    if (!email) throw new AuthError('Authentication required');
    return requireOperatorHumanContext(request, env, email, includeRoutingGroups);
  }
  const sessionJwt = getCookieValue(request.headers.get('cookie'), 'codeflare_session');
  if (!sessionJwt) throw new AuthError('Authentication required');
  const { human } = await onboardingAccount(sessionJwt, env, authenticatedEmail);
  return { human, sessionJwt, ...(includeRoutingGroups && { routingGroups: [] }) };
}

/** Recheck the sealed original, never a refreshed browser session or a caller-selected account. */
export async function recheckOperatorSession(authority: OperatorPrincipal, env: Env): Promise<UserRole> {
  if (authority.sessionJwt === undefined || authority.accessJwt !== undefined) throw new ForbiddenError();
  const { human, role } = await onboardingAccount(authority.sessionJwt, env, authority.human.email);
  const original = authority.human;
  if (human.subject !== original.subject || human.issuer !== original.issuer || human.issuedAt !== original.issuedAt
    || human.expiresAt !== original.expiresAt || original.groups?.length || original.audiences.length !== 1
    || original.audiences[0] !== human.audiences[0]) throw new ForbiddenError();
  return role;
}

/** The registry can repeat this local account check without accepting a bearer in an application-state request. */
export async function activePersonalAccount(env: Env, email: string): Promise<boolean> {
  const account = await resolveUserFromKV(env.KV, email);
  if (!account || !isActiveTier(account.subscriptionTier ?? account.accessTier)) return false;
  return isActiveTier(getEffectiveTier(account.subscriptionTier, account.accessTier, account.billingStatus, account.billingPeriodEnd, env));
}

/** A timer may lose membership, but cannot acquire a group or a longer session after consent. */
export async function observePersonalDelegation(authority: OperatorPrincipal, env: Env, capturedRoutes: readonly string[]): Promise<
  { status: 'current'; human: VerifiedHumanAccessClaims; routingGroups: string[] } | { status: 'denied' | 'unavailable' }> {
  const { human } = authority;
  const mode = operatorDeployment(env);
  if (!mode || !Array.isArray(human.groups) || human.expiresAt * 1000 <= Date.now()) return { status: 'denied' };
  try {
    if (authority.sessionJwt !== undefined) {
      if (mode !== 'onboarding' || capturedRoutes.length) return { status: 'denied' };
      await recheckOperatorSession(authority, env);
      return { status: 'current', human, routingGroups: [] };
    }
    if (mode !== 'enterprise' || !await activePersonalAccount(env, human.email)) return { status: 'denied' };
    const current = await observeOperatorAccessIdentity(human, authority.accessJwt, capturedRoutes);
    if (current.status !== 'current') return current;
    if (!current.routingGroups || human.expiresAt * 1000 <= Date.now()) return { status: 'denied' };
    return { status: 'current', human: { ...human, groups: human.groups.filter(group => current.groups.includes(group)) },
      routingGroups: current.routingGroups.filter(group => capturedRoutes.includes(group)) };
  } catch (error) { return { status: error instanceof ForbiddenError ? 'denied' : 'unavailable' }; }
}
