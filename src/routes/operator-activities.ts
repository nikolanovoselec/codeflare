import { applicationSchedule, applicationWriteRepositories } from '../operators/application-configuration';
import { grantOperatorRequest } from '../operators/agent-lifecycle';
import { requestGrant } from '../operators/agent-request';
import { browserProposal } from '../operators/agent-proposals';
import { SESSION_ID_PATTERN } from '../lib/constants';
import { parsePinnedOperatorManifest, validateDispatcherData } from '../operators/distribution';
import { checkDispatcherSetup, inspectDispatcherDefault } from '../operators/dispatcher-setup';
import { sourceRestriction } from '../operators/policy';
import { canDelegateCatalogReview } from '../operators/catalog-review';
import { readPrivatePackage, type PrivatePackage } from '../operators/private-package';
import { acquirePrivateGithubRelease, canonicalRepository, verifyGithubProposalAccess, type PrivateGithubPackage } from '../operators/github-release-management';
import { getValidGithubToken, GITHUB_REFRESH_UNAVAILABLE, resolveGithubToken } from '../lib/github-token';
import { bodyLimit } from 'hono/body-limit';
import { SETUP_KEYS } from '../lib/kv-keys';
import { requireOwnerRawReader, type OwnerRawReadCredential, type OwnerRawReadRequest } from '../operators/raw-capture-read';
/** Authenticated browser adapter for owner-scoped operator activity projections. */
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { Env } from '../types';
import { authenticateRequest, canInvokeOperator, canManageOperator, operatorRights, operatorAccessSessionCurrent,
  observeOperatorAccessIdentity, parseAccessGroups } from '../lib/access';
import { loadDispatcherRoutes, operatorDeployment, requireOperatorPrincipal, recheckOperatorSession, type OperatorPrincipal } from '../lib/operator-identity';
import { AppError, ValidationError } from '../lib/error-types';
import { browserDetail, operatorOwnerKey, type OperatorBrowserSummary } from '../operators/browser-activity';
import type { ManagementControls, ManagementExecutionSelection, OperatorRegistry, OperatorRegistryResult } from '../operators/registry';
import type { RetiredEffectReceipts } from '../operators/activity';
import { parseJsonBody } from '../lib/request-helpers';
import { bindOperatorRuntimeCapability, prepareOperatorActivity, runOperatorActivity } from '../operators/orchestrator';

const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const preparationBody = z.union([
  z.strictObject({ operatorId: identifier, invocation: z.json() }),
  z.strictObject({ installationId: identifier, invocation: z.json(), revision: z.number().int().positive().safe().optional() }),
]);
type HumanAuthority = OperatorPrincipal;
type ActivityRouteEnv = { Bindings: Env; Variables: { ownerKey: string; operatorHuman: HumanAuthority;
  registry: DurableObjectStub<OperatorRegistry>; controls: ManagementControls; rights: ReturnType<typeof operatorRights> } };
const app = new Hono<ActivityRouteEnv>();
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const startBody = z.strictObject({ capability: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/) });
const readBody = z.strictObject({ through: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });
const rawReadSelectors = { cursor: z.string().regex(/^[a-f0-9]{64}$/).optional(), captureId: identifier.optional() };
const rawReadQuery = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('observation'), observationId: identifier, ...rawReadSelectors }),
  z.strictObject({ kind: z.literal('activity'), activityId: identifier,
    generation: z.string().regex(/^[1-9][0-9]*$/).transform(Number).pipe(z.number().int().positive().safe()),
    ...rawReadSelectors }),
]);
const applicationActivationBody = z.strictObject({ installationId: identifier, revision: z.number().int().positive().safe() });
type BrowserDetail = OperatorBrowserSummary & { checkpoint: unknown; result: unknown; effectReceipts?: RetiredEffectReceipts };
type BrowserCollection = { ok: true; detail: BrowserDetail } | { ok: false; reason: 'not-ready' | 'not-admitted' };
const jsonSummary = (summary: OperatorBrowserSummary) => structuredClone(summary);
const diagnosticsResultSchema = z.union([
  z.object({ status: z.literal(200), value: z.record(z.string(), z.unknown()) }),
  z.object({ status: z.union([z.literal(400), z.literal(404), z.literal(409), z.literal(503)]), code: z.string() }),
]);

// Set before authentication so even rejected owner/session responses are never cached.
app.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  return next();
});

app.use('*', async (c, next) => operatorDeployment(c.env) ? next() : c.notFound());
app.use('*', async (c, next) => {
  if (!c.env.OPERATOR_REGISTRY || !c.env.OPERATOR_ACTIVITY) throw new AppError('UNAVAILABLE', 503, 'Operator activity unavailable');
  // Preserve the app session's double-submit CSRF check in addition to the mutation gate below.
  const email = operatorDeployment(c.env) === 'onboarding' && c.req.method === 'POST'
    ? (await authenticateRequest(c.req.raw, c.env)).user.email : undefined;
  const human = await requireOperatorPrincipal(c.req.raw, c.env, email);
  c.set('operatorHuman', human);
  c.set('ownerKey', await operatorOwnerKey(human.human));
  const registry = c.env.OPERATOR_REGISTRY.getByName('registry');
  const controls = await registry.getManagementControls();
  const rights = operatorRights(human.human, controls, human.sessionJwt !== undefined);
  c.set('registry', registry);
  c.set('controls', controls);
  c.set('rights', rights);
  return next();
});
async function requireMutationCsrf(c: Context<ActivityRouteEnv>, next: () => Promise<void>) {
  if (c.req.method === 'POST' && c.req.header('x-requested-with') !== 'XMLHttpRequest') {
    throw new AppError('FORBIDDEN', 403, 'CSRF validation failed');
  }
  return next();
}
// The browser transport and personal list preferences grant no management or run rights.
app.post('/agent-requests/:sessionId/:operation{open|next|claim|answer|close}', requireMutationCsrf, async c => {
  const sessionId = c.req.param('sessionId');
  const operation = c.req.param('operation');
  const url = new URL(c.req.url);
  const site = c.req.header('sec-fetch-site');
  if (!sessionId || !SESSION_ID_PATTERN.test(sessionId) || !operation || url.search || url.hash || c.req.header('origin') !== url.origin
    || site && site !== 'same-origin') return c.notFound();
  const { bucketName, user } = await authenticateRequest(c.req.raw, c.env);
  const { human } = c.get('operatorHuman');
  const rights = c.get('rights');
  if (human.email.toLowerCase() !== user.email.toLowerCase() || !rights.sharedUse && !rights.manageShared && user.role !== 'admin') return c.notFound();
  try {
    const reply = await browserProposal(c.req.raw, c.env, { bucket: bucketName, sessionId, email: user.email },
      operation, c.get('ownerKey'), human.expiresAt * 1000);
    return reply ? c.json(reply) : c.notFound();
  } catch { return c.notFound(); }
});

const personalRevision = z.number().int().positive().safe();
const namedCopy = { revision: personalRevision, expectedName: z.string().min(1).max(256) };
const personalRemove = z.strictObject({ ...namedCopy, confirmed: z.literal(true) });

