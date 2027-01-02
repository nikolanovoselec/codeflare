import { WorkerEntrypoint } from 'cloudflare:workers';
import { inferenceDiagnostic, type InferenceDiagnosticContext } from '../lib/inference-diagnostics';
import { interceptedGithubHosts } from '../github-interceptor';
import type { Env } from '../types';
import { observePersonalDelegation, operatorDeployment, recheckOperatorSession } from '../lib/operator-identity';
import { getValidGithubToken } from '../lib/github-token';
import { readBoundedResponse } from '../lib/bounded-stream';
import { resolveBucketName,
  observeOperatorAccessIdentity, canInvokeOperator, inOperatorAudience, parseAccessGroups } from '../lib/access';
import { SETUP_KEYS } from '../lib/kv-keys';
import { getConfiguredMcpPortals } from '../lib/mcp-portals';
import { getMcpPortalGrant, getValidMcpPortalToken } from '../lib/mcp-portal-token';
import { sendPortalRequest } from '../mcp-portal-interceptor';
import { hasStrictGatewayEgress, isDisallowedEgressHost, isOwnAccountR2 } from '../lib/controller-egress';
import { sourceResponseBytes } from './dispatcher-source-limits';
import { dispatcherCapacities, type DispatcherCapacityPolicy } from './dispatcher-capacity-limits';
import { z } from 'zod';
import { DispatcherRefusal } from './dispatcher-refusal';
import type { SourceFailure } from './dispatcher-diagnostics-wire';
import { openOperatorExecutionAccess, operatorDelegationSchema, type OperatorDelegation } from './execution-context';
import { createConductorProductionCapability } from './conductor-production';
import type { OperatorRuntimePlan } from './activity';
import type { OperatorAdmissionReceipt, ManagementAdmissionReceipt } from './registry';
import { hasApplicationWorkflow } from './application-workflow';
import { canDelegateCatalogReview } from './catalog-review';
import { operatorOwnerKey } from './browser-activity';
import { applicationWriteRepositories } from './application-configuration';
import { assertAgentSession, type AgentScope } from './agent-request';
import type { OperatorSourceLimits } from './policy';
import { decideOperatorNetwork } from './interception-policy';
import { parsePinnedOperatorManifest } from './distribution';

const DEFAULT_DISPATCHER_BODY_BYTES = dispatcherCapacities().dispatcherRequestBytes;
const dispatcherOperationId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const storageKey = z.string().min(1).max(1024).refine(key => !/[\\%?#:\x00-\x1f\x7f\p{Cs}]/u.test(key)
  && key.split('/').every(part => part && part !== '.' && part !== '..'));
export const dispatcherStorage = z.discriminatedUnion('operation', [
  z.strictObject({ operationId: dispatcherOperationId, operation: z.literal('read'), key: storageKey }),
  z.strictObject({ operationId: dispatcherOperationId, operation: z.literal('write'), key: storageKey,
    body: z.string().refine(value => !/\p{Cs}/u.test(value)) }),
]);
const dispatcherSourceSchema = (limits = dispatcherCapacities()) => z.strictObject({ operationId: dispatcherOperationId,
  method: z.enum(['GET', 'POST', 'PUT']).optional(), body: z.string().refine(value => value.length <= limits.sourceRequestChars).optional(),
  url: z.string().refine(value => value.length <= limits.sourceUrlChars).refine(value => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.hash
        && !url.port && url.hostname !== 'operator.internal';
    } catch { return false; }
  }) });
const githubActor = z.object({ id: z.number().int().safe().positive(), login: z.string().regex(/^[A-Za-z0-9_-]+(?:\[bot\])?$/),
  type: z.enum(['User', 'Bot']) });
const dispatcherPublisher = z.strictObject({ operationId: dispatcherOperationId, candidate: githubActor.strict() });
const dispatcherPortal = z.strictObject({ operationId: dispatcherOperationId,
  portal: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), tool: z.string().regex(/^[A-Za-z0-9_.-]+$/),
  arguments: z.record(z.string(), z.json()) }).refine(call => `mcp:${call.portal}:${call.tool}`.length <= 128);
const dispatcherReceiptSchema = (limits = dispatcherCapacities()) => z.strictObject({ operationId: dispatcherOperationId,
  sourceResponse: z.strictObject({ generation: z.number().safe().int().positive(),
    requestDigest: z.string().regex(/^[0-9a-f]{64}$/), responseDigest: z.string().regex(/^[0-9a-f]{64}$/),
    url: dispatcherSourceSchema(limits).shape.url }).optional(),
});
// The original URL is capacity-checked in the proof; its archived canonical form
// may be longer after encoding, and is identity/byte-bounded below instead.
const retainedSourceEnvelopeSchema = z.strictObject({ url: z.string(),
  status: z.number().int().min(100).max(599), headers: z.record(z.string(), z.string()).refine(headers =>
    Object.keys(headers).every(key => ['content-type', 'etag', 'last-modified', 'date', 'link', 'location'].includes(key))),
  body: z.string(),
});

