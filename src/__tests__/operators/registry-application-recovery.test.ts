/// <reference types="@cloudflare/vitest-plugin/types" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env, reset, runInDurableObject } from 'cloudflare:test';
import { OperatorRegistry } from '../../operators/registry';
import { clientSource } from '../../../scripts/operator-package/dispatcher-runtime.mjs';
import { applicationRecoveryPrefix, recoveryDigest, type RecoveryFacts } from '../../operators/application-recovery';
import { operatorOwnerKey } from '../../operators/browser-activity';
import type { OperatorLoaderBinding } from '../../operators/loader';
import type { Env } from '../../types';
import type { RuntimeApplicationStateBinding } from '../../operators/application-workflow';

afterEach(async () => { vi.restoreAllMocks(); await reset(); });
async function fixture(run: (f: Awaited<ReturnType<typeof seed>>) => Promise<void>) {
  const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => run(await seed(state)));
}
async function seed(state: DurableObjectState) {
  const human = { subject: 'owner', email: 'owner@example.test', issuer: 'https://access.example.test', audiences: ['aud'],
    issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
  const ownerKey = await operatorOwnerKey(human);
  const grant = { users: [human.email], groups: [] };
  const policy = { capabilities: ['fetch'], resourceProfileId: null };
  const sourceCommit = 'a'.repeat(40);
  const bundle = { schemaVersion: 3, sourceCommit, compatibilityDate: '2026-09-10', compatibilityFlags: ['nodejs_compat'],
    mainModule: 'application.js', modules: { 'application.js': { js: 'export default {}' } } };
  const bundleDigest = await recoveryDigest(JSON.stringify(bundle));
  const operator = { id: 'operator', operatorId: 'operator', revision: 1, repositoryId: 23, sourceRevision: 1,
    profile: 'dispatcher', realm: 'internal', policy, managers: grant, invokers: grant, githubPatCiphertext: 'not-used',
    repositoryUrl: 'https://github.com/example/operator', approvedWorkflow: { id: 1, ref: 'refs/heads/main' } };
  const installation = { id: 'install', operatorId: 'operator', revision: 1, name: 'installation', enabled: false,
    releaseId: 'release', approvedSourceRevision: 1, policy, configurationJson: JSON.stringify({ repository: 'acme/project', automaticRuns: false }) };
  const release = { id: 'release', operatorId: 'operator', approved: true, sourceCommit, applicationVersion: 3, repositoryId: 23, sourceRevision: 1,
    bundleDigest, requestedCapabilities: ['fetch'], manifestDigest: 'c'.repeat(64), provenance: { compilerCommit: 'b'.repeat(40) } };
  const controls = { revision: 1, managers: grant, ceiling: { capabilities: ['fetch'], resourceProfileIds: [] } };
  const unsafe: string[] = [];
  // Models the actual original diagnosticFence.timestamp, not an admission
  // time, deadline or time of this read.
  const terminalAt = Date.now() - 30_000;
  const facts: { value: RecoveryFacts } = { value: { resettable: true, reason: 'fenced-no-write', proofDigest: 'e'.repeat(64),
    origin: { generation: 1, deadline: 1, terminalAt } } };
  const deliveryFacts = { value: { status: 'delivery', activityId: 'old', generation: 1,
    releaseDigest: bundleDigest, inputDigest: 'f'.repeat(64), terminalAt: Date.now() - 1,
    settled: true, fenced: true,
    noExternalWrites: true, outcome: 'failed' } };
  const environment = { ENCRYPTION_KEY: btoa('k'.repeat(32)), KV: { get: async () => JSON.stringify({ role: 'admin' }) },
    CONTAINER: { idFromName: (name: string) => name, get: () => ({ claimBucketOwner: async () => 'owned' }) },
    OPERATOR_ACTIVITY: { getByName: () => ({ readRecoveryFacts: async (request: { original: { delivery?: unknown; generation?: number } }) => {
      if (request.original.delivery) {
        if (!request.original.generation || deliveryFacts.value.status !== 'delivery') return { resettable: false, reason: 'delivery-unproven' };
        return deliveryFacts.value.noExternalWrites ? { resettable: true, reason: 'fenced-no-write', proofDigest: 'a'.repeat(64),
          origin: { generation: request.original.generation, deadline: 1, terminalAt: deliveryFacts.value.terminalAt } }
          : { resettable: false, reason: 'source-write' };
      }
      return facts.value;
    },
      readApplicationExecutionFacts: async () => deliveryFacts.value,
      readApplicationCoordinationFacts: async () => deliveryFacts.value.status === 'delivery'
        ? deliveryFacts.value.noExternalWrites
          ? { status: 'safe', outcome: deliveryFacts.value.outcome, terminalAt: deliveryFacts.value.terminalAt,
            fenced: true, noExternalWrites: true }
          : { status: 'held', reason: 'source-write' }
        : { status: 'unavailable' },
      beginDrive: () => { unsafe.push('execution'); throw Error('No execution'); } }) },
  } as unknown as Env;
  const registry = new OperatorRegistry(state, environment);
  await registry.getManagementControls();
  state.storage.sql.exec('INSERT INTO operator_bytes VALUES(?,?,?)', bundleDigest, 0, new TextEncoder().encode(JSON.stringify(bundle)));
  const saveOperator = () => state.storage.sql.exec('INSERT OR REPLACE INTO operator_catalog VALUES(?,?,?,?,?,?)', 'operator', 'dispatcher', 'internal', 1, '', JSON.stringify(operator));
  saveOperator();
  state.storage.sql.exec('INSERT INTO operator_installations VALUES(?,?,?,?,?)', 'install', 'operator', 'installation', 0, JSON.stringify(installation));
  state.storage.sql.exec('INSERT INTO operator_management_controls VALUES(1,?)', JSON.stringify(controls));
  const manifest = { schemaVersion: 1, interfaceVersion: 1, id: 'operator', name: 'Operator', description: '', coreVersion: '1', intentVersion: '1',
    profile: 'dispatcher', inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, requiredCapabilities: ['fetch'],
    artifact: { path: '/operator-bundle.json', sha256: bundleDigest, url: 'https://github.com/operator-bundle.json' },
    application: { controlVersion: 1, recovery: { label: 'Recover', description: 'Recover old work', prefix: 'opaque:' } } };
  state.storage.sql.exec('INSERT INTO operator_releases VALUES(?,?,?,?)', 'release', 'operator', JSON.stringify(release), JSON.stringify(manifest));
  const prefix = await applicationRecoveryPrefix('23');
  const key = 'opaque:scope:one';
  const storageKey = `${prefix}${await recoveryDigest(key)}`;
  const original = { schemaVersion: 1, sourceId: '23', ownerKey, installationId: 'install', activityId: 'old', generation: 1, deadline: 1,
    key, value: { original: 'PRIVATE_HISTORY' } };
  const ledger = structuredClone({ installationId: 'install', activityId: 'old', expectedOperatorRevision: 1, expectedInstallationRevision: 1,
    expectedControlsRevision: 1, selection: { operator, installation, release } });
  await state.storage.put(storageKey, original);
  state.storage.sql.exec('INSERT INTO operator_admissions VALUES(?,?)', 'old', JSON.stringify(ledger));
  const callback: { alter?: () => Promise<void>; malformed?: boolean; declineKey?: string;
    scopeAnchor?: string | null; scopePrefix?: string; resetValue?: unknown; records: unknown[] } = { records: [] };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { unsafe.push('network'); throw Error('Forbidden endpoint'); });
  const reply = async (request: Request) => {
    expect(request.url).toBe('https://operator.internal/step');
    expect(request.headers.has('authorization')).toBe(false);
    const body = JSON.parse(await request.text());
    expect(body.kind).toBe('recovery');
    expect(body).not.toHaveProperty('installationId');
    callback.records.push(...body.records);
    expect(body.records.length).toBeLessThanOrEqual(64);
    if (callback.alter) { const action = callback.alter; callback.alter = undefined; await action(); }
    if (callback.malformed) return Response.json({ items: [{ key: 'foreign', label: 'foreign', disposition: 'reset', reason: 'invalid' }] });
    const scopeAnchor = callback.scopeAnchor === undefined ? body.records[0]
      : body.records.find((record: { key: string }) => record.key === callback.scopeAnchor);
    return Response.json(body.operation === 'scope' ? { ...(scopeAnchor
      ? { scope: { prefix: callback.scopePrefix ?? 'opaque:scope:', anchorKey: scopeAnchor.key } } : {}), items: [] }
      : { items: body.records.map((record: { key: string }) => record.key === callback.declineKey
        ? { key: record.key, label: 'Preserved record', disposition: 'skip', reason: 'Already processed' }
        : { key: record.key, label: 'Owned record', disposition: 'reset', reason: 'owner-reset', value: callback.resetValue === undefined ? { reset: true } : callback.resetValue }) });
  };
  environment.LOADER = { load: code => {
    expect(code).toEqual({ compatibilityDate: bundle.compatibilityDate, compatibilityFlags: bundle.compatibilityFlags,
      modules: { ...bundle.modules, 'codeflare-dispatcher-v1.js': { js: clientSource } },
      mainModule: bundle.mainModule, env: {}, globalOutbound: null });
    return { getEntrypoint: () => ({ fetch: reply } as unknown as Fetcher) };
  } } satisfies OperatorLoaderBinding;
  const base = { installationId: 'install', revision: 1, human, platformAdmin: false,
    authority: { operatorRevision: 1, controlsRevision: 1, expiresAt: human.expiresAt * 1000 } };
  const preview = (after?: string) => registry.recoverApplication({ ...base, operation: 'preview', after }) as Promise<{
    items: Array<{ key: string; version: string; status: string }>; nextCursor: string | null; scopeCursor?: string }>;
  const resetRequest = async () => {
    let page = await preview();
    while (!page.items.length && page.nextCursor) page = await preview(page.nextCursor);
    return { ...base, operation: 'reset' as const, requestId: crypto.randomUUID(), scopeCursor: page.scopeCursor,
      entries: page.items.map(({ key, version }) => ({ key, version })) };
  };
  return { registry, state, base, preview, resetRequest, callback, original, ledger, installation, operator, facts, saveOperator, storageKey, unsafe, prefix,
    manifest, environment, deliveryFacts, terminalAt, controls };
}