// A viewer can remove a shared item from their list even with management-only access.
app.post('/installations/:installationId/dismiss', requireMutationCsrf, bodyLimit({ maxSize: 4096 }), async c => {
  const id = c.req.param('installationId');
  if (!ID.test(id)) return c.notFound();
  const input = await parseJsonBody(c, personalRemove);
  const { human } = c.get('operatorHuman');
  const { user } = await authenticateRequest(c.req.raw, c.env);
  if (user.email.toLowerCase() !== human.email.toLowerCase()) return c.notFound();
  const saved = await c.get('registry').dismissSharedInstallation(id, { human, platformAdmin: user.role === 'admin' },
    { ...input, controlsRevision: c.get('controls').revision });
  if (!saved.ok) {
    if (saved.reason === 'not-found') return c.notFound();
    throw new AppError('CONFLICT', 409, 'Installation changed or unavailable');
  }
  return c.json({ id, removed: true });
});

// An administrator can review submissions without permission to run Operators. Establish
// the platform role independently of the verified human before returning any counts.
app.get('/notifications/counts', async c => {
  if (new URL(c.req.url).search) return c.json({ error: 'Invalid notification request' }, 400);
  const { human, sessionJwt } = c.get('operatorHuman');
  const { user } = await authenticateRequest(c.req.raw, c.env);
  const controls = c.get('controls');
  if (user.email.toLowerCase() !== human.email.toLowerCase() || c.req.raw.signal.aborted
    || sessionJwt !== undefined && (controls.managers.groups.length || controls.boundaryActions?.length)) return c.notFound();
  const platformAdmin = user.role === 'admin';
  if (!platformAdmin && !c.get('rights').sharedUse) return c.notFound();
  const counts = await c.get('registry').operatorNotifications({ human, platformAdmin }, c.req.header('X-Operator-Run-Receipt') === '1');
  return counts ? c.json(counts) : c.notFound();
});

app.use('*', async (c, next) => {
  // Managers may inspect assigned shared installations. They never inherit a private run or history.
  if (!c.get('rights').sharedUse && !(c.req.method === 'GET' && c.req.path.endsWith('/installations'))) return c.notFound();
  return next();
});
app.use('*', requireMutationCsrf);

app.get('/', async c => {
  const limit = c.req.query('limit');
  const after = c.req.query('after');
  if (limit === '5') {
    if (after !== undefined && !ID.test(after)) return c.json({ error: 'Invalid activity cursor' }, 400);
    try {
      const page = await c.get('registry').listOwnedActivityPage(c.get('ownerKey'), after ?? null);
      const items = await Promise.all(page.items.map(async indexed => {
        const summary = jsonSummary(indexed);
        if (summary.operatorName && summary.context && summary.version && summary.resultSummary) return summary;
        try {
          const projection = await c.env.OPERATOR_ACTIVITY!.getByName(summary.activityId)
            .getBrowserSummary(c.get('ownerKey'));
          if (projection?.activityId !== summary.activityId || projection.operatorId !== summary.operatorId) return summary;
          if (summary.operatorName && projection.operatorName && summary.operatorName !== projection.operatorName
            || summary.context && projection.context && summary.context !== projection.context) return summary;
          if (!summary.operatorName && projection.operatorName) summary.operatorName = projection.operatorName;
          if (!summary.context && projection.context) summary.context = projection.context;
          if (!summary.version && projection.version) summary.version = projection.version;
          if (!summary.resultSummary && projection.resultSummary && projection.executionStatus === summary.executionStatus) {
            summary.resultSummary = projection.resultSummary;
          }
        } catch { /* Historical display metadata is unavailable; keep the owner index unchanged. */ }
        return summary;
      }));
      return c.json({ ...page, items });
    } catch (error) {
      if (error instanceof Error && error.message === 'Activity history changed') {
        return c.json({ error: 'Activity history changed', code: 'HISTORY_CHANGED' }, 409);
      }
      throw error;
    }
  }
  if (limit !== undefined || after !== undefined) return c.json({ error: 'Invalid activity page' }, 400);
  const items = await c.get('registry').listOwnedActivities(c.get('ownerKey'));
  return c.json({ items: items.slice(0, 100).map(jsonSummary) });
});
const runReceipt = z.strictObject({ receipt: z.string().regex(/^[a-f0-9]{64}$/) });
app.post('/notifications/read', async c => {
  const { receipt } = await parseJsonBody(c, runReceipt);
  const marked = await c.get('registry').markRunNotificationsRead(c.get('operatorHuman').human, receipt);
  return marked ? c.json({ marked: true }) : c.json({ error: 'Run notifications changed' }, 409);
});
app.post('/read', async c => {
  const { through } = await parseJsonBody(c, readBody);
  return c.json(await c.get('registry').acknowledgeOwnedActivities(c.get('ownerKey'), through));
});
/** Package-owned input/configuration metadata; the host does not recognize use cases. */
function guidedPreview(selection: ManagementExecutionSelection) {
  const manifest = parsePinnedOperatorManifest(selection.manifestJson, selection.operator.repositoryUrl);
  return { name: manifest.name, description: manifest.description,
    version: selection.release.tagName ?? `GitHub release #${selection.release.githubReleaseId}`,
    guidedAssessment: false, guidedMode: null, inputSchema: manifest.inputSchema,
    application: manifest.application ?? null };
}

function canImportPrivate(c: Context<ActivityRouteEnv>): boolean {
  const { use, createPrivate } = c.get('rights');
  return use && createPrivate && !!c.get('controls').capabilityLimits?.private;
}
function canImportLocal(c: Context<ActivityRouteEnv>): boolean {
  return canImportPrivate(c) && !!c.get('controls').localCompilerCommit;
}

app.post('/agent-requests/:sessionId', bodyLimit({ maxSize: 64 * 1024 }), async c => {
  const sessionId = c.req.param('sessionId');
  if (!SESSION_ID_PATTERN.test(sessionId) || !canImportPrivate(c)) return c.notFound();
  const input = await parseJsonBody(c, requestGrant);
  if (!input.scope.githubSource && !canImportLocal(c)) return c.notFound();
  const { bucketName, user } = await authenticateRequest(c.req.raw, c.env);
  const principal = await requireOperatorPrincipal(c.req.raw, c.env, user.email, true);
  if (await operatorOwnerKey(principal.human) !== c.get('ownerKey') || c.req.raw.signal.aborted) return c.notFound();
  try {
    return c.json(await grantOperatorRequest(c.env, { bucket: bucketName, sessionId, email: user.email }, principal, input), 201);
  } catch { return c.notFound(); }
});
const agentReceipt = z.strictObject({ id: z.uuid(), generation: z.number().int().positive().safe() });
app.post('/agent-requests/:sessionId/delivery', bodyLimit({ maxSize: 4096 }), async c => {
  const sessionId = c.req.param('sessionId');
  if (!SESSION_ID_PATTERN.test(sessionId) || !canImportPrivate(c)) return c.notFound();
  const { id, generation } = await parseJsonBody(c, agentReceipt);
  const { bucketName } = await authenticateRequest(c.req.raw, c.env);
  const receipt = await c.get('registry').agentDelivery({ bucket: bucketName, sessionId, id, generation }, c.get('ownerKey'));
  return receipt ? c.json(receipt) : c.notFound();
});
app.post('/agent-requests/:sessionId/cancel', bodyLimit({ maxSize: 4096 }), async c => {
  const sessionId = c.req.param('sessionId');
  if (!SESSION_ID_PATTERN.test(sessionId)) return c.notFound();
  const { id, generation } = await parseJsonBody(c, agentReceipt);
  const { bucketName } = await authenticateRequest(c.req.raw, c.env);
  const removed = await c.get('registry').revokeAgentRequest({ bucket: bucketName, sessionId, id, generation }, c.get('ownerKey'));
  if (!removed) return c.notFound();
  if (removed.activityId) await c.env.OPERATOR_ACTIVITY!.getByName(removed.activityId).cancelDrive();
  return c.json({ revoked: true });
});