/** Validate archived wire bytes, never a reason to fetch or repair missing evidence. */
export function parseRetainedDispatcherSource(body: string, url: string, byteLimit: number) {
  if (new TextEncoder().encode(body).byteLength > byteLimit) throw new Error('Retained source exceeds limit');
  const raw: unknown = JSON.parse(body);
  const value = retainedSourceEnvelopeSchema.parse(raw);
  if (value.url !== new URL(url).href) throw new Error('Retained source identity mismatch');
  // Preserve the original serialized envelope's field order for its receipt digest.
  return raw as typeof value;
}
const dispatcherResolutionSchema = (limits = dispatcherCapacities()) => z.strictObject({ operationId: dispatcherOperationId,
  requestDigest: z.string().regex(/^[0-9a-f]{64}$/),
  readbacks: z.array(z.strictObject({ operationId: dispatcherOperationId,
    requestDigest: z.string().regex(/^[0-9a-f]{64}$/), responseDigest: z.string().regex(/^[0-9a-f]{64}$/) })).min(1).max(limits.resolutionReadbackLimit),
});

export function dispatcherGithubApiOrigin(env: Pick<Env, 'GITHUB_API_HOST'>): string {
  const host = env.GITHUB_API_HOST?.trim() || 'api.github.com';
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host)) throw new Error('GitHub host invalid');
  const origin = `https://${host}`;
  if (new URL(origin).hostname !== host || host.split('.').some(label => !label || label.startsWith('-') || label.endsWith('-'))) {
    throw new Error('GitHub host invalid');
  }
  return origin;
}

export type DispatcherOperation = { operationId: string; path: string; body: unknown; signal?: AbortSignal };
export type DispatcherBodyOverflowObservation = { byteLimit: number; observedBytesLowerBound: number };

/** Closed private diagnostic labels only; never export Zod paths, keys or values. */
export function dispatcherWireRules(error: z.ZodError): { wireRules: string[]; wireRulesTruncated: boolean } {
  const rules = new Set(error.issues.map(issue => issue.path[0] === 'operationId' ? 'operation-id' : 'envelope-field'));
  return { wireRules: [...rules], wireRulesTruncated: false };
}

/** Bounded transport wire; source reads select a URL, never credentials, identity or transport. */
export async function parseDispatcherOperation(request: Request, capacityPolicy?: DispatcherCapacityPolicy,
  onBodyLimitExceeded?: (value: DispatcherBodyOverflowObservation) => void): Promise<DispatcherOperation> {
  const limits = dispatcherCapacities(capacityPolicy);
  const url = new URL(request.url);
  if (url.origin !== 'https://operator.internal' || url.search || url.hash || request.method !== 'POST'
    || request.headers.has('authorization') || request.headers.has('x-codeflare-operator-installation')
    || request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') throw new Error('Dispatcher request denied');
  if (url.pathname === '/v1/dispatcher/storage' && (url.username || url.password
    || ['cookie', 'cf-access-jwt-assertion', 'x-api-key'].some(name => request.headers.has(name)))) {
    throw new DispatcherRefusal('request-invalid');
  }
  const schema = url.pathname === '/v1/dispatcher/source' ? dispatcherSourceSchema(limits)
    : url.pathname === '/v1/dispatcher/storage' ? dispatcherStorage
    : url.pathname === '/v1/dispatcher/mcp' ? dispatcherPortal
    : url.pathname === '/v1/dispatcher/publisher' ? dispatcherPublisher
    : url.pathname === '/v1/dispatcher/receipt' ? dispatcherReceiptSchema(limits)
    : url.pathname === '/v1/dispatcher/resolve' ? dispatcherResolutionSchema(limits) : null;
  if (!schema) throw new Error('Dispatcher route denied');
  const value: unknown = JSON.parse(await readDispatcherBody(request, request.signal, limits.dispatcherRequestBytes, onBodyLimitExceeded));
  const body = schema.parse(value);
  if (url.pathname === '/v1/dispatcher/source') {
    const source = dispatcherSourceSchema(limits).parse(body);
    if ((source.method ?? 'GET') === 'GET' && source.body !== undefined) throw new Error('GET body denied');
    if ((source.method ?? 'GET') !== 'GET' && source.body === undefined) throw new Error('Mutation body required');
  }
  return { operationId: body.operationId, path: url.pathname, body, signal: request.signal };
}

/** Primitive body bound; approved inference requests and source responses supply their independent limits. */
export async function readDispatcherBody(message: Request | Response, signal?: AbortSignal,
  byteLimit = DEFAULT_DISPATCHER_BODY_BYTES,
  onLimitExceeded?: (value: DispatcherBodyOverflowObservation) => void): Promise<string> {
  if (!message.body) throw new Error('Dispatcher body unavailable');
  const reader = message.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false });
  const decode = (bytes?: Uint8Array, stream = false) => {
    try { return decoder.decode(bytes, { stream }); }
    catch { throw new Error('Dispatcher body encoding invalid'); }
  };
  let size = 0;
  let value = '';
  const abort = () => { void reader.cancel(signal?.reason).catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      if (signal?.aborted) throw signal.reason;
      const chunk = await reader.read();
      if (signal?.aborted) throw signal.reason;
      if (chunk.done) return value + decode();
      size += chunk.value.byteLength;
      if (size > byteLimit) {
        const error = new Error('Dispatcher body exceeds limit');
        try { onLimitExceeded?.({ byteLimit, observedBytesLowerBound: size }); }
        catch { /* Optional observation cannot replace the original reader failure. */ }
        throw error;
      }
      value += decode(chunk.value, true);
    }
  } finally { signal?.removeEventListener('abort', abort); void reader.cancel().catch(() => {}); reader.releaseLock(); }
}

