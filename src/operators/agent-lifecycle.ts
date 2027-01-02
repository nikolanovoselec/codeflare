/** Parent-only adapter for one coding-agent request. No ambient workspace installation grant. */
import { z } from 'zod';
import type { Env } from '../types';
import { operatorRights, canInvokeOperator } from '../lib/access';
import { readBoundedStream } from '../lib/bounded-stream';
import { getValidGithubToken } from '../lib/github-token';
import { workspaceProposal } from './agent-proposals';
import { loadDispatcherRoutes, observePersonalDelegation, operatorDeployment, type OperatorPrincipal } from '../lib/operator-identity';
import { browserDetail, operatorOwnerKey } from './browser-activity';
import { packageHash } from './catalog-submission';
import { openOperatorSecret, sealOperatorSecret } from './protected-secrets';
import { allowsPackage, allowsSettings, allowsStep, assertAgentWorkspace as sessionCurrent, matchesAgentSource,
  requestGrant, requestHash, submissionKey, type AgentRequest, type AgentWorkspace as Workspace } from './agent-request';
import { readPrivatePackage, type PrivatePackage } from './private-package';
import { acquirePrivateGithubRelease, type PrivateGithubPackage } from './github-release-management';
import { checkDispatcherSetup, inspectDispatcherDefault } from './dispatcher-setup';
import { parsePinnedOperatorManifest, validateDispatcherData } from './distribution';
import { bindOperatorRuntimeCapability, prepareOperatorActivity, runOperatorActivity } from './orchestrator';
import type { ManagementExecutionSelection } from './registry';

const contextFor = (id: string) => ({ purpose: 'human-access' as const, recordId: `private-request:${id}` });
const deny = (): never => { throw new Error('Private request unavailable'); };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const conflict = () => json({ code: 'CHECK_PRIVATE_REQUEST_STATUS' }, 409);

/** Called only after same-origin browser mutation checks. The request never supplies its principal or a grant ID. */
export async function grantOperatorRequest(env: Env, ref: Workspace, principal: OperatorPrincipal, input: z.infer<typeof requestGrant>) {
  const { generation, submission, scope, requestHash, text, destination } = requestGrant.parse(input);
  if (text && packageHash(text) !== requestHash) return deny();
  if (!operatorDeployment(env) || !env.OPERATOR_REGISTRY || !env.OPERATOR_ACTIVITY || !principal.routingGroups
    || ref.email.toLowerCase() !== principal.human.email.toLowerCase()) return deny();
  const registry = env.OPERATOR_REGISTRY.getByName('registry');
  const controls = await registry.getManagementControls();
  const rights = operatorRights(principal.human, controls, principal.sessionJwt !== undefined);
  const limits = controls.capabilityLimits?.private;
  if (!rights.use || !rights.createPrivate || (!scope.githubSource && !controls.localCompilerCommit) || !limits
    || scope.repositories.length && !limits.githubRead || scope.writeRepositories.length && !limits.githubWrite
    || scope.httpHosts.some(host => !limits.httpHosts.includes(host)) || scope.portalTools.some(tool => !limits.portalTools.includes(tool))) return deny();
  const id = crypto.randomUUID();
  const ownerKey = await operatorOwnerKey(principal.human);
  const ciphertext = await sealOperatorSecret(JSON.stringify({ principal, text }), env, contextFor(id));
  await sessionCurrent(env, ref, generation);
  const expiresAt = principal.human.expiresAt * 1000;
  // Optional inference is not a prerequisite for fetch-only work. The verified manifest
  // must still fit this intersection before the pin or any protected effect is authorized.
  const effective = { ...scope, inference: scope.inference && limits.inference };
  if (!await registry.bindAgentRequest({ id, bucket: ref.bucket, sessionId: ref.sessionId, generation, ownerKey, requestHash,
    submission, ...(destination && { delivery: { destination } }), scope: effective, controlsRevision: controls.revision, ciphertext, expiresAt, revision: 0 }, principal.human)) return deny();
  return { id, expiresAt };
}