const copyName = z.string().refine(value => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value), 'Invalid copy name')
  .trim().min(1).max(256);
function uploadName(header?: string) {
  if (header === undefined) return undefined;
  try { return copyName.parse(decodeURIComponent(header)); }
  catch { throw new ValidationError('Invalid copy name'); }
}

app.post('/packages', async c => {
  if (!canImportLocal(c)) return c.notFound();
  const name = uploadName(c.req.header('X-Operator-Installation-Name'));
  return installPrivate(c, await readPrivatePackage(c.req.raw, c.get('controls').localCompilerCommit!), name);
});

const githubImport = z.strictObject({ repositoryUrl: z.string().max(2048), installationName: copyName.optional() });
app.post('/packages/github', bodyLimit({ maxSize: 64 * 1024 }), async c => {
  if (!canImportPrivate(c)) return c.notFound();
  const input = await parseJsonBody(c, githubImport);
  const acquired = await ownerGithubRelease(c, input.repositoryUrl);
  return acquired ? installPrivate(c, acquired.candidate, input.installationName, acquired.connection) : c.notFound();
});

async function ownerGithubRelease(c: Context<ActivityRouteEnv>, url: string) {
  const { repositoryUrl } = canonicalRepository(url);
  const { bucketName, user } = await authenticateRequest(c.req.raw, c.env);
  const { human } = c.get('operatorHuman');
  if (!bucketName || user.email.toLowerCase() !== human.email.toLowerCase() || c.req.raw.signal.aborted) return null;
  const token = await getValidGithubToken(c.env, bucketName);
  if (!token) throw new AppError('OPERATOR_GITHUB_READ_REQUIRED', 409, 'Connect GitHub to verify the release');
  const candidate = await acquirePrivateGithubRelease(repositoryUrl, token, human, c.req.raw.signal);
  return { candidate, connection: { bucketName, token } };
}

async function installPrivate(c: Context<ActivityRouteEnv>, candidate: PrivatePackage | PrivateGithubPackage,
  installationName?: string, connection?: { bucketName: string; token: string }) {
  const controls = c.get('controls');
  const authenticated = await authenticateRequest(c.req.raw, c.env);
  const requestedCapabilities = candidate.origin === 'local-build' ? candidate.requestedCapabilities : candidate.release.requestedCapabilities;
  const inference = requestedCapabilities.includes('inference');
  const fresh = await requireOperatorPrincipal(c.req.raw, c.env, authenticated.user.email, inference);
  if (await operatorOwnerKey(fresh.human) !== c.get('ownerKey') || inference && !fresh.routingGroups) return c.notFound();
  const routes = inference ? (await loadDispatcherRoutes(c.env, fresh.routingGroups!)).routeCatalog : [];
  if (connection && (authenticated.bucketName !== connection.bucketName
    || await getValidGithubToken(c.env, authenticated.bucketName) !== connection.token)) return c.notFound();
  if (c.req.raw.signal.aborted) return c.notFound();
  const result = await c.get('registry').installPrivatePackage({ human: fresh.human, revision: controls.revision,
    candidate, routes, ...(installationName && { installationName }) });
  if (!result.ok) {
    if (result.reason === 'not-found') return c.notFound();
    if (result.reason === 'artifact-unapproved') throw new AppError('OPERATOR_CAPABILITY_LIMIT', 409, 'Private capability limits deny this build');
    if (result.reason === 'already-exists') throw new AppError('OPERATOR_ALREADY_INSTALLED', 409, 'A private copy already exists');
    throw new AppError('CONFLICT', 409, 'Private installation unavailable');
  }
  const source = candidate.origin === 'local-build' ? { version: `local-${candidate.bundleDigest.slice(0, 12)}` }
    : { version: candidate.release.tagName, repositoryUrl: candidate.repositoryUrl };
  return c.json({ id: result.value.id, name: result.value.name, ...source, trust: candidate.origin, requestedCapabilities }, 201);
}

const catalogRevision = z.number().int().positive().safe();
const submissionBody = z.strictObject({ releaseId: identifier, revision: catalogRevision, controlsRevision: catalogRevision,
  submissionRevision: z.number().int().nonnegative().safe(), description: z.string().trim().min(1).max(4096),
  bundleDigest: z.string().regex(/^[a-f0-9]{64}$/), manifestDigest: z.string().regex(/^[a-f0-9]{64}$/) });
app.get('/installations/:installationId/submission', async c => {
  const id = c.req.param('installationId');
  if (!ID.test(id) || !canImportPrivate(c)) return c.notFound();
  const current = await c.get('registry').privateSubmission(id, c.get('operatorHuman').human);
  if (!current) return c.notFound();
  const { githubProposal: _githubProposal, ...draft } = current;
  return c.json(draft);
});

async function proposalGrant(c: Context<ActivityRouteEnv>, bucketName: string) {
  const grant = await resolveGithubToken(c.env, bucketName, { signal: c.req.raw.signal });
  if (!grant || grant === GITHUB_REFRESH_UNAVAILABLE) {
    throw new AppError('OPERATOR_GITHUB_READ_REQUIRED', 409, 'Connect GitHub to resubmit this release');
  }
  return grant.connection;
}

app.post('/installations/:installationId/submission', bodyLimit({ maxSize: 64 * 1024 }), async c => {
  const installationId = c.req.param('installationId');
  if (!ID.test(installationId) || !canImportPrivate(c)) return c.notFound();
  const command = await parseJsonBody(c, submissionBody);
  const registry = c.get('registry');
  let verified: { bucketName: string; token: string; grantRevision?: string; releaseId: string } | undefined;
  if (command.submissionRevision > 0) {
    const { human } = c.get('operatorHuman');
    const current = await registry.privateSubmission(installationId, human);
    if (!current) return c.notFound();
    if (current.githubProposal) {
      if (!current.valid || current.status !== 'changes' || current.releaseId !== command.releaseId
        || current.submissionRevision !== command.submissionRevision || current.controlsRevision !== command.controlsRevision
        || current.revision !== command.revision || current.bundleDigest !== command.bundleDigest || current.manifestDigest !== command.manifestDigest) {
        throw new AppError('CONFLICT', 409, 'Refresh the submission before trying again');
      }
      const { repositoryId, repositoryUrl } = current.githubProposal;
      const { bucketName, user } = await authenticateRequest(c.req.raw, c.env);
      if (typeof repositoryId !== 'number' || !bucketName || user.email.toLowerCase() !== human.email.toLowerCase()
        || c.req.raw.signal.aborted) return c.notFound();
      const grant = await proposalGrant(c, bucketName);
      await verifyGithubProposalAccess(repositoryUrl, repositoryId, grant.accessToken, human, c.req.raw.signal);
      verified = { bucketName, token: grant.accessToken, grantRevision: grant.grantRevision, releaseId: current.releaseId };
    }
  }
  const authenticated = await authenticateRequest(c.req.raw, c.env);
  const { human } = await requireOperatorPrincipal(c.req.raw, c.env, authenticated.user.email);
  if (await operatorOwnerKey(human) !== c.get('ownerKey') || c.req.raw.signal.aborted) return c.notFound();
  if (verified) {
    if (authenticated.bucketName !== verified.bucketName) return c.notFound();
    const latest = await proposalGrant(c, verified.bucketName);
    if (latest.accessToken !== verified.token || latest.grantRevision !== verified.grantRevision || c.req.raw.signal.aborted) return c.notFound();
  }
  const submitted = await registry.submitPrivateRelease({ ...command, installationId }, human, verified?.releaseId);
  if (!submitted.ok) {
    if (submitted.reason === 'not-found') return c.notFound();
    throw new AppError('CONFLICT', 409, 'Refresh the submission before trying again');
  }
  return c.json(submitted.value, 201);
});

