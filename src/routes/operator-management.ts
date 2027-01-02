import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { managedCompilerCommit } from '../../scripts/operator-package/managed-compiler.mjs';
import type { Env } from '../types';
import { authMiddleware, type AuthVariables } from '../middleware/auth';
import { authenticateRequest, canManageOperator, operatorRights, parseAccessGroups, canInvokeOperator } from '../lib/access';
import { getAllUsers } from '../lib/access-policy';
import { SETUP_KEYS } from '../lib/kv-keys';
import { operatorCapabilityChoices, portalTool } from '../operators/distribution';
import { capabilityLimitsSchema, inferencePolicySchema, limitsWithinEnvironment } from '../operators/policy';
import { recoveryEntries, parseRecoveryCursor, RECOVERY_CURSOR_MAX_CHARS } from '../operators/application-recovery';
import { checkDispatcherSetup, inspectDispatcherDefault, type ManualInference } from '../operators/dispatcher-setup';
import { MAX_SOURCE_RESPONSE_BYTES, sourceResponseBytes } from '../operators/dispatcher-source-limits';
import { MAX_INFERENCE_REQUEST_BYTES } from '../operators/dispatcher-inference-limits';
import { pickDispatcherCapacities } from '../operators/dispatcher-capacity-limits';
import { dispatcherCapacityShape } from '../operators/dispatcher-capacity-schema';
import { loadDispatcherRoutes, operatorDeployment, requireOperatorPrincipal, type OperatorPrincipal } from '../lib/operator-identity';
import { AppError, ValidationError } from '../lib/error-types';
import { parseJsonBody } from '../lib/request-helpers';
import { createLogger } from '../lib/logger';
import type { OperatorRegistry, ManagementOperatorProjection, ManagementPolicy, ManagementAuthority, ManagementControls,
  ManagementExecutionSelection, ManagementInstallation, ManagementRelease } from '../operators/registry';
import { acquirePrivateGithubRelease, registerGithubOperator, refreshGithubReleases, updateGithubOperatorSource } from '../operators/github-release-management';
import { GITHUB_REFRESH_UNAVAILABLE, resolveGithubToken } from '../lib/github-token';
import { proposeBoundaryWorkflow, verifyBoundaryWorkflow } from '../operators/boundary-action-installation';

const logger = createLogger('operator-management');
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const revision = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const grant = z.strictObject({
  users: z.array(z.string().trim().email().max(320).transform(value => value.toLowerCase())).max(128)
    .refine(values => new Set(values).size === values.length),
  groups: z.array(z.strictObject({ issuer: z.string().url().max(2048), id: z.string().trim().min(1).max(256) })).max(128)
    .refine(values => new Set(values.map(value => JSON.stringify([value.issuer, value.id]))).size === values.length),
});
const policy = z.strictObject({
  capabilities: z.array(z.string().trim().min(1).max(128)).max(32).refine(values => new Set(values).size === values.length),
  resourceProfileId: z.string().regex(ID).nullable(),
  sourceResponseBytes: z.number().int().min(1).max(MAX_SOURCE_RESPONSE_BYTES).optional(),
  inference: inferencePolicySchema.optional(),
});
const githubPat = z.string().min(1).max(16384).refine(value => !!value.trim() && !/[\r\n\0]/.test(value));
const repositoryUrl = z.string().min(1).max(2048);
const registrationBody = z.strictObject({ repositoryUrl, githubPat, profile: z.enum(['conductor', 'dispatcher']), realm: z.enum(['internal', 'external']).default('internal'), managers: grant, invokers: grant, policy });
const configuration = z.record(z.string().max(256), z.json());
const piReasoningOverride = z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional();
const installationBody = z.strictObject({ name: z.string().trim().min(1).max(256), policy, revision, configuration: configuration.default({}), piReasoningOverride });
const revisionBody = z.strictObject({ revision });
const recoveryPreviewBody = z.strictObject({ revision, after: z.string().min(1).max(RECOVERY_CURSOR_MAX_CHARS).optional() });
const recoveryResetBody = z.strictObject({ revision, requestId: z.string().uuid(), entries: recoveryEntries,
  scopeCursor: z.string().min(1).max(RECOVERY_CURSOR_MAX_CHARS).optional() });
const sourceBody = z.strictObject({ repositoryUrl, githubPat, revision });
const promoteBody = z.strictObject({ releaseId: z.string().regex(ID), revision });
const enableBody = z.strictObject({ revision, enabled: z.boolean() });
const grantsBody = z.strictObject({ managers: grant, invokers: grant, revision });
const capabilitiesBody = z.strictObject({ ...dispatcherCapacityShape, revision, capabilities: policy.shape.capabilities, sourceResponseBytes: policy.shape.sourceResponseBytes,
  inference: policy.shape.inference,
  inferenceRequestBytes: z.number().int().positive().max(MAX_INFERENCE_REQUEST_BYTES).optional(),
  operationLimit: z.number().int().positive().safe().optional(), loggingEnabled: z.boolean().optional(),
  submissionAttemptLimit: z.number().int().positive().safe().optional() });
const configureBody = z.strictObject({ policy, configuration, revision, piReasoningOverride });
const boundaryEnrollmentBody = z.strictObject({
  repositoryUrl: z.string().min(1).max(2048),
  protectedRef: z.enum(['refs/heads/main', 'refs/heads/develop', 'refs/heads/master']),
  installationId: z.string().regex(ID),
});
const audience = grant.extend({ mode: z.enum(['nobody', 'everyone', 'selected']) })
  .refine(value => value.mode === 'selected' || (!value.users.length && !value.groups.length));
const permissions = z.strictObject({ use: audience, createPrivate: audience, schedule: audience, manageShared: audience });
const displayNameBody = z.strictObject({ revision, controlsRevision: revision,
  displayName: z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/) });
