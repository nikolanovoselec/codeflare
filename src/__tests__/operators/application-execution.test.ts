/// <reference types="@cloudflare/vitest-plugin/types" />
import { FlueApiError } from '@flue/runtime';
import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { decryptFromKV, getOrImportKey } from '../../lib/kv-crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env, reset, runInDurableObject } from 'cloudflare:test';
import { OperatorActivity, OperatorDispatcherCapability, createOperatorIntentDigest } from '../../operators/activity';
import { OperatorRegistry, type ManagementAdmissionReceipt, type ManagementExecutionSelection } from '../../operators/registry';
import { createOperatorExecutionContext } from '../../operators/execution-context';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { receiptCorrelation } from '../../operators/dispatcher-public-diagnostics';
import { createMockKV } from '../helpers/mock-kv';
import type { ApplicationExecutionAuthority, RuntimeApplicationStateBinding } from '../../operators/application-workflow';
import { parseOperatorManifest } from '../../operators/distribution';
import type { OperatorLoaderBinding } from '../../operators/loader';
import * as assessments from '../../operators/dispatcher-assessment';
import * as profiles from '../../operators/dispatcher-owner-inference';
import { runOperatorActivity } from '../../operators/orchestrator';
import { releaseBriefPackage } from './fixtures/release-brief';
import { parseDispatcherApplication } from '../../operators/distribution';
import type { Env } from '../../types';
import { captureRawValue } from '../../../host/src/operator-raw-logging';
import { createOwnerRawCaptureStorage, discoverRawCaptures, readRawCapture } from '../../operators/raw-capture-storage';

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
afterEach(async () => { vi.restoreAllMocks(); await reset(); });

/** Persisted-state component fixture, not an SDK workload. Reuses the original
 * application, sealed owner context and immutable Registry ledger setup.
 * No activation, discovery, coordinator retry RPC, SDK or container is run. */
async function fixture(run: (f: Awaited<ReturnType<typeof seed>>) => Promise<void>) {
  const registryNamespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  const activityNamespace = (env as unknown as { OPERATOR_ACTIVITY: DurableObjectNamespace }).OPERATOR_ACTIVITY;
  const registryName = `execution-ledger-${crypto.randomUUID()}`;
  const inRegistry = <T>(action: (state: DurableObjectState) => T | Promise<T>) =>
    runInDurableObject(registryNamespace.getByName(registryName), (_registry, state) => action(state));
  const activityId = `execution-${crypto.randomUUID()}`;
  await runInDurableObject(activityNamespace.getByName(activityId), async (_activity, native) => {
    await run(await seed(native, activityNamespace, activityId, inRegistry));
  });
}
async function seed(native: DurableObjectState, namespace: DurableObjectNamespace, activityId: string,
  inRegistry: <T>(action: (state: DurableObjectState) => T | Promise<T>) => Promise<T>) {
  const now = Date.now();
  const human = { subject: 'z@example.test', email: 'z@example.test', issuer: 'https://owner.cloudflareaccess.com',
    audiences: ['audience'], issuedAt: Math.floor(now / 1000) - 20, expiresAt: Math.floor(now / 1000) + 3600 };
  const unsafe: string[] = [];
  const refuse = (name: string): never => { unsafe.push(name); throw Error(`Unexpected external work: ${name}`); };
  const environment = { ENCRYPTION_KEY: btoa('k'.repeat(32)),
    OPERATOR_ACTIVITY: { idFromName: (name: string) => namespace.idFromName(name), getByName: () => refuse('Activity RPC') },
    OPERATOR_REGISTRY: { getByName: () => refuse('Registry RPC') },
    CONTAINER: { getByName: () => refuse('container') }, LOADER: { get: () => refuse('loader') },
  } as unknown as Env;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => refuse('network'));
  const registryInstance = await inRegistry(state => new OperatorRegistry(state, environment));
  const registry = new Proxy(registryInstance, { get(target, property) {
    const member = Reflect.get(target, property, target);
    return typeof member === 'function' ? (...args: unknown[]) => inRegistry(() => member.apply(target, args)) : member;
  } });
  const setLedger = (receipt?: ManagementAdmissionReceipt) => inRegistry(state => {
    if (receipt) state.storage.sql.exec('INSERT OR REPLACE INTO operator_admissions VALUES(?,?)', activityId, JSON.stringify(receipt));
    else state.storage.sql.exec('DELETE FROM operator_admissions WHERE activity_id=?', activityId);
  });
  const activity = new OperatorActivity(native, environment);
  // Agents 0.33 starts capability migrations lazily on the first async RPC.
  // Settle that real startup before seeding evidence or taking no-write baselines.
  await activity.lifecycle.start();
  const { bundle, manifest } = releaseBriefPackage();
  const bundleDigest = hash(bundle);
  const policy = { capabilities: ['fetch'], resourceProfileId: null };
  const selection = { controlsRevision: 1,
    installation: { id: 'dispatcher-install', operatorId: 'dispatcher', enabled: true, revision: 1,
      releaseId: 'release', configurationJson: '{}', policy },
    operator: { id: 'dispatcher', operatorId: 'dispatcher', profile: 'dispatcher', revision: 1,
      repositoryId: 23, policy, invokers: { users: [human.email], groups: [] } },
    release: { id: 'release', operatorId: 'dispatcher', applicationVersion: 3, bundleDigest, sourceCommit: bundle.sourceCommit,
      manifestDigest: hash(manifest), intentVersion: manifest.intentVersion, provenance: { compilerCommit: 'c'.repeat(40) } },
    manifestJson: JSON.stringify({ ...manifest, id: 'dispatcher' }),
  } as unknown as ManagementExecutionSelection;
  const context = await createOperatorExecutionContext({ activityId, operatorId: 'dispatcher', artifactDigest: bundleDigest,
    policyDigest: hash(policy), human, accessJwt: 'z-jwt' }, environment);
  const ownerKey = await operatorOwnerKey(human);
  const invocationJson = JSON.stringify({ repository: 'acme/updates' });
  const capability = 's'.repeat(43);
  const intent = { installationId: 'dispatcher-install', activityId, operatorId: 'dispatcher',
    intentDigest: await createOperatorIntentDigest('dispatcher', activityId, invocationJson), expectedRevision: 1,
    expectedInstallationRevision: 1, expectedControlsRevision: 1, deadline: human.expiresAt * 1000,
    startExpiresAt: human.expiresAt * 1000, startVerifier: createHash('sha256').update(capability).digest('hex') };
  const receipt: ManagementAdmissionReceipt = { installationId: intent.installationId, activityId,
    intentDigest: intent.intentDigest, expectedInstallationRevision: 1, expectedOperatorRevision: 1,
    expectedControlsRevision: 1, deadline: intent.deadline, admittedAt: now, selection };
  // Same real immutable SQL ledger as the old normalAlarmHandoff fixture.
  await registry.getManagementAdmission(activityId);
  await setLedger(receipt);
  const authority: ApplicationExecutionAuthority = { version: 1,
    current: { principal: 'operator', sourceId: '23', sourceRepositoryId: 23, installationId: 'dispatcher-install',
      ownerKey, activityId: 'current-activity', generation: 1, deadline: intent.deadline, human,
      operatorId: 'dispatcher', releaseId: 'current-release', bundleDigest: 'e'.repeat(64),
      installationRevision: 2, operatorRevision: 1, controlsRevision: 1,
      intentDigest: 'f'.repeat(64), deliveryToken: 'current-delivery' },
    original: { activityId, installationId: intent.installationId, operatorId: 'dispatcher', sourceRepositoryId: 23,
      ownerKey, owner: context.owner, invocationJson, pins: { operatorRevision: 1,
        installationRevision: 1, controlsRevision: 1, releaseId: 'release', bundleDigest } },
    ledger: { ok: true, receipt: await registry.getManagementAdmission(activityId) } };
  const state = { intent, phase: 'queued', receipt, executionContext: context, invocationJson, ownerKey,
    privateEvidence: { token: 'SYNTHETIC_ORIGINAL_BYTES_秘密🧪', nested: [1, { untouched: true }] },
    drive: { generation: 2, status: 'unknown', checkpoint: null, result: null },
    diagnosticsVersion: 1, diagnosticBinding: { generation: 1, artifactDigest: bundleDigest, inputDigest: intent.intentDigest },
    diagnosticFence: { generation: 1, timestamp: now, boundary: 'fence', code: 'runtime-failure', uncertain: true }, updatedAt: now };
  const profile = { generation: 1, hosting: 'application', status: 'running',
    artifactDigest: bundleDigest, inputDigest: intent.intentDigest, expiresAt: intent.deadline,
    application: { version: 1, context: null, delivery: { token: 'original-token', ordinal: 1 }, checkpointDigest: hash(null) } };
  await native.storage.put('admission', state);
  return { activity, native, registry, setLedger, activityId, authority, state, profile, receipt,
    capability, context, invocationJson, unsafe, environment, bundle };
}
type Fixture = Awaited<ReturnType<typeof seed>>;

// Exact 5a4c2eaf / 266843f1 regression matrix, now against the local generic API.
const preLeaseCases = ['pre-lease-fenced', 'pre-lease-missing-binding', 'pre-lease-binding-generation',
  'pre-lease-fence-generation', 'pre-lease-later-generation', 'pre-lease-artifact-mismatch', 'pre-lease-input-mismatch',
  'pre-lease-checkpoint', 'pre-lease-result', 'pre-lease-collected', 'pre-lease-runtime-lease', 'pre-lease-profile-lease',
  'pre-lease-runtime-effect', 'pre-lease-publication', 'pre-lease-ledger-unavailable', 'pre-lease-read-unavailable',
  'pre-lease-foreign-owner',  'pre-lease-delayed-admission', 'pre-lease-bootstrap-legacy'] as const;
const replaceable = new Set<string>(['pre-lease-fenced', 'pre-lease-delayed-admission']);

async function assertLocal(f: Fixture, eligible: boolean, preserveAdmission = true) {
  const before = structuredClone(await f.native.storage.list());
  const ledger = await f.registry.getManagementAdmission(f.activityId);
  const alarm = await f.native.storage.getAlarm();
  const facts = await f.activity.readApplicationExecutionFacts(f.authority);
  expect(await f.native.storage.list()).toEqual(before);
  expect(await f.native.storage.getAlarm()).toBe(alarm);
  if (eligible) {
    expect(facts).toMatchObject({ status: 'never-started', activityId: f.activityId, retired: false });
    if (facts.status !== 'never-started') throw Error('Missing local proof');
    expect(facts.proofVersion).toMatch(/^[a-f0-9]{64}$/);
    const request = { ...f.authority, proofVersion: facts.proofVersion };
    expect(await f.activity.retireApplicationExecution(request)).toEqual({ status: 'retired', activityId: f.activityId,
      proofVersion: facts.proofVersion });
    const retired = structuredClone(await f.native.storage.list());
    expect(retired.get('application:retirement')).toBe(f.activityId);
    for (const [key, value] of before) if (key !== 'admission' || preserveAdmission) expect(retired.get(key)).toEqual(value);
    // An acknowledged retry cannot rewrite the first retirement or its history.
    expect(await f.activity.retireApplicationExecution(request)).toMatchObject({ status: 'retired', activityId: f.activityId });
    expect(await f.native.storage.list()).toEqual(retired);
    expect(await f.activity.beginDrive()).toEqual({ ok: false, reason: 'drive-settled' });
    expect(await f.activity.start(f.capability)).toEqual({ ok: false, reason: 'admission-denied' });
    expect(await f.activity.prepareAuthorized(f.state.intent, f.context, f.invocationJson))
      .toEqual({ ok: false, reason: 'admission-denied' });
    expect(await f.native.storage.list()).toEqual(retired);
  } else {
    expect(facts).toEqual({ status: 'unavailable' });
    expect(await f.activity.retireApplicationExecution({ ...f.authority, proofVersion: 'a'.repeat(64) }))
      .toEqual({ status: 'unavailable' });
    expect(await f.native.storage.list()).toEqual(before);
  }
  expect(await f.registry.getManagementAdmission(f.activityId)).toEqual(ledger);
  expect(await f.native.storage.getAlarm()).toBe(alarm);
  expect(f.unsafe).toEqual([]);
}

describe('generic local execution facts: original first-generation pre-lease proof', () => {
  it.each(preLeaseCases)('%s preserves the original state and admits only a proven local fence', name => fixture(async f => {
    const state = structuredClone(f.state) as Record<string, any>;
    if (name === 'pre-lease-missing-binding') delete state.diagnosticBinding;
    if (name === 'pre-lease-binding-generation') state.diagnosticBinding.generation = 2;
    if (name === 'pre-lease-fence-generation') state.diagnosticFence.generation = 0;
    if (name === 'pre-lease-later-generation') {
      state.diagnosticBinding.generation = state.diagnosticFence.generation = 2; state.drive.generation = 3;
    }
    if (name === 'pre-lease-artifact-mismatch') state.diagnosticBinding.artifactDigest = 'f'.repeat(64);
    if (name === 'pre-lease-input-mismatch') state.diagnosticBinding.inputDigest = 'f'.repeat(64);
    if (name === 'pre-lease-checkpoint') state.drive.checkpoint = { retained: true };
    if (name === 'pre-lease-result') state.drive.result = { retained: true };
    if (name === 'pre-lease-collected') state.browserCollectionConsumed = true;
    if (name === 'pre-lease-foreign-owner') f.authority.original.ownerKey = 'f'.repeat(64);
    if (name === 'pre-lease-ledger-unavailable') f.authority.ledger = { ok: false };
    if (name === 'pre-lease-bootstrap-legacy') await f.native.storage.put('dispatcher:profile-lease', {
      generation: 1, hosting: 'normal', status: 'admitting', artifactDigest: f.profile.artifactDigest });
    if (name === 'pre-lease-profile-lease') await f.native.storage.put('dispatcher:profile-lease', { generation: 1, status: 'unknown' });
    if (name === 'pre-lease-runtime-lease') await f.native.storage.put('dispatcher:lease', { generation: 1, status: 'unknown' });
    if (name === 'pre-lease-runtime-effect')
      await f.native.storage.put('dispatcher:operation:orphan', { generation: 1, phase: 'unknown' });
    if (name === 'pre-lease-publication') await f.native.storage.put('renovate:publication', { effects: { comment: { phase: 'unknown' } } });
    await f.native.storage.put('admission', state);
    if (name === 'pre-lease-read-unavailable') {
      const transaction = f.native.storage.transaction.bind(f.native.storage);
      const unavailable = vi.spyOn(f.native.storage, 'transaction').mockImplementation((async (work: (tx: DurableObjectTransaction) => Promise<unknown>) =>
        transaction(tx => work(new Proxy(tx, { get(object, property) {
          if (property === 'list') return () => { throw Error('Original runtime evidence unavailable'); };
          const member = Reflect.get(object, property, object);
          return typeof member === 'function' ? member.bind(object) : member;
        } })))) as typeof f.native.storage.transaction);
      try { await assertLocal(f, false); } finally { unavailable.mockRestore(); }
    } else await assertLocal(f, replaceable.has(name));
  }));
});