type StateEntry = { key: string; status: 'absent'; version: null }
  | { key: string; status: 'vacant'; version: string }
  | { key: string; status: 'value'; version: string; value: unknown }
  | { key: string; status: 'coordination'; version: string; coordination: unknown }
  | { key: string; status: 'conflict' };

// Use the actual Registry recovery transaction and state adapter. Only the
// established functional-facts service is stubbed: it proves fenced no-write,
// not owner permission.
async function headFixture(run: (f: Awaited<ReturnType<typeof seedHead>>) => Promise<void>) {
  return fixture(async base => run(await seedHead(base)));
}
async function seedHead(f: Awaited<ReturnType<typeof seed>>) {
  const other = { ...f.base.human, subject: 'other-owner', email: 'other@example.test' };
  const third = { ...f.base.human, subject: 'third-owner', email: 'third@example.test' };
  f.operator.invokers = { users: [f.base.human.email, other.email, third.email], groups: [] };
  f.operator.managers = { users: [...f.operator.invokers.users], groups: [] };
  for (const user of f.operator.invokers.users) {
    f.state.storage.sql.exec('INSERT OR IGNORE INTO operator_invoker_acl VALUES(?,?)', `u:${user}`, f.operator.id);
  }
  // Management requires both deployment eligibility and the operator grant.
  f.controls.managers = { users: [...f.operator.managers.users], groups: [] };
  const selected = { ...f.controls.managers, mode: 'selected' };
  const denied = { mode: 'nobody', users: [], groups: [] };
  const limits = { inference: false, githubRead: true, githubWrite: true, httpHosts: [], portalTools: [], r2: false, automatic: false };
  Object.assign(f.controls, { permissions: { use: selected, createPrivate: selected, schedule: denied, manageShared: selected },
    capabilityLimits: { private: limits, curated: limits } });
  f.state.storage.sql.exec('UPDATE operator_management_controls SET data=? WHERE id=1', JSON.stringify(f.controls));
  f.saveOperator();
  f.installation.enabled = true;
  f.state.storage.sql.exec('UPDATE operator_installations SET data=? WHERE id=?', JSON.stringify(f.installation), 'install');
  f.manifest.application.recovery.prefix = 'renovate:head:';
  // The existing package selector, not a request field, declares the shared
  // work repository. Generic fixtures without this opt-in remain private.
  Object.assign(f.manifest.application, { githubWriteRepositoriesPath: '/repository' });
  f.state.storage.sql.exec('UPDATE operator_releases SET manifest=? WHERE id=?', JSON.stringify(f.manifest), 'release');
  f.callback.scopePrefix = 'renovate:head:44:';
  f.callback.resetValue = { state: 'reset', activityId: 'old', private: 'PRIVATE_RESET' };
  await f.state.storage.delete(f.storageKey);
  const head = 'b'.repeat(40), key = `renovate:head:44:17:${head}`;
  const original = { ...f.original, key, value: { activityId: 'old', head, private: 'PRIVATE_HISTORY' } };
  const storageKey = `${f.prefix}${await recoveryDigest(key)}`;
  await f.state.storage.put(storageKey, original);
  const live = async (human: RuntimeApplicationStateBinding['human'], activityId: string, installationId = 'install'): Promise<RuntimeApplicationStateBinding> => {
    const deadline = Math.floor(Date.now() / 1000) * 1000 + 60_157;
    const intentDigest = await recoveryDigest(activityId);
    const ownerKey = await operatorOwnerKey(human);
    expect(await f.registry.admitManagement({ installationId, activityId, intentDigest, deadline,
      expectedInstallationRevision: f.installation.revision, expectedOperatorRevision: 1, expectedControlsRevision: 1 }, ownerKey)).toMatchObject({ ok: true });
    await f.state.storage.put(`owner-activity:${ownerKey}:${activityId}`, { operatorId: 'operator', executionStatus: 'running' });
    return { principal: 'operator', sourceId: '23', sourceRepositoryId: 23, installationId,
      ownerKey, human, activityId, generation: 2, deadline, operatorId: 'operator', releaseId: 'release',
      bundleDigest: f.ledger.selection.release.bundleDigest, installationRevision: f.installation.revision, operatorRevision: 1, controlsRevision: 1,
      intentDigest, deliveryToken: `delivery-${activityId}` };
  };
  const a = await live(f.base.human, 'new-a'), b = await live(other, 'new-b'), c = await live(third, 'new-c');
  const read = async (binding: RuntimeApplicationStateBinding): Promise<StateEntry> => {
    const response = await f.registry.applyApplicationState(binding, { operation: 'read', keys: [key] }) as { entries?: StateEntry[] };
    expect(response).toHaveProperty('entries');
    expect(response.entries).toHaveLength(1);
    return response.entries![0];
  };
  const cas = (binding: RuntimeApplicationStateBinding, version: string | null, value: unknown, coordination?: unknown) =>
    f.registry.applyApplicationState(binding, { operation: 'compare-exchange', expected: [{ key, version }],
      writes: [{ key, value, ...(coordination === undefined ? {} : { coordination }) }] });
  const execution = (binding: RuntimeApplicationStateBinding, operation: 'read-coordination' | 'release-coordination', version: string) =>
    f.registry.applyApplicationExecution(binding, { operation, key, version } as unknown as Parameters<OperatorRegistry['applyApplicationExecution']>[1]);
  const publish = async (coordination: unknown = { state: 'active' }, originDelivery?: RuntimeApplicationStateBinding['originDelivery']) => {
    const binding = originDelivery ? { ...a, originDelivery } : a;
    const entry = await read(binding);
    if (entry.status !== 'value') throw Error('Expected owner state before publishing');
    expect(await cas(binding, entry.version, entry.value, coordination)).toEqual({ status: 'committed' });
    Object.assign(f.deliveryFacts.value, { activityId: binding.activityId, generation: binding.generation,
      inputDigest: binding.intentDigest });
    if (f.facts.value.resettable) f.facts.value.origin = { ...f.facts.value.origin, generation: binding.generation, deadline: binding.deadline };
    return await stateRecord();
  };
  const stateRecord = () => f.state.storage.get<Record<string, unknown>>(storageKey);
  const history = async () => ({
    ledger: await f.registry.getManagementAdmission('old'), facts: structuredClone(f.facts.value),
    originals: await f.state.storage.list({ prefix: `${f.prefix}original:` }),
    audits: await f.state.storage.list({ prefix: `${f.prefix}audit:` }),
  });
  return { ...f, original, storageKey, key, head, a, b, c, live, read, cas, execution, publish, history };
}

async function refusedState(response: unknown, key: string) {
  // Corrupt evidence may be opaque conflict or unavailable, never a vacant/value
  // record, nor an error containing the old owner's private bytes or identity.
  expect([
    JSON.stringify({ entries: [{ key, status: 'conflict' }] }),
    JSON.stringify({ error: { status: 503, code: 'application-state-unavailable' } }),
    JSON.stringify({ error: { status: 403, code: 'application-state-denied' } }),
  ]).toContain(JSON.stringify(response));
}