const publicationBody = z.strictObject({ revision, controlsRevision: revision, releaseId: z.string().regex(ID),
  publicationRevision: z.number().int().nonnegative().safe(), manifestDigest: z.string().regex(/^[a-f0-9]{64}$/),
  bundleDigest: z.string().regex(/^[a-f0-9]{64}$/),
  audience: audience.refine(value => value.mode !== 'selected' || !!(value.users.length || value.groups.length)) });
const controlsBody = z.strictObject({ revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), managers: grant,
  permissions: permissions.optional(), capabilityLimits: capabilityLimitsSchema.optional(),
  allowLocalBuilds: z.boolean().optional(),
  ceiling: z.strictObject({ capabilities: policy.shape.capabilities, resourceProfileIds: z.array(z.string().regex(ID)).max(128)
    .refine(values => new Set(values).size === values.length), sourceResponseBytes: policy.shape.sourceResponseBytes }),
  boundaryActions: z.array(z.strictObject({
    repositoryId: z.number().int().positive().safe(), installationId: z.string().regex(ID),
    repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).optional(),
    workflowId: z.number().int().positive().safe(),
    workflowPath: z.string().regex(/^\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml$/),
    protectedRef: z.string().regex(/^refs\/heads\/[A-Za-z0-9._/-]+$/),
    workflowDigest: z.string().regex(/^[a-f0-9]{64}$/i),
    events: z.array(z.enum(['pull_request_target', 'pull_request', 'push'])).min(1).max(3),
    enabled: z.literal(false),
  })).max(100).optional() });

type HumanContext = OperatorPrincipal & { controls: ManagementControls; platformAdmin: boolean; rights: ReturnType<typeof operatorRights> };
type Variables = AuthVariables & { operatorHuman: HumanContext; registry: DurableObjectStub<OperatorRegistry>;
  readTiming?: { start: number; authenticated: number; verified: number; authorized: number } };
type RouteEnv = { Bindings: Env; Variables: Variables };
const app = new Hono<RouteEnv>();

app.use('*', async (c, next) => {
  if (c.req.path.endsWith('/options') || /\/submissions(?:\/|$)/.test(c.req.path)) c.header('Cache-Control', 'no-store');
  return next();
});
app.use('*', async (c, next) => operatorDeployment(c.env) ? next() : c.notFound());
// Per-request elapsed times only. Never include a path, user, identifier or error detail.
app.use('*', async (c, next) => {
  const stage = c.req.method === 'GET' && /\/(operators|access|options)$/.exec(c.req.path)?.[1];
  if (!stage) return next();
  const timing = { start: Date.now(), authenticated: 0, verified: 0, authorized: 0 };
  c.set('readTiming', timing);
  await next();
  if (c.res.ok && timing.authorized) {
    const { start, authenticated, verified, authorized } = timing;
    c.header('Server-Timing', `auth;dur=${authenticated - start}, identity;dur=${verified - authenticated}, `
      + `controls;dur=${authorized - verified}, ${stage === 'operators' ? 'inventory' : stage};dur=${Date.now() - authorized}`);
  }
});
app.use('*', authMiddleware);
app.use('*', async (c, next) => {
  if (!c.env.OPERATOR_REGISTRY) throw new AppError('UNAVAILABLE', 503, 'Operator management unavailable');
  c.set('registry', c.env.OPERATOR_REGISTRY.getByName('registry'));
  return next();
});
function requireMutationCsrf(c: Context<RouteEnv>): void {
  if (c.req.header('x-requested-with') !== 'XMLHttpRequest') {
    throw new AppError('FORBIDDEN', 403, 'CSRF validation failed');
  }
}
app.use('*', async (c, next) => {
  // Grant mutations authorize the target before exposing CSRF rejection, so an
  // unauthorized caller cannot enumerate the operator through this endpoint.
  if (c.req.method === 'POST' && !/\/operators\/[A-Za-z0-9_-]{1,128}\/grants$/.test(new URL(c.req.raw.url).pathname)) {
    requireMutationCsrf(c);
  }
  return next();
});
app.use('*', async (c, next) => {
  c.set('operatorHuman', await managementContext(c));
  return next();
});
app.use('*', bodyLimit({ maxSize: 64 * 1024 }));