const githubSubmissionPin = z.strictObject({ releaseId: identifier, revision: catalogRevision,
  controlsRevision: catalogRevision, submissionRevision: catalogRevision });
const githubSubmissionBody = z.discriminatedUnion('action', [githubSubmissionPin.extend({ action: z.literal('check') }),
  githubSubmissionPin.extend({ action: z.literal('submit'), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    description: submissionBody.shape.description })]);
app.post('/installations/:installationId/submission/github', bodyLimit({ maxSize: 64 * 1024 }), async c => {
  const installationId = c.req.param('installationId');
  if (!ID.test(installationId) || !canImportPrivate(c)) return c.notFound();
  const command = await parseJsonBody(c, githubSubmissionBody);
  const registry = c.get('registry');
  const current = await registry.privateSubmission(installationId, c.get('operatorHuman').human);
  if (!current || current.source !== 'github-release' || !current.repositoryUrl || current.status === 'draft') return c.notFound();
  if (current.status === 'pending' || command.releaseId !== current.releaseId || command.revision !== current.revision
    || command.controlsRevision !== current.controlsRevision || command.submissionRevision !== current.submissionRevision) {
    throw new AppError('CONFLICT', 409, 'Refresh the submission before checking another version');
  }
  const acquired = await ownerGithubRelease(c, current.repositoryUrl);
  if (!acquired) return c.notFound();
  const authenticated = await authenticateRequest(c.req.raw, c.env);
  const { human } = await requireOperatorPrincipal(c.req.raw, c.env, authenticated.user.email);
  if (await operatorOwnerKey(human) !== c.get('ownerKey') || authenticated.bucketName !== acquired.connection.bucketName
    || await getValidGithubToken(c.env, authenticated.bucketName) !== acquired.connection.token || c.req.raw.signal.aborted) return c.notFound();
  const result = await registry.githubSubmission({ ...command, installationId }, human, acquired.candidate);
  if (!result.ok) {
    if (result.reason === 'not-found') return c.notFound();
    throw new AppError('CONFLICT', 409, 'Check the release and current permissions before submitting');
  }
  return c.json(result.value, command.action === 'submit' ? 201 : 200);
});

const catalogActivation = z.strictObject({ operatorId: identifier, revision: catalogRevision, controlsRevision: catalogRevision,
  publicationRevision: catalogRevision, replace: z.strictObject({ id: identifier, revision: catalogRevision, reviewed: z.literal(true),
    updateFrom: z.strictObject({ releaseId: identifier, publicationRevision: catalogRevision }).optional() }).optional() });

app.get('/catalog', async c => {
  if (!c.get('rights').use) return c.notFound();
  const params = new URL(c.req.url).searchParams;
  const search = params.get('search')?.trim() ?? '';
  const cursor = params.get('cursor'), release = params.get('release');
  const updates = params.get('updates');
  if ([...params.keys()].some(key => !['search', 'cursor', 'release', 'updates'].includes(key) || params.getAll(key).length !== 1)
    || updates !== null && (updates !== '1' || params.has('search') || release !== null)
    || search.length > 256 || cursor !== null && !ID.test(cursor)
    || release !== null && (!ID.test(release) || cursor !== null || params.has('search'))) return c.json({ error: 'Invalid Catalog query' }, 400);
  const page = await c.get('registry').listPublishedReleases({ human: c.get('operatorHuman').human, search, cursor, release, updates: updates === '1' });
  if (!page) return c.notFound();
  return c.json(page);
});
app.post('/catalog/:releaseId/activate', bodyLimit({ maxSize: 64 * 1024 }), async c => {
  const releaseId = c.req.param('releaseId');
  if (!c.get('rights').use || !ID.test(releaseId)) return c.notFound();
  const command = await parseJsonBody(c, catalogActivation);
  const authenticated = await authenticateRequest(c.req.raw, c.env);
  const { human } = await requireOperatorPrincipal(c.req.raw, c.env, authenticated.user.email);
  if (await operatorOwnerKey(human) !== c.get('ownerKey') || c.req.raw.signal.aborted) return c.notFound();
  const result = await c.get('registry').createPersonalInstallation({ ...command, releaseId, human });
  if (!result.ok) {
    if (result.reason === 'not-found' || result.reason === 'authority-expired') return c.notFound();
    throw new AppError('CONFLICT', 409, 'Refresh the Catalog and review the current release');
  }
  const { id, revision, enabled } = result.value;
  if (command.replace?.updateFrom) return c.json({ id, revision, enabled, operatorId: result.value.operatorId, releaseId: result.value.releaseId });
  return c.json({ id, revision, enabled }, command.replace ? 200 : 201);
});