describe('generic execution binding and atomic retirement', () => {
  it.each(['absent', 'prepared', 'queued', 'generation-zero-cancelled', 'session-pinned'] as const)('%s retires without opening an old execution', name => fixture(async f => {
    const state = structuredClone(f.state) as Record<string, any>;
    delete state.drive; delete state.diagnosticBinding; delete state.diagnosticFence; delete state.diagnosticsVersion;
    if (name.includes('absent') || name.includes('prepared')) {
      await f.setLedger();
      f.authority.ledger = { ok: true, receipt: await f.registry.getManagementAdmission(f.activityId) };
      state.phase = 'prepared'; state.receipt = null;
    }
    if (name === 'session-pinned') state.ownerSource = { bucket: 'owner-bucket', sessionId: 'zsession01', sessionGeneration: 4 };
    if (name === 'generation-zero-cancelled') {
      state.drive = { generation: 1, status: 'cancel-requested', checkpoint: null, result: null };
      state.diagnosticFence = { generation: 0, boundary: 'fence', code: 'cancelled', uncertain: false };
    }
    if (name.includes('absent')) await f.native.storage.delete('admission');
    else await f.native.storage.put('admission', state);
    await assertLocal(f, true, name.includes('absent') || name === 'generation-zero-cancelled');
    if (name.includes('prepared')) expect(await f.native.storage.get('admission')).toMatchObject({
      phase: 'cancelled', receipt: null, intent: { startVerifier: '' }, privateEvidence: f.state.privateEvidence });
    if (name === 'queued' || name === 'session-pinned')
      expect(await f.native.storage.get('admission')).toMatchObject({ phase: 'queued',
        drive: { generation: 1, status: 'cancel-requested', checkpoint: null, result: null },
        diagnosticFence: { generation: 0, uncertain: false }, privateEvidence: f.state.privateEvidence });
  }));

  it('retains large, deep original evidence through both an uncertain-effect refusal and acknowledged retirement', () => fixture(async f => {
    let deep: unknown = { original: 'SYNTHETIC_PRIVATE_DEEP_秘密🧪' };
    for (let depth = 0; depth < 80; depth++) deep = { child: deep };
    await f.native.storage.put('admission', { ...f.state, privateEvidence: {
      token: 'SYNTHETIC_PRIVATE_秘密🧪'.repeat(6000), deep,
      nested: Array.from({ length: 40 }, (_, index) => ({ index, body: `Original secret ${index}` })),
    } });
    await f.native.storage.put('dispatcher:operation:orphan', { generation: 1, phase: 'unknown', requestDigest: 'd'.repeat(64) });
    await assertLocal(f, false);
    await f.native.storage.delete('dispatcher:operation:orphan');
    await assertLocal(f, true);
  }));

  it.each(['prospective-admission', 'prospective-retirement', 'renovate:publication'])(
    'retired %s cannot authorize proof or drive, even for the same ID', key => fixture(async f => {
      await f.native.storage.put(key, f.activityId);
      await assertLocal(f, false);
      expect(await f.activity.beginDrive()).toEqual({ ok: false, reason: 'drive-settled' });
    }));

  it('a delayed admission cannot revive a retired generation', () => fixture(async f => {
    const facts = await f.activity.readApplicationExecutionFacts(f.authority);
    if (facts.status !== 'never-started') throw Error('Missing local proof');
    expect(await f.activity.retireApplicationExecution({ ...f.authority, proofVersion: facts.proofVersion }))
      .toMatchObject({ status: 'retired' });
    const bundle = await parseDispatcherApplication(new TextEncoder().encode(JSON.stringify(f.bundle)),
      f.profile.artifactDigest, f.bundle.sourceCommit);
    expect(await f.activity.beginDrive()).toEqual({ ok: false, reason: 'drive-settled' });
    const alarm = await f.native.storage.getAlarm();
    expect(await f.activity.admitDispatcher(1, bundle, f.profile.artifactDigest, JSON.parse(f.invocationJson))).toMatchObject({ ok: false });
    expect(await f.native.storage.getAlarm()).toBe(alarm);
    expect(await f.native.storage.get('admission')).toEqual(f.state);
    expect(await f.native.storage.get('dispatcher:lease')).toBeUndefined();
    expect(f.unsafe).toEqual([]);
  }));

  it.each(['absent-global-receipt', 'legacy-full-missing-local', 'admitting', 'unknown', 'active-original', 'foreign-owner', 'foreign-subject', 'foreign-issuer',
    'foreign-audiences', 'foreign-installation', 'foreign-operator', 'foreign-source', 'foreign-activity',
    'foreign-binding', 'foreign-retirement', 'mismatched-pins', 'mismatched-intent', 'mismatched-input',
    'ledger-unavailable', 'ledger-missing-result', 'ledger-invalid-result', 'ledger-missing', 'legacy-full-ledger-missing', 'ledger-mismatch', 'legacy-full-ledger-mismatch',
    'orphan-effect', 'orphan-publication', 'orphan-lease', 'owned-session', 'expired', 'short-human-lifetime'] as const)(
    '%s cannot certify retirement or alter retained evidence', name => fixture(async f => {
      const state = structuredClone(f.state) as Record<string, any>;
      if (name.startsWith('legacy-full-')) Object.assign(f.authority.original, { pins: null });
      if (name === 'absent-global-receipt' || name === 'legacy-full-missing-local') await f.native.storage.delete('admission');
      if (name === 'admitting') { state.phase = 'admitting'; state.receipt = null; delete state.drive; f.authority.ledger = { ok: true, receipt: null }; }
      if (name === 'unknown') delete state.diagnosticFence;
      if (name === 'active-original') state.drive = { generation: 1, status: 'running', checkpoint: null, result: null };
      if (name === 'foreign-owner') state.ownerKey = 'a'.repeat(64);
      if (name === 'foreign-subject') state.executionContext.owner.subject = 'foreign';
      if (name === 'foreign-issuer') state.executionContext.owner.issuer = 'https://foreign.test';
      if (name === 'foreign-audiences') state.executionContext.owner.audiences = ['foreign'];
      if (name === 'foreign-installation') state.intent.installationId = 'foreign';
      if (name === 'foreign-operator') state.executionContext.operatorId = 'foreign';
      if (name === 'foreign-source') f.authority.current.sourceRepositoryId = 24;
      if (name === 'foreign-activity') f.authority.original.activityId = 'foreign';
      if (name === 'foreign-binding') await f.native.storage.put('prospective-admission', 'foreign');
      if (name === 'foreign-retirement') await f.native.storage.put('application:retirement', 'foreign');
      if (name === 'mismatched-pins') f.authority.original.pins.releaseId = 'foreign';
      if (name === 'mismatched-intent') state.intent.intentDigest = 'a'.repeat(64);
      if (name === 'mismatched-input') state.invocationJson = '{}';
      if (name === 'ledger-unavailable') f.authority.ledger = { ok: false };
      if (name === 'ledger-missing-result') f.authority.ledger = { ok: true, receipt: undefined as never };
      if (name === 'ledger-invalid-result') f.authority.ledger = { ok: true, receipt: {} as never };
      if (name === 'ledger-missing' || name === 'legacy-full-ledger-missing') {
        await f.setLedger();
        f.authority.ledger = { ok: true, receipt: await f.registry.getManagementAdmission(f.activityId) };
      }
      if (name === 'ledger-mismatch' || name === 'legacy-full-ledger-mismatch') {
        await f.setLedger({ ...f.receipt, intentDigest: 'f'.repeat(64) });
        f.authority.ledger = { ok: true, receipt: await f.registry.getManagementAdmission(f.activityId) };
      }
      if (name === 'orphan-effect') await f.native.storage.put('dispatcher:operation:orphan', { phase: 'unknown' });
      if (name === 'orphan-lease') await f.native.storage.put('dispatcher:lease', { generation: 1, status: 'unknown' });
      if (name === 'orphan-publication') await f.native.storage.put('renovate:publication', { effects: { comment: { phase: 'unknown' } } });
      if (name === 'owned-session') await f.native.storage.put('ownedSession', { sessionId: 'zsession01' });
      if (name === 'expired') f.authority.current = { ...f.authority.current, deadline: Date.now() - 1 };
      if (name === 'short-human-lifetime') f.authority.current.human = { ...f.authority.current.human, expiresAt: Math.floor(Date.now() / 1000) };
      if (name !== 'absent-global-receipt' && name !== 'legacy-full-missing-local') await f.native.storage.put('admission', state);
      await assertLocal(f, false);
    }));

  it.each(['changed-state', 'changed-ledger', 'concurrent-drive', 'expired'] as const)(
    '%s between read and retirement cannot consume a stale internal proof', name => fixture(async f => {
      // An unstarted queued record can race the first real drive.
      const state = structuredClone(f.state) as Record<string, any>;
      delete state.drive; delete state.diagnosticFence; delete state.diagnosticBinding;
      await f.native.storage.put('admission', state);
      const facts = await f.activity.readApplicationExecutionFacts(f.authority);
      if (facts.status !== 'never-started') throw Error('Missing local proof');
      if (name === 'changed-state') await f.native.storage.put('admission', { ...state, privateEvidence: { concurrent: true } });
      if (name === 'changed-ledger') f.authority.ledger = { ok: true, receipt: { ...f.receipt, admittedAt: f.receipt.admittedAt + 1 } };
      // Seed the observable committed competing drive; do not start a native workload.
      if (name === 'concurrent-drive') await f.native.storage.put('admission', { ...state,
        drive: { generation: 1, status: 'running', checkpoint: null, result: null } });
      if (name === 'expired') f.authority.current = { ...f.authority.current, deadline: Date.now() - 1 };
      const before = structuredClone(await f.native.storage.list());
      expect(await f.activity.retireApplicationExecution({ ...f.authority, proofVersion: facts.proofVersion }))
        .toEqual({ status: name === 'changed-state' ? 'conflict' : 'unavailable' });
      expect(await f.native.storage.list()).toEqual(before);
      expect(f.unsafe).toEqual([]);
    }));
});

// Application-only Dispatcher: resume at the durable handoff to the child, not
// through the generated Worker, historical phase controller or a simulated SDK.
const digestText = (text: string) => createHash('sha256').update(text).digest('hex');
async function prepareApplication(f: Fixture, decision: unknown, options: { writable?: boolean; privateTest?: boolean } = {}) {
  const { activityId, environment, native } = f;
  const brief = releaseBriefPackage();
  const bundle = { ...brief.bundle, modules: { [brief.bundle.mainModule]: {
    js: `export default { fetch: () => Response.json(${JSON.stringify(decision)}) }` } } };
  const artifactDigest = hash(bundle);
  const manifest = { ...brief.manifest, id: 'dispatcher',
    application: { ...brief.manifest.application, ...(options.writable ? { githubWriteRepositoriesPath: '/repository' } : {}) },
    outputSchema: { type: 'object', required: ['rows'],
    properties: { rows: { type: 'array', items: { type: 'string' } } } },
    artifact: { path: '/operator-bundle.json', sha256: artifactDigest } };
  const receipt = structuredClone(f.receipt);
  const { selection, intentDigest: inputDigest, deadline } = receipt;
  const configuration = { repository: 'acme/updates' };
  selection.operator.repositoryUrl = 'https://github.com/acme/dispatcher';
  selection.manifestJson = JSON.stringify(parseOperatorManifest(JSON.stringify(manifest), selection.operator.repositoryUrl));
  selection.installation.configurationJson = JSON.stringify(configuration);
  selection.installation.policy = { capabilities: manifest.requiredCapabilities, resourceProfileId: null };
  selection.operator.policy = { ...selection.installation.policy, loggingEnabled: false };
  selection.release = { ...selection.release, bundleDigest: artifactDigest, sourceCommit: bundle.sourceCommit,
    intentVersion: manifest.intentVersion, manifestDigest: hash(manifest), requestedCapabilities: manifest.requiredCapabilities };
  const human = { ...f.authority.current.human, groups: [] };
  if (options.privateTest) {
    selection.installation.personalOwnerKey = f.state.ownerKey;
    selection.sourceLimits = { githubRead: true, githubWrite: true, inference: true, automatic: false, r2: false, httpHosts: [], portalTools: [] };
  }
  const executionContext = await createOperatorExecutionContext({ activityId, operatorId: 'dispatcher', artifactDigest,
    policyDigest: hash(selection.installation.policy), human, accessJwt: 'original-assertion',
    ...(options.privateTest ? { agentRequest: { id: crypto.randomUUID(), sessionId: 'ownersession', generation: 7, bucket: 'owner-bucket', routingGroups: [] } }
      : { delegation: { version: 1 as const, routingGroups: [] } }) }, environment);
  await f.setLedger(receipt);
  const admission = { intent: { ...f.state.intent, startVerifier: '' }, phase: 'queued', receipt, executionContext,
    ownerKey: f.state.ownerKey, invocationJson: f.invocationJson };
  Object.defineProperty(native, 'exports', { configurable: true, value: { OperatorDispatcherCapability: () => ({}) } });

  return { admission, human, selection, artifactDigest, inputDigest, deadline,
    bundle: await parseDispatcherApplication(new TextEncoder().encode(JSON.stringify(bundle)), artifactDigest, bundle.sourceCommit) };
}

describe('REQ-OPERATOR-229/231: live assessment tool scope', () => {
  it('replays the exact original per task, denies a stale scope and diagnoses the first invalid private tool result without logging', () => fixture(async f => {
    const { native, environment, activityId, activity } = f;
    const { admission, human, selection, artifactDigest, inputDigest, deadline, bundle } = await prepareApplication(f, {});
    const assessmentId = `${activityId}.${'f'.repeat(64)}`;
    const binding = { generation: 1, activityId, assessmentId, artifactDigest, inputDigest };
    const delivery = { token: 'delivery', ordinal: 1 };
    const lease = { generation: 1, hosting: 'application', status: 'running', expiresAt: deadline, artifactDigest, inputDigest,
      application: { delivery, context: { repository: 'acme/updates' } },
      assessment: { id: assessmentId, initialData: { tools: [{ name: 'read_release', description: 'Read one release' },
        { name: 'search', description: 'Find a release', input: 'query' }] } } };
    await native.storage.put({ admission: { ...admission, drive: { status: 'running', generation: 1, checkpoint: null, result: null } },
      'dispatcher:lease': lease, 'dispatcher:journal': { generation: 1, count: 0, nextOrdinal: 0, unresolved: 0 } });
    const sends: string[] = [];
    let last: Fetcher | undefined;
    let malformed = false;
    const source = () => new Request('https://docs.example.test/notes', { headers: { 'x-codeflare-operator-operation-id': 'notes' } });
    const loader: OperatorLoaderBinding = { load: code => ({ getEntrypoint: () => ({ fetch: async (request: Request) => {
      expect(code.globalOutbound).toBeNull();
      const step = await request.json();
      if ((step as { name?: string }).name === 'search') {
        expect(step).toEqual({ kind: 'tool', name: 'search', args: { query: 'v3' }, context: { repository: 'acme/updates' } });
        return Response.json({ tag: 'v3' });
      }
      expect(step).toMatchObject({ kind: 'tool', name: 'read_release', args: {}, context: { repository: 'acme/updates' } });
      expect(JSON.stringify(step)).not.toMatch(/original-assertion|@example|private-instance|delivery|subscription/);
      last = code.env.OPERATOR!;
      expect((await last.fetch(new Request('https://operator.internal/v1/dispatcher/inference', { method: 'POST' }))).status).toBe(403);
      const evidence = await last.fetch(source());
      if (!evidence.ok) return evidence;
      const quote = await evidence.text();
      return malformed ? new Response('{"PRIVATE_invalid"') : Response.json({ quote });
    } }) as unknown as Fetcher }) };
    Object.defineProperty(native, 'exports', { configurable: true, value: {
      OperatorDispatcherCapability: ({ props }: { props: unknown }) => new OperatorDispatcherCapability({ props } as ExecutionContext,
        environment as unknown as ConstructorParameters<typeof OperatorDispatcherCapability>[1]),
      EgressController: () => ({ fetch: async (request: Request) => { sends.push(request.url); return new Response(`v${sends.length}`); } }),
    } });
    Object.assign(environment, { LOADER: loader, ENTERPRISE_MODE: 'active', R2_ACCOUNT_ID: 'a'.repeat(32),
      KV: { get: async (key: string) => key === `user:${human.email}` ? JSON.stringify({ role: 'admin' })
        : key === 'setup:strict_egress' ? 'active' : null },
      OPERATOR_ACTIVITY: { getByName: () => activity },
      CONTAINER: { idFromName: (name: string) => name, get: () => ({ claimBucketOwner: async () => 'owned' }) },
      OPERATOR_REGISTRY: { getByName: () => ({ resolveManagementExecution: async () => ({ ok: true, value: selection }),
        getManagementBundle: async () => new TextEncoder().encode(JSON.stringify(bundle)) }) } });
    for (const patch of [{ activityId: 'other' }, { assessmentId: 'other' }, { generation: 2 }, { inputDigest: 'a'.repeat(64) }]) {
      await expect(activity.readAssessmentTool({ ...binding, ...patch }, 'read_release', {}, 1)).rejects.toThrow();
    }
    await expect(activity.readAssessmentTool(binding, 'other', {}, 1)).rejects.toThrow();
    await expect(activity.readAssessmentTool(binding, 'read_release', { query: 'v3' }, 4)).rejects.toThrow();
    await expect(activity.readAssessmentTool(binding, 'search', {}, 4)).rejects.toThrow();
    await expect(activity.readAssessmentTool(binding, 'search', { query: '' }, 4)).rejects.toThrow();
    await expect(activity.readAssessmentTool(binding, 'search', { query: 'v3' }, 4)).resolves.toBe('{"tag":"v3"}');
    expect(sends).toEqual([]);
    for (const id of [1, 2, 1]) {
      const result = await activity.readAssessmentTool(binding, 'read_release', {}, id);
      expect(JSON.parse(result)).toEqual({ quote: `v${id}` });
      expect((await last!.fetch(source())).status).toBe(403);
    }
    malformed = true;
    await expect(activity.readAssessmentTool(binding, 'read_release', {}, 3)).rejects.toThrow('Invalid tool JSON');
    const summary = await activity.getDispatcherDiagnosticsV2(admission.ownerKey, { view: 'summary' });
    expect(summary).toMatchObject({ status: 200, value: { capture: 'disabled', diagnosis: { firstFailure: {
      code: 'tool-json-invalid', boundary: 'tool', correlation: { taskId: 3 }, previousSuccess: { boundary: 'effect' } } } } });
    expect(JSON.stringify(summary)).not.toMatch(/PRIVATE_|@example|original-assertion/);
    expect(sends).toEqual([source().url, source().url, source().url]);
    expect(f.unsafe).toEqual([]);
  }));
});

