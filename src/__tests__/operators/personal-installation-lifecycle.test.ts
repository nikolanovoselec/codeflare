/// <reference types="@cloudflare/vitest-plugin/types" />
import { env, runInDurableObject } from 'cloudflare:test';
import { zipSync } from 'fflate';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { compileOperatorPackage } from '../../../scripts/operator-package/compiler.mjs';
import { AppError } from '../../lib/error-types';
import { requireOperatorPrincipal } from '../../lib/operator-identity';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import type { RuntimeApplicationStateBinding } from '../../operators/application-workflow';
import { operatorOwnerKey, type OperatorBrowserSummary } from '../../operators/browser-activity';
import { OperatorRegistry, type ManagementInstallation, type OperatorRegistryResult } from '../../operators/registry';
import activities from '../../routes/operator-activities';
import type { Env } from '../../types';
import { createMockKV } from '../helpers/mock-kv';
import { releaseBriefPackage } from './fixtures/release-brief';

const everyone = { mode: 'everyone' as const, users: [], groups: [] };
const nobody = { ...everyone, mode: 'nobody' as const };
const limits = { inference: true, githubRead: true, githubWrite: true, httpHosts: [], portalTools: [], r2: false, automatic: true };
const compiler = 'c'.repeat(40);
const controls = { revision: 0, managers: nobody, localCompilerCommit: compiler,
  ceiling: { capabilities: ['fetch', 'inference'], resourceProfileIds: [] }, capabilityLimits: { private: limits, curated: limits },
  permissions: { use: everyone, createPrivate: everyone, schedule: everyone, manageShared: nobody } };
const configuration = { project: { destination: 'acme/current' }, repository: 'private/do-not-project', automatic: true, every: 900 };
const base = '/api/operator-activities';
const copyPath = (id: string) => `/installations/${id}`;
const removal = ({ name, revision }: ManagementInstallation) => ({ confirmed: true, revision, expectedName: name });
function value<T>(result: OperatorRegistryResult<T>): T {
  if (!result.ok) throw new Error(`Fixture failed: ${result.reason}`);
  return result.value;
}

// A real compiler-verified package. The saved selector deliberately has neither the historical path nor input key.
async function archive(target = true, id = 'selection-tool', defaultTarget?: string) {
  const { manifest, bundle, provenance } = releaseBriefPackage();
  const destination = manifest.inputSchema.properties.repository;
  const { files } = await compileOperatorPackage({ bundle,
    provenance: { origin: 'local', sourceCommit: provenance.sourceCommit, compilerCommit: compiler },
    manifest: { ...manifest, id, inputSchema: { type: 'object', properties: { destination, note: { type: 'string' } } },
      application: { ...manifest.application, ...(target && { githubWriteRepositoriesPath: '/project/destination' }),
        configurationSchema: { type: 'object', properties: { ...manifest.application.configurationSchema.properties,
          project: { type: 'object', properties: { destination: { ...destination, ...(defaultTarget && { default: defaultTarget }) } } } } } } } });
  return zipSync(Object.fromEntries(files));
}