async function current(env: Env, ref: Workspace, hash: string, submission: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!operatorDeployment(env) || !env.OPERATOR_REGISTRY || !env.OPERATOR_ACTIVITY) return deny();
  const registry = env.OPERATOR_REGISTRY.getByName('registry');
  const identity = { bucket: ref.bucket, sessionId: ref.sessionId, requestHash: hash, submission };
  const grant = await registry.readAgentRequest(identity) as AgentRequest | null;
  if (!grant || grant.bucket !== ref.bucket || grant.sessionId !== ref.sessionId) return deny();
  const { principal, text } = JSON.parse(await openOperatorSecret(grant.ciphertext, env, contextFor(grant.id))) as { principal: OperatorPrincipal; text?: string };
  if (principal.human.email.toLowerCase() !== ref.email.toLowerCase() || await operatorOwnerKey(principal.human) !== grant.ownerKey
    || !principal.routingGroups || grant.expiresAt !== principal.human.expiresAt * 1000) return deny();
  await sessionCurrent(env, ref, grant.generation);
  const observed = await observePersonalDelegation(principal, env, principal.routingGroups);
  if (observed.status !== 'current') return deny();
  const { human, routingGroups } = observed;
  const controls = await registry.getManagementControls();
  const rights = operatorRights(human, controls, principal.sessionJwt !== undefined);
  if (!rights.use || !rights.createPrivate || controls.revision !== grant.controlsRevision || (!grant.scope.githubSource && !controls.localCompilerCommit)) return deny();
  let selection: ManagementExecutionSelection | undefined;
  if (grant.installationId) {
    const selected = await registry.resolveManagementConfiguration(grant.installationId, grant.ownerKey);
    if (!selected.ok) return deny();
    selection = selected.value;
    const { installation, release, operator, manifestJson } = selection;
    if (installation.id !== grant.installationId || installation.personalOwnerKey !== grant.ownerKey || installation.catalog
      || installation.revision !== grant.revision || release.id !== installation.releaseId || operator.profile !== 'dispatcher'
      || !matchesAgentSource(grant.scope, selection) || !canInvokeOperator(human, operator)
      || `${release.manifestDigest}.${release.bundleDigest}` !== grant.build || selection.controlsRevision !== grant.controlsRevision
      || !allowsPackage(grant.scope, parsePinnedOperatorManifest(manifestJson, operator.repositoryUrl), controls)) return deny();
  }
  const latest = await registry.readAgentRequest(identity);
  signal.throwIfAborted();
  if (!latest || latest.id !== grant.id || latest.revision !== grant.revision || latest.activityId !== grant.activityId) return deny();
  return { registry, grant, selection, principal, human, routingGroups, text, controls,
    compiler: grant.scope.githubSource ? selection?.release.provenance.compilerCommit : controls.localCompilerCommit };
}
type Current = Awaited<ReturnType<typeof current>>;
function status({ grant, selection, compiler }: Current) {
  return json({ id: grant.id, compiler, scope: grant.scope, revision: grant.revision, expiresAt: grant.expiresAt,
    installationId: grant.installationId, build: grant.build, activityId: grant.activityId, ...(selection && {
      name: selection.installation.name, version: selection.release.tagName, trust: selection.operator.source.kind, enabled: selection.installation.enabled,
      capabilities: selection.release.requestedCapabilities }) });
}
const commandBody = { configure: z.strictObject({ configuration: z.record(z.string(), z.json()) }),
  test: z.strictObject({ invocation: z.json() }), cancelBeforePin: z.strictObject({ issuedOnly: z.literal(true).optional() }),
  empty: z.strictObject({}) };
const actionName = z.enum(['prompt', 'delivered', 'status', 'inspect', 'install', 'repair', 'configure', 'enable', 'test', 'result', 'cancel']);
const githubPin = z.strictObject({ release: z.string().regex(/^[a-f0-9]{64}$/) });