describe('REQ-OPERATOR-043: personal installation boundaries', () => {
  it('REQ-OPERATOR-014: private pins cannot claim curated trust and reductions stop already-enabled installations', () => headFixture(async f => {
    const { registry, state } = f;
    const id = 'private-installation';
    const personal = { ...f.installation, id, personalOwnerKey: f.a.ownerKey, source: 'curated', trust: 'curated' };
    state.storage.sql.exec('INSERT INTO operator_installations VALUES(?,?,?,?,?)', id, f.operator.id, id, 1, JSON.stringify(personal));
    const controls = await registry.getManagementControls();
    const allowed = controls.capabilityLimits!.curated;
    const reduced = { ...allowed, githubWrite: false };
    const actor = { email: f.a.human.email, expiresAt: f.a.deadline };
    expect((await registry.resolveManagementExecution(id, f.a.ownerKey)).ok).toBe(true);
    expect((await registry.setManagementControls({ ...controls, capabilityLimits: { private: reduced, curated: allowed } }, actor)).ok).toBe(true);
    expect((await registry.resolveManagementExecution(id, f.a.ownerKey)).ok).toBe(false);
    expect((await registry.resolveManagementExecution(f.installation.id)).ok).toBe(true);
    expect((await registry.setManagementControls(controls, actor)).ok).toBe(false);
    const next = await registry.getManagementControls();
    expect((await registry.setManagementControls({ ...next, capabilityLimits: { private: allowed, curated: reduced } }, actor)).ok).toBe(true);
    expect((await registry.resolveManagementExecution(f.installation.id)).ok).toBe(false);
    expect((await registry.resolveManagementExecution(id, f.a.ownerKey)).ok).toBe(true);
  }));
  it('REQ-OPERATOR-216: personal deactivation fences the old revision without disabling manual work or changing a different owner', () => headFixture(async f => {
    const { registry, state } = f;
    const controls = await registry.getManagementControls();
    controls.permissions!.schedule = controls.permissions!.use;
    controls.capabilityLimits!.private.automatic = true;
    state.storage.sql.exec('UPDATE operator_management_controls SET data=? WHERE id=1', JSON.stringify(controls));
    const id = 'scheduled-copy';
    const pin = { ...f.installation, id, personalOwnerKey: f.a.ownerKey, name: id };
    state.storage.sql.exec('INSERT INTO operator_installations VALUES(?,?,?,?,?)', id, pin.operatorId, id, 1, JSON.stringify(pin));
    const stop = (human: typeof f.a.human) => registry.deactivatePersonalSchedule({ installationId: id, revision: pin.revision, human });
    expect((await stop(f.b.human)).ok).toBe(false);
    expect((await registry.deactivatePersonalSchedule({ installationId: f.installation.id, revision: 1, human: f.a.human })).ok).toBe(false);
    expect(await stop(f.a.human)).toMatchObject({ ok: true, value: { revision: pin.revision + 1 } });
    expect((await stop(f.a.human)).ok).toBe(false);
    expect(await registry.resolveManagementExecution(id, f.a.ownerKey)).toMatchObject({ ok: true, value: { installation: {
      enabled: true, configurationJson: pin.configurationJson, revision: pin.revision + 1 } } });
    expect((await registry.resolveManagementExecution(f.installation.id)).ok).toBe(true);
    expect((await registry.admitManagement({ installationId: id, activityId: 'stale-timer', intentDigest: 'b'.repeat(64),
      expectedInstallationRevision: pin.revision, expectedOperatorRevision: 1, expectedControlsRevision: 1,
      deadline: f.a.human.expiresAt * 1000 }, f.a.ownerKey)).ok).toBe(false);
  }));
  it('REQ-OPERATOR-043: two verified owners independently configure one immutable pin without exposing either copy to management', () => headFixture(async f => {
    const { registry } = f;
    const create = (owner: typeof f.a) => registry.createPersonalInstallation({ human: owner.human,
      operatorId: f.operator.id, releaseId: 'release', revision: 1, controlsRevision: 1, name: 'My updates' });
    const a = await create(f.a), b = await create(f.b);
    if (!a.ok || !b.ok) throw new Error('Personal pins unavailable');
    expect(a.value.id).not.toBe(b.value.id);
    expect(a.value.enabled).toBe(false);
    expect(a.value.releaseId).toBe(b.value.releaseId);
    const query = { email: f.a.human.email, issuer: f.a.human.issuer, groups: [], platformAdmin: true,
      cursor: null, ownerKey: f.a.ownerKey, useEligible: true };
    const list = await registry.listManagementInstallationPage(query);
    expect(list.items.map(item => item.id).sort()).toEqual([a.value.id, f.installation.id].sort());
    expect((await registry.listManagementInstallationPage({ ...query, ownerKey: undefined })).items.map(item => item.id)).toEqual([f.installation.id]);
    expect((await registry.resolveManagementConfiguration(a.value.id, f.b.ownerKey)).ok).toBe(false);
    expect((await registry.configurePersonalInstallation(a.value.id, f.b.human, 1, '{}', f.base.authority)).ok).toBe(false);
    const configuration = JSON.stringify({ repository: 'owner/private-one' });
    expect(await registry.configurePersonalInstallation(a.value.id, f.a.human, 1, configuration, f.base.authority))
      .toMatchObject({ ok: true, value: { enabled: false, revision: 2, configurationJson: configuration } });
    expect((await registry.configurePersonalInstallation(a.value.id, f.a.human, 1, '{}', f.base.authority)).ok).toBe(false);
    expect((await registry.setManagementInstallationEnabled(a.value.id, false, 2, f.base.authority, f.b.ownerKey)).ok).toBe(false);
    expect((await registry.setManagementInstallationEnabled(f.installation.id, false, 1, f.base.authority, f.a.ownerKey)).ok).toBe(false);
    expect(await registry.getManagementInstallation(b.value.id, f.b.ownerKey)).toMatchObject({ ok: true,
      value: { revision: 1, configurationJson: '{}', enabled: false } });
    expect(await registry.getManagementConfigurationHistory(a.value.id, 2, f.b.ownerKey)).toBeNull();
    expect(await registry.getManagementInstallation(a.value.id)).toEqual({ ok: false, reason: 'not-found' });
    expect(await registry.setManagementInstallationEnabled(a.value.id, true, 2, f.base.authority, f.a.ownerKey))
      .toMatchObject({ ok: true, value: { enabled: true, revision: 3 } });
    expect(await registry.resolveManagementExecution(a.value.id, f.a.ownerKey))
      .toMatchObject({ ok: true, value: { installation: { configurationJson: configuration } } });
    expect((await registry.resolveManagementExecution(a.value.id, f.b.ownerKey)).ok).toBe(false);
    expect((await registry.resolveManagementExecution(b.value.id, f.b.ownerKey)).ok).toBe(false);
    expect(await registry.setManagementInstallationEnabled(a.value.id, false, 3, f.base.authority, f.a.ownerKey))
      .toMatchObject({ ok: true, value: { enabled: false, revision: 4 } });
    expect((await registry.resolveManagementExecution(a.value.id, f.a.ownerKey)).ok).toBe(false);
  }));
  it('keeps owner pins private through configuration, admission and receipt replay', () => headFixture(async f => {
    const { registry, state } = f;
    const pin = await registry.getManagementReleases(f.operator.id);
    const authority = f.base.authority;
    for (const owner of [f.a, f.b]) {
      const id = `personal-${owner.activityId}`;
      const configurationJson = JSON.stringify({ repository: 'acme/project', note: `private-${id}` });
      const personal = { ...f.installation, id, name: id, personalOwnerKey: owner.ownerKey, configurationJson };
      state.storage.sql.exec('INSERT INTO operator_installations VALUES(?,?,?,?,?)', id, f.operator.id, id, 1, JSON.stringify(personal));
      state.storage.sql.exec('INSERT INTO operator_configuration_history VALUES(?,?,?)', id, 1, JSON.stringify(personal));
      const absent = { ok: false, reason: 'not-found' };
      expect(await registry.getManagementInstallation(id)).toEqual(absent);
      expect(await registry.getManagementConfigurationHistory(id, 1)).toBeNull();
      expect(await registry.resolveManagementConfiguration(id)).toEqual(absent);
      expect(await registry.configureManagementInstallation(id, { revision: 1, configurationJson: '{}', policy: personal.policy }, authority)).toEqual(absent);
      expect(await registry.setManagementInstallationEnabled(id, false, 1, authority)).toEqual(absent);
      expect(await registry.promoteManagementInstallation(id, 'release', 1, authority)).toEqual(absent);
      expect(await registry.resolveManagementExecution(id, f.c.ownerKey)).toEqual(absent);
      const admission = { installationId: id, activityId: `run-${id}`, expectedInstallationRevision: 1,
        expectedOperatorRevision: 1, expectedControlsRevision: 1, deadline: owner.deadline, intentDigest: owner.intentDigest };
      expect(await registry.admitManagement(admission)).toEqual(absent);
      expect(await registry.admitManagement(admission, f.c.ownerKey)).toEqual(absent);
      const receipt = await registry.admitManagement(admission, owner.ownerKey);
      expect(receipt).toMatchObject({ ok: true, value: { selection: { installation: { id, configurationJson }, release: { id: 'release' } } } });
      expect(await registry.admitManagement(admission, f.c.ownerKey)).toEqual(absent);
      expect(await registry.admitManagement(admission, owner.ownerKey)).toEqual(receipt);
      expect(await registry.getManagementAdmission(admission.activityId)).toBeNull();
      expect(await registry.getManagementAdmission(admission.activityId, f.c.ownerKey)).toBeNull();
      expect(await registry.getManagementAdmission(admission.activityId, owner.ownerKey)).toMatchObject({ installationId: id });
      expect(await registry.applyApplicationState({ ...owner, installationId: id, activityId: admission.activityId,
        human: f.c.human, ownerKey: f.c.ownerKey }, { operation: 'read', keys: [f.key] })).toMatchObject({ error: { status: 403 } });
    }
    expect(await registry.resolveManagementExecution('install')).toMatchObject({ ok: true, value: { installation: f.installation } });
    expect(await registry.getManagementReleases(f.operator.id)).toEqual(pin);
    expect(await registry.getManagementInstallations(f.operator.id)).toEqual([f.installation]);
    expect(f.unsafe).toEqual([]);
  }));

  it('shared removal persists for one viewer before pagination and never mutates the installation', () => headFixture(async f => {
    const { installation, state, a, b } = f;
    const env = { ...f.environment, ENTERPRISE_MODE: 'active' as const };
    const registry = new OperatorRegistry(state, env);
    const command = { revision: installation.revision, expectedName: installation.name, controlsRevision: 1, confirmed: true as const };
    const viewer = { human: a.human, platformAdmin: false };
    const list = (owner: typeof a, db = registry) => db.listManagementInstallationPage({ ...owner.human, groups: [],
      cursor: null, viewerKey: owner.ownerKey, platformAdmin: true });
    const copy = await registry.createPersonalInstallation({ human: a.human, operatorId: f.operator.id,
      releaseId: 'release', revision: 1, controlsRevision: 1, name: 'Private' });
    if (!copy.ok) throw new Error('Missing personal copy');
    expect(await registry.dismissSharedInstallation(copy.value.id, viewer, { ...command, expectedName: 'Private' }))
      .toEqual({ ok: false, reason: 'not-found' });
    for (const change of [{ expectedName: 'different' }, { revision: 2 }, { controlsRevision: 2 }]) {
      expect(await registry.dismissSharedInstallation(installation.id, viewer, { ...command, ...change }))
        .toEqual({ ok: false, reason: 'revision-conflict' });
    }
    for (const human of [{ ...a.human, expiresAt: 1 }, { ...a.human, email: 'outsider@example.test' }]) {
      expect(await registry.dismissSharedInstallation(installation.id, { human, platformAdmin: false }, command))
        .toEqual({ ok: false, reason: 'not-found' });
    }
    for (let i = 0; i < 5; i++) {
      const id = `other-${i}`;
      state.storage.sql.exec('INSERT INTO operator_installations VALUES(?,?,?,?,?)', id, installation.operatorId, id, 0,
        JSON.stringify({ ...installation, id, name: id, enabled: false }));
    }
    expect((await list(a)).items[0].id).toBe(installation.id);
    expect(await registry.dismissSharedInstallation(installation.id, viewer, command)).toMatchObject({ ok: true });
    const reopened = new OperatorRegistry(state, f.environment);
    const page = await list(a, reopened);
    expect(page.items.map(row => row.id)).toEqual(['other-0', 'other-1', 'other-2', 'other-3', 'other-4']);
    expect(page.cursor).toBeNull();
    expect((await list(b, reopened)).items[0]).toEqual(installation);
    expect(await reopened.getManagementInstallations(installation.operatorId)).toContainEqual(installation);
    expect(await reopened.resolveManagementExecution(installation.id)).toMatchObject({ ok: true, value: { installation } });
  }));

  it('excludes personal and malformed bindings before central page limits and catalog facts', () => fixture(async f => {
    const { registry, state } = f;
    await registry.setManagementGrants(f.operator.id, f.operator.managers, f.operator.invokers, f.base.authority);
    const before = await registry.getManagementOperator(f.operator.id);
    for (const [index, personalOwnerKey] of [null, '', 'not-a-key', 1, ...Array<string>(6).fill(f.original.ownerKey)].entries()) {
      const id = `a-${index}`;
      const installation = { ...f.installation, id, name: id, enabled: true, personalOwnerKey };
      state.storage.sql.exec('INSERT INTO operator_installations VALUES(?,?,?,?,?)', id, f.operator.id, id, 1, JSON.stringify(installation));
      expect(await registry.getManagementInstallation(id)).toEqual({ ok: false, reason: 'not-found' });
      expect(await registry.resolveManagementExecution(id, 'not-a-key')).toEqual({ ok: false, reason: 'not-found' });
    }
    const reopened = new OperatorRegistry(state, f.environment);
    expect(await reopened.getManagementOperator(f.operator.id)).toEqual(before);
    for (const platformAdmin of [false, true]) {
      expect(await reopened.listManagementInstallationPage({ ...f.base.human, groups: [], platformAdmin,
        managersEligible: true, cursor: null })).toEqual({ items: [f.installation], cursor: null });
    }
  }));
});