/** Local closed failure: absence of current evidence is not observed revocation. */
export class DispatcherAuthorityUnavailable extends Error {
  constructor() { super('Dispatcher authority unavailable'); }
}

/** Current management authority is re-opened for each effect; receipt pins are never refreshed. */
export async function authorizeDispatcherPlan(plan: OperatorRuntimePlan, env: Env, capability?: 'fetch' | 'inference' | 'storage' | 'catalog-review' | `mcp:${string}:${string}`) {
  if (!isManagementReceipt(plan.receipt) || plan.receipt.selection.operator.profile !== 'dispatcher'
    || plan.deadline <= Date.now() || !env.OPERATOR_REGISTRY) throw new Error('Dispatcher authority denied');
  const mode = operatorDeployment(env);
  if (!mode) throw new Error('Dispatcher authority denied');
  const pinned = plan.receipt.selection;
  if (pinned.release.applicationVersion !== 3 || !hasApplicationWorkflow(pinned.manifestJson)
    || plan.activityId !== plan.executionContext.activityId || plan.executionContext.operatorId !== pinned.operator.operatorId
    || plan.executionContext.artifactDigest !== pinned.release.bundleDigest) throw new Error('Dispatcher execution mismatch');
  const ownerKey = pinned.installation.personalOwnerKey;
  if (ownerKey !== undefined && ownerKey !== await operatorOwnerKey(plan.executionContext.owner)) {
    throw new Error('Dispatcher execution mismatch');
  }
  const authority = await openOperatorExecutionAccess(plan.executionContext, env);
  if ((mode === 'onboarding') !== (authority.sessionJwt !== undefined)) throw new Error('Dispatcher authority denied');
  const selected = await env.OPERATOR_REGISTRY.getByName('registry').resolveManagementExecution(pinned.installation.id, ownerKey);
  if (!selected.ok || selected.value.release.applicationVersion !== 3 || selected.value.installation.revision !== pinned.installation.revision
    || selected.value.operator.revision !== pinned.operator.revision
    || selected.value.controlsRevision !== pinned.controlsRevision
    || selected.value.release.id !== pinned.release.id
    || selected.value.release.bundleDigest !== pinned.release.bundleDigest
    || selected.value.manifestJson !== pinned.manifestJson
    || selected.value.installation.personalOwnerKey !== ownerKey
    || selected.value.installation.configurationJson !== pinned.installation.configurationJson
    || selected.value.operator.id !== pinned.operator.id
    || selected.value.operator.repositoryId !== pinned.operator.repositoryId
    || selected.value.operator.profile !== 'dispatcher') throw new Error('Dispatcher installation changed');
  const sourceLimits = selected.value.sourceLimits;
  if (capability === 'storage') {
    const { installation, operator, release } = selected.value;
    // Workspace creation/test grants have no storage permission. A legacy shared
    // installation without source limits cannot acquire it from a package update.
    if (authority.agentRequest || sourceLimits?.r2 !== true || pinned.sourceLimits?.r2 !== true
      || !installation.enabled || !pinned.installation.enabled || installation.id !== pinned.installation.id
      || installation.id !== plan.receipt.installationId || installation.catalog !== pinned.installation.catalog
      || installation.operatorId !== operator.id || pinned.installation.operatorId !== operator.id
      || installation.releaseId !== release.id || pinned.installation.releaseId !== release.id
      || release.operatorId !== operator.id || pinned.release.operatorId !== operator.id
      || release.manifestDigest !== pinned.release.manifestDigest || installation.policy.resourceProfileId !== null) {
      throw new DispatcherRefusal('policy-denied', 'Dispatcher storage denied');
    }
  }
  if ((ownerKey !== undefined && !sourceLimits) || JSON.stringify(sourceLimits) !== JSON.stringify(pinned.sourceLimits)
    || sourceLimits && (authority.delegation && !sourceLimits.automatic || capability === 'inference' && !sourceLimits.inference
      || capability?.startsWith('mcp:') && !sourceLimits.portalTools.includes(capability))) {
    throw new DispatcherRefusal('policy-denied', 'Operator capability limits denied');
  }
  const policies = [pinned.installation.policy, pinned.operator.policy,
    selected.value.installation.policy, selected.value.operator.policy];
  if (capability) {
    const declared: unknown = JSON.parse(pinned.manifestJson).requiredCapabilities;
    const required = capability.startsWith('mcp:') ? ['fetch', capability] : [capability];
    if (!Array.isArray(declared) || required.some(name => !declared.includes(name)
      || !pinned.release.requestedCapabilities?.includes(name)
      || !selected.value.release.requestedCapabilities?.includes(name)
      || policies.some(policy => !policy.capabilities.includes(name)))) {
      throw new DispatcherRefusal('policy-denied', 'Dispatcher capability denied');
    }
  }
  let human = authority.human;
  // Public input is immutable opaque application data, never a source of authority.
  const parent: unknown = JSON.parse(plan.invocationJson);
  if (pinned.installation.policy.resourceProfileId !== null) throw new DispatcherRefusal('policy-denied', 'Dispatcher resource profile unavailable');
  let delegation: OperatorDelegation | undefined;
  const configured = (capability === 'inference' || capability === 'catalog-review') && mode === 'enterprise'
    ? parseAccessGroups(await env.KV.get(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP)) : undefined;
  let routingGroups: string[];
  if (ownerKey !== undefined && authority.agentRequest) {
    const observed = await observePersonalDelegation(authority, env, authority.agentRequest.routingGroups);
    if (observed.status === 'unavailable') throw new DispatcherAuthorityUnavailable();
    if (observed.status !== 'current') throw new Error('Private request revoked');
    human = observed.human;
    routingGroups = configured?.filter(group => observed.routingGroups.includes(group)) ?? [];
  } else if (ownerKey !== undefined && authority.delegation) {
    if (!selected.value.operator.useAudience || !selected.value.operator.scheduleAudience) throw new Error('Personal delegation unavailable');
    const observed = await observePersonalDelegation(authority, env, authority.delegation.routingGroups);
    if (observed.status === 'unavailable') throw new DispatcherAuthorityUnavailable();
    if (observed.status !== 'current') throw new Error('Personal delegation revoked');
    human = observed.human;
    routingGroups = configured?.filter(group => observed.routingGroups.includes(group)) ?? [];
    delegation = { ...authority.delegation, routingGroups: observed.routingGroups };
  } else if (authority.sessionJwt !== undefined) {
    const role = await recheckOperatorSession(authority, env);
    if (authority.delegation && (role !== 'admin' || authority.delegation.routingGroups.length)) {
      throw new Error('Dispatcher delegation revoked');
    }
    routingGroups = [];
    delegation = authority.delegation;
  } else if (authority.delegation) {
    delegation = operatorDelegationSchema.parse(authority.delegation);
    const captured = delegation.routingGroups;
    routingGroups = configured?.filter(group => captured.includes(group)) ?? [];
    // Delegation preserves the original expiry, not a revoked administrator role.
    const stored = await env.KV.get(`user:${human.email.trim().toLowerCase()}`);
    const user: unknown = stored ? JSON.parse(stored) : null;
    if (!user || typeof user !== 'object' || !('role' in user) || user.role !== 'admin'
      || !Array.isArray(human.groups)) throw new Error('Dispatcher delegation revoked');
  } else {
    const observed = await observeOperatorAccessIdentity(human, authority.accessJwt, configured);
    if (observed.status === 'unavailable') throw new DispatcherAuthorityUnavailable();
    if (observed.status !== 'current') throw new Error('Dispatcher authority denied');
    if (configured?.length && !observed.routingGroups) throw new DispatcherAuthorityUnavailable();
    routingGroups = observed.routingGroups ?? [];
    human = { ...human, groups: observed.groups };
  }
  if (capability === 'catalog-review' || delegation?.catalogReview) {
    if (!delegation?.catalogReview || !/^timer-[a-f0-9]{64}$/.test(plan.activityId)
      || !canDelegateCatalogReview(human, pinned) || !canDelegateCatalogReview(human, selected.value)) {
      throw new DispatcherRefusal('policy-denied', 'Catalog review delegation unavailable');
    }
  }
  const schedule = selected.value.operator.scheduleAudience;
  if (human.expiresAt * 1000 <= Date.now() || plan.deadline <= Date.now()
    || (delegation && schedule !== undefined && !inOperatorAudience(human, schedule))
    || !canInvokeOperator(human, selected.value.operator)) throw new Error('Dispatcher invoker denied');
  let agentScope: AgentScope | undefined;
  if (authority.agentRequest) {
    if (!ownerKey || delegation) throw new Error('Invalid private request');
    await assertAgentSession(env, authority.agentRequest, human.email);
    const scope = await env.OPERATOR_REGISTRY.getByName('registry').agentTestScope(authority.agentRequest, plan.activityId,
      human, pinned.installation.id, pinned.installation.revision);
    if (!scope || capability === 'inference' && !scope.inference || capability?.startsWith('mcp:') && !scope.portalTools.includes(capability)) {
      throw new DispatcherRefusal('policy-denied', 'Private request no longer authorizes this operation');
    }
    agentScope = scope;
  }
  return { authority: { ...authority, human }, routingGroups, delegation, parent, sourceLimits, agentScope, policy: pinned.installation.policy,
    inferencePolicies: policies };
}