async function applicationReport(f: Fixture, rows: string[], failedOrdinal: number | null, fault?: string) {
  const { activityId, environment, native, registry } = f;
  const result = { rows };
  const checkpoint = { cursor: 'finished' };
  const earlierWrite = fault === 'private invalid result after write';
  const privateTest = earlierWrite || fault === 'private invalid result';
  const decision = { kind: 'complete', checkpoint, result: privateTest || fault === 'invalid result' ? { rows: 1 } : result };
  const { admission, human, selection, artifactDigest, inputDigest, deadline, bundle } = await prepareApplication(f, decision,
    { writable: privateTest, privateTest });
  // Static application response. The parent must decide whether it can be
  // collected; no inference provider, agent namespace or network is available.
  const received: unknown[] = [];
  let authorized = true;
  const loader: OperatorLoaderBinding = { load: () => ({ getEntrypoint: () => ({ fetch: async (request: Request) => {
    received.push(await request.json());
    if (fault === 'revoked during completion') authorized = false;
    return Response.json(decision);
  } }) as unknown as Fetcher }) };
  Object.assign(environment, { LOADER: loader, ENTERPRISE_MODE: 'active',
    KV: { get: async (key: string) => authorized && key === `user:${human.email}` ? JSON.stringify({ role: 'admin' }) : null },
    OPERATOR_ACTIVITY: { getByName: () => f.activity, idFromName: environment.OPERATOR_ACTIVITY!.idFromName },
    OPERATOR_REGISTRY: { getByName: () => ({ getOwnedActivity: registry.getOwnedActivity,
      upsertOwnedActivity: registry.upsertOwnedActivity, getManagementAdmission: registry.getManagementAdmission,
      resolveManagementExecution: async () => ({ ok: true, value: structuredClone(selection) }),
      agentTestScope: async () => privateTest ? { through: 'test', inference: true, repositories: ['acme/updates'],
        writeRepositories: ['acme/updates'], httpHosts: [], portalTools: [] } : null,
      getManagementBundle: async () => new TextEncoder().encode(JSON.stringify(bundle)) }) } });
  if (privateTest) {
    const kv = createMockKV();
    kv._set(`user:${human.email}`, { role: 'user', subscriptionTier: 'standard' });
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (request.url !== `${human.issuer}/cdn-cgi/access/get-identity`) throw Error('Unexpected public request');
      return Response.json({ user_uuid: human.subject, email: human.email, groups: [] });
    });
    Object.assign(environment, { KV: kv,
      CONTAINER: { getByName: () => ({ getPersonalPiSession: async () => ({ generation: 7, groups: [] }) }) } });
  }
  if (!rows.length) {
    await native.storage.put('admission', admission);
    await runOperatorActivity(activityId, environment, () => ({ fetch: async () => {
      f.unsafe.push('unexpected protected operation'); return new Response(null, { status: 403 });
    } }) as unknown as Fetcher);
    return { result, checkpoint, received };
  }

  const proofs = rows.map((_, index) => {
    const ordinal = index + 1;
    return { version: 1, activityId, ownerKey: admission.ownerKey, generation: 1, artifactDigest, inputDigest,
      receipt: { submissionId: 1, id: `${activityId}.${digestText(`private-instance-${ordinal}`)}`, requestId: `token-${ordinal}` },
      delivery: { digest: digestText(`token-${ordinal}`), ordinal }, terminalAt: Date.now(),
      outcome: ordinal === failedOrdinal ? 'failed' : 'completed', ...(ordinal === failedOrdinal ? { reason: 'model_error' } : {}), noExternalWrites: true };
  });
  const last = proofs.at(-1)!;
  const settlement = last.outcome === 'failed' ? { status: 'failed', reason: 'model_error' }
    : { status: 'answered', assessment: { text: 'Original answer' } };
  const previous = { cursor: 'awaiting report' };
  const delivery = { token: 'finish-token', ordinal: rows.length + 1 };
  const lease = { hosting: 'application', generation: 1, status: 'running', artifactDigest, inputDigest, expiresAt: deadline,
    receipt: { ...last.receipt }, application: { version: 1, delivery, context: null, checkpointDigest: hash(previous),
      settlement: fault === 'missing settlement' ? undefined : settlement, settlementDigest: hash(settlement) } };
  if (fault === 'foreign receipt') lease.receipt.id = 'other-instance';
  if (fault === 'foreign request') lease.receipt.requestId = 'token-1';
  if (fault === 'aborted') settlement.reason = 'aborted';
  if (fault === 'pending') settlement.status = 'queued';
  if (fault === 'changed checkpoint') previous.cursor = 'changed';
  if (fault === 'stale package') lease.artifactDigest = 'b'.repeat(64);
  if (fault === 'expired') lease.expiresAt = Date.now() - 1;
  if (fault === 'duplicate instance') proofs[1].receipt.id = proofs[0].receipt.id;
  if (fault === 'contradictory outcome') last.outcome = 'completed';
  if (fault === 'foreign generation') proofs[0].generation++;
  if (fault === 'duplicate delivery') proofs[1].delivery = proofs[0].delivery;
  if (fault === 'missing proof') proofs.shift();
  if (fault === 'unmatched write proof' || earlierWrite) proofs[0].noExternalWrites = false;
  const write = fault === 'unknown write';
  const count = write || earlierWrite || fault === 'missing operation' ? 1 : 0;
  // The second delivery published the first assessment before requesting another one.
  // The final delivery consumes the second assessment without an operation of its own.
  if (earlierWrite) {
    const request = { method: 'POST', url: 'https://api.github.com/repos/acme/updates/issues/1/comments' };
    const response = { status: 200, contentType: 'application/json', body: '{"id":17}' };
    await native.storage.put({ 'dispatcher:operation:1:publish': { generation: 1, ordinal: 0, phase: 'completed',
      request, requestDigest: hash(request), responseDigest: digestText(response.body),
      step: { scope: 'application', generation: 1, activityId, artifactDigest, inputDigest, delivery: proofs[1].receipt.requestId },
      consumed: receiptCorrelation(proofs[0].receipt, proofs[0].receipt) }, 'dispatcher:response:publish': response });
  }
  await native.storage.put({ admission: { ...admission, drive: { status: 'running', generation: 1, checkpoint: previous, result: null } },
    'dispatcher:lease': lease, 'dispatcher:journal': { generation: 1, count, nextOrdinal: count, unresolved: write ? 1 : 0 },
    ...(write ? { 'dispatcher:operation:1:publish': { generation: 1, ordinal: 0, phase: 'unknown', requestDigest: hash('write'),
      request: { method: 'POST', url: 'https://api.github.com/repos/acme/updates/issues/1/comments' } } } : {}),
    ...Object.fromEntries(proofs.map(proof => [`dispatcher:application-delivery:1:${proof.delivery.digest}`, proof])) });
  await new OperatorActivity(native, environment).reconcileDispatcherLease({ generation: 1 });
  const original = { ...f.authority.original,
    pins: { ...f.authority.original.pins, bundleDigest: artifactDigest } };
  return { result, checkpoint, received, settlement, original };
}

function mockProfile() {
  vi.spyOn(profiles, 'discoverDispatcherOwnerProfile').mockResolvedValue({ selection: { source: 'managed',
    provider: 'codeflare-gateway', model: 'approved', routeId: 'approved', api: 'openai-completions',
    reasoningLevel: null, profileDigest: 'a'.repeat(64) } } as Awaited<ReturnType<typeof profiles.discoverDispatcherOwnerProfile>>);
}