// Only the browser-bound source is fetched. The workspace receives no token or download URL.
async function verifyGithub(env: Env, original: Current, request: Request) {
  const { grant, human, controls } = original;
  if (!grant.scope.githubSource) return deny();
  const token = await getValidGithubToken(env, grant.bucket);
  if (!token) return null;
  const repositoryUrl = `https://github.com/${grant.scope.githubSource}`;
  const candidate = await acquirePrivateGithubRelease(repositoryUrl, token, human, request.signal);
  if (candidate.repositoryUrl !== repositoryUrl || !allowsPackage(grant.scope,
    parsePinnedOperatorManifest(candidate.manifestJson, repositoryUrl), controls)) return deny();
  const { repositoryId, githubReleaseId, tagName, sourceCommit, manifestDigest, bundleDigest, provenance, assets } = candidate.release;
  const release = packageHash(JSON.stringify([repositoryUrl, repositoryId, githubReleaseId, tagName, sourceCommit, provenance, assets]));
  return { candidate, token, pin: { release, build: `${manifestDigest}.${bundleDigest}`, version: tagName,
    repositoryId, githubReleaseId, sourceCommit, compiler: provenance.compilerCommit, capabilities: candidate.release.requestedCapabilities } };
}

export async function handleAgentLifecycle(request: Request, env: Env, ref: Workspace, ctx: ExecutionContext) {
  try {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.origin !== 'https://operator.internal' || url.search || url.hash
      || !url.pathname.startsWith('/v1/private/') || ['authorization', 'cookie', 'cf-access-jwt-assertion', 'x-service-auth'].some(key => request.headers.has(key))) return deny();
    const name = url.pathname.slice('/v1/private/'.length);
    const hash = requestHash.parse(request.headers.get('x-codeflare-request'));
    const submission = submissionKey.parse(request.headers.get('x-codeflare-submission'));
    if (name === 'propose' || name === 'answer') {
      const reply = await workspaceProposal(request, env, ref, name, hash, submission);
      return reply ? json(reply) : deny();
    }
    const action = actionName.parse(name);
    if (action === 'cancel' && !request.headers.has('x-codeflare-grant')) {
      // Direct input may be aborted before either the browser or the initial status call returns.
      if (!operatorDeployment(env) || !env.OPERATOR_REGISTRY || !env.OPERATOR_ACTIVITY) return deny();
      const generation = Number(submission.split('.')[0]);
      const bytes = await readBoundedStream(request.body, 4096, 'Private request', request.signal);
      const { issuedOnly } = commandBody.cancelBeforePin.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      await sessionCurrent(env, ref, generation);
      const revoked = await env.OPERATOR_REGISTRY.getByName('registry').abortAgentSubmission({
        bucket: ref.bucket, sessionId: ref.sessionId, generation, requestHash: hash, submission, issuedOnly,
      });
      if (revoked?.activityId) await env.OPERATOR_ACTIVITY.getByName(revoked.activityId).cancelDrive();
      return json({ cancelled: true });
    }
    const check = () => current(env, ref, hash, submission, request.signal);
    const original = await check();
    const { grant, registry, selection, compiler } = original;
    const { id, revision, ownerKey, generation, bucket, sessionId, controlsRevision, expiresAt } = grant;
    const binding = { id, generation, bucket, sessionId };
    const refresh = async (afterWrite = false) => {
      const latest = await check();
      if (latest.grant.id !== id || !afterWrite && (latest.grant.revision !== revision || latest.grant.activityId !== grant.activityId)) return deny();
      return latest;
    };
    const digest = request.headers.get('x-codeflare-build');
    if (action === 'prompt' || action === 'delivered') {
      const target = grant.delivery?.destination;
      if (!target || revision !== 0 || !original.text || packageHash(original.text) !== hash
        || request.headers.get('x-codeflare-conversation') !== target.conversation
        || request.headers.get('x-codeflare-surface') !== target.surface) return deny();
      // A bodyless POST can arrive as an empty stream. Reject bytes, not the stream itself.
      await readBoundedStream(request.body, 0, 'Private handoff', request.signal);
      if (action === 'prompt') {
        if (!await registry.advanceAgentDelivery(grant)) return conflict();
        return json({ id, text: original.text });
      }
      const entryId = request.headers.get('x-codeflare-entry');
      if (request.headers.get('x-codeflare-grant') !== id || request.headers.get('x-codeflare-revision') !== '0'
        || !entryId || !/^[a-zA-Z0-9_-]{1,128}$/.test(entryId) || !await registry.advanceAgentDelivery(grant, entryId)) return conflict();
      return json({ saved: true });
    }
    // Direct chat has no panel text. A panel grant stays inert until Pi saved its exact user entry.
    if (original.text && !grant.delivery?.entryId && action !== 'cancel') return deny();
    const upload = action === 'install' || action === 'repair';
    if (action !== 'status' && (request.headers.get('x-codeflare-grant') !== id || action !== 'cancel'
      && (request.headers.get('x-codeflare-revision') !== String(revision) || !upload && digest !== (grant.build ?? null)))) return conflict();
    if (upload || action === 'inspect') {
      if (action === 'install' && selection || action === 'repair' && (!selection || !grant.activityId)) return conflict();
      let candidate: PrivatePackage | PrivateGithubPackage;
      let token: string | undefined;
      if (grant.scope.githubSource) {
        const bytes = await readBoundedStream(request.body, 4096, 'Private request', request.signal);
        const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (action === 'inspect') commandBody.empty.parse(body);
        const expected = action === 'inspect' ? null : githubPin.parse(body);
        const verified = await verifyGithub(env, original, request);
        if (!verified) return json({ code: 'OPERATOR_GITHUB_READ_REQUIRED' }, 409);
        if (!expected) {
          await refresh();
          if (verified.token !== await getValidGithubToken(env, bucket)) return deny();
          return json(verified.pin);
        }
        if (expected.release !== verified.pin.release || digest !== verified.pin.build) return conflict();
        ({ candidate, token } = verified);
      } else {
        if (action === 'inspect' || !compiler) return deny();
        candidate = await readPrivatePackage(request, compiler);
        if (digest !== `${candidate.manifestDigest}.${candidate.bundleDigest}`) return conflict();
      }
      const capabilities = candidate.origin === 'local-build' ? candidate.requestedCapabilities : candidate.release.requestedCapabilities;
      const routes = capabilities.includes('inference') ? (await loadDispatcherRoutes(env, original.routingGroups)).routeCatalog : [];
      const fresh = await refresh();
      if (JSON.stringify(original.routingGroups) !== JSON.stringify(fresh.routingGroups)
        || token && token !== await getValidGithubToken(env, bucket) || request.signal.aborted) return deny();
      const saved = await registry.installPrivatePackage({ candidate, revision: controlsRevision, routes, human: fresh.human, agent: grant });
      if (!saved.ok) return conflict();
      return status(await refresh(true));
    }
    const bytes = await readBoundedStream(request.body, 64 * 1024, 'Private request', request.signal);
    const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (action !== 'test' && action !== 'configure') commandBody.empty.parse(body);
    if (action === 'status') return status(original);
    if (action === 'cancel') {
      const revoked = await registry.revokeAgentRequest(binding, ownerKey);
      if (!revoked) return conflict();
      if (revoked.activityId) await env.OPERATOR_ACTIVITY!.getByName(revoked.activityId).cancelDrive();
      return json({ cancelled: true });
    }
    if (!selection || !allowsStep(grant.scope, action === 'result' ? 'test' : action)) return deny();
    const { installation, operator, release, manifestJson } = selection;
    const manifest = parsePinnedOperatorManifest(manifestJson, operator.repositoryUrl);
    const authority = { operatorRevision: operator.revision, controlsRevision, expiresAt };
    if (action === 'result') {
      if (!grant.activityId) return conflict();
      const activity = env.OPERATOR_ACTIVITY!.getByName(grant.activityId);
      const summary = await activity.getBrowserSummary(ownerKey);
      if (summary?.activityId !== grant.activityId || await activity.getPreparedInstallationId() !== installation.id) return conflict();
      const detail = await browserDetail(activity);
      if (!detail || detail.activityId !== grant.activityId) return conflict();
      const diagnostics = await activity.getDispatcherDiagnostics(ownerKey).catch(() => null);
      const stable = diagnostics?.activityId === grant.activityId && diagnostics.consistency === 'stable-binding';
      const repairable = detail.executionStatus === 'failed' && await activity.agentTestRepairable(ownerKey, installation.id);
      await refresh();
      return json({ activityId: grant.activityId, executionStatus: detail.executionStatus, result: detail.result, repairable,
        diagnostics: { unresolved: stable ? diagnostics.parent.journal?.unresolved ?? null : null,
          operations: stable ? diagnostics.parent.journal?.count ?? null : null, authFailure: detail.authFailure?.code } });
    }
    if (grant.activityId) return conflict();
    if (action === 'configure') {
      const { configuration } = commandBody.configure.parse(body);
      const saved = await registry.configurePersonalInstallation(installation.id, (await refresh()).human, revision,
        JSON.stringify(configuration), authority, grant);
      return saved.ok ? status(await refresh(true)) : conflict();
    }
    const configuration = JSON.parse(installation.configurationJson);
    if (!allowsSettings(grant.scope, manifest, configuration)) return deny();
    if (manifest.application?.configurationSchema) validateDispatcherData(manifest.application.configurationSchema, configuration, 'configuration');
    if (action === 'enable') {
      if (installation.enabled) return conflict();
      await checkDispatcherSetup({ env, bucket, signal: request.signal, selection, current: async () => { await refresh(); },
        inference: async () => {
          const before = await refresh();
          const routes = await loadDispatcherRoutes(env, before.routingGroups);
          return inspectDispatcherDefault({ env, bucket, signal: request.signal, routes, human: before.human, selection, enabling: true,
            current: async () => JSON.stringify(await loadDispatcherRoutes(env, (await refresh()).routingGroups)) === JSON.stringify(routes) });
        } });
      await refresh();
      const saved = await registry.setManagementInstallationEnabled(installation.id, true, revision, authority, ownerKey, grant);
      return saved.ok ? status(await refresh(true)) : conflict();
    }
    if (!installation.enabled) return conflict();
    const { invocation } = commandBody.test.parse(body);
    validateDispatcherData(manifest.inputSchema, invocation, 'input');
    const bind = bindOperatorRuntimeCapability(ctx);
    const { human, principal, routingGroups } = await refresh();
    const activityId = await registry.reserveAgentTest(grant, human);
    if (!activityId) return conflict();
    const credential = principal.sessionJwt !== undefined ? { sessionJwt: principal.sessionJwt } : { accessJwt: principal.accessJwt };
    const prepared = await prepareOperatorActivity({ installationId: installation.id, revision, invocation },
      { ...credential, human, agentRequest: { ...binding, routingGroups } }, env, { activityId, expectedManagement: { controlsRevision,
        operatorRevision: operator.revision, installationRevision: revision, releaseId: release.id, bundleDigest: release.bundleDigest } });
    const ready = await refresh(true);
    if (prepared.activityId !== activityId || ready.grant.activityId !== activityId || ready.grant.revision !== revision) return conflict();
    const outcome = await env.OPERATOR_ACTIVITY!.getByName(activityId).start(prepared.startCapability);
    if (!outcome.ok) return conflict();
    ctx.waitUntil(runOperatorActivity(activityId, env, bind).catch(() => {}));
    return status(ready);
  } catch (error) {
    // Never echo validation input, raw diagnostics, account data or upstream response text.
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (typeof code === 'string' && ['PI_LOGIN_REQUIRED', 'PI_MODEL_REQUIRED', 'DISPATCHER_DEFAULT_REQUIRED',
      'DISPATCHER_GITHUB_REQUIRED', 'DISPATCHER_GITHUB_UNAVAILABLE', 'OPERATOR_GITHUB_IMPORT_FAILED', 'OPERATOR_CAPABILITY_LIMIT'].includes(code)) return json({ code }, 409);
    return json({ code: 'PRIVATE_REQUEST_UNAVAILABLE' }, 403);
  }
}