/** Non-sending check shared by live requests, journal hits and retained GET receipts. */
export async function authorizeDispatcherDestination(env: Env, url: URL, publisher = false,
  limits?: OperatorSourceLimits, method = 'GET') {
  const github = interceptedGithubHosts(env).includes(url.hostname);
  if (limits && !(github ? limits.githubRead && (method === 'GET' || limits.githubWrite)
    : decideOperatorNetwork({ networkHosts: limits.httpHosts }, url.hostname).allowed)) {
    throw new DispatcherRefusal('policy-denied', 'Operator destination exceeds capability limits');
  }
  // Never let a transparent GET acquire a platform credential or a portal grant.
  // Only canonical repository paths and public publisher lookups use GitHub auth.
  if (github && !publisher && (url.origin !== dispatcherGithubApiOrigin(env)
    || !/^\/(?:repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/|$)|users\/[A-Za-z0-9_-]+(?:%5[Bb]bot%5[Dd])?$)/.test(url.pathname)
    || /%(?:25|2e|2f|5c)/i.test(url.pathname))) {
    throw new DispatcherRefusal('policy-denied', 'GitHub resource denied');
  }
  if (url.hostname.endsWith('.') || isDisallowedEgressHost(url.hostname) || url.hostname.endsWith('.internal')
    || url.hostname.endsWith('.local')) throw new DispatcherRefusal('policy-denied', 'Dispatcher destination denied');
  let accountId: string | undefined;
  let restricted: boolean;
  try {
    accountId = env.R2_ACCOUNT_ID || await env.KV.get(SETUP_KEYS.ACCOUNT_ID) || undefined;
    restricted = isOwnAccountR2(url, accountId)
      || (await getConfiguredMcpPortals(env.KV)).some(portal => new URL(portal.url).hostname === url.hostname);
  } catch {
    // Stored policy is authority evidence, never part of the caller's JSON.
    throw new DispatcherAuthorityUnavailable();
  }
  if (restricted) throw new DispatcherRefusal('policy-denied', 'Dispatcher destination denied');
  return accountId;
}

