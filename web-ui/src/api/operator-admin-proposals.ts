/** One browser-reviewed management operation. No workspace-supplied URLs, credentials, approvals or API payloads. */
import { z } from 'zod';
import { applicationSchedule, applicationWriteRepositories } from '../../../src/operators/application-configuration';
import * as api from './operator-management';
import { parseAdminCommand, safeLabel, safeRepository, type AdminCommand } from './operator-admin-commands';

type Prompt = { title: string; facts: string[]; confirm: string; credential?: 'github'; destructive?: boolean; audience?: boolean };
type Decision = { githubPat?: string; audience?: 'everyone' | 'individual' };
type Review = (prompt: Prompt) => Promise<Decision | null>;
type Context = { io<T>(request: () => Promise<T>): Promise<T>; ask(prompt: Prompt): Promise<Decision>; signal: AbortSignal };
type Action<T extends AdminCommand['action']> = Extract<AdminCommand, { action: T }>;
type Release = api.CatalogDetail['releases'][number];
type Installation = api.ManagementDetail['installations'][number];
type Audience = api.OperatorPermissions['use'];
const declined = Symbol('declined');
const decision = z.strictObject({ githubPat: z.string().min(1).max(16384).regex(/^\S+$/).optional(),
  audience: z.enum(['everyone', 'individual']).optional() });

