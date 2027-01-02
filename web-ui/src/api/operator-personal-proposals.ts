import { z } from 'zod';
import * as api from './operator-management';
import * as activity from './operator-activities';
import { reportedImpact, runOutcome } from '../lib/operator-outcome';
import { applicationWriteRepositories } from '../../../src/operators/application-configuration';
import type { ReviewOperator } from '../components/OperatorProposalReview';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const revision = z.number().int().positive().safe();
const name = z.string().trim().min(1).max(256).refine(value => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value));
const target = { id, revision };
const object = z.record(z.string().min(1).max(256), z.json());
const page = { cursor: id.optional() };
const commands = z.union([
  z.strictObject({ action: z.literal('catalog'), search: z.string().max(256).optional(), ...page }),
  z.strictObject({ action: z.literal('copies'), ...page }),
  z.strictObject({ action: z.literal('install'), releaseId: id, bundleDigest: z.string().regex(/^[a-f0-9]{64}$/), version: name,
    replace: z.strictObject(target).optional() }),
  z.strictObject({ action: z.literal('github'), repositoryUrl: z.string().regex(/^https:\/\/github\.com\/[a-z\d][a-z\d-]{0,38}\/[a-z\d_][a-z\d_.-]{0,99}$/i), name: name.optional() }),
  z.strictObject({ action: z.literal('local'), name: name.optional() }),
  z.strictObject({ action: z.literal('rename'), ...target, name }),
  z.strictObject({ action: z.literal('configure'), ...target, configuration: object }),
  z.strictObject({ action: z.literal('run'), ...target, invocation: object }),
  z.strictObject({ action: z.literal('submit'), ...target, description: z.string().trim().min(1).max(4096), latest: z.boolean().optional() }),
  z.strictObject({ action: z.enum(['inspect', 'enable', 'disable', 'remove', 'schedule', 'unschedule', 'submission']), ...target }),
  z.strictObject({ action: z.literal('runs'), ...page }),
  z.strictObject({ action: z.enum(['result', 'diagnose', 'stop', 'continue']), activityId: id }),
]);
const cancelled = { cancelled: true };
function check(condition: unknown): asserts condition {
  if (!condition) throw Error('Review current Operator state');
}
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const sensitive = /^(?:__proto__|constructor|prototype)$|password|credential|secret|token|api[_-]?key|authorization|cookie|githubpat/i;

// A change is a patch of declared scalar fields. Neither unrelated settings nor an entire saved object go to chat.
function applySettings(schema: unknown, original: unknown, patch: unknown): Record<string, unknown> {
  check(record(schema) && record(schema.properties) && record(patch) && Object.keys(patch).length);
  const updated = record(original) ? { ...original } : {};
  for (const [key, value] of Object.entries(patch)) {
    check(!sensitive.test(key) && Object.hasOwn(schema.properties, key));
    const field = schema.properties[key];
    check(record(field));
    if (record(value)) updated[key] = applySettings(field, updated[key], value);
    else {
      check(['number', 'boolean', 'string'].includes(typeof value) && (field.type === typeof value
        || field.type === 'integer' && Number.isSafeInteger(value)));
      updated[key] = value;
    }
  }
  return updated;
}
function matches(actual: unknown, expected: unknown): boolean {
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((value, i) => matches(actual[i], value));
  return record(expected) ? record(actual) && Object.keys(actual).length === Object.keys(expected).length
    && Object.entries(expected).every(([key, value]) => Object.hasOwn(actual, key) && matches(actual[key], value)) : actual === expected;
}
function copySummary(item: api.InstalledOperator) {
  const { id, operatorId, installationName, name, revision, version, origin, repositoryUrl, trust, enabled, approved, canInvoke,
    restriction, automaticRuns, automaticRunStatus, repetitionIntervalSeconds, submissionStatus, requestedCapabilities } = item;
  return { id, operatorId, installationName, name, revision, version, origin, repositoryUrl, trust, enabled, approved, canInvoke,
    restriction, automaticRuns, automaticRunStatus, repetitionIntervalSeconds, submissionStatus, requestedCapabilities };
}
const runSummary = ({ activityId, operatorId, operatorName, version, executionStatus, cleanupStatus, collectionStatus, resultSummary, updatedAt }: activity.OperatorActivitySummary) =>
  ({ activityId, operatorId, operatorName, version, executionStatus, cleanupStatus, collectionStatus, resultSummary, updatedAt });