describe('REQ-OPERATOR-061: private state and shared work', () => {
  it('isolates personal values but retains the original coordinated write fence across installations', () => headFixture(async f => {
    const install = async (actor: typeof f.a, id: string) => {
      const personal = { ...f.installation, id, name: id, personalOwnerKey: actor.ownerKey };
      f.state.storage.sql.exec('INSERT INTO operator_installations VALUES(?,?,?,?,?)', id, f.operator.id, id, 1, JSON.stringify(personal));
      return f.live(actor.human, `run-${id}`, id);
    };
    const first = await install(f.a, 'first'), second = await install(f.b, 'second'), sameOwner = await install(f.a, 'third');
    const localKey = 'last-position';
    for (const binding of [first, second, sameOwner]) {
      expect(await f.registry.applyApplicationState(binding, { operation: 'compare-exchange', expected: [{ key: localKey, version: null }],
        writes: [{ key: localKey, value: binding.activityId }] })).toEqual({ status: 'committed' });
    }
    const reopened = new OperatorRegistry(f.state, f.environment);
    for (const binding of [first, second, sameOwner]) {
      const later = await f.live(binding.human, `later-${binding.installationId}`, binding.installationId);
      expect(await reopened.applyApplicationState(later, { operation: 'read', keys: [localKey] }))
        .toMatchObject({ entries: [{ status: 'value', value: binding.activityId }] });
    }
    const newKey = 'shared-work';
    const claims = await Promise.all([first, second].map(binding => reopened.applyApplicationState(binding, {
      operation: 'compare-exchange', expected: [{ key: newKey, version: null }],
      writes: [{ key: newKey, value: binding.activityId, coordination: 'held' }],
    })));
    expect(claims).toContainEqual({ status: 'committed' });
    expect(claims).toContainEqual({ status: 'conflict' });
    expect(await reopened.applyApplicationState(sameOwner, { operation: 'read', keys: [newKey] }))
      .toEqual({ entries: [{ key: newKey, status: 'coordination', version: expect.any(String), coordination: 'held' }] });
    // The existing central claim and its private history cannot be adopted even by the same human.
    expect(await f.read(first)).toEqual({ key: f.key, status: 'conflict' });
    const origin = await f.publish({ state: 'active' });
    f.facts.value = { resettable: false, reason: 'source-write' };
    for (const binding of [first, second, sameOwner]) {
      const shared = await f.read(binding);
      expect(shared).toEqual({ key: f.key, status: 'coordination', version: expect.any(String), coordination: { state: 'active' } });
      if (shared.status !== 'coordination') throw Error('Expected only the coordination projection');
      expect(await f.cas(binding, shared.version, 'replace')).toEqual({ status: 'conflict' });
      expect(await f.execution(binding, 'release-coordination', shared.version)).toMatchObject({ status: 'held' });
    }
    expect(await f.state.storage.get(f.storageKey)).toEqual(origin);
    expect(f.unsafe).toEqual([]);
  }));
});