describe('REQ-OPERATOR-230: recover the original private assessment', () => {
  it.each(['confirmed', 'recovered', 'model_error', 'faulted'] as const)('links a pre-receipt claim to its recovered GitHub write, not to the next independent assessment', outcome => fixture(async f => {
    const lost = outcome !== 'confirmed';
    const failed = outcome === 'model_error' || outcome === 'faulted';
    const { native, environment, registry } = f;
    const { admission, human, selection, artifactDigest, bundle } = await prepareApplication(f, {}, { writable: true });
    let activity = f.activity;
    const claims: RuntimeApplicationStateBinding[] = [];
    const sends: string[] = [];
    const deliveries: string[] = [];
    const research: string[] = [];
    const replayed: string[] = [];
    let denyResearch = false;
    let previousRead: string | undefined;
    const facts = (index: number) => activity.readApplicationExecutionFacts({ ...f.authority,
      ledger: { ok: true, receipt: admission.receipt }, original: { ...f.authority.original, generation: 1,
        pins: { ...f.authority.original.pins, bundleDigest: artifactDigest }, delivery: claims[index].originDelivery } });
    const published = () => new Request('https://api.github.com/repos/acme/updates/issues/1/comments', { method: 'POST',
      headers: { 'x-codeflare-operator-operation-id': 'publish' }, body: JSON.stringify({ body: 'Review' }) });
    const loader: OperatorLoaderBinding = { load: code => ({ getEntrypoint: () => ({ fetch: async (request: Request) => {
      const step = await request.json<{ kind: string; checkpoint: number | null; evidence?: { operationId: string; taskId: number }[] }>();
      const { kind, checkpoint } = step;
      const api = code.env.OPERATOR!;
      const receipt = (body: unknown) => api.fetch(new Request('https://operator.internal/v1/dispatcher/receipt', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));
      if (kind === 'tool') {
        const source = await api.fetch(new Request('https://docs.example.test/notes', {
          headers: { 'x-codeflare-operator-operation-id': 'read' } }));
        return Response.json({ quote: await source.text() });
      }
      if (checkpoint === 2) {
        expect(step.evidence).toEqual([]);
        expect((await receipt({ operationId: previousRead })).status).toBe(403);
        return Response.json({ kind: 'complete', result: { rows: ['first', 'second'] }, checkpoint: null });
      }
      if (kind === 'settled') {
        expect(JSON.stringify(step)).not.toMatch(/release-[12]|submissionId|requestId|original-assertion|@example/);
        expect(step.evidence?.map(item => item.taskId)).toEqual([1, 2]);
        replayed.length = 0;
        for (const { operationId } of step.evidence!) {
          previousRead = operationId;
          const { generation, requestDigest, responseDigest, url } = await (await receipt({ operationId })).json<{
            generation: number; requestDigest: string; responseDigest: string; url: string }>();
          const read = () => receipt({ operationId, sourceResponse: { generation, requestDigest, responseDigest, url } });
          denyResearch = true;
          const denied = await read();
          expect(denied.status).toBe(403);
          expect(await denied.json()).toMatchObject({ reason: 'policy-denied' });
          denyResearch = false;
          const source = await read();
          replayed.push((await source.json<{ sourceResponse: { body: string } }>()).sourceResponse.body);
        }
        expect(replayed).toEqual(['release-1', 'release-2']);
        expect(await facts(0)).toEqual({ status: 'unavailable' });
        if (lost) {
          if (!sends.length) {
            expect((await api.fetch(published())).status).toBe(409);
            return new Response(null, { status: 409 });
          }
          const original = await (await receipt({ operationId: 'publish' })).json<{ phase: string; requestDigest: string }>();
          expect(original.phase).toBe('unknown');
          const replacement = published();
          replacement.headers.set('x-codeflare-operator-operation-id', 'another');
          expect((await api.fetch(replacement)).ok).toBe(false);
          const read = await api.fetch(new Request(published().url, { headers: { 'x-codeflare-operator-operation-id': 'readback' } }));
          expect(await read.json()).toEqual([{ id: 17 }]);
          const proof = await (await receipt({ operationId: 'readback' })).json<{ requestDigest: string; responseDigest: string }>();
          const resolved = await api.fetch(new Request('https://operator.internal/v1/dispatcher/resolve', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operationId: 'publish',
              requestDigest: original.requestDigest, readbacks: [{ operationId: 'readback', requestDigest: proof.requestDigest,
                responseDigest: proof.responseDigest }] }) }));
          expect(await resolved.json()).toMatchObject({ resolved: true, operationId: 'publish' });
        } else {
          expect((await api.fetch(published())).status).toBe(201);
          expect((await api.fetch(published())).status).toBe(201);
        }
        expect(await facts(0)).toEqual({ status: 'unavailable' });
      } else expect((await api.fetch(published())).status).toBe(403);
      const key = `claim:${claims.length}`;
      const saved = await api.fetch(new Request('https://operator.internal/v1/dispatcher/state', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operation: 'compare-exchange',
          expected: [{ key, version: null }], writes: [{ key, value: 'claimed' }] }) }));
      expect(await saved.json()).toEqual({ status: 'committed' });
      return Response.json({ kind: 'dispatch', instructions: 'Research one release', tools: [{ name: 'read_release', description: 'Read one release' }], message: key,
        checkpoint: claims.length, context: null });
    } }) as unknown as Fetcher }) };
    Object.defineProperty(native, 'exports', { configurable: true, value: {
      OperatorDispatcherCapability: ({ props }: { props: unknown }) => new OperatorDispatcherCapability({ props } as ExecutionContext,
        environment as unknown as ConstructorParameters<typeof OperatorDispatcherCapability>[1]),
      EgressController: () => ({ fetch: async (request: Request) => {
        research.push(request.url); return new Response(`release-${research.length}`);
      } }),
      GitHubInterceptor: () => ({ fetch: async (request: Request) => {
        if (request.method === 'GET') return Response.json([{ id: 17 }]);
        sends.push(request.url);
        if (lost) throw Error('Lost write acknowledgement');
        return Response.json({ id: 17 }, { status: 201 });
      } }),
    } });
    Object.assign(environment, { LOADER: loader, ENTERPRISE_MODE: 'active', R2_ACCOUNT_ID: 'a'.repeat(32),
      KV: { get: async (key: string) => key === `user:${human.email}` ? JSON.stringify({ role: 'admin' })
        : denyResearch && key === 'setup:mcp_portals' ? JSON.stringify([{ name: 'research', url: 'https://docs.example.test/mcp' }])
        : key === 'setup:strict_egress' ? 'active' : null },
      OPERATOR_ACTIVITY: { ...environment.OPERATOR_ACTIVITY, getByName: () => activity },
      CONTAINER: { idFromName: (name: string) => name, get: () => ({ claimBucketOwner: async () => 'owned' }) },
      OPERATOR_REGISTRY: { getByName: () => ({ getOwnedActivity: registry.getOwnedActivity,
        upsertOwnedActivity: registry.upsertOwnedActivity, getManagementAdmission: registry.getManagementAdmission,
        applyApplicationState: async (binding: RuntimeApplicationStateBinding) => { claims.push(binding); return { status: 'committed' }; },
        resolveManagementExecution: async () => ({ ok: true, value: structuredClone(selection) }),
        getManagementBundle: async () => new TextEncoder().encode(JSON.stringify(bundle)) }) } });
    mockProfile();
    vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) => {
      deliveries.push(requestId);
      if (deliveries.length === 1) {
        for (const task of [1, 2]) await activity.readAssessmentTool({ activityId: f.activityId, generation: 1,
          inputDigest: admission.receipt.intentDigest, artifactDigest, assessmentId: id }, 'read_release', {}, task);
        throw Error('Lost acknowledgement');
      }
      return { id, requestId, submissionId: 1 } as Awaited<ReturnType<typeof assessments.dispatchAssessment>>;
    });
    vi.spyOn(assessments, 'readAssessment').mockImplementation(async (_, { requestId, submissionId }) =>
      failed && requestId === claims[1]?.deliveryToken
        ? { requestId, submissionId, status: 'unanswered' as const, reason: outcome, text: '', data: {} }
        : { requestId, submissionId, status: 'done' as const, text: '', data: { assessment: { quote: 'ok' } } });
    await native.storage.put('admission', admission);
    expect(await activity.beginDrive()).toMatchObject({ ok: true });
    await activity.admitDispatcher(1, bundle, artifactDigest, JSON.parse(f.invocationJson));
    expect(claims).toHaveLength(1);
    expect(await facts(0)).toEqual({ status: 'unavailable' });
    activity = new OperatorActivity(native, environment);
    await activity.reconcileDispatcherLease({ generation: 1 });
    if (lost) {
      expect(await facts(0)).toEqual({ status: 'unavailable' });
      expect(deliveries).toEqual([claims[0].deliveryToken, claims[0].deliveryToken]);
      expect(sends).toEqual([published().url]);
      activity = new OperatorActivity(native, environment);
      await activity.reconcileDispatcherLease({ generation: 1 });
    }
    expect(claims).toHaveLength(2);
    expect(deliveries).toEqual([claims[0].deliveryToken, claims[0].deliveryToken, claims[1].deliveryToken]);
    expect(claims[0].originDelivery).not.toEqual(claims[1].originDelivery);
    expect(await facts(0)).toMatchObject({ status: 'delivery', noExternalWrites: false });
    expect(await facts(1)).toMatchObject({ status: 'delivery', noExternalWrites: true, outcome: failed ? 'failed' : 'completed' });
    if (lost) {
      const cold = new OperatorActivity(native, environment);
      const snapshot = await cold.getDispatcherDiagnosticsV2(admission.ownerKey, { view: 'summary' });
      expect(snapshot).toMatchObject({ status: 200, value: { capture: 'disabled', diagnosis: {
        firstFailure: { boundary: 'effect', code: 'effect-unknown', disposition: 'recovered' },
        settlement: failed ? outcome : 'answered', unresolvedCount: 0, collection: 'collected',
        ...(failed ? { state: 'observed-failure', code: 'settlement-failed', nextCheck: 'inspect-failure' }
          : { state: 'recovered-failure', code: 'effect-unknown' }) } } });
    }
    expect(await activity.getBrowserDetail()).toMatchObject({ collectionStatus: 'consumed', result: { rows: ['first', 'second'] } });
    expect(research).toEqual(['https://docs.example.test/notes', 'https://docs.example.test/notes']);
    expect(sends).toEqual([published().url]);
    expect(f.unsafe).toEqual([]);
  }));

  it.each(['intact', 'changed reply', 'changed digest', 'orphan', 'unknown key'])(
    'bounds cumulative history bytes and checks the final journal with %s evidence', fault => fixture(async f => {
      const { native, environment, registry, activity } = f;
      const { admission, human, selection, artifactDigest, bundle } = await prepareApplication(f, {});
      const payload = 'a'.repeat(64 * 1024);
      const sends: string[] = [];
      let historyBytes = 0;
      const charge = (key: string, value: unknown) => {
        if (key.startsWith('dispatcher:response:') || key === 'dispatcher:diagnostics:optional') {
          historyBytes += JSON.stringify(value ?? null).length;
        }
      };
      const transaction = native.storage.transaction.bind(native.storage);
      vi.spyOn(native.storage, 'transaction').mockImplementation((async (work: (tx: DurableObjectTransaction) => Promise<unknown>) =>
        transaction(tx => work(new Proxy(tx, { get(target, property) {
          const member = Reflect.get(target, property, target);
          if (property === 'get' || property === 'list') return async (arg: unknown) => {
            const value = await member.call(target, arg);
            if (value instanceof Map) for (const [key, row] of value) charge(key, row);
            else if (typeof arg === 'string') charge(arg, value);
            return value;
          };
          return typeof member === 'function' ? member.bind(target) : member;
        } })))) as typeof native.storage.transaction);
      const loader: OperatorLoaderBinding = { load: code => ({ getEntrypoint: () => ({ fetch: async (request: Request) => {
        const { checkpoint } = await request.json<{ checkpoint: number | null }>();
        const index = checkpoint ?? 0;
        if (!index) await native.storage.put('dispatcher:diagnostics:optional', payload.repeat(4));
        if (index === 1 && fault === 'changed digest') {
          const key = 'dispatcher:operation:1:read-0';
          const original = await native.storage.get<Record<string, unknown>>(key);
          await native.storage.put(key, { ...original, responseDigest: hash('other') });
          return Response.json({ kind: 'dispatch', instructions: 'Another read', tools: [], message: 'Next', checkpoint: 2, context: null });
        }
        if (index === 4) {
          if (fault === 'changed reply') await native.storage.put('dispatcher:response:read-0', { status: 200, contentType: 'application/json', body: '{}' });
          if (fault === 'orphan') await native.storage.put('dispatcher:response:extra', { status: 200, contentType: 'application/json', body: '{}' });
          if (fault === 'unknown key') await native.storage.put('dispatcher:diagnostics;other', true);
          return Response.json({ kind: 'complete', result: { rows: ['done'] }, checkpoint: null });
        }
        const response = await code.env.OPERATOR!.fetch(new Request(`https://docs.example.test/${index}`, {
          headers: { 'x-codeflare-operator-operation-id': `read-${index}` } }));
        expect(await response.text()).toBe(payload);
        return Response.json({ kind: 'dispatch', instructions: 'Read one release', tools: [], message: `Release ${index}`,
          checkpoint: index + 1, context: null });
      } }) as unknown as Fetcher }) };
      Object.defineProperty(native, 'exports', { configurable: true, value: {
        OperatorDispatcherCapability: ({ props }: { props: unknown }) => new OperatorDispatcherCapability({ props } as ExecutionContext,
          environment as unknown as ConstructorParameters<typeof OperatorDispatcherCapability>[1]),
        EgressController: () => ({ fetch: async (request: Request) => { sends.push(request.url); return new Response(payload); } }),
      } });
      Object.assign(environment, { LOADER: loader, ENTERPRISE_MODE: 'active', R2_ACCOUNT_ID: 'a'.repeat(32),
        KV: { get: async (key: string) => key === `user:${human.email}` ? JSON.stringify({ role: 'admin' })
          : key === 'setup:strict_egress' ? 'active' : null },
        OPERATOR_ACTIVITY: { ...environment.OPERATOR_ACTIVITY, getByName: () => activity },
        OPERATOR_REGISTRY: { getByName: () => ({ getOwnedActivity: registry.getOwnedActivity,
          upsertOwnedActivity: registry.upsertOwnedActivity, resolveManagementExecution: async () => ({ ok: true, value: structuredClone(selection) }),
          getManagementBundle: async () => new TextEncoder().encode(JSON.stringify(bundle)) }) } });
      mockProfile();
      vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) =>
        ({ id, requestId, submissionId: 1 } as Awaited<ReturnType<typeof assessments.dispatchAssessment>>));
      vi.spyOn(assessments, 'readAssessment').mockImplementation(async (_, { requestId, submissionId }) =>
        ({ requestId, submissionId, status: 'done' as const, text: '', data: { assessment: { quote: 'ok' } } }));
      await native.storage.put('admission', admission);
      expect(await activity.beginDrive()).toMatchObject({ ok: true });
      await activity.admitDispatcher(1, bundle, artifactDigest, JSON.parse(f.invocationJson));
      expect(sends).toEqual((fault === 'changed digest' ? [0] : [0, 1, 2, 3]).map(index => `https://docs.example.test/${index}`));
      // One initial verification per reply and a complete final audit, plus envelope overhead.
      expect(historyBytes).toBeLessThan(9 * payload.length);
      expect(await activity.getBrowserDetail()).toMatchObject(fault === 'intact'
        ? { collectionStatus: 'consumed', result: { rows: ['done'] } } : { collectionStatus: 'unavailable', result: null });
      expect(f.unsafe).toEqual([]);
    }));

  it.each(['lost acknowledgement', 'lost read', 'changed input', 'revoked', 'cancelled', 'admission denied', 'lost reads',
    'cancel during dispatch', 'unconfirmed during dispatch'] as const)(
    'cold continuation after %s never replaces the intent or reuses the child', fault => fixture(async f => {
      const { native, environment, registry } = f;
      const { admission, human, selection, bundle } = await prepareApplication(f, {});
      const deliveries: unknown[] = [];
      const intents: unknown[] = [];
      const reads: unknown[] = [];
      const stops: unknown[] = [];
      let allowed = true;
      const loader: OperatorLoaderBinding = { load: () => {
        let used = false;
        return { getEntrypoint: () => ({ fetch: async (request: Request) => {
          if (used) throw new Error('Reused child');
          used = true;
          const step = await request.json<{ kind: string }>();
          deliveries.push(step);
          return Response.json(step.kind === 'prepare'
            ? { kind: 'dispatch', instructions: 'Research one release', tools: [], message: 'Find release', checkpoint: { row: 1 }, context: null }
            : { kind: 'complete', checkpoint: null, result: { rows: ['A unavailable'] } });
        } }) as unknown as Fetcher };
      } };
      Object.assign(environment, { LOADER: loader, ENTERPRISE_MODE: 'active',
        KV: { get: async (key: string) => allowed && key === `user:${human.email}` ? JSON.stringify({ role: 'admin' }) : null },
        OPERATOR_REGISTRY: { getByName: () => ({ getOwnedActivity: registry.getOwnedActivity,
          upsertOwnedActivity: registry.upsertOwnedActivity, getManagementAdmission: registry.getManagementAdmission,
          resolveManagementExecution: async () => ({ ok: true, value: structuredClone(selection) }),
          getManagementBundle: async () => new TextEncoder().encode(JSON.stringify(bundle)) }) } });
      mockProfile();
      vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async prepared => {
        const { id, requestId, initialData, message } = prepared;
        intents.push(structuredClone({ id, requestId, initialData, message }));
        if (fault === 'admission denied') throw new FlueApiError(403, {});
        if (fault === 'cancel during dispatch' || fault === 'unconfirmed during dispatch') await f.activity.cancelDrive();
        if (intents.length === 1 && (fault === 'lost acknowledgement' || fault === 'changed input')) throw Error('Lost acknowledgement');
        return { id: prepared.id, requestId: prepared.requestId, submissionId: 1 } as Awaited<ReturnType<typeof assessments.dispatchAssessment>>;
      });
      vi.spyOn(assessments, 'readAssessment').mockImplementation(async (_, receipt) => {
        reads.push(receipt);
        if (stops.length) return { requestId: receipt.requestId, submissionId: receipt.submissionId, status: 'unanswered' as const,
          text: '', data: {}, reason: fault === 'unconfirmed during dispatch' ? 'interrupted' : 'aborted' };
        if (reads.length < 3 && fault === 'lost reads') throw Error('Observer interrupted');
        if (reads.length === 1 && fault !== 'lost acknowledgement') throw Error('Lost read');
        return { requestId: receipt.requestId, submissionId: receipt.submissionId, status: 'unanswered',
          text: '', data: {}, reason: 'faulted', detail: 'PRIVATE' };
      });
      vi.spyOn(assessments, 'abortAssessment').mockImplementation(async (_, receipt) => { stops.push(receipt); });
      await native.storage.put('admission', admission);
      expect(await f.activity.beginDrive()).toMatchObject({ ok: true });
      await f.activity.admitDispatcher(1, bundle, selection.release.bundleDigest, JSON.parse(f.invocationJson));
      expect(deliveries).toMatchObject([{ kind: 'prepare' }]);
      expect(intents).toHaveLength(1);
      if (fault === 'cancel during dispatch' || fault === 'unconfirmed during dispatch') {
        // Reading detail can repair the index; inspect the actual owner page first.
        const page = await registry.listOwnedActivityPage(admission.ownerKey, null);
        expect(page.items).toMatchObject([{ activityId: f.activityId, executionStatus: 'cancel-requested',
          cleanupStatus: fault === 'cancel during dispatch' ? 'stopped' : 'stopping' }]);
        if (fault === 'cancel during dispatch') expect(page.items[0]).toMatchObject({ cleanupEvidence: 'assessment-aborted' });
        else expect(page.items[0]).not.toHaveProperty('cleanupEvidence');
        expect(stops).toEqual([reads[0]]);
      }
      if (fault === 'changed input') {
        const lease = (await native.storage.get<{ assessment: { message: string } }>('dispatcher:lease'))!;
        lease.assessment.message = 'Other release';
        await native.storage.put('dispatcher:lease', lease);
      }
      if (fault === 'lost acknowledgement' || fault === 'lost read') {
        const passive = new OperatorActivity(native, environment);
        const before = structuredClone({ intents, reads, deliveries });
        expect(await passive.getBrowserDetail()).toMatchObject({ executionStatus: 'running', result: null });
        expect(await passive.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
        expect({ intents, reads, deliveries }).toEqual(before);
      }
      if (fault === 'revoked') allowed = false;
      if (fault === 'cancelled') await f.activity.cancelDrive();
      const cold = new OperatorActivity(native, environment);
      if (fault === 'lost reads') {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
          for (const count of [2, 3]) {
            vi.setSystemTime(Date.now() + 6000);
            await cold.alarm();
            expect(reads).toHaveLength(count);
          }
        } finally { vi.useRealTimers(); }
      } else await cold.reconcileDispatcherLease({ generation: 1 });
      const detail = await cold.getBrowserDetail();
      if (fault === 'lost acknowledgement' || fault === 'lost read' || fault === 'lost reads') {
        expect(intents).toEqual(fault === 'lost acknowledgement' ? [intents[0], intents[0]] : [intents[0]]);
        expect(reads).toEqual(Array(fault === 'lost reads' ? 3 : fault === 'lost read' ? 2 : 1).fill(reads[0]));
        expect((await cold.listSchedules()).filter(row => row.callback === 'reconcileDispatcherLease')).toEqual([]);
        expect(deliveries).toMatchObject([{ kind: 'prepare' }, { kind: 'settled', checkpoint: { row: 1 },
          settlement: { status: 'failed', reason: 'faulted' } }]);
        expect(detail).toMatchObject({ attention: true, collectionStatus: 'consumed', result: { rows: ['A unavailable'] } });
      } else {
        expect(intents).toHaveLength(1);
        expect(deliveries).toHaveLength(1);
        expect(detail).toMatchObject({ collectionStatus: 'unavailable', result: null });
        if (fault === 'cancelled' || fault === 'cancel during dispatch') {
          expect(stops).toEqual([reads[0]]);
          expect(await native.storage.get('dispatcher:lease')).toMatchObject({ status: 'unknown', aborted: true });
        }
      }
      expect(JSON.stringify(deliveries)).not.toMatch(/PRIVATE|requestId|submissionId|original-assertion|@example|codeflare-gateway/);
      expect(f.unsafe).toEqual([]);
    }));
});