function denied(): never { throw new AppError('NOT_FOUND', 404, 'Operator not found'); }
function result<T>(value: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (value.ok) return value.value;
  const hidden = value.reason === 'not-found' || value.reason === 'authority-expired';
  throw new AppError(hidden ? 'NOT_FOUND' : 'CONFLICT', hidden ? 404 : 409, hidden ? 'Operator not found' : 'Operator management conflict');
}
function presentInstallation(installation: ManagementInstallation): Record<string, unknown> {
  let configurationValue: unknown;
  try { configurationValue = JSON.parse(installation.configurationJson); }
  catch { throw new AppError('UNAVAILABLE', 503, 'Operator installation configuration unavailable'); }
  const configurationValueResult = configuration.safeParse(configurationValue);
  if (!configurationValueResult.success) throw new AppError('UNAVAILABLE', 503, 'Operator installation configuration unavailable');
  const { configurationJson: _, ...publicInstallation } = installation;
  return { ...publicInstallation, configuration: configurationValueResult.data };
}
function presentRelease({ applicationJson, ...release }: ManagementRelease): Record<string, unknown> {
  return { ...release, ...(applicationJson === undefined ? {} : { application: JSON.parse(applicationJson) }) };
}
async function managementContext(c: Context<RouteEnv>, fresh = false): Promise<HumanContext> {
  // New management authority uses the authenticated platform role or stable,
  // issuer-bound management grants. Legacy display-name admin groups do not
  // confer authority on this surface.
  const setup = (c.req.path.endsWith('/options') && c.req.query('scope') !== 'permissions') || c.req.path.endsWith('/enable') || c.req.path.includes('/submissions/')
    || c.req.path.endsWith('/catalog-update');
  const authenticated = fresh ? await authenticateRequest(c.req.raw, c.env) : undefined;
  if (setup && authenticated && authenticated.bucketName !== c.get('bucketName')) denied();
  const user = authenticated?.user ?? c.get('user');
  const timing = c.get('readTiming');
  if (timing) timing.authenticated = Date.now();
  const context = await requireOperatorPrincipal(c.req.raw, c.env, user.email, setup);
  if (timing) timing.verified = Date.now();
  const platformAdmin = user.role === 'admin';
  const controls = await c.get('registry').getManagementControls();
  if (timing) timing.authorized = Date.now();
  if (context.sessionJwt !== undefined && (controls.managers.groups.length || controls.boundaryActions?.length)) denied();
  const rights = operatorRights(context.human, controls, context.sessionJwt !== undefined);
  if (!platformAdmin && !rights.manageShared) denied();
  return { ...context, controls, platformAdmin, rights };
}
function scopedManager(context: HumanContext, operator: Pick<ManagementOperatorProjection, 'managers' | 'invokers'>): boolean {
  return context.platformAdmin || context.rights.manageShared && canManageOperator(context.human, operator,
    context.controls.permissions?.manageShared ?? context.controls.managers);
}
function withinCeiling(context: HumanContext, policy: ManagementPolicy): void {
  if (context.controls.revision === 0 || !policy.capabilities.every(capability => context.controls.ceiling.capabilities.includes(capability))
    || (policy.resourceProfileId !== null && !context.controls.ceiling.resourceProfileIds.includes(policy.resourceProfileId))
    || sourceResponseBytes(policy) > sourceResponseBytes(context.controls.ceiling)) denied();
}
function authority(c: Context<RouteEnv>, operator: ManagementOperatorProjection, expectedRevision = operator.revision): ManagementAuthority {
  return { operatorRevision: expectedRevision, controlsRevision: c.get('operatorHuman').controls.revision, expiresAt: c.get('operatorHuman').human.expiresAt * 1000 };
}
async function managed(c: Context<RouteEnv>, operatorId: string): Promise<ManagementOperatorProjection> {
  if (!ID.test(operatorId)) denied();
  const operator = result(await c.get('registry').getManagementOperator(operatorId, undefined, c.get('operatorHuman').platformAdmin));
  if (c.get('operatorHuman').sessionJwt !== undefined && operator.profile !== 'dispatcher') denied();
  if (!scopedManager(c.get('operatorHuman'), operator)) denied();
  return operator;
}
function acquisitionContext(c: Context<RouteEnv>, operator?: ManagementOperatorProjection, registrationPolicy?: ManagementPolicy) {
  const original = c.get('operatorHuman').human;
  const controlsRevision = c.get('operatorHuman').controls.revision;
  return { registry: c.get('registry'), human: original, controlsRevision, encryption: c.env, reauthorize: async () => {
    const current = await managementContext(c, true);
    if (current.controls.revision !== controlsRevision) throw new AppError('CONFLICT', 409, 'Operator management conflict');
    if (current.human.subject !== original.subject || current.human.issuer !== original.issuer || current.human.email !== original.email) denied();
    c.set('operatorHuman', current);
    if (operator) {
      const fresh = await managed(c, operator.id);
      if (fresh.revision !== operator.revision) throw new AppError('CONFLICT', 409, 'Operator management conflict');
      withinCeiling(current, fresh.policy);
    }
    if (registrationPolicy) withinCeiling(current, registrationPolicy);
    return current.human;
  } };
}
function query(c: Context<RouteEnv>) {
  const url = new URL(c.req.raw.url);
  const allowed = new Set(['cursor', 'limit', 'query', 'profile', 'realm', 'state', 'removed']);
  for (const [name] of url.searchParams) if (!allowed.has(name) || url.searchParams.getAll(name).length !== 1) throw new ValidationError('Invalid operator catalog query');
  const limitRaw = c.req.query('limit');
  const limit = limitRaw === undefined ? 50 : /^\d{1,3}$/.test(limitRaw) ? Number(limitRaw) : NaN;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ValidationError('Invalid operator catalog query');
  const cursor = c.req.query('cursor') ?? null;
  if (cursor !== null && !ID.test(cursor)) throw new ValidationError('Invalid operator catalog query');
  const profile = c.req.query('profile'); const realm = c.req.query('realm'); const state = c.req.query('state'); const search = c.req.query('query');
  if ((profile !== undefined && profile !== 'conductor' && profile !== 'dispatcher') || (realm !== undefined && realm !== 'internal' && realm !== 'external')
    || (state !== undefined && state !== 'enabled' && state !== 'disabled') || (search !== undefined && (search.length > 256 || !search.trim()))) throw new ValidationError('Invalid operator catalog query');
  const removed = c.req.query('removed');
  if (removed !== undefined && removed !== '1') throw new ValidationError('Invalid operator catalog query');
  const onboarding = c.get('operatorHuman').sessionJwt !== undefined;
  if (onboarding && profile && profile !== 'dispatcher') denied();
  return { limit, cursor, profile: onboarding ? 'dispatcher' : profile, realm, state, search: search?.trim().toLowerCase(), removed: removed === '1' };
}

/** GET previews only saved settings. Enable checks the selected credential's
 * shape without authentication, OAuth renewal, a running Host or model I/O. */