/** Repository metadata only. The application cannot supply a host or credential. */
export async function dispatcherGithubSetup(env: Env, bucket: string, repositories: readonly string[],
  reauthorize: () => Promise<void>, signal: AbortSignal): Promise<boolean> {
  const strict = await hasStrictGatewayEgress(env);
  const authorize = async () => {
    signal.throwIfAborted();
    await reauthorize();
    if (!operatorDeployment(env) || await hasStrictGatewayEgress(env) !== strict || strict && !env.EGRESS) {
      throw new Error('GitHub transport unavailable');
    }
    signal.throwIfAborted();
  };
  const send = async (request: Request) => {
    await authorize();
    const outbound = new Request(request, { redirect: 'manual', signal: AbortSignal.any([signal, request.signal]) });
    return strict ? env.EGRESS!.fetch(outbound) : fetch(outbound);
  };
  await authorize();
  if (!bucket || !repositories.length) return false;
  const token = await getValidGithubToken(env, bucket, { send, authorize });
  if (!token) return false;
  for (const repository of repositories) {
    const url = new URL(`${dispatcherGithubApiOrigin(env)}/repos/${repository}`);
    await authorizeDispatcherDestination(env, url);
    const response = await send(new Request(url, { headers: { authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json', 'user-agent': 'Codeflare-Operator-Dispatcher', 'x-github-api-version': '2022-11-28' } }));
    if (response.status !== 200 || response.redirected) {
      void response.body?.cancel().catch(() => undefined);
      if ([401, 403, 404].includes(response.status)) return false;
      throw new Error('GitHub verification unavailable');
    }
    const bytes = await readBoundedResponse(response, 1024 * 1024, 'GitHub repository', signal);
    const data = z.object({ full_name: z.string(), private: z.boolean().optional(), archived: z.boolean().optional(),
      permissions: z.object({ push: z.boolean() }) }).safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    if (!data.success || data.data.full_name.toLowerCase() !== repository || data.data.archived || !data.data.permissions.push) return false;
    // Classic tokens report scopes. Fine-grained and App grants are also checked by GitHub at each effect.
    const scopes = response.headers.get('x-oauth-scopes')?.split(',').map(scope => scope.trim());
    if (scopes && !scopes.includes('repo') && !(data.data.private === false && scopes.includes('public_repo'))) return false;
  }
  await authorize();
  return true;
}

/** Only stateless, exactly named JSON tool calls. No ordinary portal access, Code Mode,
 * arbitrary RPC, session handles or caller-supplied headers. Treat every call as a write. */
export async function prepareDispatcherPortal(plan: OperatorRuntimePlan, env: Env, operation: DispatcherOperation,
  current: () => Promise<boolean>) {
  const call = dispatcherPortal.parse(operation.body);
  const requireGrant = async () => {
    const { authority } = await authorizeDispatcherPlan(plan, env, `mcp:${call.portal}:${call.tool}`);
    const portal = (await getConfiguredMcpPortals(env.KV)).find(item => item.name === call.portal);
    const strict = await hasStrictGatewayEgress(env);
    if (!portal || new URL(portal.url).search || strict && !env.EGRESS || !await current()) {
      throw new DispatcherRefusal('policy-denied', 'Portal destination denied');
    }
    const bucket = await resolveBucketName(env, authority.human.email);
    const grant = await getMcpPortalGrant(env, bucket, portal);
    if (!grant?.id || !grant.tokens.access_token || grant.expiresAt !== undefined && grant.expiresAt <= Date.now() && !grant.tokens.refresh_token) {
      throw new DispatcherRefusal('authority-unverified', 'Portal grant unavailable');
    }
    return { portal, bucket, grant, strict, credential: authority.accessJwt ?? authority.sessionJwt };
  };
  const initial = await requireGrant();
  const recheck = async () => {
    const latest = await requireGrant();
    if (latest.grant.id !== initial.grant.id || latest.portal.url !== initial.portal.url || latest.bucket !== initial.bucket
      || operation.signal?.aborted || plan.deadline <= Date.now() || !await current()) {
      throw new DispatcherRefusal('authority-unverified', 'Portal authority changed');
    }
    return latest;
  };
  const limits = dispatcherCapacities(isManagementReceipt(plan.receipt) ? plan.receipt.selection.operator.policy : undefined);
  const perform = async () => {
    await recheck();
    const token = await getValidMcpPortalToken(env, initial.bucket, initial.portal);
    const { portal, grant, strict, credential } = await recheck();
    if (!token || grant.tokens.access_token !== token) throw new Error('Portal credential unavailable');
    const timeout = AbortSignal.timeout(Math.max(1, Math.min(limits.sourceTimeoutMs, plan.deadline - Date.now())));
    const signal = operation.signal ? AbortSignal.any([timeout, operation.signal]) : timeout;
    const request = new Request(portal.url, { method: 'POST', redirect: 'manual', signal,
      headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: call.operationId, method: 'tools/call', params: { name: call.tool, arguments: call.arguments } }) });
    const response = await sendPortalRequest(request, env, token, strict);
    if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      await response.body?.cancel().catch(() => {});
      throw new Error('Portal outcome unknown');
    }
    const body = await readDispatcherBody(response, signal, limits.dispatcherRequestBytes);
    await recheck();
    try {
      // Inspect decoded fields, not just serialized text. Never retain upstream error details.
      const credentials = [token, grant.tokens.refresh_token, credential].filter((value): value is string => !!value);
      const value: unknown = JSON.parse(body, (key, item) => {
        if (credentials.some(secret => key.includes(secret) || typeof item === 'string' && item.includes(secret))) {
          throw new Error('Portal response refused');
        }
        return item;
      });
      const reply = z.strictObject({ jsonrpc: z.literal('2.0'), id: z.literal(call.operationId),
        result: z.object({ content: z.array(z.json()), isError: z.literal(false).optional() }).catchall(z.json()) }).parse(value);
      return Response.json({ result: reply.result });
    } catch { throw new Error('Portal outcome unknown'); }
  };
  return { perform, recheck, identity: JSON.stringify([initial.portal.url, initial.grant.id]) };
}

/** Parent-only composition with the existing credential-injecting interceptors, never direct upstream fetch. */
export async function createDispatcherOperation(input: {
  plan: OperatorRuntimePlan; env: Env; exports: Record<string, (options: { props: Record<string, unknown> }) => Fetcher>;
  operation: DispatcherOperation; current: () => Promise<boolean>;
  generation?: number;
  diagnosticContext?: InferenceDiagnosticContext;
  sourceFailure?: (failure: Omit<SourceFailure, 'operationId'>) => void;
}): Promise<() => Promise<Response>> {
  const { plan, env, operation } = input;
  const limits = dispatcherCapacities(isManagementReceipt(plan.receipt) ? plan.receipt.selection.operator.policy : undefined);
  const { authority, policy: installationPolicy, sourceLimits, agentScope } = await authorizeDispatcherPlan(plan, env, 'fetch');
  const current = async () => {
    const latest = await authorizeDispatcherPlan(plan, env, 'fetch');
    if (!await input.current()) throw new DispatcherRefusal('execution-inactive', 'Dispatcher generation changed');
    return latest;
  };
  if (operation.path === '/v1/dispatcher/source' || operation.path === '/v1/dispatcher/publisher') {
    const publisher = operation.path === '/v1/dispatcher/publisher' ? dispatcherPublisher.parse(operation.body).candidate : null;
    const sourceCurrent = async () => {
      if (operation.signal?.aborted) throw new DispatcherRefusal('execution-inactive', 'Dispatcher caller cancelled');
      const latest = await current();
      if (latest.delegation || latest.authority.sessionJwt !== undefined) return;
      const identity = await observeOperatorAccessIdentity(latest.authority.human, latest.authority.accessJwt);
      if (identity.status === 'unavailable') throw new DispatcherAuthorityUnavailable();
      if (identity.status !== 'current') {
        throw new DispatcherRefusal('authority-unverified', 'Dispatcher caller session expired');
      }
    };
    await sourceCurrent();
    const source = dispatcherSourceSchema(limits).parse(publisher
      ? { operationId: operation.operationId, url: `${dispatcherGithubApiOrigin(env)}/user` } : operation.body);
    const responseBytes = sourceResponseBytes(installationPolicy);
    const url = new URL(source.url);
    const method = source.method ?? 'GET';
    const github = interceptedGithubHosts(env).includes(url.hostname);
    if (agentScope) {
      const repository = /^\/repos\/([a-z0-9_.-]+\/[a-z0-9_.-]+)(?:\/|$)/i.exec(url.pathname)?.[1]?.toLowerCase();
      const allowed = method === 'GET' ? agentScope.repositories : agentScope.writeRepositories;
      if (github ? publisher ? !allowed.length : !repository || !allowed.includes(repository)
        : !agentScope.httpHosts.includes(url.hostname)) throw new DispatcherRefusal('policy-denied', 'Destination outside private request');
    }
    if (method !== 'GET') {
      if (!github || url.origin !== dispatcherGithubApiOrigin(env) || !isManagementReceipt(plan.receipt)) {
        throw new DispatcherRefusal('policy-denied', 'Mutation transport denied');
      }
      const { selection } = plan.receipt;
      const definition = parsePinnedOperatorManifest(selection.manifestJson, selection.operator.repositoryUrl).application;
      const repositories = applicationWriteRepositories(definition, JSON.parse(selection.installation.configurationJson));
      const path = url.pathname.toLowerCase();
      if (url.search || !repositories.some(repository => path.startsWith(`/repos/${repository}/`))) {
        throw new DispatcherRefusal('policy-denied', 'Mutation resource denied');
      }
    }
    const approvedAccount = await authorizeDispatcherDestination(env, url, !!publisher, sourceLimits, method);
    const bucket = github ? await resolveBucketName(env, authority.human.email) : undefined;
    const route = async (accountId: string | undefined) => {
      const strict = await hasStrictGatewayEgress(env);
      if (!github && !strict) return { fetch: (request: Request) => fetch(request) };
      const entrypoint = github ? input.exports.GitHubInterceptor : input.exports.EgressController;
      if (!entrypoint) throw new DispatcherRefusal('operation-failed', 'Dispatcher source transport unavailable');
      return entrypoint({ props: github
        ? { user: authority.human.email, bucket, strict, dispatcher: { activityId: plan.activityId,
          generation: input.generation, operationId: operation.operationId, responseBytes } }
        : { bucket, accountId, strict } });
    };
    // Preparation also covers journal hits: never replay data for a newly denied destination.
    await route(approvedAccount);
    const credential = authority.sessionJwt === undefined ? authority.accessJwt : authority.sessionJwt;
    const diagnosticContext = input.diagnosticContext ? { ...input.diagnosticContext,
      credentials: [...(input.diagnosticContext.credentials ?? []), credential] } : undefined;
    return async () => {
      const transport = await route(await authorizeDispatcherDestination(env, url, !!publisher, sourceLimits, method));
      await sourceCurrent();
      const timeout = AbortSignal.timeout(Math.max(1, Math.min(limits.sourceTimeoutMs, plan.deadline - Date.now())));
      const signal = operation.signal ? AbortSignal.any([timeout, operation.signal]) : timeout;
      const fetchBegan = performance.now();
      // Classify only refusals generated here, never a service body or child wrapper.
      const refused = (publicCode: SourceFailure['publicCode']) => {
        const code = { 'source-transport': 'OPERATOR_SOURCE_UNAVAILABLE', 'source-incomplete': 'OPERATOR_SOURCE_INCOMPLETE',
          'source-secret': 'OPERATOR_SOURCE_CREDENTIAL_REFLECTION' }[publicCode];
        input.sourceFailure?.({ service: github ? 'github' : 'http', publicCode, transportStatus: 422,
          timestamp: Date.now(), durationMs: Math.max(0, Math.round(performance.now() - fetchBegan)) });
        return Response.json({ code }, { status: 422 });
      };
      inferenceDiagnostic(diagnosticContext, { stage: 'source-fetch', outcome: 'started', resource: 'source' }, () => ({ url: url.href, method, body: source.body }));
      let response: Response;
      try {
        response = await transport.fetch(new Request(url, { method, body: source.body, redirect: 'manual', signal,
          headers: { accept: 'application/json, text/plain, text/html', 'user-agent': 'Codeflare-Operator-Dispatcher',
            ...(method !== 'GET' ? { 'content-type': 'application/json' } : {}) } }));
      } catch (error) {
        inferenceDiagnostic(diagnosticContext, { stage: 'source-fetch', outcome: 'failed', failureClass: 'source-fetch', elapsedMs: performance.now() - fetchBegan }, () => error);
        await sourceCurrent();
        if (method !== 'GET') throw new Error('Mutation response unknown');
        return refused('source-transport');
      }
      inferenceDiagnostic(input.diagnosticContext, { stage: 'source-fetch', outcome: 'completed', sourceStatus: response.status, elapsedMs: performance.now() - fetchBegan });
      let body: string;
      try { body = response.body ? await readDispatcherBody(response, signal, responseBytes) : ''; }
      catch (error) {
        inferenceDiagnostic(diagnosticContext, { stage: 'source-read', outcome: signal.aborted ? 'canceled' : 'failed', failureClass: 'source-read', sourceStatus: response.status }, () => error);
        await sourceCurrent();
        if (method !== 'GET') throw new Error('Mutation body unknown');
        return refused('source-incomplete');
      }
      await sourceCurrent();
      if (publisher) {
        // Never journal or capture the identity response. An unavailable comparison
        // is not a negative match, including on redirect or malformed profiles.
        if (response.status !== 200 || signal.aborted) throw new Error('Publisher comparison unavailable');
        let identity: z.infer<typeof githubActor>;
        try { identity = githubActor.parse(JSON.parse(body)); }
        catch { throw new Error('Publisher comparison unavailable'); }
        return Response.json({ matches: identity.id === publisher.id && identity.login === publisher.login && identity.type === publisher.type });
      }
      inferenceDiagnostic(diagnosticContext, { stage: 'source-read', outcome: 'completed', sourceStatus: response.status },
        () => ({ status: response.status, headers: response.headers, body }));
      if (method !== 'GET' && (signal.aborted || response.status >= 500
        || response.status === 408 || (response.status >= 300 && response.status < 400))) {
        throw new Error('Mutation outcome unknown');
      }
      if (signal.aborted) return refused('source-transport');
      // Only response metadata needed for provenance, paging and explicit redirects crosses the boundary.
      const headers: Record<string, string> = {};
      for (const name of ['content-type', 'etag', 'last-modified', 'date', 'link', 'location']) {
        const value = response.headers.get(name);
        if (value !== null) headers[name] = value;
      }
      inferenceDiagnostic(input.diagnosticContext, { stage: 'source-read', outcome: 'completed', sourceStatus: response.status, responseBytes: new TextEncoder().encode(body).byteLength, elapsedMs: performance.now() - fetchBegan });
      const envelope = JSON.stringify({ url: url.href, status: response.status, headers, body });
      if (envelope.includes(credential)) {
        inferenceDiagnostic(input.diagnosticContext, { stage: 'source-read', outcome: 'failed', failureClass: 'source-reflection' });
        if (method !== 'GET') throw new Error('Mutation receipt unavailable');
        return refused('source-secret');
      }
      if (new TextEncoder().encode(envelope).byteLength > responseBytes) {
        inferenceDiagnostic(input.diagnosticContext, { stage: 'source-read', outcome: 'failed', failureClass: 'source-envelope' });
        if (method !== 'GET') throw new Error('Mutation receipt incomplete');
        return refused('source-incomplete');
      }
      return new Response(envelope, { headers: { 'content-type': 'application/json' } });
    };
  }
  throw new DispatcherRefusal('request-invalid', 'Dispatcher route retired');
}

interface OperatorRuntimeCapabilityProps { activityId: string; generation: number; driveDeadline?: number }

function isManagementReceipt(receipt: OperatorAdmissionReceipt | ManagementAdmissionReceipt): receipt is ManagementAdmissionReceipt {
  return 'selection' in receipt;
}

function deniedCapability(activityId: string, generation: number): Response {
  return new Response(JSON.stringify({ error: 'Capability unavailable',
    code: 'OPERATOR_CAPABILITY_DENIED', activityId, generation }), {
    status: 403, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

/** Platform loopback service binding supplied to each dynamically loaded operator Worker. */
export class OperatorRuntimeCapability extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    const props = (this.ctx as unknown as { props?: OperatorRuntimeCapabilityProps }).props;
    if (!props || !/^[A-Za-z0-9_-]{1,128}$/.test(props.activityId)
      || !Number.isSafeInteger(props.generation) || props.generation < 1
      || !this.env.OPERATOR_ACTIVITY) {
      return deniedCapability('', 0);
    }
    const activity = this.env.OPERATOR_ACTIVITY.getByName(props.activityId);
    const plan = await activity.getRuntimePlan() as OperatorRuntimePlan | null;
    if (!plan || plan.activityId !== props.activityId) {
      return deniedCapability(props.activityId, props.generation);
    }
    if (isManagementReceipt(plan.receipt) && plan.receipt.selection.operator.profile === 'conductor') {
      try {
        const connected = await createConductorProductionCapability({ env: this.env, plan, activity,
          generation: props.generation, driveDeadline: props.driveDeadline ?? 0 });
        return connected.capability.fetch(request);
      } catch { return deniedCapability(props.activityId, props.generation); }
    }
    return deniedCapability(props.activityId, props.generation);
  }
}