describe('application-only Dispatcher collection', () => {
  it.each(['private invalid result', 'private invalid result after write'])(
    'REQ-OPERATOR-241: checks earlier deliveries before classifying a delegated schema failure (%s)', fault => fixture(async f => {
      const { received } = await applicationReport(f, ['first', 'second'], null, fault);
      expect(received).toMatchObject([{ kind: 'settled', checkpoint: { cursor: 'awaiting report' } }]);
      const wrote = fault === 'private invalid result after write';
      expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: wrote ? 'unknown' : 'failed', result: null });
      expect(await f.activity.agentTestRepairable(f.state.ownerKey, f.receipt.installationId)).toBe(!wrote);
      if (!wrote) expect(await f.activity.getDispatcherDiagnosticsV2(f.state.ownerKey, { view: 'summary' })).toMatchObject({
        status: 200, value: { capture: 'disabled', diagnosis: { collection: 'unconfirmed', firstFailure: {
          code: 'response-unusable', step: { name: 'collection', durationMs: expect.any(Number) } } } },
      });
      expect(await f.activity.getDispatcherDiagnostics(f.state.ownerKey)).toMatchObject({
        parent: { journal: { count: wrote ? 1 : 0, unresolved: 0 } } });
      expect(f.unsafe).toEqual([]);
    }));

  it.each([
    { position: 'first', failedOrdinal: 1, rows: ['A unavailable', 'B', 'C'] },
    { position: 'middle', failedOrdinal: 2, rows: ['B', 'A unavailable', 'C'] },
    { position: 'last', failedOrdinal: 3, rows: ['B', 'C', 'A unavailable'] },
    { position: 'only', failedOrdinal: 1, rows: ['A unavailable'] },
    // Identical opaque result to 'last': a successful assessment can also report unavailable evidence.
    { position: 'none', failedOrdinal: null, rows: ['B', 'C', 'A unavailable'] },
  ])('REQ-OPERATOR-048/098: collects the full immutable report with owner attention for exact failures (position=$position)',
    ({ failedOrdinal, rows }) => fixture(async f => {
      const { result, checkpoint, received, settlement, original } = await applicationReport(f, rows, failedOrdinal);
      expect(received).toMatchObject([{ checkpoint: { cursor: 'awaiting report' }, settlement }]);
      expect(JSON.stringify(received)).not.toMatch(/private-instance|private-request|submissionId|finish-token|original-assertion|@example/);
      const expected = { executionStatus: 'completed', collectionStatus: 'consumed', attention: failedOrdinal !== null,
        cleanupStatus: 'unknown', cleanupEvidence: 'shared-flue-no-release-ack' };
      const summary = await f.registry.getOwnedActivity(f.state.ownerKey, f.activityId);
      expect(summary).toMatchObject(expected);
      expect(summary).not.toHaveProperty('resultSummary');
      expect(summary).not.toHaveProperty('result');
      expect(JSON.stringify(summary)).not.toMatch(/private-instance|unavailable|Original answer|finish-token/);
      const delivered = structuredClone(received);
      const detail = await f.activity.getBrowserDetail();
      expect(detail).toMatchObject({ ...expected, checkpoint });
      expect(detail?.result).toEqual(result);
      const cold = new OperatorActivity(f.native, f.environment);
      const diagnostics = await cold.getDispatcherDiagnosticsV2(f.state.ownerKey, { view: 'summary' });
      expect(diagnostics).toMatchObject({ status: 200, value: { capture: 'disabled', diagnosis: {
        settlement: failedOrdinal === rows.length ? 'model_error' : 'answered',
        ...(failedOrdinal === null ? { code: 'none' } : { state: 'observed-failure', code: 'settlement-failed', nextCheck: 'inspect-failure' }) } } });
      expect(await cold.getBrowserSummary('f'.repeat(64))).toBeNull();
      expect(await cold.getBrowserDetail()).toEqual(detail);
      expect(await cold.getBrowserDetail({ effectReceipts: true })).toEqual(detail);
      if (failedOrdinal !== null) {
        const delivery = { deliveryDigest: digestText(`token-${failedOrdinal}`) };
        expect(await cold.readApplicationExecutionFacts({ ...f.authority, original: { ...original!, delivery },
          ledger: { ok: true, receipt: await f.registry.getManagementAdmission(f.activityId) } }))
          .toMatchObject({ status: 'delivery', settled: true, outcome: 'failed' });
      }
      expect(received).toEqual(delivered);
      expect(f.unsafe).toEqual([]);
    }));

  it('REQ-OPERATOR-048/098: collects an empty initial decision without a model or a final submission', () => fixture(async f => {
    const { result, received } = await applicationReport(f, [], null);
    expect(received).toMatchObject([{ initialData: { activityId: f.activityId } }]);
    expect(received[0]).not.toHaveProperty('settlement');
    expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'completed',
      collectionStatus: 'consumed', attention: false, result });
    expect(f.unsafe).toEqual([]);
  }));

  it.each([65537, 1048576, 1048577])('checks the actual %i-byte UTF-8 report independently of transport limits', bytes => fixture(async f => {
    const example = { rows: ['🧪'] };
    const rows = ['🧪' + 'x'.repeat(bytes - new TextEncoder().encode(JSON.stringify(example)).byteLength)];
    const { result } = await applicationReport(f, rows, null);
    const cold = new OperatorActivity(f.native, f.environment);
    if (bytes <= 1048576) {
      expect((await cold.getBrowserDetail())?.result).toEqual(result);
      expect(await cold.collectBrowserResult()).toMatchObject({ ok: true, detail: { result } });
    } else {
      expect(await cold.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
      expect(await cold.getBrowserDetail()).toMatchObject({ executionStatus: 'unknown', result: null });
    }
    expect(f.unsafe).toEqual([]);
  }));

  it('refuses another drive or a generic child commit during an admitted assessment', () => fixture(async f => {
    const { admission } = await prepareApplication(f, {});
    await f.native.storage.put('admission', admission);
    const drive = await f.activity.beginDrive();
    expect(drive).toMatchObject({ ok: true, state: { status: 'running', generation: 1 } });
    expect(await f.activity.beginDrive()).toEqual({ ok: false, reason: 'drive-active' });
    expect(await f.activity.commitDrive(1, { schemaVersion: 1, status: 'waiting', checkpoint: null }))
      .toEqual({ ok: false, reason: 'invalid-update' });
    expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
  }));

  it.each(['missing proof', 'duplicate delivery', 'duplicate instance', 'foreign generation', 'foreign receipt', 'foreign request',
    'missing settlement', 'pending', 'aborted', 'changed checkpoint', 'contradictory outcome', 'missing operation', 'unknown write',
    'revoked during completion', 'expired', 'stale package', 'invalid result', 'unmatched write proof'])(
    'REQ-OPERATOR-048/098: refuses final collection on %s despite a complete application report', fault => fixture(async f => {
      const { received } = await applicationReport(f, ['B', 'C', 'A unavailable'], 3, fault);
      if (fault === 'revoked during completion' || fault === 'invalid result') expect(received).toHaveLength(1);
      expect(await f.activity.getBrowserDetail()).toMatchObject({ collectionStatus: 'unavailable', result: null });
      expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
      expect(f.unsafe).toEqual([]);
    }));
});

async function terminal(f: Fixture) {
  const result = { application: 'independent', value: ['opaque', 42] };
  const checkpoint = { cursor: 'original' };
  const state = { ...f.state, browserCollectionConsumed: true,
    drive: { generation: 1, status: 'completed', result, checkpoint }, diagnosticFence: undefined };
  delete state.diagnosticFence;
  const lease = { ...f.profile, status: 'settled', terminalAt: Date.now() - 1,
    application: { ...f.profile.application, completed: true, attention: false,
      checkpointDigest: hash(checkpoint), resultDigest: hash(result) } };
  await f.native.storage.put({ admission: state, 'dispatcher:lease': lease,
    'dispatcher:journal': { generation: 1, count: 0, nextOrdinal: 0, unresolved: 0 } });
  return { state, lease, result, checkpoint };
}

async function seedCompletedRetry(f: Fixture, kind: 'managed' | 'native') {
  const firstKey = 'dispatcher:inference-attempt:1:model:1';
  const lastKey = 'dispatcher:inference-attempt:1:model:2';
  const firstBody = JSON.stringify({ error: { type: 'server_error' } });
  const lastBody = JSON.stringify({ choices: [{ finish_reason: 'stop' }] });
  const firstDigest = createHash('sha256').update(firstBody).digest('hex');
  const lastDigest = createHash('sha256').update(lastBody).digest('hex');
  const firstResponse = kind === 'managed' ? `${firstKey}:response` : 'dispatcher:native-response:native-first';
  const lastResponse = kind === 'managed' ? 'dispatcher:response:model' : 'dispatcher:native-response:native-last';
  const binding = { resource: 'inference', submissionId: 'original-submission', deliveryToken: 'original-token' };
  const wireDigest = hash('original-wire');
  const operation = { generation: 1, ordinal: kind === 'managed' ? 0 : 1, phase: 'completed',
    requestDigest: hash('model'), responseDigest: lastDigest, deliveryBinding: binding,
    ...(kind === 'managed' ? { inference: { version: 1, attempt: 2 } }
      : { native: { handle: 'native-last', profileDigest: hash('profile'), attempt: 2,
        phase: 'committed', outcome: 'completed', wireDigest, deliveryToken: binding.deliveryToken } }) };
  const first = { index: 1, ordinal: 0, phase: 'completed', notBefore: 0, classification: 'retryable',
    responseKey: firstResponse, responseDigest: firstDigest, ...(kind === 'managed' ? { successor: 2 } : {}) };
  const last = { index: 2, ordinal: 1, phase: 'completed', notBefore: 0, classification: 'usable',
    responseKey: lastResponse, responseDigest: lastDigest };
  await f.native.storage.put({
    'dispatcher:journal': { generation: 1, count: 2, nextOrdinal: 2, unresolved: 0 },
    'dispatcher:operation:1:model': operation, [firstKey]: first, [lastKey]: last,
    [firstResponse]: { status: 503, contentType: 'application/json', body: firstBody, sha256: firstDigest },
    [lastResponse]: { status: 200, contentType: 'application/json', body: lastBody, sha256: lastDigest },
    ...(kind === 'native' ? {
      'dispatcher:native-handle:native-first': { generation: 1, operationId: 'model', deliveryToken: binding.deliveryToken },
      'dispatcher:native-handle:native-last': { generation: 1, operationId: 'model', deliveryToken: binding.deliveryToken },
      [`dispatcher:native-wire:1:${binding.deliveryToken}:${wireDigest}`]: 'model',
    } : {}),
  });
  return { firstKey, lastKey, first, last };
}

describe('generic completed facts are original SDK settlement, not application policy', () => {
  it('returns opaque original result/checkpoint only with exact collection and settlement, without retiring or driving', () => fixture(async f => {
    const saved = await terminal(f);
    const before = structuredClone(await f.native.storage.list());
    expect(await f.activity.readApplicationExecutionFacts(f.authority)).toEqual({ status: 'value', activityId: f.activityId,
      generation: 1, releaseDigest: f.receipt.selection.release.bundleDigest, inputDigest: f.receipt.intentDigest,
      terminalAt: saved.lease.terminalAt, collected: true, settled: true,
      unknownEffects: false, result: saved.result, checkpoint: saved.checkpoint });
    expect(await f.activity.retireApplicationExecution({ ...f.authority, proofVersion: 'a'.repeat(64) }))
      .toEqual({ status: 'unavailable' });
    expect(await f.native.storage.list()).toEqual(before);
    expect(f.unsafe).toEqual([]);
  }));

  it.each(['managed', 'native'] as const)(
    'REQ-OPERATOR-211 AC4: retired %s retry journals cannot certify a new settlement', kind => fixture(async f => {
      await terminal(f);
      await seedCompletedRetry(f, kind);
      const before = await f.native.storage.list();
      expect(await f.activity.readApplicationExecutionFacts(f.authority)).toEqual({ status: 'unavailable' });
      expect(await f.native.storage.list()).toEqual(before);
      expect(f.unsafe).toEqual([]);
    }));

  it.each(['managed', 'native'].flatMap(kind =>
    ['missing-attempt', 'duplicate-charge', 'unsettled-attempt', 'wrong-response', 'foreign-attempt', 'uncertain-write']
      .map(fault => ({ kind: kind as 'managed' | 'native', fault }))))(
    'REQ-OPERATOR-211 AC4: $kind retry with $fault cannot certify completed execution', ({ kind, fault }) => fixture(async f => {
      await terminal(f);
      const retry = await seedCompletedRetry(f, kind);
      if (fault === 'missing-attempt') await f.native.storage.delete(retry.firstKey);
      if (fault === 'duplicate-charge') await f.native.storage.put(retry.lastKey, { ...retry.last, ordinal: 0 });
      if (fault === 'unsettled-attempt') await f.native.storage.put(retry.firstKey, { ...retry.first, phase: 'in-flight' });
      if (fault === 'wrong-response') await f.native.storage.put(retry.lastKey, { ...retry.last, responseDigest: hash('foreign') });
      if (fault === 'foreign-attempt') {
        await f.native.storage.put('dispatcher:inference-attempt:2:model:1', retry.first);
        await f.native.storage.delete(retry.firstKey);
      }
      if (fault === 'uncertain-write') await f.native.storage.put({
        'dispatcher:operation:1:write': { generation: 1, ordinal: 2, phase: 'unknown', requestDigest: hash('write'),
          request: { method: 'POST', url: 'https://api.github.com/repos/acme/updates/issues/1/comments' } },
        'dispatcher:journal': { generation: 1, count: 3, nextOrdinal: 3, unresolved: 1 },
      });
      const before = await f.native.storage.list();
      expect(await f.activity.readApplicationExecutionFacts(f.authority)).toEqual({ status: 'unavailable' });
      expect(await f.native.storage.list()).toEqual(before);
    }));

  it.each(['uncollected', 'unsettled', 'wrong-submission', 'foreign-generation', 'foreign-release', 'foreign-input',
    'future-terminal', 'missing-result', 'changed-result', 'wrong-wire', 'unknown-write', 'unknown-kind',
    'foreign-operation-generation', 'unaccounted-journal', 'publication', 'profile'] as const)(
    '%s never becomes terminal proof or a never-started fallback', name => fixture(async f => {
      const saved = await terminal(f);
      const state = saved.state as Record<string, any>, lease = saved.lease as Record<string, any>;
      if (name === 'uncollected') state.browserCollectionConsumed = false;
      if (name === 'unsettled') lease.status = 'unknown';
      if (name === 'wrong-submission') lease.receipt = { submissionId: 1, id: 'other', requestId: 'foreign' };
      if (name === 'foreign-generation') lease.generation = 2;
      if (name === 'foreign-release') lease.artifactDigest = 'a'.repeat(64);
      if (name === 'foreign-input') lease.inputDigest = 'a'.repeat(64);
      if (name === 'future-terminal') lease.terminalAt = Date.now() + 60_000;
      if (name === 'wrong-wire') lease.application.checkpointDigest = hash('foreign');
      if (name === 'missing-result') state.drive.result = null;
      if (name === 'changed-result') state.drive.result = { forged: true };
      if (name === 'unknown-write' || name === 'unknown-kind' || name === 'foreign-operation-generation') {
        await f.native.storage.put(`dispatcher:operation:${name === 'foreign-operation-generation' ? 2 : 1}:original`, {
          generation: name === 'foreign-operation-generation' ? 2 : 1, requestDigest: 'a'.repeat(64), phase: 'unknown', ordinal: 0,
          ...(name === 'unknown-kind' ? {} : { request: { method: 'POST', url: 'https://api.github.com/original' } }),
        });
        await f.native.storage.put('dispatcher:journal', { generation: 1, count: 1, nextOrdinal: 1, unresolved: 1 });
      }
      if (name === 'unaccounted-journal') await f.native.storage.put('dispatcher:journal', { generation: 1, count: 1, nextOrdinal: 1, unresolved: 0 });
      if (name === 'publication') await f.native.storage.put('renovate:publication', { unknown: true });
      if (name === 'profile') await f.native.storage.put('dispatcher:profile-lease', f.profile);
      await f.native.storage.put({ admission: state, 'dispatcher:lease': lease });
      await assertLocal(f, false);
    }));
});