function ensure(condition: unknown): asserts condition { if (!condition) throw Error(); }
function one<T extends { id: string }>(items: readonly T[], id: string): T {
  const matches = items.filter(item => item.id === id);
  ensure(matches.length === 1);
  return matches[0];
}
function distinct(ids: string[]) { ensure(new Set(ids).size === ids.length); }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => object(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
function verify(actual: unknown, expected: unknown) { ensure(canonical(actual) === canonical(expected)); }
const fact = (label: string, value: unknown) => `${label}: ${JSON.stringify(value)}`;
const version = (release: Release) => 'githubReleaseId' in release
  ? release.tagName ?? release.version ?? `GitHub release #${release.githubReleaseId}` : release.version;
const pin = (release: Release | api.SubmissionReview) => ({ bundleDigest: release.bundleDigest, manifestDigest: release.manifestDigest });
const identity = (release: Release) => ({ id: release.id, version: version(release), ...pin(release) });
const permissions = (item: api.SubmissionReview | Exclude<Release, api.ManagementRelease>) => [
  fact('Package', { name: item.name, description: item.description, source: item.source, repository: item.repositoryUrl }),
  fact('Permissions', item.permissions), fact('Capabilities', item.capabilities), fact('Destinations', item.destinations),
  fact('Setup', item.setup), item.valid ? 'Package checks passed.' : 'Package checks failed.',
];
function releaseFacts(release: Release) {
  return [fact('Version', identity(release)), ...('githubReleaseId' in release
    ? [fact('Verified GitHub package', { name: release.name, commit: release.sourceCommit, githubReleaseId: release.githubReleaseId,
      capabilities: release.requestedCapabilities, declaresGitHubWrites: !!release.application?.githubWriteRepositoriesPath,
      declaresSchedule: !!release.application?.schedule })] : permissions(release))];
}
function targetFacts({ operator, catalog }: api.CatalogDetail) {
  return [fact('Operator', { id: operator.id, label: operator.displayName, package: operator.name, profile: operator.profile,
    repository: operator.repositoryUrl, revision: operator.revision, controlsRevision: catalog?.controlsRevision,
    ...('catalogOnly' in operator ? { latestApprovedVersion: operator.version } : { installedVersion: operator.installedTagName }) }),
    ...('policy' in operator ? [fact('Operator permissions', operator.policy)] : [])];
}
function shared(detail: api.CatalogDetail): api.ManagementDetail {
  ensure('installations' in detail);
  return detail;
}
async function load({ io }: Context, operatorId: string) {
  const detail = await io(() => api.getCatalogOperator(operatorId));
  const { operator, releases, catalog } = detail;
  ensure(operator.id === operatorId);
  if (operator.repositoryUrl !== null && operator.repositoryUrl !== undefined) ensure(safeRepository(operator.repositoryUrl));
  distinct(releases.map(item => item.id));
  distinct(catalog?.publications.map(item => item.releaseId) ?? []);
  if ('installations' in detail) {
    distinct(detail.installations.map(item => item.id));
    ensure(detail.installations.every(item => item.operatorId === operatorId)
      && detail.releases.every(item => item.operatorId === operatorId));
    const { managers, invokers, repositoryUrl, repositoryId, source } = detail.operator;
    verify(detail.grants, { managers, invokers });
    ensure(source.repositoryUrl === repositoryUrl && source.repositoryId === repositoryId);
  }
  return detail;
}
const summary = (item: api.ManagementSummary) => ({ operatorId: item.id, name: safeLabel(item.displayName ?? item.name),
  profile: item.profile, repositoryUrl: safeRepository(item.repositoryUrl),
  ...('catalogOnly' in item ? { catalogOnly: true, version: safeLabel(item.version) } : { enabled: item.enabled, installedVersion: safeLabel(item.installedTagName) }) });
const installationSummary = ({ id, name, revision, enabled, releaseId }: Installation) =>
  ({ installationId: id, name: safeLabel(name), revision, enabled, releaseId });
function details(detail: api.CatalogDetail) {
  return { ...summary(detail.operator), revision: detail.operator.revision,
    releases: detail.releases.map(release => {
      const current = detail.catalog?.publications.find(item => item.releaseId === release.id);
      return { releaseId: release.id, version: safeLabel(version(release)), approved: release.approved,
        ...(detail.catalog && { eligible: release.valid, audience: current?.audience.mode ?? 'unpublished', publicationRevision: current?.revision ?? 0 }) };
    }), ...('installations' in detail && { installations: detail.installations.map(installationSummary),
      capabilities: publicCapabilities(detail.operator.policy.capabilities) }) };
}

// A previously saved principal can be retained even if it is absent from today's picker. Never invent a new one.
function checkGrant(choices: api.ManagementChoices, value: api.ManagementGrant, previous?: api.ManagementGrant) {
  ensure(value.users.every(user => choices.users.includes(user) || previous?.users.includes(user)));
  for (const group of value.groups) ensure(choices.allowGroups === true && [...choices.groups, ...(previous?.groups ?? [])]
    .some(item => item.id === group.id && item.issuer === group.issuer));
}
function checkPolicy(choices: api.ManagementChoices, profile: 'dispatcher' | 'conductor', policy: api.ManagementPolicy,
  parent?: api.ManagementPolicy) {
  const { ceiling } = choices;
  ensure(profile === 'dispatcher' ? policy.resourceProfileId === null : choices.allowGroups === true);
  ensure(policy.capabilities.every(value => ceiling.capabilities.includes(value) && (!parent || parent.capabilities.includes(value))));
  const resource = policy.resourceProfileId;
  ensure(resource === null || ceiling.resourceProfileIds.includes(resource) && (!parent || resource === parent.resourceProfileId));
  const bytes = policy.sourceResponseBytes ?? api.DEFAULT_SOURCE_RESPONSE_BYTES;
  ensure(bytes <= (ceiling.sourceResponseBytes ?? api.DEFAULT_SOURCE_RESPONSE_BYTES)
    && (!parent || bytes <= (parent.sourceResponseBytes ?? api.DEFAULT_SOURCE_RESPONSE_BYTES)));
  if (parent) {
    const above = parent.inference;
    ensure((policy.inference?.allowedSources ?? ['managed']).every(source => (above?.allowedSources ?? ['managed']).includes(source)));
    if (above && policy.inference) ensure(policy.inference.routeIds.every(route => above.routeIds.includes(route))
      && policy.inference.reasoningLevels.every(level => above.reasoningLevels.includes(level))
      && (!policy.inference.inheritUserDefaults || above.inheritUserDefaults));
  }
}
const publicCapabilities = (values: string[]) => values.filter(name => ['session', 'pi', 'fetch', 'storage', 'inference'].includes(name));
function accessSummary(value: api.ManagementAccess) {
  return { revision: value.revision, allowLocalBuilds: value.allowLocalBuilds === true,
    permissions: Object.fromEntries(Object.entries(value.permissions ?? {}).map(([key, rule]) => [key, rule.mode])),
    capabilities: publicCapabilities(value.ceiling.capabilities) };
}
async function access(ctx: Context, cmd: Action<'admin.access' | 'admin.setAccess'>) {
  const current = await ctx.io(() => api.getManagementAccess());
  if (cmd.action === 'admin.access') return accessSummary(current);
  ensure(cmd.revision === current.revision && current.permissions);
  const choices = await ctx.io(() => api.getManagementChoices());
  const permissions = { ...current.permissions, ...cmd.permissions };
  for (const key of ['use', 'createPrivate', 'schedule', 'manageShared'] as const) {
    const rule = cmd.permissions?.[key];
    if (rule) checkGrant(choices, rule, current.permissions[key]);
  }
  const { users, groups } = permissions.manageShared;
  const ceiling = { ...current.ceiling, ...cmd.ceiling };
  const limits = cmd.capabilityLimits ?? current.capabilityLimits;
  const allowLocalBuilds = cmd.allowLocalBuilds ?? current.allowLocalBuilds;
  const permits = (name: string) => ceiling.capabilities.includes(name);
  ensure(ceiling.capabilities.every(name => choices.capabilities.includes(name) || name.startsWith('mcp:')));
  if (!choices.allowGroups) ensure(!ceiling.resourceProfileIds.length && !permits('session') && !permits('pi')
    && Object.values(permissions).every(rule => !rule.groups.length));
  ensure(!allowLocalBuilds || limits);
  if (limits) for (const limit of [limits.private, limits.curated]) {
    ensure((!limit.inference || permits('inference')) && (!limit.r2 || permits('storage')) && limit.portalTools.every(permits)
      && (!(limit.githubRead || limit.httpHosts.length || limit.portalTools.length) || permits('fetch')));
  }
  const next = { ...current, managers: { users, groups }, permissions, ceiling, capabilityLimits: limits, allowLocalBuilds };
  await ctx.ask({ title: 'Change global Operator access?', confirm: 'Save access', destructive: true, facts: [
    'Applies across this deployment. Use, private creation, scheduling and shared management are independent. Shared assignments still apply.',
    'Local builds permit unverified authors. Reductions may block existing installations.', fact('Current access', current), fact('New access', next),
  ] });
  const expected = { ...next, revision: current.revision + 1 };
  verify(await ctx.io(() => api.saveManagementAccess(next)), expected);
  const saved = await ctx.io(() => api.getManagementAccess());
  verify(saved, expected);
  return accessSummary(saved);
}

async function assessUpdate(ctx: Context, cmd: Action<'admin.assessUpdate'>, detail: api.CatalogDetail) {
  const { operator, releases, catalog } = detail;
  ensure('catalogOnly' in operator && operator.source === 'github-release' && operator.updatePin
    && operator.updatePin.controlsRevision === catalog?.controlsRevision && operator.updatePin.releaseId === cmd.releaseId
    && releases[0]?.id === cmd.releaseId && safeRepository(operator.repositoryUrl));
  const baseline = { releaseId: cmd.releaseId, revision: operator.revision, controlsRevision: operator.updatePin.controlsRevision };
  const { candidate } = await ctx.io(() => api.checkCatalogUpdate(operator.id, baseline, ctx.signal));
  ensure(candidate && candidate.repositoryUrl === operator.repositoryUrl && (!cmd.fingerprint || cmd.fingerprint === candidate.fingerprint));
  const report = await ctx.io(() => api.assessCatalogUpdate(operator.id, baseline, candidate, ctx.signal));
  // Project only bounded evidence. Do not copy release prose, module text, setup labels or authored change strings into chat.
  const safe = (values: string[]) => values.map(value => safeLabel(value) ?? '[withheld]').slice(0, 32);
  return { operatorId: operator.id, releaseId: cmd.releaseId, githubReleaseId: candidate.githubReleaseId,
    version: safeLabel(candidate.version), repository: safeRepository(operator.repositoryUrl), workflowId: candidate.workflowId,
    runId: candidate.runId, artifactDigest: candidate.artifactDigest, manifestDigest: candidate.manifestDigest,
    fingerprint: report.fingerprint, bundleDigest: report.bundleDigest, sourceCommit: report.sourceCommit,
    recommendation: report.recommendation, modulesChecked: report.modulesChecked, signals: report.signals,
    addedPermissions: safe(report.addedPermissions), addedCapabilities: safe(report.addedCapabilities),
    addedDestinations: safe(report.addedDestinations), addedSetupCount: report.addedSetup.length,
    scope: 'Verified release and static module indicators only. No execution, repository diff, approval or publication.' };
}

async function submissions(ctx: Context, cmd: Action<'admin.submissions' | 'admin.review'>) {
  const page = () => ctx.io(() => api.listSubmissions(cmd.cursor ?? null));
  const { items, cursor } = await page();
  distinct(items.map(item => item.id));
  if (cmd.action === 'admin.submissions') return { cursor, items: items.map(item => ({ submissionId: item.id,
    operatorId: item.operatorId, name: safeLabel(item.name), version: safeLabel(item.version), source: item.source,
    repositoryUrl: safeRepository(item.repositoryUrl), revision: item.revision, status: item.status, valid: item.valid })) };
  const item = one(items, cmd.submissionId);
  ensure(item.revision === cmd.revision && item.status === 'pending' && !item.publication);
  const approve = cmd.decision === 'approve';
  ensure(!approve || item.valid);
  const { id, revision, controlsRevision, operatorId } = item;
  const change = approve ? { decision: 'approve' as const } : { decision: 'changes' as const, feedback: cmd.feedback! };
  await ctx.ask({ title: approve ? 'Approve this submitted version?' : 'Return this version for changes?',
    confirm: approve ? 'Approve version' : 'Request changes', facts: [
      fact('Submission', { id, operatorId, version: item.version, revision, controlsRevision, ...pin(item) }), ...permissions(item),
      fact('Changes', item.changes), approve ? 'Approval only. No audience, installation or execution. Publish separately.'
        : fact('Feedback sent to the creator', cmd.feedback),
    ] });
  const result = await ctx.io(() => api.reviewSubmission(id, { revision, controlsRevision, ...pin(item), ...change }));
  ensure(result.revision === revision + 1);
  const saved = one((await page()).items, id);
  const status = approve ? 'approved' : 'changes';
  verify(saved, { ...item, revision: result.revision, status, ...(!approve && { feedback: cmd.feedback }) });
  return { operatorId, status, revision: saved.revision, ...(approve && { releaseId: id }) };
}

async function publish(ctx: Context, cmd: Action<'admin.publish' | 'admin.withdraw'>, detail: api.CatalogDetail) {
  const { operator, catalog } = detail;
  ensure(catalog && catalog.controlsRevision > 0 && operator.profile === 'dispatcher');
  const { operatorId, revision, releaseId, publicationRevision } = cmd;
  const release = one<Release>(detail.releases, releaseId);
  const current = catalog.publications.find(item => item.releaseId === releaseId);
  ensure(release.approved && (current?.revision ?? 0) === publicationRevision);
  const withdraw = cmd.action === 'admin.withdraw';
  if (withdraw) ensure(current && current.audience.mode !== 'nobody');
  else {
    ensure(release.valid === true && (!('installations' in detail) || detail.installations.some(item => item.enabled && item.releaseId === releaseId)));
    if (cmd.audience) checkGrant(await ctx.io(() => api.getManagementChoices()), cmd.audience, current?.audience);
  }
  const choose = !withdraw && !cmd.audience;
  const decision = await ctx.ask({ title: withdraw ? 'Withdraw this version?' : 'Who can activate this version?',
    confirm: withdraw ? 'Withdraw' : choose ? 'Confirm choice' : 'Publish to selection',
    ...(choose && { audience: true }), ...(withdraw && { destructive: true }), facts: [
      ...targetFacts(detail), ...releaseFacts(release), fact('Current publication', current ?? 'Not published'),
      withdraw ? 'Remove this version’s Catalog audience.' : cmd.audience ? fact('Replace the audience with', cmd.audience)
        : 'Everyone replaces this audience with all eligible users. Individual keeps the existing audience and returns an Administration link. The link does not grant access.',
      'No one is enrolled. Existing installations, grants and schedules are unchanged.',
    ] });
  if (choose && decision.audience === 'individual') {
    return { audience: 'individual', link: `/operators?operator=${operatorId}`, releaseId, publicationRevision, unchanged: true };
  }
  let audience: Audience;
  if (withdraw) audience = { mode: 'nobody', users: [], groups: [] };
  else if (cmd.audience) audience = cmd.audience;
  else {
    ensure(decision.audience === 'everyone');
    audience = { mode: 'everyone', users: [], groups: [] };
  }
  const saved = await ctx.io(() => api.setCatalogPublication(operatorId, { revision, releaseId, controlsRevision: catalog.controlsRevision,
    publicationRevision, ...pin(release), audience }));
  ensure(saved.revision === publicationRevision + 1);
  const after = await load(ctx, operatorId);
  ensure(after.operator.revision === revision && after.catalog?.controlsRevision === catalog.controlsRevision);
  const verified = one<Release>(after.releases, releaseId);
  verify(identity(verified), identity(release));
  ensure(verified.approved && (withdraw || verified.valid));
  verify(after.catalog.publications.find(item => item.releaseId === releaseId), { releaseId, revision: saved.revision, audience });
  return { audience: audience.mode, publicationRevision: saved.revision, ...(!withdraw && { link: `/app?operatorRelease=${releaseId}` }) };
}

const patFacts = 'Use a repository-read GitHub token for metadata, contents and Actions. It stays in protected acquisition storage.';
async function register(ctx: Context, { action: _, ...input }: Action<'admin.register'>) {
  const choices = await ctx.io(() => api.getManagementChoices());
  ensure(choices.canRegister === true);
  checkGrant(choices, input.managers); checkGrant(choices, input.invokers);
  checkPolicy(choices, input.profile, input.policy);
  ensure(input.profile === 'dispatcher' || input.policy.resourceProfileId);
  const { githubPat } = await ctx.ask({ title: 'Register a GitHub Operator?', confirm: 'Register source', credential: 'github', facts: [
    fact('Registration', input), fact('Environment ceiling', choices.ceiling), patFacts,
    'Bind the repository and release workflow. The initial managers and invokers are independent. No version is approved, installed, enabled or published.',
  ] });
  ensure(githubPat);
  const created = await ctx.io(() => api.registerManagedOperator({ ...input, githubPat }));
  ensure(created.revision === 1 && created.source.credentialConfigured && created.source.approvedWorkflow);
  const detail = shared(await load(ctx, created.id));
  const { operator } = detail;
  ensure(operator.revision === 1 && operator.profile === input.profile && operator.repositoryUrl === input.repositoryUrl
    && !operator.enabled && !detail.releases.length && !detail.installations.length);
  verify(operator.source, created.source);
  verify(detail.grants, { managers: input.managers, invokers: input.invokers });
  verify({ loggingEnabled: true, ...operator.policy }, { loggingEnabled: true, ...input.policy });
  return { operatorId: created.id, revision: 1 };
}

function impact(detail: api.ManagementDetail, affected: Installation[]) {
  const enabled = affected.filter(item => item.enabled);
  return [fact('Affected shared installations', affected.map(({ id, name, releaseId, enabled, revision }) =>
    ({ id, name, releaseId, enabled, revision }))), ...(enabled.length ? [
    'Disabling the last enabled shared pin withdraws that version from the Catalog. Re-enabling does not republish it.',
    ...(detail.catalog ? [fact('Affected publications', detail.catalog.publications.filter(publication =>
      enabled.some(item => item.releaseId === publication.releaseId) && !detail.installations.some(item =>
        item.enabled && item.releaseId === publication.releaseId && !enabled.includes(item))))] : []),
  ] : [])];
}
async function changeOperator(ctx: Context, cmd: Action<'admin.source' | 'admin.refresh' | 'admin.capabilities' | 'admin.grants'>,
  detail: api.ManagementDetail) {
  const { operatorId, revision } = cmd;
  const { operator } = detail;
  const facts = targetFacts(detail);
  const refresh = async () => {
    const after = shared(await load(ctx, operatorId));
    ensure(after.operator.revision === revision + 1);
    return after;
  };
  if (cmd.action === 'admin.refresh') {
    await ctx.ask({ title: 'Refresh GitHub releases?', confirm: 'Refresh releases', facts: [...facts,
      fact('Workflow', operator.source.approvedWorkflow),
      'Verify and retain immutable releases using the saved connection. No approval, pin, enablement or publication changes.',
    ] });
    const { items } = await ctx.io(() => api.refreshManagedReleases(operatorId, revision));
    const after = await refresh();
    distinct(items.map(item => item.id));
    for (const item of items) {
      const saved = one(after.releases, item.id);
      ensure(item.operatorId === operatorId && item.githubReleaseId === saved.githubReleaseId && item.sourceCommit === saved.sourceCommit
        && item.approved === saved.approved);
      verify(identity(saved), identity(item));
    }
    return details(after);
  }
  if (cmd.action === 'admin.grants') {
    const { managers, invokers } = cmd;
    const choices = await ctx.io(() => api.getManagementChoices());
    checkGrant(choices, managers, operator.managers); checkGrant(choices, invokers, operator.invokers);
    await ctx.ask({ title: 'Replace shared Operator grants?', confirm: 'Save grants', destructive: true, facts: [...facts,
      fact('Current assignments', detail.grants), fact('New assignments', { managers, invokers }),
      'Omitted assignments are removed. Management and invocation are separate and still require global eligibility.',
    ] });
    const saved = await ctx.io(() => api.saveOperatorGrants(operatorId, { revision, managers, invokers }));
    ensure(saved.id === operatorId && saved.revision === revision + 1);
    verify((await refresh()).grants, { managers, invokers });
  } else {
    const sourceChange = cmd.action === 'admin.source';
    const affected = detail.installations.filter(item => sourceChange || item.enabled);
    let saved: api.ManagementDetail['operator'];
    if (sourceChange) {
      const { repositoryUrl } = cmd;
      const { githubPat } = await ctx.ask({ title: 'Replace the GitHub source?', confirm: 'Replace source', credential: 'github',
        destructive: true, facts: [...facts, fact('New repository', repositoryUrl), patFacts,
          'Replaces the credential and workflow trust. All installations are disabled; previous pins need fresh approval.',
          ...impact(detail, affected)] });
      ensure(githubPat);
      await unchanged(ctx, detail);
      saved = await ctx.io(() => api.replaceOperatorSource(operatorId, { revision, repositoryUrl, githubPat }));
      ensure(saved.repositoryUrl === repositoryUrl && saved.source.repositoryUrl === repositoryUrl
        && saved.source.credentialConfigured && saved.source.approvedWorkflow);
    } else {
      const { action: _, operatorId: _id, revision: _revision, ...updates } = cmd;
      const policy = { ...operator.policy, ...updates };
      const capacities = api.pickDispatcherCapacities(policy);
      ensure(api.validDispatcherCapacities(capacities));
      if (operator.profile !== 'dispatcher') ensure(!Object.keys(capacities).length && !updates.inferenceRequestBytes
        && !updates.operationLimit && !updates.submissionAttemptLimit);
      checkPolicy(await ctx.io(() => api.getManagementChoices()), operator.profile, policy);
      await ctx.ask({ title: 'Change Operator-wide permissions and limits?', confirm: 'Save limits', destructive: true, facts: [...facts,
        fact('New permissions and limits', policy), 'Changes disable enabled installations without changing their saved settings.',
        ...impact(detail, affected)] });
      await unchanged(ctx, detail);
      saved = await ctx.io(() => api.saveOperatorCapabilities(operatorId, { revision, ...updates }));
      verify(saved.policy, policy);
    }
    ensure(saved.id === operatorId && saved.revision === revision + 1);
    const after = await refresh();
    verify(after.operator.source, saved.source); verify(after.operator.policy, saved.policy);
    for (const item of affected) verify(one(after.installations, item.id), { ...item, revision: item.revision + 1, enabled: false });
  }
  return { operatorId, revision: revision + 1 };
}

// Only merge explicitly declared fields. Keep unrelated saved settings inside the browser, including nested siblings.
function editConfiguration(schema: Record<string, unknown>, previous: Record<string, unknown>, patch: Record<string, unknown>) {
  const result = { ...previous };
  const properties = schema.properties;
  ensure(object(properties));
  for (const [key, value] of Object.entries(patch)) {
    const field = properties[key];
    ensure(Object.prototype.hasOwnProperty.call(properties, key) && object(field) && field.writeOnly !== true && field.format !== 'password');
    const prior = previous[key];
    if (object(value)) {
      ensure(Object.keys(value).length && (prior === undefined || object(prior)));
      result[key] = editConfiguration(field, prior ?? {}, value);
    } else {
      ensure(!Array.isArray(value) || !value.some(item => typeof item === 'object'));
      result[key] = value;
    }
  }
  return result;
}
async function unchanged(ctx: Context, detail: api.ManagementDetail) {
  // Installation and Operator revisions advance independently. Recheck collateral effects after the dialog closes.
  verify(await load(ctx, detail.operator.id), detail);
}
async function createInstallation(ctx: Context, { action: _, operatorId, ...input }: Action<'admin.createInstallation'>,
  detail: api.ManagementDetail) {
  ensure(!detail.installations.some(item => item.name.toLowerCase() === input.name.toLowerCase()));
  ensure(detail.operator.profile !== 'dispatcher' || !input.piReasoningOverride);
  checkPolicy(await ctx.io(() => api.getManagementChoices()), detail.operator.profile, input.policy, detail.operator.policy);
  await ctx.ask({ title: 'Create a shared installation?', confirm: 'Create disabled', facts: [...targetFacts(detail),
    fact('New installation', input), 'No release is approved or pinned. Promotion and enablement are separate decisions.',
  ] });
  const created = await ctx.io(() => api.createInstallation(operatorId, input));
  ensure(!detail.installations.some(item => item.id === created.id));
  const after = shared(await load(ctx, operatorId));
  ensure(after.operator.revision === input.revision);
  const item = one(after.installations, created.id);
  verify(item, created);
  verify(item, { ...input, id: created.id, operatorId, revision: 1, enabled: false, releaseId: null, configuration: {} });
  return installationSummary(item);
}

async function changeInstallation(ctx: Context, cmd: Action<'admin.enable' | 'admin.configure' | 'admin.promote'>,
  detail: api.ManagementDetail, item: Installation, release?: api.ManagementRelease) {
  const { operator } = detail;
  const { id, revision } = item;
  const facts = [...targetFacts(detail), ...impact(detail, [item]), fact('Current installation permissions', item.policy),
    ...(release ? releaseFacts(release) : ['No release pinned.'])];
  let saved: Installation;
  let expected = { ...item, revision: revision + 1, enabled: false };
  let selected = release;
  if (cmd.action === 'admin.promote') {
    const next = one(detail.releases, cmd.releaseId);
    ensure(next.requestedCapabilities?.every(value => item.policy.capabilities.includes(value)));
    await ctx.ask({ title: 'Approve and pin this exact release?', confirm: 'Approve and pin', destructive: item.enabled, facts: [
      ...facts, 'New pin:', ...releaseFacts(next), 'Retains settings and permissions. Disables this installation. No publication or run.',
    ] });
    await unchanged(ctx, detail);
    saved = await ctx.io(() => api.promoteInstallation(id, next.id, revision));
    expected.releaseId = next.id;
    selected = next;
  } else if (cmd.action === 'admin.enable') {
    ensure(item.enabled !== cmd.enabled && (!cmd.enabled || release?.approved));
    const app = release?.application;
    await ctx.ask({ title: cmd.enabled ? 'Enable this shared installation?' : 'Disable this shared installation?',
      confirm: cmd.enabled ? 'Enable' : 'Disable', destructive: !cmd.enabled, facts: [...facts,
        fact('Shared invokers', operator.invokers), fact('GitHub write targets', applicationWriteRepositories(app, item.configuration)),
        fact('Saved schedule', applicationSchedule(app, item.configuration)),
        cmd.enabled ? 'Allows authorized starts on this pin. No run, enrollment or new schedule is requested.' : 'Blocks new starts without deleting settings or history.',
      ] });
    await unchanged(ctx, detail);
    saved = await ctx.io(() => api.enableInstallation(id, cmd.enabled, revision));
    expected.enabled = cmd.enabled;
  } else {
    const policy = cmd.policy ?? item.policy;
    const piReasoningOverride = cmd.piReasoningOverride === undefined ? item.piReasoningOverride : cmd.piReasoningOverride ?? undefined;
    ensure(operator.profile !== 'dispatcher' || cmd.piReasoningOverride === undefined);
    checkPolicy(await ctx.io(() => api.getManagementChoices()), operator.profile, policy, operator.policy);
    const app = release?.application;
    let configuration: Record<string, unknown> | undefined = item.configuration;
    ensure(configuration);
    if (cmd.configuration) {
      ensure(app?.configurationSchema);
      configuration = editConfiguration(app.configurationSchema, configuration, cmd.configuration);
      ensure(z.fromJSONSchema(app.configurationSchema).safeParse(configuration).success);
      if (app.schedule) ensure(applicationSchedule(app, configuration));
    }
    const input = { revision, policy, configuration, piReasoningOverride };
    await ctx.ask({ title: 'Change this shared installation?', confirm: 'Save and disable', destructive: item.enabled, facts: [
      ...facts, fact('New permissions', policy), fact('Pi reasoning override', piReasoningOverride ?? 'Inherit'),
      fact('Settings to apply (other fields retained)', cmd.configuration ?? {}),
      fact('Resulting schedule', applicationSchedule(app, configuration)), fact('GitHub write targets', applicationWriteRepositories(app, configuration)),
      'Saves settings and disables this installation. Does not enable or start anything.',
    ] });
    await unchanged(ctx, detail);
    saved = await ctx.io(() => api.configureInstallation(id, input));
    expected = { ...expected, policy, configuration: saved.configuration, piReasoningOverride };
    verify(saved.configuration, configuration);
  }
  verify(saved, expected);
  const after = shared(await load(ctx, operator.id));
  ensure(after.operator.revision === operator.revision);
  const current = one(after.installations, id);
  verify(current, expected);
  if (selected) {
    const pinned = one(after.releases, selected.id);
    verify(identity(pinned), identity(selected));
    if (cmd.action === 'admin.promote' || current.enabled) ensure(pinned.approved);
  }
  return installationSummary(current);
}

// Cursors contain private storage anchors. Only counts and a non-authorizing fingerprint cross back into chat.
async function recoveryPages(ctx: Context, item: Installation) {
  const cursors = new Set<string>();
  const items: api.ApplicationRecoveryItem[] = [];
  let after: string | undefined, scopeCursor: string | undefined;
  do {
    const page = await ctx.io(() => api.previewApplicationRecovery(item.id, { revision: item.revision, after }));
    if (page.scopeCursor) {
      ensure(!scopeCursor || scopeCursor === page.scopeCursor);
      scopeCursor = page.scopeCursor;
    }
    items.push(...page.items);
    after = page.nextCursor ?? undefined;
    if (after) { ensure(!cursors.has(after)); cursors.add(after); }
  } while (after);
  distinct(items.map(row => row.key));
  return { items, scopeCursor };
}
async function recovery(ctx: Context, cmd: Action<'admin.recoveryPreview' | 'admin.recoveryReset'>,
  detail: api.ManagementDetail, item: Installation, release?: api.ManagementRelease) {
  ensure(release?.approved && release.application?.recovery);
  const page = await recoveryPages(ctx, item);
  const eligible = page.items.filter(row => row.status === 'resettable');
  const bytes = new TextEncoder().encode(JSON.stringify([item.operatorId, detail.operator.revision, detail.catalog?.controlsRevision,
    item.id, item.revision, identity(release), page]));
  const digest = await ctx.io(() => crypto.subtle.digest('SHA-256', bytes));
  const preview = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const blocked = page.items.length - eligible.length;
  if (cmd.action === 'admin.recoveryPreview') return { preview, resettable: eligible.length, blocked };
  ensure(cmd.preview === preview && eligible.length);
  const batch = eligible.slice(0, api.APPLICATION_RECOVERY_BATCH_SIZE);
  await ctx.ask({ title: 'Reset these shared coordination locks?', confirm: `Reset ${batch.length} locks`, destructive: true, facts: [
    ...targetFacts(detail), ...releaseFacts(release), fact('Installation', installationSummary(item)),
    fact('Recovery scope', release.application.recovery), ...batch.map(row => fact('Reset', row)),
    `${blocked} blocked; ${eligible.length - batch.length} other eligible locks not submitted. Preserves evidence. No run or settings change.`,
  ] });
  await unchanged(ctx, detail);
  verify(await recoveryPages(ctx, item), page);
  const entries = batch.map(({ key, version }) => ({ key, version }));
  const requestId = crypto.randomUUID();
  const result = await ctx.io(() => api.resetApplicationRecovery(item.id, { revision: item.revision, requestId, entries, scopeCursor: page.scopeCursor }));
  ensure(result.requestId === requestId && result.reset + result.skipped.length === entries.length);
  const skipped = result.skipped.map(row => row.key);
  distinct(skipped);
  ensure(skipped.every(key => entries.some(entry => entry.key === key)));
  const after = await recoveryPages(ctx, item);
  for (const entry of entries) if (!skipped.includes(entry.key)) {
    ensure(!after.items.some(row => row.key === entry.key && row.version === entry.version));
  }
  return { reset: result.reset, skipped: skipped.length, notSubmitted: eligible.length - batch.length };
}

async function dispatch(ctx: Context, cmd: AdminCommand) {
  switch (cmd.action) {
    case 'admin.list': {
      const { action: _, ...filters } = cmd;
      const { items, cursor } = await ctx.io(() => api.listManagedOperators(filters));
      distinct(items.map(item => item.id));
      ensure(!cursor || /^[A-Za-z0-9_-]{1,128}$/.test(cursor));
      return { items: items.map(summary), cursor };
    }
    case 'admin.options': {
      const choices = await ctx.io(() => api.getManagementChoices());
      return { canRegister: choices.canRegister === true, allowGroups: choices.allowGroups === true,
        capabilities: publicCapabilities(choices.ceiling.capabilities) };
    }
    case 'admin.access': case 'admin.setAccess': return access(ctx, cmd);
    case 'admin.register': return register(ctx, cmd);
    case 'admin.submissions': case 'admin.review': return submissions(ctx, cmd);
  }
  const detail = await load(ctx, cmd.operatorId);
  if (cmd.action === 'admin.detail') return details(detail);
  if ('installationId' in cmd) {
    const current = shared(detail);
    const item = one(current.installations, cmd.installationId);
    ensure(item.revision === cmd.revision);
    const release = item.releaseId ? one(current.releases, item.releaseId) : undefined;
    if (cmd.action === 'admin.recoveryPreview' || cmd.action === 'admin.recoveryReset') return recovery(ctx, cmd, current, item, release);
    return changeInstallation(ctx, cmd, current, item, release);
  }
  const { operatorId, revision } = cmd;
  ensure(detail.operator.revision === revision);
  switch (cmd.action) {
    case 'admin.assessUpdate': return assessUpdate(ctx, cmd, detail);
    case 'admin.publish': case 'admin.withdraw': return publish(ctx, cmd, detail);
    case 'admin.rename': {
      const controlsRevision = detail.catalog?.controlsRevision;
      const { displayName } = cmd;
      ensure(controlsRevision && displayName !== detail.operator.displayName);
      await ctx.ask({ title: 'Rename this Operator in the Catalog?', confirm: 'Save name', facts: [
        ...targetFacts(detail), fact('New display name', displayName), 'Changes the label for every version, not package identity, access or copy names.',
      ] });
      const saved = await ctx.io(() => api.setCatalogDisplayName(operatorId, { revision, controlsRevision, displayName }));
      ensure(saved.revision === revision + 1);
      const after = await load(ctx, operatorId);
      ensure(after.operator.revision === saved.revision && after.operator.displayName === displayName && after.catalog?.controlsRevision === controlsRevision);
      return { operatorId, revision: saved.revision };
    }
    case 'admin.createInstallation': return createInstallation(ctx, cmd, shared(detail));
    default: return changeOperator(ctx, cmd, shared(detail));
  }
}

export async function adminProposal(command: unknown, review: Review, signal: AbortSignal): Promise<unknown> {
  async function io<T>(request: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const result = await request();
    signal.throwIfAborted();
    return result;
  }
  async function ask(prompt: Prompt) {
    const answer = await io(() => review(prompt));
    if (answer === null) throw declined;
    const value = decision.parse(answer);
    ensure(!!prompt.credential === !!value.githubPat && !!prompt.audience === !!value.audience);
    return value;
  }
  try {
    signal.throwIfAborted();
    const result = await dispatch({ io, ask, signal }, parseAdminCommand(command));
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (error === declined) return { cancelled: true };
    // Fetch, parsing, abort reasons and review failures may include private data. Never relay their messages or causes.
    throw Error('Operator request not confirmed. Inspect current state before proposing another change.');
  }
}