export async function personalProposal(command: unknown, review: ReviewOperator, signal: AbortSignal): Promise<unknown> {
  const input = commands.parse(command);
  signal.throwIfAborted();
  async function confirm(title: string, facts: string[], confirm: string, destructive = false) {
    signal.throwIfAborted();
    const decision = await review({ title, facts, confirm, destructive });
    signal.throwIfAborted();
    return !!decision;
  }
  // Personal inventory is paged; the separate focus projection is Catalog-only.
  async function find(copyId: string) {
    let cursor: string | null = null;
    const seen = new Set<string>();
    do {
      signal.throwIfAborted();
      const page = await api.listOperatorInstallations(cursor);
      const item = page.items.find(entry => entry.id === copyId);
      if (item) return item;
      cursor = page.cursor;
      if (cursor) { check(!seen.has(cursor)); seen.add(cursor); }
    } while (cursor);
    throw Error('Installation unavailable');
  }
  if (input.action === 'copies') {
    const page = await api.listOperatorInstallations(input.cursor);
    return { ...page, items: page.items.map(copySummary) };
  }
  if (input.action === 'catalog') return api.listPublishedReleases(input.search ?? '', input.cursor ?? null, null);
  if (input.action === 'install') {
    const page = await api.listPublishedReleases('', null, input.releaseId);
    const release = page.items.find(item => item.releaseId === input.releaseId);
    check(release && release.version === input.version && release.bundleDigest === input.bundleDigest);
    const { installed, revision, controlsRevision, publicationRevision, operatorId } = release;
    if (installed?.releaseId === release.releaseId) {
      const existing = await find(installed.id);
      check(existing.operatorId === operatorId && existing.origin === 'catalog' && existing.revision === installed.revision && existing.version === release.version);
      return copySummary(existing);
    }
    check(installed ? input.replace?.id === installed.id && input.replace.revision === installed.revision : !input.replace);
    const facts = [`${release.name} · ${release.version} · Catalog`, release.repositoryUrl, `Build: ${release.bundleDigest}`,
      `Permissions: ${release.permissions.join(', ') || 'None'}`, `Destinations: ${release.destinations.join(', ') || 'None'}`,
      `Setup: ${release.setup.join(', ') || 'None'}`, 'The copy will be disabled. No runs or schedules will start.'];
    if (installed) facts.push(`Replace ${installed.id} · ${installed.version}. Previous permissions: ${installed.permissions.join(', ') || 'None'}.`);
    if (!await confirm(installed ? 'Replace Catalog version?' : 'Install from the Catalog?', facts, installed ? 'Replace version' : 'Install', !!installed)) return cancelled;
    const saved = await api.activateCatalogRelease(release.releaseId, { operatorId, revision, controlsRevision, publicationRevision,
      ...(installed && { replace: { id: installed.id, revision: installed.revision, reviewed: true as const } }) });
    check(saved.revision === (installed?.revision ?? 0) + 1 && (!installed || saved.id === installed.id));
    const item = await find(saved.id);
    check(item.origin === 'catalog' && item.operatorId === operatorId && item.version === release.version && item.revision === saved.revision && !item.enabled);
    return copySummary(item);
  }
  if (input.action === 'github' || input.action === 'local') {
    const local = input.action === 'local';
    const page = await api.listOperatorInstallations();
    check(local ? page.canImportLocal : page.canImportGithub);
    signal.throwIfAborted();
    const decision = await review({ title: 'Install a disabled private copy?', files: local, confirm: 'Install privately',
      facts: [local ? 'Select one ZIP or the three package files. Local build · publisher not verified.' : `Newest verified GitHub release · ${input.repositoryUrl}`,
        `Name: ${input.name ?? 'Use package name'}`, 'No publication, activation, schedule or run.'] });
    signal.throwIfAborted();
    if (!decision) return cancelled;
    if (local) check(decision.files?.length);
    const saved = local ? await api.installPrivatePackage(decision.files!, signal, input.name)
      : await api.importPrivateGithub(input.repositoryUrl, signal, input.name);
    const item = await find(saved.id);
    check(item.origin === 'private' && !item.enabled && item.version === saved.version && (!input.name || item.installationName === input.name)
      && (local ? item.trust === 'local-build' : item.repositoryUrl?.toLowerCase() === input.repositoryUrl.toLowerCase()));
    return copySummary(item);
  }
  if (input.action === 'runs') {
    const { items, nextCursor } = await activity.listOperatorActivities(input.cursor);
    return { items: items.map(runSummary), cursor: nextCursor };
  }
  if ('activityId' in input) {
    const { activityId } = input;
    if (input.action === 'diagnose') {
      const { diagnosis, capture } = await activity.getOperatorActivityDiagnostics(activityId);
      return { activityId, capture, state: diagnosis.state, cause: diagnosis.firstFailure?.code,
        settlement: diagnosis.settlement, unresolvedCount: diagnosis.unresolvedCount, login: diagnosis.authFailure?.reason };
    }
    const current = await api.getOwnedActivity(activityId);
    check(current.activityId === activityId);
    if (input.action === 'result') {
      const detail = await activity.getOperatorActivity(activityId);
      check(detail.activityId === activityId);
      const impact = reportedImpact(detail);
      return { ...runSummary(detail), outcome: runOutcome(detail, impact), impact };
    }
    const stop = input.action === 'stop';
    if (!await confirm(stop ? 'Stop this run?' : 'Continue this run?', [activityId, current.operatorName ?? current.operatorId,
      current.executionStatus, stop ? 'Effects already sent may finish.' : 'The existing run may perform external actions.'], stop ? 'Stop run' : 'Continue run', true)) return cancelled;
    if (stop) await api.cancelOwnedActivity(activityId); else await api.continueOwnedActivity(activityId);
    signal.throwIfAborted();
    const saved = await api.getOwnedActivity(activityId);
    check(saved.activityId === activityId);
    return runSummary(saved);
  }
  const item = await find(input.id);
  check(item.revision === input.revision && item.origin);
  const facts = [`${item.installationName} · ${item.origin} · ${item.id}`, `${item.name} · ${item.version ?? 'Version unavailable'}`,
    ...(item.repositoryUrl ? [item.repositoryUrl] : []), `Permissions: ${item.requestedCapabilities?.join(', ') || 'None'}`];
  const refresh = async (revision: number) => {
    const saved = await find(item.id);
    check(saved.revision === revision && saved.origin === item.origin && saved.operatorId === item.operatorId && saved.version === item.version);
    return saved;
  };
  if (input.action === 'inspect') {
    const preview = item.enabled && item.canInvoke ? await api.getInstallationActivityPreview(item.id) : undefined;
    if (preview) check(preview.revision === item.revision || item.origin === 'shared' && preview.revision === undefined);
    return { ...copySummary(item), application: item.application, invocation: preview?.inputSchema, configuredRepository: preview?.configuredRepository };
  }
  if (input.action === 'run') {
    check(item.enabled && item.approved && item.canInvoke && !item.restriction);
    const preview = await api.getInstallationActivityPreview(item.id);
    check(preview.revision === item.revision || item.origin === 'shared' && preview.revision === undefined);
    check(!preview.application?.githubWriteRepositoriesPath || preview.configuredRepository);
    if (preview.configuredRepository) facts.push(`Work repository: ${preview.configuredRepository}`);
    facts.push(preview.description ?? preview.name, `Input: ${JSON.stringify(input.invocation)}`, 'One real run. External actions may include writes. Scheduling is unchanged.');
    if (!await confirm('Start a manual run?', facts, 'Start one run', true)) return cancelled;
    const { activityId, startCapability } = await api.prepareInstallationActivity(item.id, input.invocation, preview.revision);
    try {
      signal.throwIfAborted();
      await api.startInstallationActivity(activityId, startCapability);
      const run = await api.getOwnedActivity(activityId);
      check(run.activityId === activityId);
      return runSummary(run);
    } catch { return { activityId, unconfirmed: true }; }
  }
  check(item.origin !== 'shared');
  if (input.action === 'submit' || input.action === 'submission') {
    check(item.origin === 'private' && item.submissionStatus);
    const draft = await api.getPrivateSubmission(item.id);
    check(draft.revision === item.revision && draft.status === item.submissionStatus);
    const { releaseId, revision, controlsRevision, submissionRevision } = draft;
    const pin = { releaseId, revision, controlsRevision, submissionRevision };
    if (input.action === 'submission') return { ...pin, status: draft.status, published: draft.published, version: draft.version, valid: draft.valid };
    check(input.latest ? draft.source === 'github-release' && ['approved', 'changes'].includes(draft.status) : ['draft', 'changes'].includes(draft.status));
    const candidate = input.latest ? (await api.checkGithubSubmission(item.id, pin)).candidate : null;
    if (input.latest && !candidate) return { newerRelease: false };
    const selected = candidate ?? draft;
    facts.push(`Submit ${selected.version} · ${selected.bundleDigest}`, selected.permissions.join(', '), selected.destinations.join(', '), input.description,
      'Share the build and description for review. Your copy, settings and history stay private. This does not publish.');
    if (!await confirm('Submit to Catalog review?', facts, 'Submit for review')) return cancelled;
    if (candidate) await api.submitGithubSubmission(item.id, { ...pin, fingerprint: candidate.fingerprint, description: input.description });
    else await api.submitPrivateRelease(item.id, { ...pin, description: input.description, bundleDigest: draft.bundleDigest, manifestDigest: draft.manifestDigest });
    const saved = await api.getPrivateSubmission(item.id);
    check(saved.status === 'pending' && saved.bundleDigest === selected.bundleDigest && saved.manifestDigest === selected.manifestDigest);
    return { status: saved.status, version: saved.version, published: saved.published };
  }
  if (input.action === 'remove') {
    facts.push('Stop future triggers and remove this copy and its settings. Keep run history, source, Catalog releases and other copies.');
    if (!await confirm('Remove this copy?', facts, 'Confirm removal', true)) return cancelled;
    return api.removePersonalInstallation(item);
  }
  if (input.action === 'rename') {
    check(item.origin === 'private' && input.name !== item.installationName);
    if (!await confirm('Rename your private copy?', [...facts, `New name: ${input.name}`, 'Runs and settings stay unchanged.'], 'Save name')) return cancelled;
    await api.renamePersonalInstallation(item, input.name);
    const saved = await refresh(item.revision);
    check(saved.installationName === input.name && saved.enabled === item.enabled);
    return copySummary(saved);
  }
  if (input.action === 'configure') {
    const prior = await api.getPersonalSettings(item.id);
    check(prior.revision === item.revision);
    const updated = applySettings(item.application?.configurationSchema, prior.configuration, input.configuration);
    if (matches(updated, prior.configuration)) return copySummary(item);
    if (item.application?.githubWriteRepositoriesPath) {
      const repositories = applicationWriteRepositories(item.application, updated);
      check(repositories.length);
      facts.push(`GitHub write scope: ${repositories.join(', ')}`);
    }
    facts.push(`Changes: ${JSON.stringify(input.configuration)}`, 'Saving disables the copy. No schedule or run starts.');
    if (!await confirm('Save Operator settings?', facts, 'Save and disable')) return cancelled;
    const saved = await api.savePersonalSettings(item.id, item.revision, updated);
    check(saved.revision === item.revision + 1 && !saved.enabled);
    const settings = await api.getPersonalSettings(item.id);
    check(settings.revision === saved.revision && matches(settings.configuration, updated));
    const copy = await refresh(saved.revision);
    check(!copy.enabled);
    return copySummary(copy);
  }
  if (input.action === 'schedule' || input.action === 'unschedule') {
    const start = input.action === 'schedule';
    check(item.canActivateAutomaticRuns && item.automaticRuns && item.repetitionIntervalSeconds && item.enabled && item.automaticRunStatus
      && item.automaticRunStatus !== 'unconfirmed' && (item.automaticRunStatus === 'active') !== start);
    if (start) {
      const preview = await api.getInstallationActivityPreview(item.id);
      check(preview.revision === item.revision && (!preview.application?.githubWriteRepositoriesPath || preview.configuredRepository));
      if (preview.configuredRepository) facts.push(`Work repository: ${preview.configuredRepository}`);
    }
    facts.push(start ? `Allow recurring actions every ${item.repetitionIntervalSeconds} seconds under your account.` : 'Manual runs stay enabled. In-flight work may finish.');
    if (!await confirm(start ? 'Activate automatic runs?' : 'Stop automatic runs?', facts, start ? 'Activate schedule' : 'Stop schedule', true)) return cancelled;
    const pin = { installationId: item.id, revision: item.revision };
    if (start) await activity.activateApplicationRuns(pin); else await activity.deactivateApplicationRuns(pin);
    const saved = await refresh(item.revision + (start ? 0 : 1));
    check(saved.automaticRunStatus === (start ? 'active' : 'inactive'));
    return copySummary(saved);
  }
  check(input.action === 'enable' || input.action === 'disable');
  const enable = input.action === 'enable';
  if (item.enabled === enable) return copySummary(item);
  if (enable) check(item.approved && !item.restriction);
  facts.push(enable ? 'Enable manual runs only. No run or schedule will start.' : 'Stop future manual and automatic runs. In-flight work may finish.');
  if (!await confirm(enable ? 'Enable this copy?' : 'Disable this copy?', facts, enable ? 'Enable' : 'Disable')) return cancelled;
  const changed = await api.enablePersonalInstallation(item.id, item.revision, enable);
  check(changed.revision === item.revision + 1 && changed.enabled === enable);
  const saved = await refresh(changed.revision);
  check(saved.enabled === enable && saved.automaticRunStatus !== 'active');
  return copySummary(saved);
}