describe('authorized recovery facts preserve original owner history', () => {
  const request = (f: Fixture) => ({ human: f.authority.current.human, deadline: f.authority.current.deadline,
    original: f.authority.original, ledger: f.authority.ledger });
  it.each(['completed', 'unsent', 'uncertain', 'wrong profile', 'wrong turn', 'foreign assessment', 'missing body',
    'corrupt body', 'duplicate ordinal', 'wrong tool', 'mixed layout', 'unsent with reply', 'foreign delivery',
    'unbound tool', 'wrong artifact', 'foreign owner', 'write in tool', 'changed status', 'unsent after claim', 'missing claim', 'wrong transport'] as const)(
    'REQ-OPERATOR-229: checks original model and tool evidence before releasing a fenced activity (%s)', fault => fixture(async f => {
      const assessmentId = `${f.activityId}.${'f'.repeat(64)}`;
      const profileDigest = hash('owner profile');
      const delivery = 'delivery-1';
      const id = `model-${hash([assessmentId, 0])}`;
      const body = JSON.stringify({ type: 'done', reason: 'stop', message: { role: 'assistant', content: [] } });
      const source = JSON.stringify({ url: 'https://docs.example.test/notes', status: 200, headers: {}, body: 'original' });
      const { artifactDigest, inputDigest, expiresAt } = f.profile;
      const unsent = fault.startsWith('unsent');
      const lease = { generation: 1, hosting: 'application', status: 'unknown', artifactDigest, inputDigest, expiresAt,
        assessment: { id: assessmentId, tools: [] }, configuredSelection: { source: 'managed', profileDigest },
        application: { ...f.profile.application, delivery: { token: delivery, ordinal: 1 } } };
      await f.native.storage.put({ 'dispatcher:lease': lease,
        'dispatcher:journal': { generation: 1, count: 2, nextOrdinal: 2, unresolved: fault === 'uncertain' ? 1 : 0 },
        [`dispatcher:operation:1:${id}`]: { generation: 1, ordinal: 0, requestDigest: hash('request'),
          phase: fault === 'uncertain' ? 'unknown' : 'completed',
          model: { assessmentId: fault === 'foreign assessment' ? `${f.activityId}.${'b'.repeat(64)}` : assessmentId,
            delivery: fault === 'foreign delivery' ? 'other' : delivery,
            profileDigest: fault === 'wrong profile' ? hash('other') : profileDigest, turn: fault === 'wrong turn' ? 1 : 0 },
          ...(unsent ? { terminalOutcome: 'not-sent' } : { responseDigest: digestText(body) }),
          ...(fault === 'unsent after claim' || !unsent && fault !== 'missing claim' ? { modelSend: fault === 'wrong transport' ? 'native' : 'rest' } : {}) },
        ...(['missing body', 'unsent', 'unsent after claim'].includes(fault) ? {} : { [`dispatcher:response:${id}`]: {
          status: fault === 'changed status' ? 403 : 200, contentType: 'application/json', body: fault === 'corrupt body' ? '{}' : body } }),
        'dispatcher:operation:1:notes': { generation: 1, ordinal: fault === 'duplicate ordinal' ? 0 : 1,
          requestDigest: hash('notes'), phase: 'completed', responseDigest: digestText(source),
          step: { scope: 'tool', activityId: fault === 'foreign owner' ? 'other' : f.activityId, generation: 1,
            artifactDigest: fault === 'wrong artifact' ? hash('other') : artifactDigest, inputDigest, delivery,
            assessmentId: fault === 'unbound tool' ? `${f.activityId}.${'e'.repeat(64)}` : assessmentId, taskId: fault === 'wrong tool' ? 0 : 1, toolDigest: hash(['notes', {}]) },
          request: { method: fault === 'write in tool' ? 'POST' : 'GET', url: 'https://docs.example.test/notes' } },
        'dispatcher:response:notes': { status: 200, contentType: 'application/json', body: source },
        ...(fault === 'mixed layout' ? { 'dispatcher:operations': {} } : {}),
      });
      const before = await f.native.storage.list();
      const facts = await f.activity.readRecoveryFacts(request(f));
      expect(facts.resettable).toBe(fault === 'completed' || fault === 'unsent');
      expect(await f.native.storage.list()).toEqual(before);
      expect(f.unsafe).toEqual([]);
    }));

  it.each(['zero', 'get-model', 'unbound-sdk-http', 'earlier-delivery-model', 'response-cache', 'orphan-response-cache', 'retained-result',
    'settlement-cache', 'orphan-settlement-cache', 'missing-settlement-chunk',
    'missing-journal', 'invalid-aggregate', 'invalid-lease', 'lease-generation', 'lease-artifact', 'lease-input',
    'missing-fence', 'incomplete', 'write', 'unknown-kind', 'different-requester',
    'foreign-generation', 'ordinal-gap', 'count-mismatch', 'active', 'publication', 'session'] as const)(
    'classifies %s without SDK receipt, mutation or new execution', name => fixture(async f => {
      const settlement = new TextEncoder().encode('retired');
      const lease = { ...f.profile, status: 'unknown', application: { ...f.profile.application,
        delivery: { token: 'original-delivery', ordinal: 1 },
        ...(name === 'missing-settlement-chunk' ? { version: 0 } : {}) } };
      const state = structuredClone(f.state) as Record<string, any>;
      const authority = request(f);
      const step = { scope: 'application', activityId: f.activityId, generation: 1, artifactDigest: f.profile.artifactDigest,
        inputDigest: f.profile.inputDigest, delivery: 'original-delivery' };
      const assessmentId = `${f.activityId}.${hash('original')}`;
      const profileDigest = hash('selected');
      const modelId = `model-${hash([assessmentId, 0])}`;
      const sourceBody = JSON.stringify({ url: 'https://api.github.com/repos/acme/updates', status: 200, headers: {}, body: 'original' });
      const modelBody = JSON.stringify({ type: 'done', reason: 'stop', message: { role: 'assistant', content: [] } });
      const operations = name === 'zero' ? [] : [
        { generation: 1, ordinal: 0, phase: 'completed', requestDigest: 'a'.repeat(64), step, responseDigest: digestText(sourceBody),
          request: { method: 'GET', url: 'https://api.github.com/repos/acme/updates' } },
        { generation: 1, ordinal: 1, phase: 'completed', requestDigest: 'b'.repeat(64), responseDigest: digestText(modelBody), modelSend: 'rest',
          model: { assessmentId, profileDigest, turn: 0, delivery: name === 'earlier-delivery-model' ? 'earlier' : step.delivery } },
      ] as Array<Record<string, any>>;
      Object.assign(lease, { hosting: 'application', assessment: { id: assessmentId, tools: [] }, configuredSelection: { source: 'managed', profileDigest },
        application: lease.application });
      if (name === 'unbound-sdk-http') {
        delete operations[1].model;
        operations[1].sdkHttp = { permitId: 'original-permit', attempts: 1, phase: 'completed', responseKey: `dispatcher:response:${modelId}` };
      }
      if (name === 'incomplete') operations[0].phase = 'unknown';
      if (name === 'write') operations[0].request.method = 'POST';
      if (name === 'unknown-kind') delete operations[0].request;
      if (name === 'foreign-generation') operations[0].generation = 3;
      if (name === 'ordinal-gap') operations[0].ordinal = 5;
      if (name === 'different-requester') authority.human = { ...authority.human, subject: 'foreign', email: 'other@example.test' };
      if (name === 'active') state.drive = { ...state.drive, generation: 1, status: 'running' };
      if (name === 'lease-generation') lease.generation = 2;
      if (name === 'lease-artifact') lease.artifactDigest = 'f'.repeat(64);
      if (name === 'lease-input') lease.inputDigest = 'f'.repeat(64);
      if (name === 'missing-fence') delete state.diagnosticFence;
      await f.native.storage.put({ admission: state, 'dispatcher:lease': name === 'invalid-lease' ? null : lease,
        ...(name === 'invalid-aggregate' ? { 'dispatcher:operations': null } : {}),
        ...(name === 'missing-journal' ? {} : { 'dispatcher:journal': {
          generation: 1, count: operations.length + (name === 'count-mismatch' ? 1 : 0),
          nextOrdinal: operations.length, unresolved: 0 } }),
        ...Object.fromEntries(operations.map((value, index) => [`dispatcher:operation:1:${index ? modelId : 'op-0'}`, value])),
        ...(operations.length ? { 'dispatcher:response:op-0': { status: 200, contentType: 'application/json', body: sourceBody },
          [`dispatcher:response:${modelId}`]: { status: 200, contentType: 'application/json', body: modelBody } } : {}),
        ...(name === 'orphan-response-cache' ? { 'dispatcher:response:unaccounted': { body: 'unbound bytes' } } : {}),
        ...(name === 'retained-result' ? { 'dispatcher:result:1': { original: 'retained result' } } : {}),
        ...(['settlement-cache', 'orphan-settlement-cache'].includes(name)
          ? { 'dispatcher:application-settlement:1:0': settlement } : {}),
        ...(name === 'publication' ? { 'renovate:publication': { effect: true } } : {}),
        ...(name === 'session' ? { ownedSession: { sessionId: 'old-session' } } : {}),
      });
      const before = structuredClone(await f.native.storage.list());
      const alarm = await f.native.storage.getAlarm();
      const result = await f.activity.readRecoveryFacts(authority);
      if (name === 'unbound-sdk-http') expect(result).toEqual({ resettable: false, reason: 'unknown-operation' });
      expect(result.resettable).toBe(['zero', 'get-model', 'response-cache', 'different-requester'].includes(name));
      if (result.resettable) expect(result).toMatchObject({ reason: 'fenced-no-write', proofDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
        origin: { terminalAt: state.diagnosticFence.timestamp } });
      if (name === 'different-requester') {
        expect(result).not.toHaveProperty('invocation');
        expect(JSON.stringify(result)).not.toContain(f.invocationJson);
        expect(JSON.stringify(result)).not.toContain(f.state.privateEvidence.token);
      }
      expect(await f.native.storage.list()).toEqual(before);
      expect(await f.native.storage.getAlarm()).toBe(alarm);
      expect(await f.registry.getManagementAdmission(f.activityId)).toEqual(f.receipt);
      expect(f.unsafe).toEqual([]);
    }));
  it.each([
    [true, 'bound'], [false, 'bound'], [true, 'absent'], [false, 'absent'],
    [true, 'unrelated'], [false, 'unrelated'],
  ] as const)('REQ-OPERATOR-210 AC3: logging=%s diagnostic binding=%s recovers the retained 42-operation failure without terminal SDK receipt or history mutation', (loggingEnabled, diagnostics) => fixture(async f => {
    const state = structuredClone(f.state) as Record<string, any>;
    state.receipt.selection.operator.policy = { ...state.receipt.selection.operator.policy, loggingEnabled };
    if (diagnostics === 'absent') delete state.diagnosticBinding;
    if (diagnostics === 'unrelated') state.diagnosticBinding = {
      generation: 99, artifactDigest: 'f'.repeat(64), inputDigest: 'e'.repeat(64),
    };
    await f.setLedger(state.receipt);
    const authority = { ...request(f), ledger: { ok: true as const, receipt: state.receipt } };
    const profile = f.profile;
    const entries: Record<string, unknown> = {};
    const assessmentId = `${f.activityId}.${hash('discovery')}`;
    const profileDigest = hash('profile');
    const delivery = 'discovery';
    for (let ordinal = 0; ordinal < 42; ordinal++) {
      const turn = ordinal - 40;
      const id = turn < 0 ? `operation-${ordinal}` : `model-${hash([assessmentId, turn])}`;
      const url = `https://api.github.com/repos/acme/updates/pulls/${ordinal + 1}`;
      const body = JSON.stringify(turn < 0 ? { url, status: 200, headers: {}, body: `original-response-${ordinal}` }
        : { type: 'done', reason: 'stop', message: { role: 'assistant', content: [] } });
      entries[`dispatcher:operation:1:${id}`] = { generation: 1, ordinal, phase: 'completed', requestDigest: hash(id),
        responseDigest: digestText(body), ...(turn < 0 ? { request: { method: 'GET', url },
          step: { scope: 'application', activityId: f.activityId, generation: 1, artifactDigest: profile.artifactDigest,
            inputDigest: profile.inputDigest, delivery } } : { modelSend: 'rest', model: { assessmentId, delivery, profileDigest, turn } }) };
      entries[`dispatcher:response:${id}`] = { status: 200, contentType: 'application/json', body };
    }
    await f.native.storage.put({ admission: state, ...entries,
      'dispatcher:lease': { ...profile, hosting: 'application', status: 'unknown', assessment: { id: assessmentId, tools: [] },
        configuredSelection: { source: 'managed', profileDigest }, application: { ...f.profile.application, delivery: { token: delivery, ordinal: 1 } } },
      'dispatcher:journal': { generation: 1, count: 42, nextOrdinal: 42, unresolved: 0 } });
    const before = await f.native.storage.list();
    expect(await f.activity.readRecoveryFacts(authority)).toMatchObject({ resettable: true, reason: 'fenced-no-write',
      origin: { generation: 1, deadline: state.intent.deadline, terminalAt: state.diagnosticFence.timestamp } });
    expect(await f.native.storage.list()).toEqual(before);
    expect(await f.registry.getManagementAdmission(f.activityId)).toEqual(state.receipt);
    expect(f.unsafe).toEqual([]);
  }));
});

// REQ-OPERATOR-090/091: original immutable admission AND current observation
// authorize historical raw bytes, independently of the execution safety verdict.
describe('generic historical execution private capture', () => {
  it.each([
    [true, true], [true, false], [false, true], [false, false], ['unproven', true],
  ] as const)('original=%s current=%s captures only proven ON history', (original, current) => fixture(async f => {
    const state = structuredClone(f.state) as Record<string, any>;
    state.receipt.selection.operator.policy.loggingEnabled = original === 'unproven' ? 'invalid' : original;
    state.executionContext.policyDigest = hash(state.receipt.selection.installation.policy);
    f.authority.ledger = { ok: true, receipt: state.receipt };
    f.authority.observationLoggingEnabled = current;
    const raw = { generation: 1, phase: 'unknown', requestDigest: 'a'.repeat(64),
      request: { method: 'POST', url: 'https://api.github.com/synthetic' },
      response: { token: 'SYNTHETIC_HISTORICAL_RESPONSE_秘密🧪'.repeat(3000) } };
    await f.native.storage.put({ admission: state, 'dispatcher:operation:orphan': raw });
    const before = new Map([...await f.native.storage.list()].filter(([key]) => !key.startsWith('operator-raw')));
    const facts = await f.activity.readApplicationExecutionFacts(f.authority);
    expect(facts).toEqual({ status: 'unavailable' });
    expect(JSON.stringify(facts)).not.toContain('SYNTHETIC_HISTORICAL');
    expect(await f.activity.retireApplicationExecution({ ...f.authority, proofVersion: 'a'.repeat(64) }))
      .toEqual({ status: 'unavailable' });
    const records: Array<{ stage: string; value: unknown }> = [];
    const storage = await createOwnerRawCaptureStorage(f.environment, f.native.storage, async () => {});
    const scope = { ownerKey: f.authority.original.ownerKey,
      scope: { kind: 'activity' as const, activityId: f.activityId, generation: 2 } };
    let cursor: string | undefined;
    do {
      const page = await discoverRawCaptures({ scope, storage, cursor, authorize: async () => {} });
      expect(page.status).toBe('complete');
      for (const binding of page.bindings) {
        const archive = await readRawCapture({ binding, storage });
        expect(archive.status).toBe('complete');
        records.push(...archive.records);
      }
      cursor = page.cursor ?? undefined;
    } while (cursor);
    if (original === true && current) {
      expect(records).toContainEqual({ stage: 'application-execution-ledger', value: captureRawValue(f.authority.ledger) });
      expect(records).toContainEqual({ stage: 'application-execution-runtime', value: [['dispatcher:operation:orphan', raw]] });
      expect(records).toContainEqual({ stage: 'application-execution-original', value: captureRawValue({
        state, retirement: undefined,
      }) });
    } else expect(records).toEqual([]);
    expect(new Map([...await f.native.storage.list()].filter(([key]) => !key.startsWith('operator-raw')))).toEqual(before);
    expect(f.unsafe).toEqual([]);
  }));

  it('capture storage failure preserves a positive local proof and retirement', () => fixture(async f => {
    f.authority.observationLoggingEnabled = true;
    f.environment.ENCRYPTION_KEY = 'invalid';
    const facts = await f.activity.readApplicationExecutionFacts(f.authority);
    expect(facts.status).toBe('never-started');
    if (facts.status !== 'never-started') throw Error('Missing proof');
    expect(await f.activity.retireApplicationExecution({ ...f.authority, proofVersion: facts.proofVersion }))
      .toMatchObject({ status: 'retired' });
    expect(await f.native.storage.get('admission')).toEqual(f.state);
    expect(f.unsafe).toEqual([]);
  }));
});

it('historical ON runtime read failure retains its error but cannot certify snapshot correlation', () => fixture(async f => {
  f.authority.observationLoggingEnabled = true;
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(historyCaptureId);
  const original = new Error('SYNTHETIC_RUNTIME_READ_FAILURE', { cause: new Error('SYNTHETIC_STORAGE_CAUSE') });
  const before = await f.native.storage.get('admission');
  const transaction = f.native.storage.transaction.bind(f.native.storage);
  const fault = vi.spyOn(f.native.storage, 'transaction').mockImplementation((async (work: (tx: DurableObjectTransaction) => Promise<unknown>) =>
    transaction(tx => work(new Proxy(tx, { get(object, property) {
      if (property === 'list') return () => { throw original; };
      const member = Reflect.get(object, property, object);
      return typeof member === 'function' ? member.bind(object) : member;
    } })))) as typeof f.native.storage.transaction);
  try {
    expect(await f.activity.readApplicationExecutionFacts(f.authority)).toEqual({ status: 'unavailable' });
    expect(await f.activity.retireApplicationExecution({ ...f.authority, proofVersion: 'a'.repeat(64) }))
      .toEqual({ status: 'unavailable' });
  } finally { fault.mockRestore(); }
  const storage = await createOwnerRawCaptureStorage(f.environment, f.native.storage, async () => {});
  const page = await discoverRawCaptures({ storage, scope: { ownerKey: f.authority.original.ownerKey,
    scope: { kind: 'activity', activityId: f.activityId, generation: 2 } }, authorize: async () => {} });
  expect(page).toMatchObject({ status: 'complete', bindings: [] });
  const archive = await readRawCapture({ storage, binding: historyCaptureBinding(f) });
  expect(archive.status).toBe('incomplete');
  const records = await storedHistoryFrames(f);
  expect(records).toContainEqual({ stage: 'application-execution-error', value: captureRawValue(original) });
  expect(await f.native.storage.get('admission')).toEqual(before);
  expect(await f.native.storage.get('application:retirement')).toBeUndefined();
  expect(f.unsafe).toEqual([]);
}));