// Signed onboarding identity, real HTTP routes, Registry storage, admission and schedule. No remote services or drives.
async function fixture(test: (context: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => {
    try { await test(await setup(state)); }
    finally { await state.storage.deleteAlarm(); }
  });
}
async function setup(state: DurableObjectState) {
  const email = 'owner@example.test';
  const kv = createMockKV();
  kv._set(`user:${email}`, { subscriptionTier: 'standard', role: 'user', onboardingComplete: true });
  const bindings = { ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'onboarding-route-fixture',
    KV: kv, ENCRYPTION_KEY: btoa('k'.repeat(32)), OPERATOR_ACTIVITY: {},
    CONTAINER: { idFromName: (id: string) => id, get: () => ({ claimBucketOwner: async () => 'owned' }) } } as unknown as Env;
  const reopen = () => new OperatorRegistry(state, bindings);
  const registry = reopen();
  Object.assign(bindings, { OPERATOR_REGISTRY: { getByName: () => registry } });
  const app = new Hono<{ Bindings: Env }>();
  app.route(base, activities);
  app.onError((error, c) => {
    if (error instanceof AppError) return c.json({ code: error.code }, error.statusCode as 403);
    throw error;
  });
  const session = async (sub: string) => `codeflare_session=${await signSessionJWT({ email, sub, ghLogin: 'owner', aud: SESSION_JWT_AUD }, bindings.OAUTH_JWT_SECRET!)}`;
  const cookie = await session('123');
  const otherCookie = await session('456');
  const { human } = await requireOperatorPrincipal(new Request('https://app.example.test/', { headers: { cookie } }), bindings);
  const ownerKey = await operatorOwnerKey(human);
  const actor = { email, expiresAt: human.expiresAt * 1000 };
  value(await registry.setManagementControls(controls, actor));
  const request = (path: string, body?: unknown, options: { foreign?: boolean; csrf?: boolean; name?: string } = {}) =>
    app.request(`${base}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: {
      cookie: options.foreign ? otherCookie : cookie, 'content-type': body instanceof Uint8Array ? 'application/zip' : 'application/json',
      ...(options.csrf !== false && { 'x-requested-with': 'XMLHttpRequest' }),
      ...(options.name !== undefined && { 'x-operator-installation-name': encodeURIComponent(options.name) }),
    }, body: body instanceof Uint8Array ? body.slice() : JSON.stringify(body) }, bindings);
  const upload = async (bytes: Uint8Array, name?: string) => {
    const response = await request('/packages', bytes, { name });
    expect(response.status).toBe(201);
    const result = await response.json() as { id: string; name: string };
    return value(await registry.getManagementInstallation(result.id, ownerKey));
  };
  const inventory = async () => {
    const response = await request('/installations');
    expect(response.status).toBe(200);
    return (await response.json() as { items: Array<Record<string, unknown>> }).items;
  };
  const enable = async (copy: ManagementInstallation, settings: object = configuration) => {
    const selected = value(await registry.resolveManagementConfiguration(copy.id, ownerKey));
    const authority = { operatorRevision: selected.operator.revision, controlsRevision: 1, expiresAt: actor.expiresAt };
    const configured = value(await registry.configurePersonalInstallation(copy.id, human, copy.revision, JSON.stringify(settings), authority));
    // Setup checks that require external connections are not the subject of these tests.
    return value(await registry.setManagementInstallationEnabled(copy.id, true, configured.revision, authority, ownerKey));
  };
  const schedule = async (copy: ManagementInstallation) => {
    expect((await request('/automatic/activation', { installationId: copy.id, revision: copy.revision })).status).toBe(202);
    expect(await registry.applicationScheduleStatus(copy.id, ownerKey)).toBe('active');
    const due = await state.storage.getAlarm();
    expect(due).not.toBeNull();
    return due;
  };
  const admit = async (copy: ManagementInstallation, activityId: string) => {
    const { operator, release } = value(await registry.resolveManagementExecution(copy.id, ownerKey));
    const admission = { installationId: copy.id, activityId, expectedInstallationRevision: copy.revision,
      expectedOperatorRevision: operator.revision, expectedControlsRevision: 1, intentDigest: 'a'.repeat(64), deadline: Date.now() + 60_000 };
    const receipt = value(await registry.admitManagement(admission, ownerKey));
    const summary: OperatorBrowserSummary = { activityId, operatorId: copy.operatorId, executionStatus: 'running', cleanupStatus: 'pending',
      collectionStatus: 'unavailable', attention: false, sessionId: null, source: null, updatedAt: Date.now() };
    await registry.upsertOwnedActivity(ownerKey, summary);
    const binding: RuntimeApplicationStateBinding = { principal: 'operator', sourceId: String(operator.repositoryId), sourceRepositoryId: operator.repositoryId,
      installationId: copy.id, activityId, intentDigest: admission.intentDigest, deadline: admission.deadline, generation: 1, ownerKey, human,
      operatorId: copy.operatorId, releaseId: release.id, bundleDigest: release.bundleDigest, installationRevision: copy.revision,
      operatorRevision: operator.revision, controlsRevision: 1, deliveryToken: `delivery-${activityId}` };
    return { admission, receipt, summary, binding };
  };
  const submit = async (copy: ManagementInstallation) => {
    const draft = await registry.privateSubmission(copy.id, human);
    if (!draft) throw new Error('Missing private draft');
    const command = { installationId: copy.id, releaseId: draft.releaseId, revision: copy.revision, controlsRevision: 1,
      submissionRevision: 0, description: 'Report changes.', bundleDigest: draft.bundleDigest, manifestDigest: draft.manifestDigest };
    value(await registry.submitPrivateRelease(command, human));
    return command;
  };
  const published = async (copy: ManagementInstallation) => {
    await submit(copy);
    const admin = { platformAdmin: true, human: { ...human, email: 'admin@example.test', subject: 'github:789' } };
    const item = (await registry.listSubmissions(null, admin))!.items[0];
    const pin = { controlsRevision: 1, bundleDigest: item.bundleDigest, manifestDigest: item.manifestDigest };
    value(await registry.reviewSubmission({ ...pin, id: item.id, revision: item.revision, decision: 'approve' }, admin));
    const publication = value(await registry.setCatalogPublication(item.operatorId, { ...pin, releaseId: item.id,
      revision: item.operatorRevision, publicationRevision: 0, audience: everyone }, admin));
    return { operatorId: item.operatorId, releaseId: item.id, revision: item.operatorRevision, controlsRevision: 1,
      publicationRevision: publication.revision };
  };
  return { registry, reopen, storage: state.storage, ownerKey, human, actor, request, upload, inventory, enable, schedule, admit, submit, published };
}

const read = { operation: 'read', keys: ['checkpoint', 'claim'] };
const claim = { operation: 'compare-exchange', expected: read.keys.map(key => ({ key, version: null })),
  writes: [{ key: 'checkpoint', value: 'private progress' }, { key: 'claim', value: 'protected evidence', coordination: 'held' }] };

describe('Personal installation lifecycle', () => {
  it.each([true, false])('REQ-OPERATOR-058/099: preview exposes only the current manifest-selected target (selector=%s)', target => fixture(async f => {
    const copy = await f.enable(await f.upload(await archive(target)));
    const path = `${copyPath(copy.id)}/preview`;
    const response = await f.request(path);
    expect(response.status).toBe(200);
    const preview = await response.json();
    expect(preview).toMatchObject({ revision: copy.revision, inputSchema: { properties: { destination: { type: 'string' }, note: { type: 'string' } } } });
    if (target) expect(preview).toMatchObject({ configuredRepository: 'acme/current' });
    else expect(preview).not.toHaveProperty('configuredRepository');
    expect(JSON.stringify(preview)).not.toContain('private/do-not-project');
    expect((await f.request(path, undefined, { foreign: true })).status).toBe(404);
    expect(await f.registry.listOwnedActivities(f.ownerKey)).toEqual([]);
    expect(await f.storage.getAlarm()).toBeNull();
  }));

  it('REQ-OPERATOR-058: a missing saved target cannot fall back to a package default or another setting', () => fixture(async f => {
    const bytes = await archive(true, 'defaulted-tool', 'not/saved');
    const copy = await f.enable(await f.upload(bytes), { repository: 'private/do-not-project' });
    const response = await f.request(`${copyPath(copy.id)}/preview`);
    expect(response.status).toBe(409);
    expect(await f.registry.listOwnedActivities(f.ownerKey)).toEqual([]);
    expect(await f.storage.getAlarm()).toBeNull();
  }));

  it('REQ-OPERATOR-233: private names are owner-local labels, never a package identity or a duplicate-import bypass', () => fixture(async f => {
    const bytes = await archive();
    const copy = await f.upload(bytes, '  Nightly · QA  ');
    expect(copy).toMatchObject({ name: 'Nightly · QA', enabled: false, revision: 1, configurationJson: '{}' });
    expect(await f.inventory()).toMatchObject([{ id: copy.id, submissionStatus: 'draft', installationName: 'Nightly · QA', name: 'Release brief', origin: 'private' }]);
    expect(await f.registry.privateSubmission(copy.id, f.human)).toMatchObject({ name: 'Release brief', status: 'draft' });
    expect((await f.request('/packages', bytes, { name: 'Other name' })).status).toBe(409);
    const otherBytes = await archive(true, 'another-tool');
    expect((await f.request('/packages', otherBytes, { name: 'nightly · qa' })).status).toBe(409);
    expect((await f.request('/packages', bytes, { name: 'Nightly · QA', foreign: true })).status).toBe(201);
    expect(await f.inventory()).toHaveLength(1);
    expect(await f.storage.getAlarm()).toBeNull();
  }));

  it('REQ-OPERATOR-233: invalid upload labels and a conflicting rename leave both private pins untouched', () => fixture(async f => {
    const bytes = await archive();
    for (const name of ['', ' ', 'x'.repeat(257), 'line\nbreak', 'tab\t']) {
      expect((await f.request('/packages', bytes, { name })).status).toBe(400);
    }
    const first = await f.upload(bytes, 'Équipe');
    const second = await f.upload(await archive(true, 'another-tool'), 'Other');
    expect((await f.request(`${copyPath(second.id)}/rename`, { revision: second.revision,
      expectedName: second.name, installationName: 'équipe' })).status).toBe(409);
    expect(value(await f.registry.getManagementInstallation(first.id, f.ownerKey))).toEqual(first);
    expect(value(await f.registry.getManagementInstallation(second.id, f.ownerKey))).toEqual(second);
  }));

  it('REQ-OPERATOR-233: GitHub accepts the same bounded label without bypassing the required owner connection', () => fixture(async f => {
    const repositoryUrl = 'https://github.com/acme/brief';
    for (const installationName of [' ', 'x'.repeat(257), 'line\nbreak']) {
      expect((await f.request('/packages/github', { repositoryUrl, installationName })).status).toBe(400);
    }
    const response = await f.request('/packages/github', { repositoryUrl, installationName: 'Nightly · QA' });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'OPERATOR_GITHUB_READ_REQUIRED' });
    expect(await f.inventory()).toEqual([]);
  }));

  it('REQ-OPERATOR-233/239/240: a name-only change preserves the active pin, consent deadline, configuration audit and outstanding work', () => fixture(async f => {
    const copy = await f.enable(await f.upload(await archive()));
    const { binding, receipt, summary } = await f.admit(copy, 'in-flight');
    expect(await f.registry.applyApplicationState(binding, claim)).toEqual({ status: 'committed' });
    const due = await f.schedule(copy);
    const path = `${copyPath(copy.id)}/rename`;
    const command = { revision: copy.revision, expectedName: copy.name, installationName: 'Nightly' };
    const response = await f.request(path, command);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: copy.id, revision: copy.revision, installationName: 'Nightly' });
    expect((await f.request(path, { ...command, installationName: 'Stale' })).status).toBe(409);
    const reopened = f.reopen();
    expect(value(await reopened.resolveManagementExecution(copy.id, f.ownerKey)).installation).toEqual({ ...copy, name: 'Nightly' });
    expect(await reopened.applicationScheduleStatus(copy.id, f.ownerKey)).toBe('active');
    expect(await f.storage.getAlarm()).toBe(due);
    expect(await reopened.getManagementConfigurationHistory(copy.id, copy.revision, f.ownerKey)).toEqual(copy);
    expect(await reopened.getManagementAdmission(summary.activityId, f.ownerKey)).toEqual(receipt);
    expect(await reopened.listOwnedActivities(f.ownerKey)).toEqual([summary]);
    expect(await reopened.applyApplicationState(binding, read)).toMatchObject({ entries: [
      { status: 'value', value: 'private progress' }, { status: 'value', value: 'protected evidence' }] });
  }));

  it('REQ-OPERATOR-043/045: name and removal need owner, CSRF, exact revision and label, and explicit removal confirmation', () => fixture(async f => {
    const copy = await f.upload(await archive());
    const path = copyPath(copy.id);
    const rename = { revision: 1, expectedName: copy.name, installationName: 'Updated' };
    for (const [action, command] of [['rename', rename], ['remove', removal(copy)]] as const) {
      const endpoint = `${path}/${action}`;
      expect((await f.request(endpoint, command, { foreign: true })).status).toBe(404);
      expect((await f.request(endpoint, command, { csrf: false })).status).toBe(403);
      expect((await f.request(endpoint, { ...command, ownerKey: f.ownerKey })).status).toBe(400);
      expect((await f.request(endpoint, { ...command, revision: 2 })).status).toBe(409);
      expect((await f.request(endpoint, { ...command, expectedName: 'Old name' })).status).toBe(409);
    }
    for (const confirmed of [undefined, false, 'true']) {
      expect((await f.request(`${path}/remove`, { ...removal(copy), confirmed })).status).toBe(400);
    }
    for (const installationName of [' ', 'x'.repeat(257), 'line\nbreak']) {
      expect((await f.request(`${path}/rename`, { ...rename, installationName })).status).toBe(400);
    }
    expect(value(await f.registry.getManagementInstallation(copy.id, f.ownerKey))).toEqual(copy);
  }));

  it.each(['private', 'catalog'])('REQ-OPERATOR-011/226/240: disabling an active %s pin retires its alarm and fences protected work, preserving the admission', origin => fixture(async f => {
    const creator = await f.upload(await archive());
    const pin = origin === 'private' ? creator : value(await f.registry.createPersonalInstallation({ ...await f.published(creator), human: f.human }));
    const copy = await f.enable(pin);
    const { binding, admission, receipt } = await f.admit(copy, 'running');
    expect(await f.registry.applyApplicationState(binding, claim)).toEqual({ status: 'committed' });
    await f.schedule(copy);
    const response = await f.request(`${copyPath(copy.id)}/enable`, { revision: copy.revision, enabled: false });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ revision: copy.revision + 1, enabled: false });
    const reopened = f.reopen();
    expect(await f.storage.getAlarm()).toBeNull();
    expect(await reopened.applicationScheduleStatus(copy.id, f.ownerKey)).toBe('inactive');
    expect(await reopened.applyApplicationState(binding, read)).toMatchObject({ error: { code: 'application-state-denied' } });
    expect(await reopened.getManagementAdmission(admission.activityId, f.ownerKey)).toEqual(receipt);
    expect((await reopened.admitManagement({ ...admission, activityId: 'stale' }, f.ownerKey)).ok).toBe(false);
    expect(value(await reopened.getManagementInstallation(copy.id, f.ownerKey))).toEqual({ ...copy, revision: copy.revision + 1, enabled: false });
    const authority = { operatorRevision: admission.expectedOperatorRevision, controlsRevision: 1, expiresAt: f.actor.expiresAt };
    const resumed = value(await reopened.setManagementInstallationEnabled(copy.id, true, copy.revision + 1, authority, f.ownerKey));
    expect(resumed).toEqual({ ...copy, revision: copy.revision + 2 });
    expect(await reopened.applicationScheduleStatus(copy.id, f.ownerKey)).toBe('inactive');
    expect(await f.storage.getAlarm()).toBeNull();
  }));

  it('REQ-OPERATOR-043/240: a different copy’s work neither blocks removal nor loses its own alarm or execution authority', () => fixture(async f => {
    const creator = await f.upload(await archive());
    const card = await f.published(creator);
    const other = await f.enable(value(await f.registry.createPersonalInstallation({ ...card, human: f.human })));
    const selected = await f.enable(creator);
    const { binding } = await f.admit(other, 'survivor');
    const due = await f.schedule(other);
    await f.schedule(selected);
    expect((await f.request(`${copyPath(selected.id)}/remove`, removal(selected))).status).toBe(200);
    const reopened = f.reopen();
    expect(await reopened.applicationScheduleStatus(selected.id, f.ownerKey)).toBe('inactive');
    expect(await reopened.applicationScheduleStatus(other.id, f.ownerKey)).toBe('active');
    expect(await f.storage.getAlarm()).toBe(due);
    expect(await reopened.applyApplicationState(binding, claim)).toEqual({ status: 'committed' });
  }));

  it('REQ-OPERATOR-226/233: losing compiler approval cannot strand an enabled owner copy or allow re-enabling it', () => fixture(async f => {
    const copy = await f.enable(await f.upload(await archive()));
    value(await f.registry.setManagementControls({ ...controls, revision: 1, localCompilerCommit: null }, f.actor));
    const path = copyPath(copy.id);
    expect((await f.request(`${path}/enable`, { revision: copy.revision, enabled: false })).status).toBe(200);
    const disabled = value(await f.registry.getManagementInstallation(copy.id, f.ownerKey));
    expect(disabled.enabled).toBe(false);
    expect((await f.request(`${path}/enable`, { revision: disabled.revision, enabled: true })).ok).toBe(false);
    expect((await f.request(`${path}/remove`, removal(disabled))).status).toBe(200);
  }));

  it('REQ-OPERATOR-016/043: admission without an owner summary prevents removal even while the schedule is active', () => fixture(async f => {
    const copy = await f.enable(await f.upload(await archive()));
    const due = await f.schedule(copy);
    const { operator } = value(await f.registry.resolveManagementExecution(copy.id, f.ownerKey));
    const receipt = value(await f.registry.admitManagement({ installationId: copy.id, activityId: 'unreported',
      expectedInstallationRevision: copy.revision, expectedOperatorRevision: operator.revision, expectedControlsRevision: 1,
      intentDigest: 'a'.repeat(64), deadline: Date.now() + 60_000 }, f.ownerKey));
    const response = await f.request(`${copyPath(copy.id)}/remove`, removal(copy));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'OPERATOR_WORK_OUTSTANDING' });
    expect(await f.storage.getAlarm()).toBe(due);
    expect(await f.registry.getManagementAdmission('unreported', f.ownerKey)).toEqual(receipt);
    expect(value(await f.registry.getManagementInstallation(copy.id, f.ownerKey))).toEqual(copy);
  }));

  it('REQ-OPERATOR-016/239: unresolved work blocks removal even after disable; reimport cannot inherit private state or retake a coordinated claim', () => fixture(async f => {
    const bytes = await archive();
    const copy = await f.enable(await f.upload(bytes));
    const { binding, receipt, summary } = await f.admit(copy, 'original');
    expect(await f.registry.applyApplicationState(binding, claim)).toEqual({ status: 'committed' });
    const path = copyPath(copy.id);
    expect((await f.request(`${path}/enable`, { revision: copy.revision, enabled: false })).status).toBe(200);
    const disabled = value(await f.registry.getManagementInstallation(copy.id, f.ownerKey));
    for (const executionStatus of ['queued', 'running', 'waiting', 'cancel-requested', 'unknown'] as const) {
      await f.registry.upsertOwnedActivity(f.ownerKey, { ...summary, executionStatus });
      const blocked = await f.request(`${path}/remove`, removal(disabled));
      expect(blocked.status).toBe(409);
      expect(await blocked.json()).toMatchObject({ code: 'OPERATOR_WORK_OUTSTANDING' });
      expect(value(await f.registry.getManagementInstallation(copy.id, f.ownerKey))).toEqual(disabled);
    }
    const settled = { ...summary, executionStatus: 'completed', cleanupStatus: 'released', collectionStatus: 'consumed' } as const;
    await f.registry.upsertOwnedActivity(f.ownerKey, settled);
    expect((await f.request(`${path}/remove`, removal(disabled))).status).toBe(200);
    const fresh = await f.upload(bytes);
    expect(fresh.id).not.toBe(copy.id);
    expect(fresh).toMatchObject({ enabled: false, revision: 1, configurationJson: '{}' });
    const next = await f.admit(await f.enable(fresh), 'next');
    const reopened = f.reopen();
    expect(await reopened.getManagementAdmission(summary.activityId, f.ownerKey)).toEqual(receipt);
    expect(await reopened.getOwnedActivity(f.ownerKey, summary.activityId)).toEqual(settled);
    expect(await reopened.applyApplicationState(next.binding, read)).toMatchObject({ entries: [
      { key: 'checkpoint', status: 'absent' }, { key: 'claim', status: 'coordination', coordination: 'held' }] });
    expect(await reopened.applyApplicationState(next.binding, claim)).toEqual({ status: 'conflict' });
  }));

  it('REQ-OPERATOR-236: a pending review follows the immutable build through removal and cannot be submitted twice', () => fixture(async f => {
    const bytes = await archive();
    const copy = await f.upload(bytes);
    const send = await f.submit(copy);
    expect(await f.inventory()).toMatchObject([{ id: copy.id, submissionStatus: 'pending' }]);
    expect((await f.request(`${copyPath(copy.id)}/remove`, removal(copy))).status).toBe(200);
    const fresh = await f.upload(bytes);
    expect(await f.registry.privateSubmission(fresh.id, f.human)).toMatchObject({ status: 'pending', submissionRevision: 1 });
    expect((await f.registry.submitPrivateRelease({ ...send, installationId: fresh.id }, f.human)).ok).toBe(false);
    expect(await f.inventory()).toMatchObject([{ id: fresh.id, submissionStatus: 'pending' }]);
  }));

  it('REQ-OPERATOR-235/236: a creator who also activates the published release gets review status only on the private original', () => fixture(async f => {
    const creator = await f.upload(await archive());
    const card = await f.published(creator);
    const catalog = value(await f.registry.createPersonalInstallation({ ...card, human: f.human }));
    const items = await f.inventory();
    expect(items.find(item => item.id === creator.id)).toMatchObject({ origin: 'private', submissionStatus: 'approved' });
    const consumer = items.find(item => item.id === catalog.id);
    expect(consumer).toMatchObject({ origin: 'catalog' });
    expect(consumer).not.toHaveProperty('submissionStatus');
    expect((await f.request(`${copyPath(catalog.id)}/submission`)).status).toBe(404);
    const draft = (await f.registry.privateSubmission(creator.id, f.human))!;
    expect((await f.request(`${copyPath(catalog.id)}/submission`, { releaseId: draft.releaseId, revision: catalog.revision,
      controlsRevision: draft.controlsRevision, submissionRevision: 0, description: 'Report changes.',
      bundleDigest: draft.bundleDigest, manifestDigest: draft.manifestDigest })).status).toBe(404);
    expect((await f.request(`${copyPath(catalog.id)}/rename`, { revision: catalog.revision,
      expectedName: catalog.name, installationName: 'Other' })).status).toBe(404);
  }));

  it.each(['private', 'catalog'])('REQ-OPERATOR-043/235/240: confirmed %s removal retires only its timer and pin, preserving publication, the other copies and audit', origin => fixture(async f => {
    const bytes = await archive();
    const creator = await f.upload(bytes);
    const card = await f.published(creator);
    const catalog = value(await f.registry.createPersonalInstallation({ ...card, human: f.human }));
    const other = { ...f.human, subject: 'github:456' };
    const otherKey = await operatorOwnerKey(other);
    const separate = value(await f.registry.createPersonalInstallation({ ...card, human: other }));
    const kept = origin === 'private' ? catalog : creator;
    const copy = await f.enable(origin === 'private' ? creator : catalog);
    await f.schedule(copy);
    const path = copyPath(copy.id);
    const removed = await f.request(`${path}/remove`, removal(copy));
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ id: copy.id, removed: true });
    const reopened = f.reopen();
    expect(await f.storage.getAlarm()).toBeNull();
    expect(await f.inventory()).toMatchObject([{ id: kept.id }]);
    expect(value(await reopened.getManagementInstallation(kept.id, f.ownerKey))).toEqual(kept);
    expect(value(await reopened.getManagementInstallation(separate.id, otherKey))).toEqual(separate);
    expect(await reopened.getManagementConfigurationHistory(copy.id, copy.revision, f.ownerKey)).toEqual(copy);
    expect(await reopened.getManagementConfigurationHistory(copy.id, copy.revision, otherKey)).toBeNull();
    for (const view of ['settings', 'preview', 'submission']) expect((await f.request(`${path}/${view}`)).status).toBe(404);
    expect((await f.request(`${path}/enable`, { revision: copy.revision, enabled: true })).status).toBe(404);
    const published = await reopened.listPublishedReleases({ human: f.human, search: '', cursor: null, release: card.releaseId });
    expect(published).toMatchObject({ total: 1, items: [{ releaseId: card.releaseId, installed: origin === 'catalog' ? null : { id: catalog.id } }] });
    const fresh = origin === 'private' ? await f.upload(bytes, 'Fresh copy')
      : value(await reopened.createPersonalInstallation({ ...card, human: f.human }));
    expect(fresh.id).not.toBe(copy.id);
    expect(fresh).toMatchObject({ revision: 1, enabled: false, configurationJson: '{}' });
    expect((await f.request(`${path}/remove`, removal(copy))).status).toBe(404);
    expect(value(await reopened.getManagementInstallation(fresh.id, f.ownerKey))).toEqual(fresh);
    expect(await f.storage.getAlarm()).toBeNull();
  }));
});