app.get('/installations', async c => {
  const params = new URL(c.req.url).searchParams;
  const cursor = params.get('cursor');
  const focus = params.get('focus');
  if ([...params.keys()].some(key => key !== 'cursor' && key !== 'focus') || params.getAll('cursor').length > 1
    || cursor !== null && !ID.test(cursor) || focus !== null && (params.getAll('focus').length !== 1 || cursor !== null || !ID.test(focus))) {
    return c.json({ error: 'Invalid installation cursor' }, 400);
  }
  const human = c.get('operatorHuman').human;
  const registry = c.get('registry');
  const authenticated = await authenticateRequest(c.req.raw, c.env);
  if (authenticated.user.email.toLowerCase() !== human.email.toLowerCase()) return c.notFound();
  const platformAdmin = authenticated.user.role === 'admin';
  const onboarding = c.get('operatorHuman').sessionJwt !== undefined;
  const controls = c.get('controls');
  const rights = c.get('rights');
  if (focus && !rights.use) return c.notFound();
  if (!rights.sharedUse && !rights.manageShared && !platformAdmin) return c.json({ items: [], cursor: null });
  const ownerKey = rights.use ? c.get('ownerKey') : undefined;
  const canManage = (operator: ManagementExecutionSelection['operator']) => platformAdmin || rights.manageShared
    && canManageOperator(human, operator, controls.permissions?.manageShared ?? controls.managers);
  if (cursor) {
    const previous = await registry.getManagementInstallation(cursor, ownerKey);
    if (!previous.ok || previous.value.personalOwnerKey !== undefined && previous.value.personalOwnerKey !== ownerKey) return c.notFound();
    if (previous.value.catalog) {
      const selected = await registry.resolveManagementConfiguration(cursor, ownerKey);
      if (!selected.ok || !rights.use || !canInvokeOperator(human, selected.value.operator)) return c.notFound();
    } else {
      const operator = await registry.getManagementOperator(previous.value.operatorId, ownerKey);
      if (!operator.ok || (onboarding && operator.value.profile !== 'dispatcher')
        || !(rights.sharedUse && canInvokeOperator(human, operator.value))
          && (previous.value.personalOwnerKey !== undefined || !canManage(operator.value))) return c.notFound();
    }
  }
  const focused = focus ? await registry.getManagementInstallation(focus, ownerKey) : undefined;
  if (focused && (!focused.ok || !focused.value.catalog || focused.value.personalOwnerKey !== ownerKey)) return c.notFound();
  const page = focused ? { items: [focused.value], cursor: null } : await registry.listManagementInstallationPage({
    email: human.email, issuer: human.issuer, groups: [...(human.groups ?? [])],
    platformAdmin, cursor, ownerKey, viewerKey: c.get('ownerKey'), ...(onboarding && { profile: 'dispatcher' }),
    managersEligible: rights.manageShared, useEligible: rights.sharedUse });
  const items = [];
  for (const installation of page.items) {
    const personal = installation.personalOwnerKey !== undefined;
    if (personal && (!ownerKey || installation.personalOwnerKey !== ownerKey)) continue;
    const catalog = installation.catalog ? await registry.resolveManagementConfiguration(installation.id, ownerKey) : undefined;
    if (catalog && (!catalog.ok || !personal || !rights.use || catalog.value.controlsRevision !== controls.revision
      || catalog.value.installation.revision !== installation.revision || catalog.value.installation.releaseId !== installation.releaseId
      || !catalog.value.operator.catalogAudience)) continue;
    const current = catalog ? undefined : await registry.getManagementOperator(installation.operatorId, ownerKey);
    const operator = catalog?.value.operator ?? (current?.ok ? current.value : null);
    if (!operator || (onboarding && operator.profile !== 'dispatcher')) continue;
    const invoke = rights.sharedUse && canInvokeOperator(human, operator);
    const manage = !personal && canManage(operator);
    if (!invoke && !manage) continue;
    const release = catalog?.value.release ?? (await registry.getManagementReleases(operator.id, ownerKey))
      .find(value => value.id === installation.releaseId && value.operatorId === operator.id);
    const approved = release?.approved === true && (operator.source?.kind !== 'local-build'
      || !!controls.localCompilerCommit && controls.localCompilerCommit === release.provenance.compilerCommit);
    // Advisory metadata may describe a disabled saved installation. Execution and
    // activation still require resolveManagementExecution at their own boundaries.
    const selected = catalog ?? (approved ? await registry.resolveManagementConfiguration(installation.id, ownerKey) : null);
    const selection = selected?.ok && selected.value.operator.id === operator.id
      && selected.value.operator.revision === operator.revision && selected.value.controlsRevision === controls.revision
      && selected.value.installation.id === installation.id && selected.value.installation.operatorId === operator.id
      && selected.value.installation.personalOwnerKey === installation.personalOwnerKey
      && selected.value.installation.revision === installation.revision
      && selected.value.installation.releaseId === installation.releaseId
      && selected.value.installation.configurationJson === installation.configurationJson
      && selected.value.release.id === installation.releaseId && selected.value.release.operatorId === operator.id
      && selected.value.release.bundleDigest === release?.bundleDigest && selected.value.release.approved
      ? selected.value : null;
    let preview: ReturnType<typeof guidedPreview> | null = null;
    let settings: ReturnType<typeof applicationSchedule> = null;
    try {
      preview = selection ? guidedPreview(selection) : null;
      settings = preview ? applicationSchedule(preview.application ?? undefined, JSON.parse(installation.configurationJson)) : null;
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
    }
    const supportedAutomatic = !!preview?.application?.schedule;
    const restriction = selection && preview && (selection.sourceLimits || operator.profile === 'dispatcher') ? sourceRestriction(selection.sourceLimits,
      selection.release.requestedCapabilities, !!preview.application?.githubWriteRepositoriesPath) : undefined;
    const canActivateAutomaticRuns = !restriction && rights.schedule && invoke && approved && supportedAutomatic
      && selection !== null && selection.operator.enabled && settings?.automaticRuns === true
      && (!selection.release.requestedCapabilities?.includes('catalog-review') || canDelegateCatalogReview(human, selection))
      && (personal ? installation.enabled && rights.use && selection.sourceLimits?.automatic === true
        : platformAdmin && selection.sourceLimits?.automatic !== false);
    const submission = personal && !catalog && selection && !restriction && canImportPrivate(c)
      ? await registry.privateSubmission(installation.id, human) : null;
    items.push({ id: installation.id, operatorId: operator.id, profile: operator.profile,
      ...(submission && submission.revision === installation.revision && submission.controlsRevision === controls.revision
        && { submissionStatus: submission.status }),
      name: preview?.name ?? release?.name ?? operator.name ?? operator.id,
      installationName: installation.name, revision: installation.revision, enabled: installation.enabled, approved,
      origin: catalog ? 'catalog' : personal ? 'private' : 'shared', requestedCapabilities: release?.requestedCapabilities ?? [],
      ...(!personal && installation.enabled && invoke && 'persistent' in installation && installation.persistent === true && { persistent: true }),
      ...(operator.source?.kind === 'local-build' && { trust: 'local-build' }),
      ...(personal && operator.source?.kind === 'github-release' && { trust: 'github-release', repositoryUrl: operator.repositoryUrl }),
      ...(restriction && { restriction }),
      ...(personal && !catalog && selection && invoke && installation.enabled && approved && !restriction
        && 'testActivityId' in installation && typeof installation.testActivityId === 'string' && ID.test(installation.testActivityId)
        && { testActivityId: installation.testActivityId }),
      version: release ? release.tagName ?? `GitHub release #${release.githubReleaseId}` : null,
      canInvoke: invoke, canManage: manage, canActivateAutomaticRuns,
      automaticRunStatus: invoke && supportedAutomatic && installation.enabled
        ? await registry.applicationScheduleStatus(installation.id, c.get('ownerKey')) : 'inactive', guidedMode: null,
      repository: null, application: preview?.application ?? null, automaticRuns: settings?.automaticRuns ?? null,
      repetitionIntervalSeconds: settings?.repetitionIntervalSeconds ?? null });
  }
  if (focus && !items.length) return c.notFound();
  c.header('Cache-Control', 'no-store');
  const updates = rights.use && controls.capabilityLimits && (cursor || page.cursor || items.some(item => item.origin === 'catalog'))
    ? await registry.installationUpdates(human, items.filter(item => item.origin === 'catalog').map(item => item.id)) : null;
  return c.json({ items: items.map(item => {
    const offer = updates?.items.find(entry => entry.id === item.id && entry.revision === item.revision);
    return offer && item.origin === 'catalog' ? { ...item, update: offer.update } : item;
  }), cursor: page.cursor, ...(updates?.total && { updateCount: updates.total }),
    ...(canImportPrivate(c) && { canImportGithub: true }), ...(canImportLocal(c) && { canImportLocal: true }) });
});
const personalSettings = z.strictObject({ revision: personalRevision, configuration: z.record(z.string().max(256), z.json()) });
const personalEnable = z.strictObject({ revision: personalRevision, enabled: z.boolean() });