const historyCaptureId = '00000000-0000-4000-8000-000000000001';
const historyCaptureBinding = (f: Fixture) => ({ ownerKey: f.authority.original.ownerKey,
  installationId: f.authority.original.installationId, releaseId: 'release', captureId: historyCaptureId,
  scope: { kind: 'activity' as const, activityId: f.activityId, generation: 2 } });

/** Private v1 encrypted frame contract: inspect durable bytes while their producer
 * is paused, before any complete receipt/locator is allowed to exist. */
async function storedHistoryFrames(f: Fixture, list: typeof f.native.storage.list = f.native.storage.list.bind(f.native.storage), newestOnly = false) {
  const binding = historyCaptureBinding(f);
  const context = JSON.stringify(['codeflare-operator-raw-v1', binding.ownerKey, binding.installationId,
    binding.releaseId, binding.captureId, 'activity', f.activityId, 2]);
  const prefix = `operator-raw:v1:${createHash('sha256').update(context).digest('hex')}/`;
  const key = (await getOrImportKey(f.environment))!;
  const batches = new Map<number, Array<{ part: number; bytes: Buffer }>>();
  const frames = await list<string>({ prefix });
  const latest = newestOnly ? Math.max(-1, ...[...frames.keys()].flatMap(name => {
    const match = /\/segment-\d+-(\d+)-\d+$/.exec(name);
    return match ? [Number(match[1])] : [];
  })) : -1;
  for (const [name, value] of frames) {
    const frame = /\/segment-(\d+)-(\d+)-(\d+)$/.exec(name);
    if (!frame) continue;
    const [ordinal, batch, part] = frame.slice(1).map(Number);
    if (newestOnly && batch !== latest) continue;
    const text = await decryptFromKV(value.slice(3), key, JSON.stringify([context, ordinal, batch, part]));
    const parts = batches.get(batch) ?? [];
    parts.push({ part, bytes: Buffer.from(text, 'base64') }); batches.set(batch, parts);
  }
  const records: Array<{ stage: string; value: unknown }> = [];
  for (const parts of batches.values()) {
    try { records.push(...JSON.parse(Buffer.concat(parts.sort((a, b) => a.part - b.part).map(part => part.bytes)).toString('utf8'))); }
    catch { /* An unfinished frame is not evidence of a persisted record. */ }
  }
  return records;
}

it('persists each large history page before reading the next and reconstructs every original record', () => fixture(async f => {
  f.authority.observationLoggingEnabled = true;
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(historyCaptureId);
  const retained = new Map<string, { text: string }>(Array.from({ length: 260 }, (_, index) => [
    `dispatcher:diagnostics:retained:${String(index).padStart(3, '0')}`,
    { text: `SYNTHETIC_HISTORY_${index}_秘密` + 'x'.repeat(8192) },
  ] as const));
  for (const [key, value] of retained) await f.native.storage.put(key, value);
  const list = f.native.storage.list.bind(f.native.storage);
  const persisted = new Set<string>();
  const checkBackpressure = async (options: { prefix?: string; startAfter?: string } = {}) => {
    if (options.prefix !== 'dispatcher:' || !options.startAfter || persisted.has(options.startAfter)) return;
    const records = await storedHistoryFrames(f, list, true);
    expect(records).toContainEqual({ stage: 'application-execution-runtime',
      value: [[options.startAfter, retained.get(options.startAfter)]] });
    persisted.add(options.startAfter);
  };
  vi.spyOn(f.native.storage, 'list').mockImplementation((async (options?: { prefix?: string; startAfter?: string; limit?: number }) => {
    await checkBackpressure(options); return list(options);
  }) as typeof f.native.storage.list);
  const transaction = f.native.storage.transaction.bind(f.native.storage);
  vi.spyOn(f.native.storage, 'transaction').mockImplementation((async (work: (tx: DurableObjectTransaction) => Promise<unknown>) => transaction(tx => work(new Proxy(tx, {
    get(object, property) {
      const value = Reflect.get(object, property, object);
      if (property === 'list') return async (options: { prefix?: string; startAfter?: string }) => {
        await checkBackpressure(options); return value.call(object, options);
      };
      return typeof value === 'function' ? value.bind(object) : value;
    },
  })))) as typeof f.native.storage.transaction);
  expect(await f.activity.readApplicationExecutionFacts(f.authority)).toMatchObject({ status: 'never-started' });
  const storage = await createOwnerRawCaptureStorage(f.environment, f.native.storage, async () => {});
  const archive = await readRawCapture({ storage, binding: historyCaptureBinding(f) });
  expect(archive.status).toBe('complete');
  expect(new Map(archive.records.filter(record => record.stage === 'application-execution-runtime')
    .flatMap(record => record.value as Array<[string, unknown]>))).toEqual(retained);
  expect(await f.native.storage.get('admission')).toEqual(f.state);
  expect(f.unsafe).toEqual([]);
}), 30_000);

it.each(['lease', 'effect', 'diagnostic'] as const)('a concurrent %s invalidates capture correlation without changing independent proof rules', kind => fixture(async f => {
  f.authority.observationLoggingEnabled = true;
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(historyCaptureId);
  const list = f.native.storage.list.bind(f.native.storage);
  let inserted = false;
  const key = kind === 'lease' ? 'dispatcher:lease' : kind === 'effect'
    ? 'dispatcher:operation:concurrent' : 'dispatcher:diagnostics:concurrent';
  const evidence = kind === 'lease' ? { generation: 1, status: 'unknown' }
    : kind === 'effect' ? { generation: 1, phase: 'unknown', request: { method: 'POST', url: 'https://api.github.com/synthetic' } }
      : { stage: 'observed', value: 'SYNTHETIC_DIAGNOSTIC' };
  vi.spyOn(f.native.storage, 'list').mockImplementation((async (options?: { prefix?: string; startAfter?: string; limit?: number }) => {
    const page = await list(options);
    if (!inserted && options?.prefix === 'dispatcher:') {
      inserted = true; await f.native.storage.put(key, evidence);
    }
    return page;
  }) as typeof f.native.storage.list);
  const facts = await f.activity.readApplicationExecutionFacts(f.authority);
  if (kind === 'diagnostic') expect(facts).toMatchObject({ status: 'never-started' });
  else expect(facts).toEqual({ status: 'unavailable' });
  const storage = await createOwnerRawCaptureStorage(f.environment, f.native.storage, async () => {});
  expect((await readRawCapture({ storage, binding: historyCaptureBinding(f) })).status).toBe('incomplete');
  expect(await f.native.storage.get(key)).toEqual(evidence);
  expect(await f.native.storage.get('admission')).toEqual(f.state);
  expect(await f.native.storage.get('application:retirement')).toBeUndefined();
  expect(f.unsafe).toEqual([]);
}));

it('retains complete supported large responses without exceeding the source live-payload allowance', () => fixture(async f => {
  f.authority.observationLoggingEnabled = true;
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(historyCaptureId);
  const body = 'x'.repeat(1024 * 1024 - 128) + '終';
  const retained = new Map(Array.from({ length: 3 }, (_, index) => [
    `dispatcher:response:large-${index}`, { status: 200, body, contentType: 'text/plain' },
  ] as const));
  for (const [key, value] of retained) await f.native.storage.put(key, value);
  // Model a producer whose supported values fit individually but whose live
  // returned payload allowance does not permit buffering several at once.
  const cached = new Map<string, number>();
  const bounded = async (read: () => Promise<Map<string, unknown>>, options?: { prefix?: string; noCache?: boolean }) => {
    const page = await read();
    if (options?.prefix === 'dispatcher:') {
      let pageBytes = 0;
      for (const [key, value] of page) {
        const size = new TextEncoder().encode(JSON.stringify(value)).byteLength;
        pageBytes += size;
        if (!options.noCache) cached.set(key, size);
      }
      const liveBytes = Math.max(pageBytes, [...cached.values()].reduce((total, size) => total + size, 0));
      if (liveBytes > 1200 * 1024) throw new Error('Synthetic source live-payload allowance exceeded');
    }
    return page;
  };
  const list = f.native.storage.list.bind(f.native.storage);
  vi.spyOn(f.native.storage, 'list').mockImplementation((async (options?: { prefix?: string; startAfter?: string; limit?: number; noCache?: boolean }) =>
    bounded(() => list(options), options)) as typeof f.native.storage.list);
  const transaction = f.native.storage.transaction.bind(f.native.storage);
  vi.spyOn(f.native.storage, 'transaction').mockImplementation((async (work: (tx: DurableObjectTransaction) => Promise<unknown>) =>
    transaction(tx => work(new Proxy(tx, { get(object, property) {
      const value = Reflect.get(object, property, object);
      if (property === 'list') return (options?: { prefix?: string; noCache?: boolean }) => bounded(() => value.call(object, options), options);
      return typeof value === 'function' ? value.bind(object) : value;
    } })))) as typeof f.native.storage.transaction);
  // A cached response is not proof that execution never started. Its refusal
  // does not excuse dropping or truncating the available private evidence.
  expect(await f.activity.readApplicationExecutionFacts(f.authority)).toEqual({ status: 'unavailable' });
  const storage = await createOwnerRawCaptureStorage(f.environment, f.native.storage, async () => {});
  const archive = await readRawCapture({ storage, binding: historyCaptureBinding(f) });
  expect(archive.status).toBe('complete');
  expect(new Map(archive.records.filter(record => record.stage === 'application-execution-runtime')
    .flatMap(record => record.value as Array<[string, unknown]>))).toEqual(retained);
  expect(await f.native.storage.get('admission')).toEqual(f.state);
  expect(f.unsafe).toEqual([]);
}), 30_000);

/** REQ-OPERATOR-048: the retained Root delivery proof, not the application row,
 * establishes settlement and exclusion of its original SDK submission. */
async function settledDelivery(f: Fixture) {
  const requestId = 'settled-target-token';
  const origin = { deliveryDigest: digestText(requestId) };
  const proof = { version: 1, activityId: f.activityId, ownerKey: f.state.ownerKey,
    generation: 1, artifactDigest: f.context.artifactDigest, inputDigest: f.receipt.intentDigest,
    receipt: { submissionId: 1, id: `${f.activityId}.${hash('private-instance')}`, requestId },
    delivery: { digest: origin.deliveryDigest, ordinal: 2 }, terminalAt: Date.now() - 1,
    outcome: 'failed', reason: 'faulted', noExternalWrites: true };
  const key = `dispatcher:application-delivery:1:${origin.deliveryDigest}`;
  const state = { ...structuredClone(f.state), browserCollectionConsumed: false,
    drive: { generation: 1, status: 'running', checkpoint: { later: 'unfinished' }, result: null } };
  const lease = { ...f.profile, application: { ...f.profile.application,
    delivery: { token: 'later-target-token', ordinal: 3 }, checkpointDigest: hash(state.drive.checkpoint) },
    assessment: { id: `${f.activityId}.${hash('later')}` } };
  await f.native.storage.put({ admission: state, 'dispatcher:lease': lease, [key]: proof });
  return { key, proof, state, lease,
    authority: { ...f.authority, original: { ...f.authority.original, delivery: origin } } };
}

describe('Root-owned individual delivery facts', () => {
  it.each([true, false])('management recovery uses the selected delivery while unrelated parent work is running, noWrites=%s', noExternalWrites => fixture(async f => {
    const saved = await settledDelivery(f);
    await f.native.storage.put(saved.key, { ...saved.proof, noExternalWrites });
    await f.native.storage.put({ 'dispatcher:journal': { generation: 1, count: 1, nextOrdinal: 1, unresolved: 1 },
      'dispatcher:operation:1:unrelated': { generation: 1, ordinal: 0, phase: 'unknown', requestDigest: 'e'.repeat(64),
        deliveryBinding: { resource: 'fetch', submissionId: 'later-target-submission', deliveryToken: 'later-target-token' },
        request: { method: 'POST', url: 'https://api.github.com/repos/acme/updates/issues/2/comments' } } });
    const human = { ...f.authority.current.human, subject: 'manager-b', email: 'manager-b@example.test' };
    const before = await f.native.storage.list();
    const result = await f.activity.readRecoveryFacts({ human, deadline: f.authority.current.deadline,
      original: saved.authority.original, ledger: saved.authority.ledger });
    expect(result).toEqual(noExternalWrites ? { resettable: true, reason: 'fenced-no-write',
      proofDigest: expect.stringMatching(/^[a-f0-9]{64}$/), origin: { generation: 1,
        deadline: f.state.intent.deadline, terminalAt: saved.proof.terminalAt } }
      : { resettable: false, reason: 'source-write' });
    expect(await f.native.storage.list()).toEqual(before);
    expect(f.unsafe).toEqual([]);
  }));

  it.each(['missing-proof', 'unfenced', 'wrong-delivery'] as const)('management delivery recovery holds %s without falling back to another origin', fault => fixture(async f => {
    const saved = await settledDelivery(f);
    if (fault === 'missing-proof') await f.native.storage.delete(saved.key);
    if (fault === 'wrong-delivery') saved.authority.original.delivery.deliveryDigest = hash('other');
    if (fault === 'unfenced') await f.native.storage.put('dispatcher:lease', { ...saved.lease,
      application: { ...saved.lease.application, delivery: { token: 'settled-target-token', ordinal: 2 } } });
    const before = await f.native.storage.list();
    expect(await f.activity.readRecoveryFacts({ human: f.authority.current.human, deadline: f.authority.current.deadline,
      original: saved.authority.original, ledger: saved.authority.ledger })).toMatchObject({ resettable: false });
    expect(await f.native.storage.list()).toEqual(before);
    expect(f.unsafe).toEqual([]);
  }));

  it.each(['running', 'failed', 'unknown', 'pending-consumer'] as const)(
    'REQ-OPERATOR-048: holds a pending consumer and isolates unrelated work (%s)', later => fixture(async f => {
      const saved = await settledDelivery(f);
      const state = saved.state as Record<string, any>, lease = saved.lease as Record<string, any>;
      if (later === 'pending-consumer') {
        delete lease.assessment;
        lease.receipt = saved.proof.receipt;
        lease.application.settlement = { status: 'failed', reason: 'faulted' };
      } else state.drive.status = later;
      await f.native.storage.put({ admission: state, 'dispatcher:lease': lease,
        'dispatcher:journal': { generation: 1, count: 1, nextOrdinal: 1, unresolved: 1 },
        'dispatcher:operation:1:later-write': { generation: 1, ordinal: 0, phase: 'unknown', requestDigest: 'a'.repeat(64),
          deliveryBinding: { resource: 'fetch', submissionId: 'later-target-submission', deliveryToken: 'later-target-token' },
          request: { method: 'POST', url: 'https://api.github.com/repos/acme/updates/issues/2/comments' } } });
      const before = await f.native.storage.list();
      expect(await f.activity.readApplicationExecutionFacts(saved.authority)).toMatchObject(later === 'pending-consumer'
        ? { status: 'unavailable' } : { status: 'delivery',
        activityId: f.activityId, generation: 1, releaseDigest: f.context.artifactDigest,
        inputDigest: f.receipt.intentDigest,
        terminalAt: saved.proof.terminalAt, settled: true, fenced: true, outcome: 'failed', noExternalWrites: true });
      expect(await f.native.storage.list()).toEqual(before);
      expect(await f.registry.getManagementAdmission(f.activityId)).toEqual(f.receipt);
      expect(f.unsafe).toEqual([]);
    }));

  it('REQ-OPERATOR-048: reports source writes rather than inventing safe retry from a settled delivery', () => fixture(async f => {
    const saved = await settledDelivery(f);
    await f.native.storage.put(saved.key, { ...saved.proof, noExternalWrites: false });
    expect(await f.activity.readApplicationExecutionFacts(saved.authority)).toMatchObject({ status: 'delivery',
      settled: true, fenced: true, noExternalWrites: false });
    expect(f.unsafe).toEqual([]);
  }));

  it.each(['missing', 'foreign-owner', 'foreign-generation', 'foreign-artifact', 'foreign-input',
    'foreign-submission', 'foreign-request', 'foreign-token', 'future-terminal', 'unfenced', 'missing-ledger'] as const)(
    'REQ-OPERATOR-048: %s delivery evidence cannot authorize a retry or disclose another result', name => fixture(async f => {
      const saved = await settledDelivery(f), proof = saved.proof as Record<string, any>;
      if (name === 'foreign-owner') proof.ownerKey = 'e'.repeat(64);
      if (name === 'foreign-generation') proof.generation = 2;
      if (name === 'foreign-artifact') proof.artifactDigest = 'e'.repeat(64);
      if (name === 'foreign-input') proof.inputDigest = 'e'.repeat(64);
      if (name === 'foreign-submission') proof.receipt.submissionId = 'another-submission';
      if (name === 'foreign-request') proof.receipt.requestId = 'another-incarnation';
      if (name === 'foreign-token') proof.delivery.digest = 'e'.repeat(64);
      if (name === 'future-terminal') proof.terminalAt = Date.now() + 60_000;
      if (name === 'unfenced') await f.native.storage.put('dispatcher:lease', { ...saved.lease,
        application: { ...saved.lease.application, delivery: { token: 'settled-target-token', ordinal: 2 } } });
      if (name === 'missing-ledger') saved.authority.ledger = { ok: false };
      if (name === 'missing') await f.native.storage.delete(saved.key);
      else await f.native.storage.put(saved.key, proof);
      const before = await f.native.storage.list();
      expect(await f.activity.readApplicationExecutionFacts(saved.authority)).toEqual({ status: 'unavailable' });
      expect(await f.native.storage.list()).toEqual(before);
      expect(f.unsafe).toEqual([]);
    }));
});