async function manualInference(c: Context<RouteEnv>, routes: Awaited<ReturnType<typeof loadDispatcherRoutes>>,
  target?: string | ManagementExecutionSelection): Promise<ManualInference> {
  const initial = c.get('operatorHuman');
  const source = routes.piDefaultSource ?? 'managed';
  if (!initial.rights.sharedUse) return { source, status: 'blocked', reason: 'invocation-denied' };
  const registry = c.get('registry');
  const enabling = typeof target === 'object';
  let selection: ManagementExecutionSelection | undefined;
  if (typeof target === 'string') {
    const installation = result(await registry.getManagementInstallation(target));
    const operator = await managed(c, installation.operatorId);
    if (!canInvokeOperator(initial.human, operator)) return { source, status: 'blocked', reason: 'invocation-denied' };
    const configured = await registry.resolveManagementConfiguration(installation.id);
    if (!configured.ok || configured.value.operator.profile !== 'dispatcher') {
      return { source, status: 'blocked', reason: 'installation-unavailable' };
    }
    selection = configured.value;
  } else selection = target;
  if (selection && (!scopedManager(initial, selection.operator) || !canInvokeOperator(initial.human, selection.operator))) {
    return { source, status: 'blocked', reason: 'invocation-denied' };
  }
  const routeSnapshot = JSON.stringify(routes);
  const current = async () => {
    const fresh = await managementContext(c, true);
    if (!fresh.rights.sharedUse || fresh.human.subject !== initial.human.subject || fresh.human.email !== initial.human.email
      || fresh.human.issuer !== initial.human.issuer || fresh.controls.revision !== initial.controls.revision
      || Math.min(initial.human.expiresAt, fresh.human.expiresAt) * 1000 <= Date.now() || c.req.raw.signal.aborted) return false;
    if (JSON.stringify(fresh.routingGroups) !== JSON.stringify(initial.routingGroups)) return false;
    const latestRoutes = await dispatcherRoutes(c, fresh);
    if (JSON.stringify(latestRoutes) !== routeSnapshot) return false;
    if (selection) {
      const latest = await registry.resolveManagementConfiguration(selection.installation.id);
      if (!latest.ok || !scopedManager(fresh, latest.value.operator) || !canInvokeOperator(fresh.human, latest.value.operator)
        || latest.value.installation.revision !== selection.installation.revision
        || latest.value.operator.revision !== selection.operator.revision
        || latest.value.controlsRevision !== selection.controlsRevision
        || latest.value.release.id !== selection.release.id || latest.value.release.bundleDigest !== selection.release.bundleDigest) return false;
    }
    return true;
  };
  return inspectDispatcherDefault({ env: c.env, bucket: c.get('bucketName'), human: initial.human, signal: c.req.raw.signal,
    routes, current, selection, enabling });
}

function dispatcherRoutes(c: Context<RouteEnv>, context: HumanContext) {
  if (!context.routingGroups) throw new AppError('DISPATCHER_SETUP_UNAVAILABLE', 503, 'Routing membership could not be verified.');
  return loadDispatcherRoutes(c.env, context.routingGroups);
}

async function requireDispatcherSetup(c: Context<RouteEnv>, selection: ManagementExecutionSelection) {
  const { operator, installation, release } = selection;
  const { reauthorize } = acquisitionContext(c, operator);
  return checkDispatcherSetup({ env: c.env, bucket: c.get('bucketName'), signal: c.req.raw.signal, selection,
    current: async () => {
      if (!c.get('operatorHuman').rights.sharedUse || !canInvokeOperator(c.get('operatorHuman').human, operator)) denied();
      const human = await reauthorize();
      const latest = result(await c.get('registry').resolveManagementConfiguration(installation.id));
      if (!canInvokeOperator(human, latest.operator) || latest.installation.revision !== installation.revision
        || latest.operator.revision !== operator.revision || latest.controlsRevision !== selection.controlsRevision
        || latest.release.id !== release.id || latest.release.bundleDigest !== release.bundleDigest) denied();
    },
    inference: async () => manualInference(c, await dispatcherRoutes(c, c.get('operatorHuman')), selection),
  });
}

app.get('/options', async c => {
  c.header('Cache-Control', 'no-store');
  const params = new URL(c.req.url).searchParams;
  const permissions = params.get('scope') === 'permissions';
  if (params.size > 1 || (params.size && !permissions && !ID.test(params.get('installationId') ?? ''))) {
    throw new ValidationError('Invalid operator options context');
  }
  const context = c.get('operatorHuman');
  if (permissions && !context.platformAdmin) denied();
  const [users, userGroups, adminGroups] = await Promise.all([
    context.platformAdmin ? getAllUsers(c.env.KV).then(entries => entries.map(entry => entry.email)) : Promise.resolve([context.human.email]),
    context.sessionJwt === undefined ? c.env.KV.get(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP) : null,
    context.sessionJwt === undefined ? c.env.KV.get(SETUP_KEYS.ENTERPRISE_ADMIN_ACCESS_GROUP) : null,
  ]);
  const configuredGroups = [...new Set([...parseAccessGroups(userGroups), ...parseAccessGroups(adminGroups)])];
  // Environment may contain display names. Only IDs actually observed in this
  // human's verified Access membership are safe to use in an issuer-bound ACL.
  const verifiedGroups = new Set(context.human.groups ?? []);
  const value = { ...(permissions ? {} : await inferenceOptions(c, context, params.get('installationId') ?? undefined)),
    allowGroups: context.sessionJwt === undefined,
    canRegister: context.platformAdmin || !context.controls.permissions, users: [...new Set(users.map(user => user.toLowerCase()))].sort(),
    groups: configuredGroups.filter(id => verifiedGroups.has(id)).map(id => ({ issuer: context.human.issuer, id })),
    unresolvedGroups: context.platformAdmin ? configuredGroups.filter(group => !verifiedGroups.has(group)) : [],
    capabilities: [...(context.sessionJwt === undefined ? operatorCapabilityChoices : ['fetch', 'inference', 'storage', 'catalog-review']),
      ...context.controls.ceiling.capabilities.filter(value => portalTool.safeParse(value).success)],
    resourceProfileIds: context.sessionJwt === undefined ? context.controls.ceiling.resourceProfileIds : [],
    ceiling: context.controls.ceiling };
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 64 * 1024) {
    throw new AppError('UNAVAILABLE', 503, 'Operator choices unavailable');
  }
  return c.json(value);
});