async function personalSelection(c: Context<ActivityRouteEnv>, human = c.get('operatorHuman').human) {
  const id = c.req.param('installationId');
  if (!id || !ID.test(id) || !c.get('rights').use) return null;
  const ownerKey = c.get('ownerKey');
  const result = await c.get('registry').resolveManagementConfiguration(id, ownerKey);
  if (!result.ok || result.value.installation.id !== id || result.value.installation.personalOwnerKey !== ownerKey
    || result.value.operator.profile !== 'dispatcher' || result.value.controlsRevision !== c.get('controls').revision
    || !canInvokeOperator(human, result.value.operator)) return null;
  return result.value;
}

async function verifyPersonalSetup(c: Context<ActivityRouteEnv>, selection: ManagementExecutionSelection) {
  const { installation, release } = selection;
  const manifest = parsePinnedOperatorManifest(selection.manifestJson, selection.operator.repositoryUrl);
  const schema = manifest.application?.configurationSchema;
  if (schema) validateDispatcherData(schema, JSON.parse(installation.configurationJson), 'configuration');
  const { bucketName } = await authenticateRequest(c.req.raw, c.env);
  const current = async () => {
    const authenticated = await authenticateRequest(c.req.raw, c.env);
    const fresh = await requireOperatorPrincipal(c.req.raw, c.env, authenticated.user.email, true);
    if (authenticated.bucketName !== bucketName || await operatorOwnerKey(fresh.human) !== c.get('ownerKey')
      || !fresh.routingGroups || c.req.raw.signal.aborted) throw new AppError('NOT_FOUND', 404, 'Installation unavailable');
    const latest = await personalSelection(c, fresh.human);
    if (!latest || latest.installation.revision !== installation.revision || latest.operator.revision !== selection.operator.revision
      || latest.release.id !== release.id || latest.release.bundleDigest !== release.bundleDigest) {
      throw new AppError('CONFLICT', 409, 'Installation changed. Refresh before enabling.');
    }
    return fresh.routingGroups;
  };
  await current();
  await checkDispatcherSetup({ env: c.env, bucket: bucketName, signal: c.req.raw.signal, selection,
    current: async () => { await current(); },
    inference: async () => {
      const routes = await loadDispatcherRoutes(c.env, await current());
      const snapshot = JSON.stringify(routes);
      return inspectDispatcherDefault({ env: c.env, bucket: bucketName, signal: c.req.raw.signal, routes,
        human: c.get('operatorHuman').human, selection, enabling: true,
        current: async () => JSON.stringify(await loadDispatcherRoutes(c.env, await current())) === snapshot });
    },
  });
  await current();
}

app.get('/installations/:installationId/settings', async c => {
  const selection = await personalSelection(c);
  if (!selection) return c.notFound();
  const { revision, configurationJson } = selection.installation;
  return c.json({ revision, configuration: JSON.parse(configurationJson) });
});

const personalRename = z.strictObject({ ...namedCopy, installationName: copyName });
app.post('/installations/:installationId/:action{configure|enable|rename|remove}', bodyLimit({ maxSize: 64 * 1024 }), async c => {
  const id = c.req.param('installationId');
  if (!ID.test(id) || !c.get('rights').use) return c.notFound();
  const action = c.req.param('action');
  const input = action === 'rename' ? await parseJsonBody(c, personalRename)
    : action === 'remove' ? await parseJsonBody(c, personalRemove)
    : action === 'enable' ? await parseJsonBody(c, personalEnable) : await parseJsonBody(c, personalSettings);
  const human = c.get('operatorHuman').human;
  const registry = c.get('registry');
  if ('expectedName' in input || 'enabled' in input && !input.enabled) {
    const saved = await registry.changePersonalInstallation(id, human, c.get('controls').revision,
      'expectedName' in input ? input : { revision: input.revision, enabled: false });
    if (!saved.ok) {
      if (saved.reason === 'not-found') return c.notFound();
      if (saved.reason === 'activity-conflict') throw new AppError('OPERATOR_WORK_OUTSTANDING', 409, 'Resolve outstanding runs before removal');
      if (saved.reason === 'already-exists') throw new AppError('OPERATOR_ALREADY_INSTALLED', 409, 'Copy name already in use');
      throw new AppError('CONFLICT', 409, 'Installation changed or unavailable');
    }
    if ('confirmed' in input) return c.json({ id, removed: true });
    const { revision, name, enabled } = saved.value;
    return 'installationName' in input ? c.json({ id, revision, installationName: name }) : c.json({ revision, enabled });
  }
  const selection = await personalSelection(c);
  if (!selection) return c.notFound();
  const { installation, operator, controlsRevision } = selection;
  if (installation.revision !== input.revision) throw new AppError('CONFLICT', 409, 'Installation changed');
  if ('enabled' in input) await verifyPersonalSetup(c, selection);
  const authority = { operatorRevision: operator.revision, controlsRevision, expiresAt: human.expiresAt * 1000 };
  const saved = 'enabled' in input
    ? await registry.setManagementInstallationEnabled(installation.id, input.enabled, input.revision, authority, c.get('ownerKey'))
    : await registry.configurePersonalInstallation(installation.id, human, input.revision, JSON.stringify(input.configuration), authority);
  if (!saved.ok) {
    if (saved.reason === 'not-found' || saved.reason === 'authority-expired') return c.notFound();
    throw new AppError('CONFLICT', 409, 'Installation changed or unavailable');
  }
  return c.json({ revision: saved.value.revision, enabled: saved.value.enabled });
});

app.get('/installations/:installationId/preview', async c => {
  const id = c.req.param('installationId');
  if (!ID.test(id)) return c.notFound();
  const selected = await c.get('registry').resolveManagementExecution(id, c.get('ownerKey'));
  const authority = c.get('operatorHuman');
  if (!selected.ok || (authority.sessionJwt !== undefined && selected.value.operator.profile !== 'dispatcher')
    || !canInvokeOperator(authority.human, selected.value.operator)) return c.notFound();
  const { installation } = selected.value;
  const personal = installation.personalOwnerKey !== undefined;
  if (personal && (!c.get('rights').use || installation.personalOwnerKey !== c.get('ownerKey'))) return c.notFound();
  const preview = guidedPreview(selected.value);
  if (preview.application?.githubWriteRepositoriesPath) {
    // A package default is not evidence that the owner saved a repository. Read the declared
    // pointer without the configuration schema's fallback, using the execution validator.
    const targets = applicationWriteRepositories({ controlVersion: 1,
      githubWriteRepositoriesPath: preview.application.githubWriteRepositoriesPath }, JSON.parse(installation.configurationJson));
    if (!targets.length) throw new AppError('CONFLICT', 409, 'Review the saved repository settings');
    return c.json({ ...preview, revision: installation.revision, ...(targets.length === 1 && { configuredRepository: targets[0] }) });
  }
  return c.json({ ...preview, revision: installation.revision });
});
app.post('/', async c => {
  const body = await parseJsonBody(c, preparationBody);
  if (c.get('operatorHuman').sessionJwt !== undefined && !('installationId' in body)) return c.notFound();
  const prepared = await prepareOperatorActivity(body, c.get('operatorHuman'), c.env);
  return c.json(prepared, 201);
});