describe('real Registry recovery transaction', () => {
  it('resets a disabled approved installation, preserves origin/settings/ledger and replays without rewriting', () => fixture(async f => {
    const request = await f.resetRequest();
    expect(await f.registry.recoverApplication(request)).toEqual({ requestId: request.requestId, reset: 1, skipped: [] });
    expect(await f.state.storage.get(f.storageKey)).toMatchObject({ ...f.original, value: { reset: true } });
    const audits = await f.state.storage.list<{ originalKey: string; originalVersion: string }>({ prefix: `${f.prefix}audit:` });
    const audit = [...audits.values()][0];
    expect(audit.originalVersion).toBe(request.entries[0].version);
    expect(await f.state.storage.get(audit.originalKey)).toEqual(f.original);
    expect(await f.registry.getManagementAdmission('old')).toEqual(f.ledger);
    expect(await f.registry.getManagementInstallation('install')).toMatchObject({ ok: true, value: {
      enabled: false, configurationJson: f.installation.configurationJson, revision: 1 } });
    const after = await f.state.storage.list();
    expect(await f.registry.recoverApplication(request)).toEqual({ requestId: request.requestId, reset: 1, skipped: [] });
    expect(await f.state.storage.list()).toEqual(after);
    await expect(f.registry.recoverApplication({ ...request, entries: [{ key: f.original.key, version: 'f'.repeat(64) }] })).rejects.toThrow('conflict');
    expect(f.unsafe).toEqual([]);
  }));
  it('a release audit missing the original owner cannot authorize a fresh claim', () => headFixture(async f => {
    await f.registry.recoverApplication(await f.resetRequest());
    const vacancy = await f.read(f.b);
    if (vacancy.status !== 'vacant') throw Error('Expected verified vacancy');
    const audits = await f.state.storage.list<Record<string, unknown>>({ prefix: `${f.prefix}audit:` });
    for (const [key, audit] of audits) {
      const { originalOwnerHash: _owner, ...incomplete } = audit;
      await f.state.storage.put(key, incomplete);
    }
    const before = await f.state.storage.list();
    await refusedState(await f.registry.applyApplicationState(f.b, { operation: 'read', keys: [f.key] }), f.key);
    expect(await f.cas(f.b, vacancy.version, { state: 'active' })).toMatchObject({ error: { status: 503 } });
    expect(await f.state.storage.list()).toEqual(before);
  }));

  it('reconciles an applied reset after revision changes without resetting a newer claim', () => fixture(async f => {
    const request = await f.resetRequest();
    const result = await f.registry.recoverApplication(request);
    const newer = { ...f.original, activityId: 'newer-run', value: { active: true } };
    await f.state.storage.put(f.storageKey, newer);
    f.installation.revision = 2;
    f.state.storage.sql.exec('UPDATE operator_installations SET data=? WHERE id=?', JSON.stringify(f.installation), 'install');
    expect(await f.registry.recoverApplication(request)).toEqual(result);
    expect(await f.state.storage.get(f.storageKey)).toEqual(newer);
    await expect(f.registry.recoverApplication({ ...request, requestId: crypto.randomUUID() })).rejects.toThrow('conflict');
    expect(await f.state.storage.get(f.storageKey)).toEqual(newer);
  }));
  it('reports partial application decisions and preserves every skipped original', () => fixture(async f => {
    const key = 'opaque:scope:two', storageKey = `${f.prefix}${await recoveryDigest(key)}`;
    const original = { ...f.original, key, value: { keep: true } };
    await f.state.storage.put(storageKey, original);
    f.callback.declineKey = key;
    const request = await f.resetRequest();
    const result = await f.registry.recoverApplication(request);
    expect(result).toEqual({ requestId: request.requestId, reset: 1, skipped: [{ key, reason: 'Already processed' }] });
    expect(await f.state.storage.get(storageKey)).toEqual(original);
    expect(await f.state.storage.get(f.storageKey)).toMatchObject({ value: { reset: true } });
    expect(await f.registry.recoverApplication(request)).toEqual(result);
    expect(await f.state.storage.get(storageKey)).toEqual(original);
  }));
  it.each(['version-race', 'revoked-manager', 'malformed-callback', 'unknown-write', 'foreign-owner'] as const)('%s cannot reset', name => fixture(async f => {
    const request = await f.resetRequest();
    const before = await f.state.storage.get(f.storageKey);
    if (name === 'version-race') f.callback.alter = async () => { await f.state.storage.put(f.storageKey, { ...f.original, value: { raced: true } }); };
    if (name === 'revoked-manager') { f.operator.managers.users = []; f.saveOperator(); }
    if (name === 'malformed-callback') f.callback.malformed = true;
    if (name === 'unknown-write') f.facts.value = { resettable: false, reason: 'source-write' };
    if (name === 'foreign-owner') { request.human = { ...request.human, subject: 'other' }; request.platformAdmin = true; }
    if (name === 'unknown-write') expect(await f.registry.recoverApplication(request)).toMatchObject({ reset: 0, skipped: [{ reason: 'source-write' }] });
    else await expect(f.registry.recoverApplication(request)).rejects.toThrow();
    if (name !== 'version-race') expect(await f.state.storage.get(f.storageKey)).toEqual(before);
    expect(await f.registry.getManagementAdmission('old')).toEqual(f.ledger);
    expect(f.unsafe).toEqual([]);
  }));
  it('uses package labels for opaque conflicts without disclosing foreign payloads', () => fixture(async f => {
    const key = 'opaque:scope:foreign';
    const original = { ...f.original, key, ownerKey: 'f'.repeat(64), value: 'PRIVATE_FOREIGN' };
    const storageKey = `${f.prefix}${await recoveryDigest(key)}`;
    await f.state.storage.put(storageKey, original);
    const page = await f.preview();
    expect(page.items).toContainEqual(expect.objectContaining({ key, label: 'Owned record', status: 'blocked', reason: 'record-owner-mismatch' }));
    expect(JSON.stringify(f.callback.records)).not.toContain('PRIVATE_FOREIGN');
    expect(await f.state.storage.get(storageKey)).toEqual(original);
  }));
  it('continues late-anchor discovery and later record pages without rescanning completed pages', () => fixture(async f => {
    const records = [{ key: f.original.key, storageKey: f.storageKey }];
    for (let index = 0; index < 140; index++) {
      const key = `opaque:scope:late-${index}`, storageKey = `${f.prefix}${await recoveryDigest(key)}`;
      await f.state.storage.put(storageKey, { ...f.original, key });
      records.push({ key, storageKey });
    }
    records.sort((a, b) => a.storageKey.localeCompare(b.storageKey));
    f.callback.scopeAnchor = records.at(-1)!.key;
    let page = await f.preview();
    expect(page.items).toEqual([]);
    expect(page.nextCursor).not.toBeNull();
    const cursors = new Set<string>();
    while (!page.items.length && page.nextCursor) {
      expect(cursors.has(page.nextCursor)).toBe(false); cursors.add(page.nextCursor);
      page = await f.preview(page.nextCursor);
    }
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.scopeCursor).toBeDefined();
    const shown = page.items.map(item => item.key);
    const prior = records.find(record => record.key === shown[0])!;
    await f.state.storage.put(prior.storageKey, { ...f.original, key: prior.key, value: 'x'.repeat(65 * 1024) });
    while (page.nextCursor) {
      page = await f.preview(page.nextCursor);
      shown.push(...page.items.map(item => item.key));
    }
    expect(shown).toHaveLength(records.length);
    expect(new Set(shown).size).toBe(records.length);
  }));
  it('returns resumable discovery pages when no configured scope exists', () => fixture(async f => {
    for (let index = 0; index < 70; index++) {
      const key = `opaque:scope:unmatched-${index}`;
      await f.state.storage.put(`${f.prefix}${await recoveryDigest(key)}`, { ...f.original, key });
    }
    f.callback.scopeAnchor = null;
    let page = await f.preview();
    expect(page).toMatchObject({ items: [] });
    expect(page.nextCursor).not.toBeNull();
    const seen = new Set<string>();
    while (page.nextCursor) {
      expect(seen.has(page.nextCursor)).toBe(false); seen.add(page.nextCursor);
      page = await f.preview(page.nextCursor);
      expect(page.items).toEqual([]);
    }
  }));
  it('uses an owner-validated preview witness without resetting that anchor', () => fixture(async f => {
    const key = 'opaque:scope:unrecognized', storageKey = `${f.prefix}${await recoveryDigest(key)}`;
    const record = { ...f.original, key, value: null };
    await f.state.storage.put(storageKey, record);
    f.callback.scopeAnchor = f.original.key;
    const page = await f.preview();
    const selected = page.items.find(item => item.key === key)!;
    expect(await f.registry.recoverApplication({ ...f.base, operation: 'reset', requestId: crypto.randomUUID(),
      scopeCursor: page.scopeCursor, entries: [{ key, version: selected.version }] })).toMatchObject({ reset: 1, skipped: [] });
    expect(await f.state.storage.get(f.storageKey)).toEqual(f.original);
    expect(await f.state.storage.get(storageKey)).toMatchObject({ value: { reset: true } });
    await f.state.storage.put(f.storageKey, { ...f.original, ownerKey: 'f'.repeat(64) });
    await expect(f.preview(page.nextCursor ?? page.scopeCursor)).rejects.toThrow();
  }));
  it('round-trips escaped opaque anchors through preview continuation and reset', () => fixture(async f => {
    const key = `opaque:scope:${'\u0001'.repeat(1000)}`;
    await f.state.storage.put(`${f.prefix}${await recoveryDigest(key)}`, { ...f.original, key });
    for (let index = 0; index < 70; index++) {
      const other = `opaque:scope:escaped-${index}`;
      await f.state.storage.put(`${f.prefix}${await recoveryDigest(other)}`, { ...f.original, key: other });
    }
    f.callback.scopeAnchor = key;
    let page = await f.preview();
    let selected: { key: string; version: string } | undefined;
    let after: string | null;
    do {
      const found = page.items.find(item => item.key === key);
      if (found) selected = { key: found.key, version: found.version };
      after = page.nextCursor;
      if (after) page = await f.preview(after);
    } while (after !== null);
    expect(selected).toBeDefined();
    expect(page.scopeCursor!.length).toBeGreaterThan(4096);
    expect(await f.registry.recoverApplication({ ...f.base, operation: 'reset', requestId: crypto.randomUUID(),
      scopeCursor: page.scopeCursor, entries: [selected!] })).toMatchObject({ reset: 1, skipped: [] });
  }));
  it('previews more than 64 records through bounded callback pages', () => fixture(async f => {
    for (let index = 0; index < 70; index++) {
      const key = `opaque:scope:${index}`;
      await f.state.storage.put(`${f.prefix}${await recoveryDigest(key)}`, { ...f.original, key });
    }
    const items: string[] = []; let after: string | undefined;
    do { const page = await f.preview(after); items.push(...page.items.map(item => item.key)); after = page.nextCursor ?? undefined; } while (after);
    expect(new Set(items).size).toBe(71);
    expect(items).toHaveLength(71);
  }));
});