// The access editor needs neither routing membership nor an R2-backed setup preview.
async function inferenceOptions(c: Context<RouteEnv>, context: HumanContext, installationId?: string) {
  const routes = await dispatcherRoutes(c, context);
  const managedRoutes = routes.routeCatalog.map(id => ({ id, label: routes.modelDisplayNames[id] || id,
    reasoningLevels: routes.routeReasoningLevels[id] ?? [] }));
  // Never include provider coordinates, credentials, or internal target bindings.
  if (managedRoutes.length > 128 || managedRoutes.some(route => !route.id.length || route.id.length > 128
    || route.id.trim() !== route.id || route.label.length > 256 || route.reasoningLevels.length > 7)) {
    throw new AppError('UNAVAILABLE', 503, 'Operator choices unavailable');
  }
  return { managedRoutes, inference: await manualInference(c, routes, installationId) };
}

async function enrollmentContext(c: Context<RouteEnv>) {
  if (c.get('operatorHuman').sessionJwt !== undefined || !c.get('operatorHuman').platformAdmin) denied();
  const initial = c.get('operatorHuman').human;
  return { env: c.env, registry: c.get('registry'), bucket: c.get('bucketName'), reauthorize: async () => {
    const current = await managementContext(c, true);
    if (!current.platformAdmin || current.human.subject !== initial.subject
      || current.human.issuer !== initial.issuer || current.human.email !== initial.email
      || current.human.expiresAt * 1000 <= Date.now()) denied();
    return { email: current.human.email, expiresAt: current.human.expiresAt * 1000 };
  } };
}

app.post('/boundary-actions/propose', async c => {
  const context = await enrollmentContext(c);
  const input = await parseJsonBody(c, boundaryEnrollmentBody);
  return c.json(await proposeBoundaryWorkflow(input, context), 202);
});

app.post('/boundary-actions/verify', async c => {
  const context = await enrollmentContext(c);
  const input = await parseJsonBody(c, boundaryEnrollmentBody);
  return c.json(await verifyBoundaryWorkflow(input, context));
});

function presentControls({ localCompilerCommit, ...controls }: ManagementControls) {
  return { ...controls, allowLocalBuilds: !!localCompilerCommit };
}

app.get('/access', async c => {
  const context = c.get('operatorHuman');
  if (!context.platformAdmin) denied();
  c.header('Cache-Control', 'no-store');
  // Only legacy controls need the registry's synthesized migration draft.
  return c.json(presentControls(context.controls.permissions ? context.controls : await c.get('registry').getManagementControls(true)));
});

app.post('/access', async c => {
  if (!c.get('operatorHuman').platformAdmin) denied();
  const { allowLocalBuilds, ...input } = await parseJsonBody(c, controlsBody);
  const supported: readonly string[] = operatorCapabilityChoices;
  if (input.ceiling.capabilities.some(value => !supported.includes(value) && !portalTool.safeParse(value).success)
    || input.capabilityLimits && !limitsWithinEnvironment(input.capabilityLimits, input.ceiling.capabilities)) throw new ValidationError('Invalid Operator capability limits');
  if (c.get('operatorHuman').sessionJwt !== undefined && (!input.permissions || Object.values(input.permissions).some(rule => rule.groups.length)
    || input.managers.groups.length || input.boundaryActions?.length
    || input.ceiling.resourceProfileIds.length || input.ceiling.capabilities.some(name => ['pi', 'session'].includes(name)))) denied();
  const human = c.get('operatorHuman').human;
  if (input.permissions) {
    // Existing assignments survive a missing membership. Never add a group from an unverified label.
    const saved = await c.get('registry').getManagementControls(true);
    for (const key of ['use', 'createPrivate', 'schedule', 'manageShared'] as const) {
      for (const group of input.permissions[key].groups) {
        if (saved.permissions?.[key].groups.some(previous => previous.issuer === group.issuer && previous.id === group.id)) continue;
        if (group.issuer !== human.issuer || !human.groups?.includes(group.id)) denied();
      }
    }
    const { users, groups } = input.permissions.manageShared;
    input.managers = { users, groups };
  }
  // Never rotate an existing approval on an unrelated edit or a full-form round trip.
  // The registry also checks this revision atomically before persisting the policy.
  const current = c.get('operatorHuman').controls;
  if (input.revision !== current.revision) throw new AppError('CONFLICT', 409, 'Operator management conflict');
  const localCompilerCommit = allowLocalBuilds === false ? null
    : current.localCompilerCommit ?? (allowLocalBuilds ? managedCompilerCommit : undefined);
  const saved = await c.get('registry').setManagementControls({ ...input, localCompilerCommit },
    { email: human.email, expiresAt: human.expiresAt * 1000 });
  return c.json(presentControls(result(saved)));
});

app.get('/operators', async c => {
  c.header('Cache-Control', 'no-store');
  const filters = query(c);
  const { human, platformAdmin } = filters.removed ? await catalogAdministrator(c) : c.get('operatorHuman');
  return c.json(await c.get('registry').listManagementOperators({ ...filters, email: human.email, issuer: human.issuer,
    groups: [...(human.groups ?? [])], platformAdmin }));
});

app.post('/operators', async c => {
  const contextBeforeRegistration = c.get('operatorHuman');
  if (contextBeforeRegistration.controls.permissions && !contextBeforeRegistration.platformAdmin) denied();
  const input = await parseJsonBody(c, registrationBody);
  if (c.get('operatorHuman').sessionJwt !== undefined && (input.profile !== 'dispatcher'
    || input.invokers.groups.length || input.managers.groups.length)) denied();
  if (!scopedManager(c.get('operatorHuman'), input)) denied();
  withinCeiling(c.get('operatorHuman'), input.policy);
  const context = acquisitionContext(c, undefined, input.policy);
  const reauthorize = context.reauthorize;
  const created = result(await registerGithubOperator({ ...context, reauthorize: async () => {
    const human = await reauthorize();
    if (!scopedManager(c.get('operatorHuman'), input)) denied();
    return human;
  } }, input));
  logger.info('Operator registered', { actor: c.get('operatorHuman').human.email, operatorId: created.id, revision: created.revision });
  return c.json(created, 201);
});