/** Explicit consent enables a generic timer, never application discovery or work admission. */
app.post('/automatic/activation', async c => {
  const { catalogReview, ...command } = await parseJsonBody(c, applicationActivationBody.extend({ catalogReview: z.literal(true).optional() }));
  const authenticated = await authenticateRequest(c.req.raw, c.env);
  const authority = c.get('operatorHuman');
  if (!c.get('rights').schedule || authenticated.user.email.toLowerCase() !== authority.human.email.toLowerCase()
    || (authority.accessJwt !== undefined && !await operatorAccessSessionCurrent(authority.human, authority.accessJwt))) {
    throw new AppError('FORBIDDEN', 403, 'Scheduling session unavailable');
  }
  const ownerKey = c.get('ownerKey');
  const selected = await c.get('registry').resolveManagementExecution(command.installationId, ownerKey);
  const personal = selected.ok && selected.value.installation.personalOwnerKey !== undefined;
  if (personal ? !c.get('rights').use || selected.value.installation.personalOwnerKey !== ownerKey || !selected.value.sourceLimits?.automatic
    : authenticated.user.role !== 'admin') throw new AppError('FORBIDDEN', 403, 'Schedule unavailable');
  if (!selected.ok || selected.value.operator.profile !== 'dispatcher' || selected.value.sourceLimits?.automatic === false
    || selected.value.installation.revision !== command.revision
    || !canInvokeOperator(authority.human, selected.value.operator)) {
    throw new AppError('CONFLICT', 409, 'Installation is unavailable or changed');
  }
  const manifest = parsePinnedOperatorManifest(selected.value.manifestJson, selected.value.operator.repositoryUrl);
  const settings = applicationSchedule(manifest.application, JSON.parse(selected.value.installation.configurationJson));
  if (!settings?.automaticRuns) throw new AppError('FORBIDDEN', 403, 'Automatic runs are not configured');
  const observed = authority.sessionJwt !== undefined ? { status: 'current' as const, groups: [], routingGroups: [] }
    : await observeOperatorAccessIdentity(authority.human, authority.accessJwt,
      parseAccessGroups(await c.env.KV.get(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP)));
  if (observed.status !== 'current' || !Array.isArray(observed.groups) || !Array.isArray(observed.routingGroups)
    || (authority.sessionJwt !== undefined ? await recheckOperatorSession(authority, c.env) !== 'admin' && !personal
      : !await operatorAccessSessionCurrent(authority.human, authority.accessJwt))) {
    throw new AppError('FORBIDDEN', 403, 'Schedule authority changed');
  }
  const human = { ...authority.human, groups: observed.groups };
  if (catalogReview || selected.value.release.requestedCapabilities?.includes('catalog-review')) {
    if (!catalogReview || !c.get('rights').manageShared || !canDelegateCatalogReview(human, selected.value)) {
      throw new AppError('FORBIDDEN', 403, 'Review delegation unavailable');
    }
  }
  const result = await c.get('registry').activateApplicationSchedule({ ...command,
    authority: { ...authority, human,
      delegation: { version: 1, routingGroups: observed.routingGroups, ...(catalogReview && { catalogReview }) } } });
  if (!result.ok) throw new AppError('CONFLICT', 409, 'Automatic activation unavailable');
  return c.json({ activatedAt: result.activatedAt }, 202);
});

app.post('/automatic/deactivation', async c => {
  if (!c.get('rights').use || !c.get('rights').schedule) return c.notFound();
  const command = await parseJsonBody(c, applicationActivationBody);
  const { human } = c.get('operatorHuman');
  const selected = await c.get('registry').resolveManagementExecution(command.installationId, c.get('ownerKey'));
  if (!selected.ok || selected.value.installation.personalOwnerKey !== c.get('ownerKey') || !selected.value.sourceLimits?.automatic
    || !canInvokeOperator(human, selected.value.operator)) return c.notFound();
  const stopped = await c.get('registry').deactivatePersonalSchedule({ ...command, human });
  if (!stopped.ok) throw new AppError('CONFLICT', 409, 'Schedule changed. Refresh installations.');
  return c.json(stopped.value);
});

async function owned(registry: DurableObjectStub<OperatorRegistry>, ownerKey: string, activityId: string) {
  if (!ID.test(activityId)) return null;
  return registry.getOwnedActivity(ownerKey, activityId);
}

async function handleBrowserDetail(c: Context<ActivityRouteEnv>, resultOnly: boolean) {
  const activityId = c.req.param('activityId');
  if (!activityId || !await owned(c.get('registry'), c.get('ownerKey'), activityId)) return c.notFound();
  const cursors = resultOnly ? c.req.queries('receiptAfter') : undefined;
  const invalidCursor = () => c.json({ error: 'Invalid receipt cursor' }, 400);
  if (cursors && (cursors.length !== 1 || !/^(0|[1-9][0-9]*)$/.test(cursors[0])
    || !Number.isSafeInteger(Number(cursors[0])))) return invalidCursor();
  const receiptAfter = cursors ? Number(cursors[0]) : undefined;
  const detail = await browserDetail(c.env.OPERATOR_ACTIVITY!.getByName(activityId), resultOnly
    ? { effectReceipts: true, ...(receiptAfter === undefined ? {} : { receiptAfter }) } : undefined);
  if (receiptAfter !== undefined && (detail?.effectReceipts?.journalCount == null
    || receiptAfter >= detail.effectReceipts.journalCount)) return invalidCursor();
  return detail ? c.json({ ...detail, updatedAt: new Date(detail.updatedAt).toISOString() }) : c.notFound();
}
/** Private read-only adapter: native owner DOs authenticate again and own archive verification. */
async function handleOwnerRawRead(c: Context<ActivityRouteEnv>, view: OwnerRawReadRequest['view']) {
  const invalid = () => c.json({ code: 'INVALID_RAW_CAPTURE_REQUEST' }, 400);
  const authority = c.get('operatorHuman');
  const credential: OwnerRawReadCredential = authority.sessionJwt !== undefined
    ? { email: authority.human.email, sessionJwt: authority.sessionJwt }
    : { email: authority.human.email, accessJwt: authority.accessJwt };
  try {
    await requireOwnerRawReader(c.env, credential);
    if (c.req.raw.body !== null || ['x-operator-owner-key', 'x-operator-owner', 'x-operator-human',
      'x-operator-role', 'x-operator-installation-id', 'x-operator-release-id'].some(header => c.req.raw.headers.has(header))) return invalid();
    const query = new URL(c.req.url).searchParams;
    if ([...query.keys()].some(key => query.getAll(key).length !== 1)) return invalid();
    const parsed = rawReadQuery.safeParse(Object.fromEntries(query));
    if (!parsed.success || (view === 'export') !== (parsed.data.captureId !== undefined)) return invalid();
    const { cursor, captureId, ...scope } = parsed.data;
    const request: OwnerRawReadRequest = { view, scope,
      ...(cursor === undefined ? {} : { cursor }), ...(captureId === undefined ? {} : { captureId }) };
    const response = await (scope.kind === 'observation' ? c.get('registry')
      : c.env.OPERATOR_ACTIVITY!.getByName(scope.activityId)).readOwnerRawCaptures(credential, request);
    // Preserve the native body stream, including read rejection and its final verified receipt.
    const result = new Response(response.body, response);
    result.headers.set('Cache-Control', 'no-store');
    return result;
  } catch (error) {
    const status = error instanceof AppError && (error.statusCode === 401 || error.statusCode === 403) ? error.statusCode : 503;
    return c.json({ code: 'RAW_CAPTURE_UNAVAILABLE' }, status);
  }
}
app.get('/diagnostics/v2/raw', c => handleOwnerRawRead(c, 'discover'));
app.get('/diagnostics/v2/raw/export', c => handleOwnerRawRead(c, 'export'));