// REQ-OPERATOR-210 AC3–5; REQ-DISPATCHER-003 AC1/2/7: a
// Root-verified release is not a transfer of the original private history.
describe('Root-authenticated exact-head vacancy', () => {
  it('an authorized different manager releases shared coordination without A login and records both provenances', () => headFixture(async f => {
    const published = await f.publish();
    const before = await f.history();
    const request = await f.resetRequest();
    const result = await f.registry.recoverApplication({ ...request, human: f.b.human });
    expect(result).toEqual({ requestId: request.requestId, reset: 1, skipped: [] });
    const vacancy = await f.read(f.b);
    expect(vacancy).toEqual({ key: f.key, status: 'vacant', version: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const after = await f.history();
    expect(after).toMatchObject({ ledger: before.ledger, facts: before.facts });
    expect([...after.originals.values()]).toContainEqual(published);
    expect([...after.audits.values()]).toEqual([expect.objectContaining({ actorHash: f.b.ownerKey,
      originalOwnerHash: f.a.ownerKey, originalVersion: request.entries[0].version })]);
    if (vacancy.status !== 'vacant') throw Error('Expected Root-verified vacancy');
    expect(await f.cas(f.b, vacancy.version, { state: 'active', private: 'B_PRIVATE' }, { state: 'active' }))
      .toEqual({ status: 'committed' });
    expect(await f.registry.recoverApplication({ ...request, human: f.b.human })).toEqual(result);
    expect(f.unsafe).toEqual([]);
  }));

  it('exposes only a non-null versioned vacancy to B, then supports B claim assertion and result CAS without changing retained history', () => headFixture(async f => {
    const before = await f.history();
    const request = await f.resetRequest();
    const result = await f.registry.recoverApplication(request);
    expect(result).toEqual({ requestId: request.requestId, reset: 1, skipped: [] });
    const releasedHistory = await f.history();
    expect(releasedHistory).toMatchObject({ ledger: before.ledger, facts: before.facts });
    expect([...releasedHistory.originals.values()]).toContainEqual(f.original);
    expect(releasedHistory.audits.size).toBe(1);
    const vacancy = await f.read(f.b);
    // This exact public wire contract also excludes old payload, activity,
    // identity and Root's private release provenance.
    expect(vacancy).toEqual({ key: f.key, status: 'vacant', version: expect.stringMatching(/^[a-f0-9]{64}$/) });
    if (vacancy.status !== 'vacant') throw Error('Released head must be versioned vacant');
    const own = await f.read(f.a);
    if (own.status === 'value') expect(own.value).toEqual(f.callback.resetValue);
    else expect(own).toEqual(vacancy);
    const claim = { state: 'active', activityId: f.b.activityId, target: { repositoryId: 44, pullRequest: 17, head: 'b'.repeat(40) } };
    expect(await f.cas(f.b, null, claim)).toEqual({ status: 'conflict' });
    expect(await f.read(f.b)).toEqual(vacancy);
    expect(await f.cas(f.b, vacancy.version, claim)).toEqual({ status: 'committed' });
    expect(await f.state.storage.get(f.storageKey)).toMatchObject({ ownerKey: f.b.ownerKey,
      installationId: f.b.installationId, activityId: f.b.activityId, generation: f.b.generation, deadline: f.b.deadline, value: claim });
    const active = await f.read(f.b);
    expect(active).toEqual({ key: f.key, status: 'value', version: expect.stringMatching(/^[a-f0-9]{64}$/), value: claim });
    if (active.status !== 'value') throw Error('Winning owner must be able to assert its current claim');
    expect(await f.read(f.a)).toEqual({ key: f.key, status: 'conflict' });
    const completed = { ...claim, state: 'result', result: { outcome: 'NOT_MERGED' } };
    expect(await f.cas(f.b, active.version, completed)).toEqual({ status: 'committed' });
    const finished = await f.read(f.b);
    expect(finished).toEqual({ key: f.key, status: 'value', version: expect.stringMatching(/^[a-f0-9]{64}$/), value: completed });
    expect(await f.cas(f.b, vacancy.version, claim)).toEqual({ status: 'conflict' });
    expect(await f.registry.recoverApplication(request)).toEqual(result);
    await expect(f.registry.recoverApplication({ ...request, requestId: crypto.randomUUID() })).rejects.toThrow();
    expect(await f.read(f.b)).toEqual(finished);
    expect(await f.history()).toEqual(releasedHistory);
    expect(f.unsafe).toEqual([]);
  }));

  it.each(['A-first', 'B-first'] as const)('%s concurrent original-owner/new-owner claims elect one owner without exposing the loser’s history', order => headFixture(async f => {
    const request = await f.resetRequest();
    const result = await f.registry.recoverApplication(request);
    const history = await f.history();
    const vacancy = await f.read(f.b);
    expect(vacancy).toEqual({ key: f.key, status: 'vacant', version: expect.stringMatching(/^[a-f0-9]{64}$/) });
    if (vacancy.status !== 'vacant') throw Error('Expected authenticated vacancy');
    const contenders = order === 'A-first' ? [f.a, f.b] : [f.b, f.a];
    const claims = contenders.map(binding => ({ state: 'active', activityId: binding.activityId }));
    const results = await Promise.all(contenders.map((binding, index) => f.cas(binding, vacancy.version, claims[index])));
    expect(results).toContainEqual({ status: 'committed' });
    expect(results).toContainEqual({ status: 'conflict' });
    const winner = results.findIndex(value => (value as { status: string }).status === 'committed');
    const winning = await f.read(contenders[winner]);
    expect(winning).toEqual({ key: f.key, status: 'value', version: expect.stringMatching(/^[a-f0-9]{64}$/), value: claims[winner] });
    if (winning.status !== 'value') throw Error('Winner lost its active claim');
    expect(await f.read(contenders[1 - winner])).toEqual({ key: f.key, status: 'conflict' });
    expect(await f.state.storage.get(f.storageKey)).toMatchObject({ ownerKey: contenders[winner].ownerKey,
      activityId: contenders[winner].activityId, generation: contenders[winner].generation });
    expect(await f.cas(contenders[1 - winner], vacancy.version, claims[1 - winner])).toEqual({ status: 'conflict' });
    expect(await f.registry.recoverApplication(request)).toEqual(result);
    expect(await f.read(contenders[winner])).toEqual(winning);
    expect(await f.history()).toEqual(history);
  }));

  it('does not treat an ordinary package-written reset marker as a Root-authorized vacancy', () => headFixture(async f => {
    const initial = await f.read(f.a);
    if (initial.status !== 'value') throw Error('Owner must be able to read its original claim');
    expect(await f.cas(f.a, initial.version, { state: 'reset', activityId: 'old' })).toEqual({ status: 'committed' });
    const reset = await f.read(f.a);
    expect(reset).toMatchObject({ status: 'value', value: { state: 'reset', activityId: 'old' } });
    if (reset.status !== 'value') throw Error('Package marker lost');
    const before = await f.state.storage.list();
    expect(await f.read(f.b)).toEqual({ key: f.key, status: 'conflict' });
    expect(await f.cas(f.b, reset.version, { state: 'active', activityId: f.b.activityId })).toEqual({ status: 'conflict' });
    expect(await f.cas(f.b, null, { state: 'active', activityId: f.b.activityId })).toEqual({ status: 'conflict' });
    expect(await f.state.storage.list()).toEqual(before);
  }));

  it('consuming a verified vacancy with another package reset value does not leave it available to B', () => headFixture(async f => {
    await f.registry.recoverApplication(await f.resetRequest());
    const vacancy = await f.read(f.b);
    expect(vacancy).toMatchObject({ status: 'vacant' });
    if (vacancy.status !== 'vacant') throw Error('Expected authenticated vacancy');
    const history = await f.history();
    const marker = { state: 'reset', activityId: f.a.activityId };
    expect(await f.cas(f.a, vacancy.version, marker)).toEqual({ status: 'committed' });
    expect(await f.read(f.a)).toEqual({ key: f.key, status: 'value', version: expect.stringMatching(/^[a-f0-9]{64}$/), value: marker });
    expect(await f.read(f.b)).toEqual({ key: f.key, status: 'conflict' });
    expect(await f.cas(f.b, vacancy.version, { state: 'active', activityId: f.b.activityId })).toEqual({ status: 'conflict' });
    expect(await f.history()).toEqual(history);
  }));

  it.each(['vacant', 'claimed'] as const)('a changed private release audit while %s stays refused', phase => headFixture(async f => {
    await f.registry.recoverApplication(await f.resetRequest());
    const vacancy = await f.read(f.b);
    if (vacancy.status !== 'vacant') throw Error('Expected vacancy');
    if (phase === 'claimed') expect(await f.cas(f.b, vacancy.version, { state: 'active' })).toEqual({ status: 'committed' });
    const [[key, record]] = [...(await f.history()).originals];
    await f.state.storage.put(key, { ...record as object, value: 'PRIVATE_CHANGED' });
    const before = await f.state.storage.list();
    await refusedState(await f.registry.applyApplicationState(f.b, { operation: 'read', keys: [f.key] }), f.key);
    expect(await f.state.storage.list()).toEqual(before);
  }));

  it('revoked invoker authority cannot read or consume a previously observed vacancy', () => headFixture(async f => {
    await f.registry.recoverApplication(await f.resetRequest());
    const vacancy = await f.read(f.b);
    expect(vacancy).toMatchObject({ status: 'vacant' });
    if (vacancy.status !== 'vacant') throw Error('Expected authenticated vacancy');
    f.operator.invokers.users = [f.a.human.email]; f.saveOperator();
    const before = await f.state.storage.list();
    const denied = { error: { status: 403, code: 'application-state-denied' } };
    expect(await f.registry.applyApplicationState(f.b, { operation: 'read', keys: [f.key] })).toEqual(denied);
    expect(await f.cas(f.b, vacancy.version, { state: 'active', activityId: f.b.activityId })).toEqual(denied);
    expect(await f.state.storage.list()).toEqual(before);
  }));
});

// REQ-OPERATOR-061 AC3/5, 210 AC2–5, 211: real state/CAS/vacancy
// transactions; external original facts remain controlled by the established
// recovery fixture. Exact equality below is the public privacy wire contract.
describe('owner-neutral explicitly nonprivate coordination', () => {
  it('shared null reset exposes vacancy to a fresh same-human Activity', () => headFixture(async f => {
    await f.publish();
    f.callback.resetValue = null;
    // The package intentionally returns JSON null, not a private reset object.
    const request = await f.resetRequest();
    expect(await f.registry.recoverApplication(request)).toEqual({ requestId: request.requestId, reset: 1, skipped: [] });
    const fresh = await f.live(f.a.human, 'fresh-same-human-after-reset');
    expect(fresh.activityId).not.toBe(f.a.activityId);
    const vacancy = await f.read(fresh);
    expect(vacancy).toEqual({ key: f.key, status: 'vacant', version: expect.stringMatching(/^[a-f0-9]{64}$/) });
    if (vacancy.status !== 'vacant') throw Error('Shared reset must permit the original human to retry');
    const claim = { state: 'active', private: 'FRESH_A_PRIVATE' };
    expect(await f.cas(fresh, vacancy.version, claim, { state: 'active' })).toEqual({ status: 'committed' });
    const own = await f.read(fresh);
    if (own.status !== 'value') throw Error('Fresh claimant lost its value');
    expect(own.value).toEqual(claim);
    expect(await f.read(f.b)).toEqual({ key: f.key, status: 'coordination', version: own.version, coordination: { state: 'active' } });
  }));

  it('keeps the original millisecond deadline and denies its rounded predecessor', () => headFixture(async f => {
    await f.read(f.a);
    const rounded = { ...f.a, deadline: Math.floor(f.a.deadline / 1000) * 1000 };
    const result = await f.registry.applyApplicationState(rounded, { operation: 'read', keys: [f.key] });
    expect(result).toMatchObject({ error: { status: 403, code: 'application-state-denied' } });
  }));

  it.each([true, false])('B management uses exact per-delivery proof while the parent remains active, noWrites=%s', noExternalWrites => headFixture(async f => {
    await f.publish(undefined, { deliveryDigest: 'f'.repeat(64) });
    f.facts.value = { resettable: false, reason: 'drive-generation-current' };
    f.deliveryFacts.value.noExternalWrites = noExternalWrites;
    const request = await f.resetRequest();
    expect(await f.registry.recoverApplication({ ...request, human: f.b.human })).toMatchObject(noExternalWrites
      ? { reset: 1, skipped: [] } : { reset: 0, skipped: [{ key: f.key, reason: 'source-write' }] });
    expect(JSON.stringify(f.callback.records)).not.toMatch(/PRIVATE_|new-a|owner@example/);
    expect(f.unsafe).toEqual([]);
  }));

  it.each([null, false, 0, 'opaque', ['opaque', 7], { phase: 'opaque' }].map(coordination => ({ coordination })))(
    'explicit coordination $coordination remains opaque JSON and shares no sibling private fields', ({ coordination }) => headFixture(async f => {
      await f.publish(coordination);
      const owner = await f.read(f.a);
      if (owner.status !== 'value') throw Error('Expected private owner state');
      expect(await f.read(f.b)).toEqual({ key: f.key, status: 'coordination', version: owner.version, coordination });
    }));

  it.each(['MERGED', 'NOT_MERGED'] as const)('A publishes %s and B reads only the processed projection, including after reconstruction', outcome => headFixture(async f => {
    const [entry] = (await f.registry.applyApplicationState(f.a, { operation: 'read', keys: [f.key] }) as { entries: StateEntry[] }).entries;
    if (entry.status !== 'value') throw Error('Expected original owned state');
    const coordination = { state: 'processed', target: { repositoryId: 44, pullRequest: 17, head: f.head }, outcome };
    const value = { state: 'result', result: { outcome, assessment: 'PRIVATE_ASSESSMENT' },
      owner: f.a.ownerKey, activityId: 'PRIVATE_ACTIVITY', token: 'PRIVATE_TOKEN' };
    expect(await f.cas(f.a, entry.version, value, coordination)).toEqual({ status: 'committed' });
    const own = await f.read(f.a);
    expect(own).toEqual({ key: f.key, status: 'value', version: expect.stringMatching(/^[a-f0-9]{64}$/), value });
    if (own.status !== 'value') throw Error('Expected private result');
    const shared = { key: f.key, status: 'coordination', version: own.version, coordination };
    expect(await f.read(f.b)).toEqual(shared);
    const cold = new OperatorRegistry(f.state, f.environment);
    expect(await cold.applyApplicationState(f.b, { operation: 'read', keys: [f.key] })).toEqual({ entries: [shared] });
    expect(await f.registry.getManagementAdmission('old')).toEqual(f.ledger);
    expect(f.unsafe).toEqual([]);
  }));

  it.each(['completed', 'failed'] as const)('read-coordination returns only safe %s facts, not the original delivery identifiers', outcome => headFixture(async f => {
    await f.publish(undefined, { deliveryDigest: 'f'.repeat(64) });
    f.deliveryFacts.value.outcome = outcome;
    const shared = await f.read(f.b);
    if (shared.status !== 'coordination') throw Error('Expected shared state');
    const before = await f.state.storage.list();
    expect(await f.execution(f.b, 'read-coordination', shared.version)).toEqual({ status: 'safe', outcome,
      terminalAt: f.deliveryFacts.value.terminalAt, fenced: true, noExternalWrites: true });
    expect(await f.state.storage.list()).toEqual(before);
    expect(f.unsafe).toEqual([]);
  }));

  it('a shared active projection is not a cross-owner write permit, even at the exact current version', () => headFixture(async f => {
    const coordination = { state: 'active' };
    await f.publish(coordination);
    const shared = await f.read(f.b);
    expect(shared).toEqual({ key: f.key, status: 'coordination', version: expect.stringMatching(/^[a-f0-9]{64}$/), coordination });
    if (shared.status !== 'coordination') throw Error('Expected shared state');
    const before = await f.state.storage.list();
    expect(await f.cas(f.b, shared.version, { stolen: true }, { state: 'processed' })).toEqual({ status: 'conflict' });
    expect(await f.cas(f.b, null, { stolen: true }, { state: 'active' })).toEqual({ status: 'conflict' });
    expect(await f.state.storage.list()).toEqual(before);
  }));

  it('B inspects safe failed original facts, releases and claims without disclosing or rewriting A history', () => headFixture(async f => {
    const coordination = { state: 'active' };
    const original = await f.publish(coordination, { deliveryDigest: 'f'.repeat(64) });
    const shared = await f.read(f.b);
    if (shared.status !== 'coordination') throw Error('Expected shared state');
    const history = await f.history();
    expect(await f.execution(f.b, 'read-coordination', shared.version)).toEqual({ status: 'safe', outcome: 'failed',
      terminalAt: f.deliveryFacts.value.terminalAt, fenced: true, noExternalWrites: true });
    expect(await f.history()).toEqual(history);
    const vacant = await f.execution(f.b, 'release-coordination', shared.version) as StateEntry;
    expect(vacant).toEqual({ key: f.key, status: 'vacant', version: expect.stringMatching(/^[a-f0-9]{64}$/) });
    if (vacant.status !== 'vacant') throw Error('Expected verified release');
    expect(await f.read(f.b)).toEqual(vacant);
    const released = await f.history();
    expect(released).toMatchObject({ ledger: history.ledger, facts: history.facts });
    expect([...released.originals.values()]).toContainEqual(original);
    expect([...released.audits.values()]).toEqual([expect.objectContaining({ actorHash: f.b.ownerKey,
      originalOwnerHash: f.a.ownerKey, originalVersion: shared.version })]);
    const claim = { state: 'active', private: 'B_PRIVATE_HISTORY' };
    expect(await f.cas(f.b, vacant.version, claim, { state: 'active' })).toEqual({ status: 'committed' });
    const own = await f.read(f.b);
    if (own.status !== 'value') throw Error('Expected B claim');
    expect(own.value).toEqual(claim);
    expect(await f.read(f.a)).toEqual({ key: f.key, status: 'coordination', version: own.version, coordination: { state: 'active' } });
    expect(await f.execution(f.c, 'release-coordination', shared.version)).toEqual({ status: 'conflict' });
    expect(await f.read(f.b)).toEqual(own);
    expect(await f.history()).toEqual(released);
    expect(f.unsafe).toEqual([]);
  }));

  it.each(['active', 'unknown-write', 'missing-proof'] as const)('%s proof holds a shared claim for evidence rather than identity', reason => headFixture(async f => {
    await f.publish();
    f.facts.value = { resettable: false, reason: reason === 'active' ? 'drive-generation-current'
      : reason === 'unknown-write' ? 'source-write' : 'journal-missing' };
    Object.assign(f.deliveryFacts.value, { status: 'unavailable' });
    const shared = await f.read(f.b);
    if (shared.status !== 'coordination') throw Error('Expected shared claim');
    const before = await f.state.storage.list();
    for (const operation of ['read-coordination', 'release-coordination'] as const) {
      const result = await f.execution(f.b, operation, shared.version);
      expect(result).toEqual({ status: 'held', reason: expect.any(String) });
      expect(JSON.stringify(result)).not.toMatch(/owner|identity|PRIVATE_|old|submission/i);
    }
    expect(await f.cas(f.b, shared.version, { state: 'active' }, { state: 'active' })).toEqual({ status: 'conflict' });
    expect(await f.state.storage.list()).toEqual(before);
    expect(f.unsafe).toEqual([]);
  }));

  it.each(['B-first', 'C-first'] as const)('%s contenders have one CAS winner after owner-neutral release', order => headFixture(async f => {
    await f.publish(undefined, { deliveryDigest: 'f'.repeat(64) });
    const shared = await f.read(f.b);
    if (shared.status !== 'coordination') throw Error('Expected shared claim');
    const vacancy = await f.execution(f.b, 'release-coordination', shared.version) as StateEntry;
    if (vacancy.status !== 'vacant') throw Error('Expected verified vacancy');
    const history = await f.history();
    const contenders = order === 'B-first' ? [f.b, f.c] : [f.c, f.b];
    const values = contenders.map(binding => ({ state: 'active', private: binding.activityId }));
    const results = await Promise.all(contenders.map((binding, index) =>
      f.cas(binding, vacancy.version, values[index], { state: 'active' })));
    expect(results).toContainEqual({ status: 'committed' });
    expect(results).toContainEqual({ status: 'conflict' });
    const winner = results.findIndex(result => (result as { status: string }).status === 'committed');
    const own = await f.read(contenders[winner]);
    if (own.status !== 'value') throw Error('Winner lost claim');
    expect(own.value).toEqual(values[winner]);
    expect(await f.read(contenders[1 - winner])).toEqual({ key: f.key, status: 'coordination',
      version: own.version, coordination: { state: 'active' } });
    expect(await f.execution(f.c, 'release-coordination', shared.version)).toEqual({ status: 'conflict' });
    expect(await f.cas(contenders[1 - winner], vacancy.version, { stolen: true }, { state: 'active' })).toEqual({ status: 'conflict' });
    expect(await f.read(contenders[winner])).toEqual(own);
    expect(await f.history()).toEqual(history);
  }));

  it('release rechecks changed original facts rather than consuming a previously safe inspection', () => headFixture(async f => {
    await f.publish(undefined, { deliveryDigest: 'f'.repeat(64) });
    const shared = await f.read(f.b);
    if (shared.status !== 'coordination') throw Error('Expected shared claim');
    expect(await f.execution(f.b, 'read-coordination', shared.version)).toMatchObject({ status: 'safe' });
    f.deliveryFacts.value.noExternalWrites = false;
    f.facts.value = { resettable: false, reason: 'source-write' };
    const before = await f.state.storage.list();
    expect(await f.execution(f.b, 'release-coordination', shared.version))
      .toEqual({ status: 'held', reason: expect.any(String) });
    expect(await f.state.storage.list()).toEqual(before);
  }));

  it('a private value update invalidates an old coordination version even when the public projection is unchanged', () => headFixture(async f => {
    await f.publish();
    const shared = await f.read(f.b);
    const own = await f.read(f.a);
    if (shared.status !== 'coordination' || own.status !== 'value') throw Error('Expected shared/private views');
    expect(await f.cas(f.a, own.version, { private: 'CHANGED_PRIVATE_VALUE' }, { state: 'active' }))
      .toEqual({ status: 'committed' });
    const current = await f.read(f.b);
    expect(current).toMatchObject({ key: f.key, status: 'coordination', coordination: { state: 'active' } });
    if (current.status !== 'coordination') throw Error('Expected updated coordination');
    expect(current.version).not.toBe(shared.version);
    const before = await f.state.storage.list();
    expect(await f.execution(f.b, 'release-coordination', shared.version)).toEqual({ status: 'conflict' });
    expect(await f.state.storage.list()).toEqual(before);
  }));

  it('a work-repository change denies the old projection and release even to a freshly admitted same-operator actor', () => headFixture(async f => {
    await f.publish();
    const shared = await f.read(f.b);
    if (shared.status !== 'coordination') throw Error('Expected shared claim');
    f.installation.configurationJson = JSON.stringify({ repository: 'acme/elsewhere', automaticRuns: false });
    f.installation.revision++;
    f.state.storage.sql.exec('UPDATE operator_installations SET data=? WHERE id=?', JSON.stringify(f.installation), 'install');
    const otherScope = await f.live(f.b.human, 'different-work-repository');
    const before = await f.state.storage.list();
    await refusedState(await f.registry.applyApplicationState(otherScope, { operation: 'read', keys: [f.key] }), f.key);
    expect(await f.execution(otherScope, 'release-coordination', shared.version)).not.toMatchObject({ status: 'vacant' });
    expect(await f.cas(otherScope, shared.version, { stolen: true }, { state: 'active' })).not.toEqual({ status: 'committed' });
    expect(await f.state.storage.list()).toEqual(before);
  }));

  it.each(['revoked', 'source', 'operator'] as const)('%s authority cannot read, inspect or release shared private origins', kind => headFixture(async f => {
    await f.publish();
    const shared = await f.read(f.b);
    if (shared.status !== 'coordination') throw Error('Expected shared claim');
    const binding = { ...f.b };
    if (kind === 'revoked') { f.operator.invokers.users = [f.a.human.email]; f.saveOperator(); }
    if (kind === 'source') { binding.sourceId = '99'; binding.sourceRepositoryId = 99; }
    if (kind === 'operator') binding.operatorId = 'different-operator';
    const before = await f.state.storage.list();
    await refusedState(await f.registry.applyApplicationState(binding, { operation: 'read', keys: [f.key] }), f.key);
    for (const operation of ['read-coordination', 'release-coordination'] as const) {
      const result = await f.execution(binding, operation, shared.version);
      expect(result).not.toMatchObject({ status: 'safe' });
      expect(result).not.toMatchObject({ status: 'vacant' });
      expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|owner@example|old-registration/);
    }
    expect(await f.state.storage.list()).toEqual(before);
  }));

  it.each(['read', 'read-delivery', 'retire'] as const)('shared projection does not authorize private historical %s', operation => headFixture(async f => {
    await f.publish();
    const shared = await f.read(f.b);
    if (shared.status !== 'coordination') throw Error('Expected shared claim');
    const before = await f.state.storage.list();
    const result = await f.registry.applyApplicationExecution(f.b, { operation, key: f.key,
      version: shared.version, activityId: 'old' });
    expect(result).not.toMatchObject({ status: 'value' });
    expect(result).not.toMatchObject({ status: 'delivery' });
    expect(result).not.toMatchObject({ status: 'retired' });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|owner@example|old-registration/);
    expect(await f.state.storage.list()).toEqual(before);
  }));
});