app.get('/operators/:operatorId', async c => {
  const context = c.get('operatorHuman');
  const id = c.req.param('operatorId');
  c.header('Cache-Control', 'no-store');
  if (id.startsWith('curated-')) {
    if (!context.platformAdmin || !ID.test(id)) denied();
    const detail = await c.get('registry').getApprovedCatalogDetail(id, { human: context.human, platformAdmin: true });
    if (!detail) denied();
    return c.json(detail);
  }
  const operator = await managed(c, id);
  const [releases, installations, publications] = await Promise.all([
    c.get('registry').getManagementReleases(operator.id, undefined, context.platformAdmin), c.get('registry').getManagementInstallations(operator.id),
    context.platformAdmin && operator.profile === 'dispatcher' ? c.get('registry').getCatalogPublications(operator.id) : undefined,
  ]);
  // A concurrent ACL change must not make the earlier authorization a data grant.
  const current = await managed(c, operator.id);
  if (current.revision !== operator.revision) throw new AppError('CONFLICT', 409, 'Operator management conflict');
  return c.json({ operator: current,
    ...(context.platformAdmin && { catalog: { controlsRevision: context.controls.revision, publications: publications ?? [] } }),
    releases: releases.map(presentRelease),
    installations: installations.map(presentInstallation), grants: { managers: current.managers, invokers: current.invokers } });
});

const reviewVersion = z.strictObject({ revision, controlsRevision: revision,
  bundleDigest: z.string().regex(/^[a-f0-9]{64}$/), manifestDigest: z.string().regex(/^[a-f0-9]{64}$/) });
const reviewBody = z.discriminatedUnion('decision', [reviewVersion.extend({ decision: z.literal('approve') }),
  reviewVersion.extend({ decision: z.literal('changes'), feedback: z.string().trim().min(1).max(2048) })]);
const submissionPage = { cursor: z.string().regex(ID).optional() };
const submissionQuery = z.union([
  z.strictObject(submissionPage),
  z.strictObject({ ...submissionPage, view: z.literal('operators'), filter: z.enum(['all', 'pending', 'approved']).default('all'),
    query: z.string().trim().max(256).default('') }),
  z.strictObject({ ...submissionPage, view: z.literal('history'), operatorId: z.string().regex(ID), exclude: z.string().regex(ID) }),
  z.strictObject({ view: z.literal('release'), operatorId: z.string().regex(ID), id: z.string().regex(ID) }),
]);
app.get('/submissions', async c => {
  const context = c.get('operatorHuman');
  if (!context.platformAdmin) denied();
  const params = new URL(c.req.url).searchParams;
  const parsed = submissionQuery.safeParse(Object.fromEntries(params));
  if (!parsed.success || new Set(params.keys()).size !== params.size) return c.json({ error: 'Invalid submission cursor' }, 400);
  const actor = { human: context.human, platformAdmin: true };
  const registry = c.get('registry');
  const input = parsed.data;
  const page = !('view' in input) ? await registry.listSubmissions(input.cursor ?? null, actor)
    : input.view === 'release' ? await registry.listSubmissions(null, actor, { operatorId: input.operatorId, id: input.id })
      : await registry.submissionQueue(actor, input.cursor ?? null, input);
  if (!page) denied();
  return c.json(page);
});
app.post('/submissions/:submissionId', async c => {
  const original = c.get('operatorHuman');
  const id = c.req.param('submissionId');
  if (!original.platformAdmin || !ID.test(id)) denied();
  const command = await parseJsonBody(c, reviewBody);
  const routes = command.decision === 'approve' ? (await dispatcherRoutes(c, original)).routeCatalog : [];
  const fresh = await managementContext(c, true);
  if (!fresh.platformAdmin || fresh.human.subject !== original.human.subject || fresh.human.issuer !== original.human.issuer
    || fresh.human.email !== original.human.email || JSON.stringify(fresh.routingGroups) !== JSON.stringify(original.routingGroups)
    || c.req.raw.signal.aborted) denied();
  return c.json(result(await c.get('registry').reviewSubmission({ ...command, id }, { human: fresh.human, platformAdmin: true }, routes)));
});

async function catalogAdministrator(c: Context<RouteEnv>) {
  const original = c.get('operatorHuman');
  const fresh = await managementContext(c, true);
  if (!original.platformAdmin || !fresh.platformAdmin || fresh.human.subject !== original.human.subject
    || fresh.human.issuer !== original.human.issuer || fresh.human.email !== original.human.email || c.req.raw.signal.aborted) denied();
  return fresh;
}

const catalogUpdatePin = z.strictObject({ revision, controlsRevision: revision, releaseId: z.string().regex(ID) });
const catalogUpdateBody = z.discriminatedUnion('action', [catalogUpdatePin.extend({ action: z.literal('check') }),
  catalogUpdatePin.extend({ action: z.enum(['assess', 'approve']), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) })]);
app.post('/operators/:operatorId/catalog-update', async c => {
  c.header('Cache-Control', 'no-store');
  const operatorId = c.req.param('operatorId');
  const initial = c.get('operatorHuman');
  const bucket = c.get('bucketName');
  if (!initial.platformAdmin || !bucket || !ID.test(operatorId)) denied();
  const command = await parseJsonBody(c, catalogUpdateBody);
  const before = await catalogAdministrator(c);
  const registry = c.get('registry');
  const human = { ...before.human, expiresAt: Math.min(initial.human.expiresAt, before.human.expiresAt) };
  const source = result(await registry.getCatalogUpdateSource(operatorId, command, { human, platformAdmin: true }));
  const { signal } = c.req.raw;
  const connection = async () => {
    if (signal.aborted || human.expiresAt * 1000 <= Date.now()) denied();
    const grant = await resolveGithubToken(c.env, bucket, { signal });
    if (!grant || grant === GITHUB_REFRESH_UNAVAILABLE) {
      throw new AppError('OPERATOR_GITHUB_READ_REQUIRED', 409, 'Connect GitHub to check Catalog updates');
    }
    return grant.connection;
  };
  const grant = await connection();
  const github = await acquirePrivateGithubRelease(source.repositoryUrl, grant.accessToken, human, signal, source);
  const routes = github.release.requestedCapabilities.includes('inference') ? (await dispatcherRoutes(c, before)).routeCatalog : [];
  const fresh = await catalogAdministrator(c);
  if (JSON.stringify(fresh.routingGroups) !== JSON.stringify(before.routingGroups)) denied();
  const current = await connection();
  if (signal.aborted || grant.accessToken !== current.accessToken || grant.grantRevision !== current.grantRevision) denied();
  const reviewed = await registry.reviewCatalogUpdate(operatorId, command, { platformAdmin: true,
    human: { ...fresh.human, expiresAt: Math.min(human.expiresAt, fresh.human.expiresAt) } }, github, routes);
  if (!reviewed.ok && reviewed.reason === 'already-exists') {
    throw new AppError('OPERATOR_CATALOG_REVIEW_EXISTS', 409, 'This build already has a review');
  }
  if (!reviewed.ok && reviewed.reason === 'artifact-unapproved') {
    throw new AppError('OPERATOR_CATALOG_UPDATE_BLOCKED', 409, 'Check package identity and curated capability limits');
  }
  return c.json(result(reviewed));
});