// REQ-OPERATOR-211 AC5 / 210 AC3: Registry passes the requester separately
// from the original immutable owner. That internal proof port is not a private
// history read and must never impersonate the requester as the old owner.
describe('owner-neutral original proof and owner-private reads', () => {
  it.each([true, false])('cross-actor delivery projection preserves no-write=%s without disclosing private facts', noExternalWrites => fixture(async f => {
    const saved = await settledDelivery(f);
    await f.native.storage.put(saved.key, { ...saved.proof, noExternalWrites });
    const human = { ...saved.authority.current.human, subject: 'new-login', email: 'new-login@example.test' };
    const authority = { ...saved.authority, current: { ...saved.authority.current,
      human, ownerKey: await operatorOwnerKey(human) } };
    const before = await f.native.storage.list();
    const result = await f.activity.readApplicationCoordinationFacts(authority);
    expect(result).toEqual(noExternalWrites ? { status: 'safe', outcome: 'failed',
      terminalAt: saved.proof.terminalAt, fenced: true, noExternalWrites: true }
      : { status: 'held', reason: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain(saved.proof.receipt.id);
    expect(JSON.stringify(result)).not.toContain(saved.proof.ownerKey);
    expect(await f.activity.readApplicationExecutionFacts(authority)).toEqual({ status: 'unavailable' });
    expect(await f.native.storage.list()).toEqual(before);
    expect(f.unsafe).toEqual([]);
  }));

  it.each(['fenced-no-write', 'never-started'] as const)('different requester obtains %s proof without access to private execution or archives', kind => fixture(async f => {
    const requester = { ...f.authority.current.human, subject: 'new-login', email: 'new-login@example.test' };
    const terminalAt = f.state.diagnosticFence.timestamp;
    if (kind === 'fenced-no-write') await f.native.storage.put({
      'dispatcher:lease': { ...f.profile, status: 'unknown', submissionId: 'PRIVATE_ORIGINAL_SUBMISSION' },
      'dispatcher:journal': { generation: 1, count: 0, nextOrdinal: 0, unresolved: 0 },
    });
    else {
      const proof = await f.activity.readApplicationExecutionFacts(f.authority);
      if (proof.status !== 'never-started') throw Error('Expected original non-start proof');
      expect(await f.activity.retireApplicationExecution({ ...f.authority, proofVersion: proof.proofVersion }))
        .toMatchObject({ status: 'retired' });
    }
    const before = await f.native.storage.list();
    const alarm = await f.native.storage.getAlarm();
    // A later read cannot move the persisted closure time or substitute expiry.
    vi.spyOn(Date, 'now').mockReturnValue(terminalAt + 30_000);
    const result = await f.activity.readRecoveryFacts({ human: requester, deadline: f.authority.current.deadline,
      original: f.authority.original, ledger: f.authority.ledger });
    expect(result).toEqual({ resettable: true, reason: kind,
      proofDigest: expect.stringMatching(/^[a-f0-9]{64}$/), origin: { generation: 1,
        deadline: f.state.intent.deadline, terminalAt } });
    expect(result).not.toHaveProperty('invocation');
    expect(JSON.stringify(result)).not.toContain(f.invocationJson);
    expect(JSON.stringify(result)).not.toContain(f.state.privateEvidence.token);
    const foreign = { ...f.authority, current: { ...f.authority.current, human: requester,
      ownerKey: await operatorOwnerKey(requester) } };
    expect(await f.activity.readApplicationCoordinationFacts(foreign)).toEqual(kind === 'never-started'
      ? { status: 'safe', outcome: 'never-started', terminalAt, fenced: true, noExternalWrites: true }
      : { status: 'held', reason: 'explicit-recovery-required' });
    expect(await f.activity.readApplicationExecutionFacts(foreign)).toEqual({ status: 'unavailable' });
    expect(await f.activity.retireApplicationExecution({ ...foreign, proofVersion: 'a'.repeat(64) }))
      .toEqual({ status: 'unavailable' });
    expect(await f.native.storage.list()).toEqual(before);
    expect(await f.native.storage.getAlarm()).toBe(alarm);
    expect(await f.registry.getManagementAdmission(f.activityId)).toEqual(f.receipt);
    expect(f.unsafe).toEqual([]);
  }));

  it.each([undefined, 0, -1, '1700000000000', NaN, Infinity, Number.MAX_SAFE_INTEGER].map(timestamp => ({ timestamp })))(
    'invalid closure timestamp $timestamp cannot be reconstructed from deadline, admission or observation time', ({ timestamp }) => fixture(async f => {
      const state = structuredClone(f.state) as Record<string, any>;
      if (timestamp === undefined) delete state.diagnosticFence.timestamp;
      else state.diagnosticFence.timestamp = timestamp;
      await f.native.storage.put({ admission: state,
        'dispatcher:lease': { ...f.profile, status: 'unknown', submissionId: 'PRIVATE_ORIGINAL_SUBMISSION' },
        'dispatcher:journal': { generation: 1, count: 0, nextOrdinal: 0, unresolved: 0 } });
      const before = await f.native.storage.list();
      const result = await f.activity.readRecoveryFacts({ human: f.authority.current.human,
        deadline: f.authority.current.deadline, original: f.authority.original, ledger: f.authority.ledger });
      // An older absent timestamp does not invalidate existing manual proof.
      // Malformed values may be held, but can never become a closure time.
      if (timestamp === undefined) expect(result).toMatchObject({ resettable: true, reason: 'fenced-no-write' });
      expect(result).not.toHaveProperty('origin.terminalAt');
      expect(await f.native.storage.list()).toEqual(before);
      expect(f.unsafe).toEqual([]);
    }));

  it.each(['terminal-result', 'delivery'] as const)('different authorized actor cannot read private %s facts', kind => fixture(async f => {
    const requester = { ...f.authority.current.human, subject: 'new-login', email: 'new-login@example.test' };
    let authority = f.authority;
    if (kind === 'terminal-result') await terminal(f);
    else authority = (await settledDelivery(f)).authority;
    const before = await f.native.storage.list();
    const foreign = { ...authority, current: { ...authority.current, human: requester,
      ownerKey: await operatorOwnerKey(requester) } };
    expect(await f.activity.readApplicationExecutionFacts(foreign)).toEqual({ status: 'unavailable' });
    expect(await f.native.storage.list()).toEqual(before);
    expect(f.unsafe).toEqual([]);
  }));

  it.each(['stored-owner', 'owner-hash', 'ledger', 'lease', 'active', 'uncertain-write', 'missing-journal'] as const)(
    'different requester still needs valid original %s evidence', fault => fixture(async f => {
      const requester = { ...f.authority.current.human, subject: 'new-login', email: 'new-login@example.test' };
      const state = structuredClone(f.state);
      const lease = { ...f.profile, status: 'unknown', submissionId: 'PRIVATE_SUBMISSION' };
      const request = { human: requester, deadline: f.authority.current.deadline,
        original: structuredClone(f.authority.original), ledger: structuredClone(f.authority.ledger) };
      if (fault === 'stored-owner') state.ownerKey = 'e'.repeat(64);
      if (fault === 'owner-hash') request.original.ownerKey = 'e'.repeat(64);
      if (fault === 'ledger') request.ledger = { ok: false };
      if (fault === 'lease') lease.inputDigest = 'e'.repeat(64);
      if (fault === 'active') state.drive = { ...state.drive, generation: 1, status: 'running' };
      await f.native.storage.put({ admission: state, 'dispatcher:lease': lease,
        ...(fault === 'missing-journal' ? {} : { 'dispatcher:journal': {
          generation: 1, count: fault === 'uncertain-write' ? 1 : 0,
          nextOrdinal: fault === 'uncertain-write' ? 1 : 0, unresolved: fault === 'uncertain-write' ? 1 : 0 } }),
        ...(fault === 'uncertain-write' ? { 'dispatcher:operation:1:uncertain': { generation: 1, ordinal: 0,
          phase: 'unknown', requestDigest: 'a'.repeat(64), request: { method: 'POST', url: 'https://api.github.com/repos/acme/updates/issues/17/comments' } } } : {}),
      });
      const before = await f.native.storage.list();
      const result = await f.activity.readRecoveryFacts(request);
      expect(result.resettable).toBe(false);
      expect(await f.native.storage.list()).toEqual(before);
      expect(await f.registry.getManagementAdmission(f.activityId)).toEqual(f.receipt);
      expect(f.unsafe).toEqual([]);
    }));
});

describe('source-proven historical recovery formats', () => {
  it.each(['empty', 'read', 'write', 'unresolved', 'missing-ordinal', 'mixed-records'] as const)(
    'REQ-OPERATOR-210 AC3: %s legacy aggregate cannot authorize recovery or migration', name => fixture(async f => {
      const operations = name === 'empty' ? {} : { original: { generation: 1, ordinal: 0,
        phase: name === 'unresolved' ? 'unknown' : 'completed', requestDigest: 'a'.repeat(64),
        request: { method: name === 'write' ? 'POST' : 'GET', url: 'https://api.github.com/repos/acme/updates' } } };
      if (name === 'missing-ordinal') delete (operations as Record<string, any>).original.ordinal;
      await f.native.storage.put({ 'dispatcher:lease': { ...f.profile, status: 'unknown', submissionId: 'old-sdk-submission' },
        'dispatcher:operations': operations,
        ...(name === 'mixed-records' ? { 'dispatcher:operation:1:other': { generation: 1, ordinal: 1,
          phase: 'completed', requestDigest: 'b'.repeat(64), request: { method: 'GET', url: 'https://api.github.com/repos/acme/other' } } } : {}) });
      const before = await f.native.storage.list();
      const result = await f.activity.readRecoveryFacts({ human: f.authority.current.human,
        deadline: f.authority.current.deadline, original: f.authority.original, ledger: f.authority.ledger });
      expect(result.resettable).toBe(false);
      expect(await f.native.storage.list()).toEqual(before);
      expect(f.unsafe).toEqual([]);
    }));

  it.each(['complete', 'missing-attempt', 'duplicate-charge', 'foreign-generation', 'orphan-response'] as const)(
    'REQ-OPERATOR-210 AC3: %s retired attempt chains do not authorize another model purchase', name => fixture(async f => {
      const firstBody = JSON.stringify({ error: { type: 'server_error' } });
      const finalBody = JSON.stringify({ choices: [{ finish_reason: 'stop' }] });
      const firstKey = 'dispatcher:inference-attempt:1:model:1';
      const secondKey = 'dispatcher:inference-attempt:1:model:2';
      const operation = { generation: 1, ordinal: 0, phase: 'completed', requestDigest: 'a'.repeat(64),
        responseDigest: createHash('sha256').update(finalBody).digest('hex'),
        deliveryBinding: { resource: 'inference', submissionId: 'old-sdk-submission', deliveryToken: 'old-token' },
        inference: { version: 1, attempt: 2 } };
      await f.native.storage.put({ 'dispatcher:lease': { ...f.profile, status: 'unknown', submissionId: 'old-sdk-submission' },
        'dispatcher:journal': { generation: 1, count: 2, nextOrdinal: 2, unresolved: 0 },
        'dispatcher:operation:1:model': operation,
        [firstKey]: { index: 1, ordinal: 0, phase: 'completed', notBefore: 0, successor: 2, classification: 'retryable',
          responseKey: `${firstKey}:response`, responseDigest: createHash('sha256').update(firstBody).digest('hex') },
        [secondKey]: { index: 2, ordinal: name === 'duplicate-charge' ? 0 : 1, phase: 'completed', notBefore: 0,
          classification: 'usable', responseKey: 'dispatcher:response:model', responseDigest: operation.responseDigest },
        [`${firstKey}:response`]: { status: 503, contentType: 'application/json', body: firstBody },
        'dispatcher:response:model': { status: 200, contentType: 'application/json', body: finalBody },
        ...(name === 'orphan-response' ? { 'dispatcher:inference-attempt:1:other:1:response': { body: 'unbound' } } : {}) });
      if (name === 'missing-attempt') await f.native.storage.delete(firstKey);
      if (name === 'foreign-generation') {
        await f.native.storage.put('dispatcher:inference-attempt:2:model:1', await f.native.storage.get(firstKey));
        await f.native.storage.delete(firstKey);
      }
      const before = await f.native.storage.list();
      const result = await f.activity.readRecoveryFacts({ human: f.authority.current.human,
        deadline: f.authority.current.deadline, original: f.authority.original, ledger: f.authority.ledger });
      expect(result.resettable).toBe(false);
      expect(await f.native.storage.list()).toEqual(before);
      expect(f.unsafe).toEqual([]);
    }));

  it.each([true, false])('REQ-OPERATOR-210 AC3: missing admission requires a committed non-start retirement, retired=%s', retired => fixture(async f => {
    await f.native.storage.delete('admission');
    await f.setLedger();
    f.authority.ledger = { ok: true, receipt: null };
    if (retired) {
      const original = await f.activity.readApplicationExecutionFacts(f.authority);
      if (original.status !== 'never-started') throw Error('Missing verified original non-admission proof');
      expect(await f.activity.retireApplicationExecution({ ...f.authority, proofVersion: original.proofVersion }))
        .toMatchObject({ status: 'retired', activityId: f.activityId });
    }
    const before = await f.native.storage.list();
    const result = await f.activity.readRecoveryFacts({ human: f.authority.current.human,
      deadline: f.authority.current.deadline, original: f.authority.original, ledger: f.authority.ledger });
    expect(result.resettable).toBe(retired);
    if (result.resettable) expect(result.reason).toBe('never-started');
    expect(await f.native.storage.list()).toEqual(before);
    expect(f.unsafe).toEqual([]);
  }));
});

it('REQ-OPERATOR-210: equivalent audience order keeps original owner binding without rewriting retained identity', () => fixture(async f => {
  const human = { ...f.authority.current.human, audiences: ['audience', 'second-audience'] };
  const context = await createOperatorExecutionContext({ activityId: f.activityId, operatorId: 'dispatcher',
    artifactDigest: f.context.artifactDigest, policyDigest: f.context.policyDigest, human, accessJwt: 'z-jwt' }, f.environment);
  const ownerKey = await operatorOwnerKey(human);
  const state = { ...f.state, ownerKey, executionContext: context };
  const authority = { ...f.authority,
    current: { ...f.authority.current, human: { ...human, audiences: [...human.audiences].reverse() }, ownerKey },
    original: { ...f.authority.original, ownerKey, owner: { ...context.owner, audiences: [...context.owner.audiences].reverse() } } };
  await f.native.storage.put('admission', state);
  const before = await f.native.storage.list();
  expect(await f.activity.readApplicationExecutionFacts(authority)).toMatchObject({ status: 'never-started', activityId: f.activityId });
  expect(await f.native.storage.list()).toEqual(before);
  expect(f.unsafe).toEqual([]);
}));