app.get('/:activityId', c => handleBrowserDetail(c, false));
app.get('/:activityId/result', c => handleBrowserDetail(c, true));
app.get('/:activityId/diagnostics', async c => {
  c.header('Cache-Control', 'no-store');
  const activityId = c.req.param('activityId');
  if (!await owned(c.get('registry'), c.get('ownerKey'), activityId)) return c.notFound();
  if (Object.keys(c.req.query()).length) return c.json({ error: 'Invalid diagnostics request' }, 400);
  const snapshot = await c.env.OPERATOR_ACTIVITY!.getByName(activityId).getDispatcherDiagnostics(c.get('ownerKey'));
  return snapshot?.activityId === activityId ? c.json(snapshot) : c.notFound();
});
async function handleDiagnosticsV2(c: Context<ActivityRouteEnv>, view: 'summary' | 'history' | 'detail' | 'export') {
  c.header('Cache-Control', 'no-store');
  const activityId = c.req.param('activityId');
  if (!activityId || !await owned(c.get('registry'), c.get('ownerKey'), activityId)) return c.notFound();
  const query = new URL(c.req.url).searchParams;
  const cursors = query.getAll('cursor');
  if ([...query.keys()].some(key => key !== 'cursor') || cursors.length > 1
    || cursors.length && (view !== 'history' && view !== 'export'
      || !/^[A-Za-z0-9_-]{1,4096}$/.test(cursors[0]))) return c.json({ code: 'INVALID_DIAGNOSTICS_REQUEST' }, 400);
  const recordId = view === 'detail' ? c.req.param('recordId') : undefined;
  if (view === 'detail' && (!recordId || !/^(e-[1-9][0-9]*|o-(0|[1-9][0-9]*)-[a-f0-9]{64})$/.test(recordId)
    || recordId.length > 84)) return c.json({ code: 'INVALID_DIAGNOSTICS_REQUEST' }, 400);
  try {
    const result = diagnosticsResultSchema.parse(await c.env.OPERATOR_ACTIVITY!.getByName(activityId).getDispatcherDiagnosticsV2(c.get('ownerKey'),
      { view, ...(cursors.length ? { cursor: cursors[0] } : {}), ...(recordId ? { recordId } : {}) }));
    if (result.status !== 200) return c.json({ code: result.code }, result.status);
    return result.value.activityId === activityId ? c.json(result.value) : c.notFound();
  } catch { return c.json({ code: 'DIAGNOSTICS_UNAVAILABLE' }, 503); }
}
app.get('/:activityId/diagnostics/v2', c => handleDiagnosticsV2(c, 'summary'));
app.get('/:activityId/diagnostics/v2/history', c => handleDiagnosticsV2(c, 'history'));
app.get('/:activityId/diagnostics/v2/records/:recordId', c => handleDiagnosticsV2(c, 'detail'));
app.get('/:activityId/diagnostics/v2/export', c => handleDiagnosticsV2(c, 'export'));

app.post('/:activityId/result', async c => {
  const activityId = c.req.param('activityId');
  if (!await owned(c.get('registry'), c.get('ownerKey'), activityId)) return c.notFound();
  const outcome = await c.env.OPERATOR_ACTIVITY!.getByName(activityId).collectBrowserResult() as BrowserCollection;
  if (!outcome.ok) return c.json({ error: 'Result is not ready', code: 'RESULT_NOT_READY' }, 409);
  return c.json({ ...outcome.detail, updatedAt: new Date(outcome.detail.updatedAt).toISOString() });
});
app.post('/:activityId/start', async c => {
  const activityId = c.req.param('activityId');
  if (!ID.test(activityId)) return c.notFound();
  const activity = c.env.OPERATOR_ACTIVITY!.getByName(activityId);
  const indexed = await owned(c.get('registry'), c.get('ownerKey'), activityId);
  if (!indexed && !await activity.ownsPrepared(c.get('ownerKey'))) return c.notFound();
  const body = await parseJsonBody(c, startBody);
  const installationId = await activity.getPreparedInstallationId();
  const onboarding = c.get('operatorHuman').sessionJwt !== undefined;
  if (!installationId && onboarding) return c.notFound();
  if (installationId) {
    const selected: OperatorRegistryResult<ManagementExecutionSelection> =
      await c.get('registry').resolveManagementExecution(installationId, c.get('ownerKey'));
    if (selected.ok !== true || (onboarding && selected.value.operator.profile !== 'dispatcher')) {
      throw new AppError('FORBIDDEN', 403, 'Operator invocation is not authorized');
    }
    if (!canInvokeOperator(c.get('operatorHuman').human, selected.value.operator)) {
      throw new AppError('FORBIDDEN', 403, 'Operator invocation is not authorized');
    }
  }
  const bindCapability = bindOperatorRuntimeCapability(c.executionCtx);
  const outcome = await activity.start(body.capability);
  if (!outcome.ok) return c.json({ error: 'Activity start rejected', code: outcome.reason }, 409);
  c.executionCtx.waitUntil(runOperatorActivity(activityId, c.env, bindCapability).catch(() => {}));
  return c.json(outcome);
});
async function handleContinue(c: Context<ActivityRouteEnv>) {
  const activityId = c.req.param('activityId');
  if (!activityId || !await owned(c.get('registry'), c.get('ownerKey'), activityId)) return c.notFound();
  const activity = c.env.OPERATOR_ACTIVITY!.getByName(activityId);
  const detail = await browserDetail(activity);
  if (detail?.executionStatus !== 'waiting' || detail.checkpoint === null || detail.checkpoint === undefined) {
    return c.json({ error: 'Activity continuation rejected', code: 'CONTINUATION_NOT_READY' }, 409);
  }
  const bindCapability = bindOperatorRuntimeCapability(c.executionCtx);
  c.executionCtx.waitUntil(runOperatorActivity(activityId, c.env, bindCapability).catch(() => {}));
  return c.json({ ok: true, phase: 'queued' }, 202);
}
app.post('/:activityId/continue', handleContinue);
app.post('/:activityId/cancel', async c => {
  const activityId = c.req.param('activityId');
  if (!await owned(c.get('registry'), c.get('ownerKey'), activityId)) return c.notFound();
  const outcome = await c.env.OPERATOR_ACTIVITY!.getByName(activityId).cancelDrive();
  if (!outcome.ok) return c.json({ error: 'Activity cancel rejected', code: outcome.reason }, 409);
  const summary = await c.env.OPERATOR_ACTIVITY!.getByName(activityId).getBrowserSummary(c.get('ownerKey'));
  if (!summary) return c.json({ error: 'Cancellation projection unavailable', code: 'CANCELLATION_NOT_CONFIRMED' }, 503);
  return c.json({ ...summary, updatedAt: new Date(summary.updatedAt).toISOString() });
});

export default app;