app.post('/operators/:operatorId/display-name', async c => {
  const operatorId = c.req.param('operatorId');
  if (!c.get('operatorHuman').platformAdmin || !ID.test(operatorId)) denied();
  const command = await parseJsonBody(c, displayNameBody);
  const fresh = await catalogAdministrator(c);
  return c.json(result(await c.get('registry').setCatalogDisplayName(operatorId, command, {
    human: fresh.human, platformAdmin: fresh.platformAdmin,
  })));
});

const withdrawalBody = z.strictObject({ revision, controlsRevision: revision, count: revision, fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
const listingBody = withdrawalBody.extend({ action: z.enum(['remove', 'restore']), count: z.number().int().nonnegative().safe() });
app.post('/operators/:operatorId/listing', async c => {
  const operatorId = c.req.param('operatorId');
  const original = c.get('operatorHuman');
  if (!original.platformAdmin || !ID.test(operatorId)) denied();
  const command = await parseJsonBody(c, listingBody);
  const fresh = await catalogAdministrator(c);
  return c.json(result(await c.get('registry').setCatalogListing(operatorId, command, {
    human: { ...fresh.human, expiresAt: Math.min(original.human.expiresAt, fresh.human.expiresAt) }, platformAdmin: fresh.platformAdmin,
  })));
});

app.post('/operators/:operatorId/withdraw', async c => {
  const operatorId = c.req.param('operatorId');
  if (!c.get('operatorHuman').platformAdmin || !ID.test(operatorId)) denied();
  const command = await parseJsonBody(c, withdrawalBody);
  const fresh = await catalogAdministrator(c);
  return c.json(result(await c.get('registry').withdrawCatalogOperator(operatorId, command, {
    human: fresh.human, platformAdmin: fresh.platformAdmin,
  })));
});

app.post('/operators/:operatorId/publication', async c => {
  const operatorId = c.req.param('operatorId');
  if (!c.get('operatorHuman').platformAdmin || !ID.test(operatorId)) denied();
  const command = await parseJsonBody(c, publicationBody);
  const fresh = await catalogAdministrator(c);
  if (fresh.sessionJwt !== undefined && command.audience.groups.length) denied();
  const publication = result(await c.get('registry').setCatalogPublication(operatorId, command, {
    human: fresh.human, platformAdmin: fresh.platformAdmin,
  }));
  return c.json({ revision: publication.revision });
});

app.post('/operators/:operatorId/releases/refresh', async c => {
  const input = await parseJsonBody(c, revisionBody);
  const operator = await managed(c, c.req.param('operatorId'));
  withinCeiling(c.get('operatorHuman'), operator.policy);
  const items = await refreshGithubReleases(acquisitionContext(c, operator), operator.id, input.revision);
  return c.json({ items: items.map(presentRelease) });
});

app.post('/operators/:operatorId/source', async c => {
  const input = await parseJsonBody(c, sourceBody);
  const operator = await managed(c, c.req.param('operatorId'));
  withinCeiling(c.get('operatorHuman'), operator.policy);
  return c.json(result(await updateGithubOperatorSource(acquisitionContext(c, operator), operator.id, input.revision, input)));
});

app.post('/operators/:operatorId/installations', async c => {
  const input = await parseJsonBody(c, installationBody);
  const operator = await managed(c, c.req.param('operatorId'));
  withinCeiling(c.get('operatorHuman'), input.policy);
  if (operator.profile === 'dispatcher' && input.piReasoningOverride !== undefined) throw new ValidationError('Dispatcher reasoning inherits the owner profile');
  return c.json(presentInstallation(result(await c.get('registry').createManagementInstallation(operator.id, input.name, input.policy, authority(c, operator, input.revision), JSON.stringify(input.configuration), input.piReasoningOverride))), 201);
});

app.post('/operators/:operatorId/capabilities', async c => {
  const operator = await managed(c, c.req.param('operatorId'));
  requireMutationCsrf(c);
  const input = await parseJsonBody(c, capabilitiesBody);
  if (input.inferenceRequestBytes !== undefined && operator.profile !== 'dispatcher') throw new ValidationError('Inference request bytes require a Dispatcher operator');
  if (input.operationLimit !== undefined && operator.profile !== 'dispatcher') throw new ValidationError('Operation limits require a Dispatcher operator');
  if (input.submissionAttemptLimit !== undefined && operator.profile !== 'dispatcher') throw new ValidationError('Submission attempt limits require a Dispatcher operator');
  const capacityPolicy = pickDispatcherCapacities(input);
  if (Object.keys(capacityPolicy).length > 0 && operator.profile !== 'dispatcher') throw new ValidationError('Capacity limits require a Dispatcher operator');
  withinCeiling(c.get('operatorHuman'), { ...operator.policy, capabilities: input.capabilities,
    ...(input.sourceResponseBytes === undefined ? {} : { sourceResponseBytes: input.sourceResponseBytes }) });
  const updated = result(await c.get('registry').setManagementCapabilities(operator.id, input.capabilities, authority(c, operator, input.revision), input.sourceResponseBytes, input.inferenceRequestBytes, input.operationLimit, input.loggingEnabled, input.submissionAttemptLimit, capacityPolicy, input.inference));
  logger.info('Operator capabilities changed', { actor: c.get('operatorHuman').human.email, operatorId: operator.id, revision: updated.revision });
  return c.json(updated);
});

app.post('/operators/:operatorId/grants', async c => {
  const operator = await managed(c, c.req.param('operatorId'));
  requireMutationCsrf(c);
  const input = await parseJsonBody(c, grantsBody);
  if (c.get('operatorHuman').sessionJwt !== undefined && (input.invokers.groups.length || input.managers.groups.length)) denied();
  const updated = result(await c.get('registry').setManagementGrants(operator.id, input.managers, input.invokers, authority(c, operator, input.revision)));
  logger.info('Operator grants changed', { actor: c.get('operatorHuman').human.email, operatorId: operator.id, revision: updated.revision });
  return c.json(updated);
});

async function managedInstallation(c: Context<RouteEnv>) {
  const id = c.req.param('installationId');
  if (!id || !ID.test(id)) denied();
  const installation = result(await c.get('registry').getManagementInstallation(id)) as ManagementInstallation;
  const operator = await managed(c, installation.operatorId);
  return { installation, operator };
}

async function recoverInstallation(c: Context<RouteEnv>, operation: 'preview' | 'reset') {
  const input = operation === 'preview' ? await parseJsonBody(c, recoveryPreviewBody) : await parseJsonBody(c, recoveryResetBody);
  parseRecoveryCursor('after' in input ? input.after : 'scopeCursor' in input ? input.scopeCursor : undefined);
  const { installation, operator } = await managedInstallation(c);
  withinCeiling(c.get('operatorHuman'), installation.policy);
  const reauthorize = acquisitionContext(c, operator).reauthorize;
  const human = await reauthorize();
  try {
    const value = await c.get('registry').recoverApplication({ ...input, operation, installationId: installation.id,
      human, platformAdmin: c.get('operatorHuman').platformAdmin, authority: authority(c, operator) });
    await reauthorize();
    c.header('Cache-Control', 'no-store');
    return c.json(value as Record<string, unknown>);
  } catch (error) {
    if (error instanceof AppError) throw error;
    // Durable Object RPC does not preserve custom error classes/fields.
    if (error instanceof Error && error.message === 'Application recovery conflict') {
      throw new AppError('CONFLICT', 409, 'Application recovery conflict');
    }
    if (error instanceof Error && error.message === 'Operator not found') denied();
    throw new AppError('UNAVAILABLE', 503, 'Application recovery unavailable');
  }
}
app.post('/installations/:installationId/recovery/preview', c => recoverInstallation(c, 'preview'));
app.post('/installations/:installationId/recovery/reset', c => recoverInstallation(c, 'reset'));

app.post('/installations/:installationId/promote', async c => {
  const input = await parseJsonBody(c, promoteBody);
  const { installation, operator } = await managedInstallation(c);
  withinCeiling(c.get('operatorHuman'), installation.policy);
  const promoted = result(await c.get('registry').promoteManagementInstallation(installation.id, input.releaseId, input.revision, authority(c, operator)));
  return c.json(presentInstallation(promoted));
});

const persistenceBody = z.strictObject({ revision, operatorRevision: revision,
  persistenceRevision: z.number().int().nonnegative().safe(), persistent: z.boolean() });
app.post('/installations/:installationId/persistence', async c => {
  const id = c.req.param('installationId');
  if (!ID.test(id) || !c.get('operatorHuman').platformAdmin) denied();
  const command = await parseJsonBody(c, persistenceBody);
  const admin = await catalogAdministrator(c);
  const saved = result(await c.get('registry').setSharedPersistence(id, command, {
    human: admin.human, platformAdmin: admin.platformAdmin, controlsRevision: admin.controls.revision }));
  logger.info('Shared installation persistence changed', { actor: admin.human.email, installationId: id, ...saved });
  return c.json(saved);
});

app.post('/installations/:installationId/enable', async c => {
  const input = await parseJsonBody(c, enableBody);
  const { installation, operator } = await managedInstallation(c);
  if (input.enabled) withinCeiling(c.get('operatorHuman'), installation.policy);
  const registry = c.get('registry');
  if (input.enabled && operator.profile === 'dispatcher') {
    const selection = result(await registry.resolveManagementConfiguration(installation.id));
    if (selection.installation.revision !== input.revision || selection.operator.revision !== operator.revision
      || selection.controlsRevision !== c.get('operatorHuman').controls.revision) {
      throw new AppError('CONFLICT', 409, 'Dispatcher activation state changed or unavailable');
    }
    await requireDispatcherSetup(c, selection);
  }
  const enabled = result(await registry.setManagementInstallationEnabled(installation.id, input.enabled, input.revision, authority(c, operator)));
  return c.json(presentInstallation(enabled));
});

app.post('/installations/:installationId/configure', async c => {
  const input = await parseJsonBody(c, configureBody);
  const { installation, operator } = await managedInstallation(c);
  withinCeiling(c.get('operatorHuman'), input.policy);
  if (operator.profile === 'dispatcher' && input.piReasoningOverride !== undefined) throw new ValidationError('Dispatcher reasoning inherits the owner profile');
  const configured = result(await c.get('registry').configureManagementInstallation(installation.id, {
    policy: input.policy, configurationJson: JSON.stringify(input.configuration), revision: input.revision,
    ...(input.piReasoningOverride !== undefined && { piReasoningOverride: input.piReasoningOverride }),
  }, authority(c, operator)));
  return c.json(presentInstallation(configured));
});

export default app;
