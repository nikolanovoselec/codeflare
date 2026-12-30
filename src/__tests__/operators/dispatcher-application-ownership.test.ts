/// <reference types="@cloudflare/vitest-plugin/types" />
// Register the established native Activity/auth fixture before production imports.
import { fixture, genericWire, openApplicationStep as start, start as drive, type DispatcherFixture } from './fixtures/dispatcher-production';
import { Buffer } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env, reset, runInDurableObject } from 'cloudflare:test';
import { OperatorRegistry, type ManagementAdmissionReceipt, type ManagementExecutionSelection } from '../../operators/registry';
import { createOwnerRawCaptureStorage, discoverRawCaptures, readRawCapture } from '../../operators/raw-capture-storage';
import type { Env } from '../../types';
import type { InitialData } from '../../../scripts/operator-package/dispatcher';

const application = { repositoryOnly: true };
const configuration = { documentSync: { collection: 'invoices', mode: 'append-only' } };
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await reset(); });

// Construct the request and consume owned reads in the target Activity, not the
// nested fixture's I/O context. Only the parsed entries cross back to the caller.
function fetchState(f: DispatcherFixture, body: unknown, headers: Record<string, string> = {}) {
  const request = genericWire('state', body);
  for (const [key, value] of Object.entries(headers)) request.headers.set(key, value);
  return f.capability.fetch(request);
}
function callback(f: DispatcherFixture, body: unknown, headers?: Record<string, string>) {
  return f.inOwnContext(() => fetchState(f, body, headers));
}
type Entry = { key: string; status: 'absent'; version: null }
  | { key: string; status: 'value'; version: string; value: unknown }
  | { key: string; status: 'coordination'; version: string; coordination: unknown }
  | { key: string; status: 'conflict' };
function read(f: DispatcherFixture, keys: string[]): Promise<Entry[]> {
  return f.inOwnContext(async () => {
    const response = await fetchState(f, { operation: 'read', keys });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json() as { entries: Entry[] };
    return body.entries;
  });
}
const cas = (f: DispatcherFixture, expected: Array<{ key: string; version: string | null }>,
  writes: Array<{ key: string; value: unknown; coordination?: unknown }>) => callback(f, { operation: 'compare-exchange', expected, writes });
async function create(f: DispatcherFixture, key: string, value: unknown) {
  expect((await cas(f, [{ key, version: null }], [{ key, value }])).status).toBe(200);
  return readVersion(f, key, value);
}
async function readVersion(f: DispatcherFixture, key: string, value: unknown) {
  const [entry] = await read(f, [key]);
  expect(entry).toEqual({ key, status: 'value', version: expect.any(String), value });
  if (entry.status !== 'value') throw Error('Expected an owned application value');
  return entry.version;
}
async function denied(response: Response) {
  expect([400, 403, 409]).toContain(response.status);
  expect(await response.text()).not.toContain('PRIVATE_FOREIGN_VALUE');
}

/** Preserve each actual Activity's native context across the historical RPC seam. */
function routeHistoricalActivity(current: DispatcherFixture, original: DispatcherFixture) {
  const namespace = current.environment.OPERATOR_ACTIVITY!;
  current.environment.OPERATOR_ACTIVITY = {
    // This Activity may later become the historical target. Keep its own
    // native identity check intact while routing the separate historical RPC.
    idFromName: (id: string) => namespace.idFromName(id),
    getByName: (id: string) => {
      if (id === current.activityId) return current.activity;
      if (id !== original.activityId) throw Error('Unexpected historical target');
      return { readApplicationExecutionFacts: (authority: Parameters<typeof original.activity.readApplicationExecutionFacts>[0]) =>
        original.inOwnContext(() => original.activity.readApplicationExecutionFacts(authority)) };
    },
  } as never;
}

/** Actual Registry SQLite owns state; only the existing fixture's identity,
 * deployment and bundle services remain controlled. No replacement CAS exists.
 * New Registry methods are reached through the real instance, in its own DO.
 */
async function withRegistry(run: (context: {
  adapter: (services: object) => object;
  enter: <T>(action: (native: DurableObjectState) => Promise<T>) => Promise<T>;
  attach: (f: DispatcherFixture) => void;
  reconstruct: () => void;
}) => Promise<void>) {
  const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  const name = `application-state-${crypto.randomUUID()}`;
  await runInDurableObject(namespace.getByName(name), async (_instance, native) => {
    const environment = { ...env } as unknown as Env;
    let registry = new OperatorRegistry(native, environment);
    const enter = <T>(action: (state: DurableObjectState) => Promise<T>) =>
      runInDurableObject(namespace.getByName(name), () => action(native));
    const seedSelection = async (selection: ManagementExecutionSelection) => enter(async state => {
      await registry.getManagementControls();
      const operator = { ...selection.operator, id: selection.operator.id, sourceRevision: 1, realm: 'internal',
        repositoryUrl: 'https://github.com/example/generic-operator', managers: selection.operator.invokers,
        githubPatCiphertext: 'fixture-not-used-for-acquisition', approvedWorkflow: { id: 1, ref: 'refs/heads/main' } };
      const installation = { ...selection.installation, name: selection.installation.id, approvedSourceRevision: 1 };
      const release = { ...selection.release, applicationVersion: 3, approved: true, sourceRevision: 1, repositoryId: operator.repositoryId };
      state.storage.sql.exec('INSERT OR REPLACE INTO operator_catalog VALUES(?,?,?,?,?,?)', operator.id,
        operator.profile, operator.realm, 1, '', JSON.stringify(operator));
      state.storage.sql.exec('INSERT OR REPLACE INTO operator_installations VALUES(?,?,?,?,?)', installation.id,
        installation.operatorId, installation.name, 1, JSON.stringify(installation));
      state.storage.sql.exec('INSERT OR REPLACE INTO operator_releases VALUES(?,?,?,?)', release.id,
        operator.id, JSON.stringify(release), selection.manifestJson);
      state.storage.sql.exec('INSERT OR REPLACE INTO operator_management_controls VALUES(1,?)', JSON.stringify({
        revision: selection.controlsRevision, managers: operator.managers,
        ceiling: { capabilities: operator.policy.capabilities, resourceProfileIds: [], sourceResponseBytes: 1048576 },
      }));
    });
    const adapter = (services: object) => new Proxy(services, { get(target, property) {
      if (property === 'upsertOwnedActivity') return (...args: unknown[]) => enter(async () =>
        Reflect.apply(registry.upsertOwnedActivity, registry, args));
      if (property === 'resolveManagementExecution' || property === 'admitManagement') return async (...args: unknown[]) => {
        const result = await Reflect.apply(Reflect.get(target, property), target, args) as {
          ok: boolean; value: ManagementExecutionSelection | ManagementAdmissionReceipt;
        };
        if (result.ok) {
          const receipt = property === 'admitManagement' ? result.value as ManagementAdmissionReceipt : undefined;
          await seedSelection(receipt ? receipt.selection : result.value as ManagementExecutionSelection);
          if (receipt) await enter(async state => {
            state.storage.sql.exec('INSERT OR REPLACE INTO operator_admissions VALUES(?,?)', receipt.activityId, JSON.stringify(receipt));
          });
        }
        return result;
      };
      if (Reflect.has(target, property)) return Reflect.get(target, property);
      const member = Reflect.get(registry, property);
      return typeof member === 'function'
        ? (...args: unknown[]) => enter(async () => Reflect.apply(member, registry, args)) : member;
    } });
    await run({ adapter, enter,
      attach: f => { Object.assign(environment, f.environment); },
      reconstruct: () => { registry = new OperatorRegistry(native, environment); },
    });
  });
}

// REQ-OPERATOR-014/043-048/062/085/092/094/097-107: generic storage,
// identity, fencing and recovery contracts; record contents are app-owned JSON.
describe('application-owned opaque state through authenticated OPERATOR', () => {
  it.each([
    { name: 'non-Renovate document sync, logging OFF', loggingEnabled: false, value: { cursor: 'α', pending: ['invoice-1'], enabled: false } },
    { name: 'application claim, logging ON', loggingEnabled: true, value: { work: 'opaque-work', hold: { owner: 'original', attempt: 1 } } },
  ])('$name reads absent, CASes all values, and survives both Registry and Activity reconstruction', ({ value, loggingEnabled }) => withRegistry(async r => {
    await fixture(async f => {
      r.attach(f); await start(f);
      const original = await f.activity.getAdmission();
      const plan = await f.activity.getRuntimePlan();
      expect(await read(f, ['cursor', 'claim'])).toEqual([
        { key: 'cursor', status: 'absent', version: null }, { key: 'claim', status: 'absent', version: null },
      ]);
      expect((await cas(f, [{ key: 'cursor', version: null }, { key: 'claim', version: null }],
        [{ key: 'cursor', value }, { key: 'claim', value: ['opaque', null, 3] }])).status).toBe(200);
      const retained = await read(f, ['cursor', 'claim']);
      expect(retained).toEqual([
        { key: 'cursor', status: 'value', version: expect.any(String), value },
        { key: 'claim', status: 'value', version: expect.any(String), value: ['opaque', null, 3] },
      ]);
      r.reconstruct(); f.activity = f.restart(); await f.drainBackground();
      expect(await read(f, ['cursor', 'claim'])).toEqual(retained);
      expect(await f.activity.getAdmission()).toEqual(original);
      expect(await f.activity.getRuntimePlan()).toEqual(plan);
    }, { ...application, registryAdapter: r.adapter, applicationConfiguration: configuration, loggingEnabled });
  }));

  it('checks every expected version before committing any member of a multi-key exchange', () => withRegistry(async r => {
    await fixture(async f => {
      r.attach(f); await start(f);
      const v1 = await create(f, 'first', { owner: 'original' });
      const v2 = await create(f, 'second', { position: 1 });
      const before = await read(f, ['first', 'second', 'third']);
      expect((await cas(f, [{ key: 'first', version: v1 }, { key: 'second', version: 'f'.repeat(64) },
        { key: 'third', version: null }], [{ key: 'first', value: { owner: 'replacement' } },
        { key: 'second', value: 2 }, { key: 'third', value: 'must-not-appear' }])).status).toBe(409);
      expect(await read(f, ['first', 'second', 'third'])).toEqual(before);
      expect((await cas(f, [{ key: 'first', version: v1 }, { key: 'second', version: v2 }],
        [{ key: 'first', value: { owner: 'original', progress: 2 } }, { key: 'second', value: 2 }])).status).toBe(200);
      const after = await read(f, ['first', 'second']);
      expect(after).toMatchObject([{ status: 'value', value: { owner: 'original', progress: 2 } }, { status: 'value', value: 2 }]);
      expect(after.map(entry => 'version' in entry && entry.version)).not.toEqual([v1, v2]);
      expect((await cas(f, [{ key: 'first', version: v1 }], [{ key: 'first', value: 'stale-writer' }])).status).toBe(409);
      expect(await read(f, ['first', 'second'])).toEqual(after);
    }, { ...application, registryAdapter: r.adapter });
  }));

  it.each(['manual/manual', 'manual/automatic'] as const)('%s Activities share one app scope and elect one complete winner without changing either admission', mode => withRegistry(async r => {
    const config = { renovate: { repository: 'nikolanovoselec/komodo', automaticRuns: true, repetitionIntervalSeconds: 900 } };
    await fixture(async manual => {
      r.attach(manual); await start(manual);
      await fixture(async other => {
        r.attach(other); await start(other);
        const admissions = [await manual.inOwnContext(() => manual.activity.getAdmission()), await other.activity.getAdmission()];
        expect(await read(manual, ['shared'])).toEqual([{ key: 'shared', status: 'absent', version: null }]);
        const values = [{ originalActivity: manual.activityId, owner: 'first' }, { originalActivity: other.activityId, owner: 'second' }];
        const responses = await Promise.all([cas(manual, [{ key: 'shared', version: null }], [{ key: 'shared', value: values[0] }]),
          cas(other, [{ key: 'shared', version: null }], [{ key: 'shared', value: values[1] }])]);
        expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
        const retained = await read(manual, ['shared']);
        expect(retained).toEqual([{ key: 'shared', status: 'value', version: expect.any(String),
          value: values[responses.findIndex(response => response.status === 200)] }]);
        expect(await read(other, ['shared'])).toEqual(retained);
        const entry = retained[0];
        if (entry.status !== 'value') throw Error('Winning public exchange lost its value');
        const follower = responses.findIndex(response => response.status === 200) === 0 ? other : manual;
        const update = { progress: 'advanced-by-another-activity' };
        expect((await cas(follower, [{ key: 'shared', version: entry.version }], [{ key: 'shared', value: update }])).status).toBe(200);
        expect(await read(manual, ['shared'])).toEqual([{ key: 'shared', status: 'value', version: expect.any(String), value: update }]);
        expect([await manual.inOwnContext(() => manual.activity.getAdmission()), await other.activity.getAdmission()]).toEqual(admissions);
      }, { ...application, delegated: mode === 'manual/automatic',
        applicationConfiguration: config, applicationInput: { repository: 'nikolanovoselec/komodo' },
        registryAdapter: r.adapter, preserveGlobalMocks: true });
    }, { ...application, applicationConfiguration: config,
      applicationInput: { repository: 'nikolanovoselec/komodo' }, registryAdapter: r.adapter });
  }));

  it('opaque keys cannot address raw Registry metadata, including an otherwise valid JSON value', () => withRegistry(async r => {
    await fixture(async f => {
      r.attach(f); await start(f);
      const key = 'private-registry-record';
      const privateValue = { secret: 'PRIVATE_FOREIGN_VALUE', owner: 'another-app' };
      await r.enter(native => native.storage.put(key, privateValue));
      expect(await read(f, [key])).toEqual([{ key, status: 'absent', version: null }]);
      await create(f, key, { appValue: true });
      expect(await r.enter(native => native.storage.get(key))).toEqual(privateValue);
      expect(await read(f, [key])).toEqual([{ key, status: 'value', version: expect.any(String), value: { appValue: true } }]);
    }, { ...application, registryAdapter: r.adapter });
  }));

  it.each(['principal', 'application'] as const)('foreign %s receives neither private values nor replacement ownership', scope => withRegistry(async r => {
    await fixture(async original => {
      r.attach(original); await start(original);
      const version = await create(original, 'held', { secret: 'PRIVATE_FOREIGN_VALUE' });
      const owned = await read(original, ['held']);
      await fixture(async foreign => {
        r.attach(foreign); await start(foreign);
        const response = await callback(foreign, { operation: 'read', keys: ['held'] });
        const text = await response.text();
        expect(text).not.toContain('PRIVATE_FOREIGN_VALUE');
        if (scope === 'application' && response.status === 200
          && JSON.parse(text).entries[0].status === 'absent') {
          // A disjoint app scope may create its own same-named key, never
          // replace or reveal the other application's value.
          await create(foreign, 'held', 'independent-app-value');
        } else {
          if (response.status === 200) expect(JSON.parse(text)).toEqual({ entries: [{ key: 'held', status: 'conflict' }] });
          else expect(response.status).toBe(403);
          await denied(await cas(foreign, [{ key: 'held', version }], [{ key: 'held', value: 'stolen' }]));
          await denied(await cas(foreign, [{ key: 'held', version: null }], [{ key: 'held', value: 'reset' }]));
        }
        expect(await read(original, ['held'])).toEqual(owned);
      }, { ...application, registryAdapter: r.adapter, preserveGlobalMocks: true,
        ...(scope === 'principal' ? { principal: { subject: 'foreign', email: 'foreign@example.test' } }
          : { applicationId: 'different-application', applicationRepositoryId: 7 }) });
    }, { ...application, registryAdapter: r.adapter });
  }));

  it('a private application cannot import or update retired admission keys, even after reconstruction', () => withRegistry(async r => {
    await fixture(async f => {
      r.attach(f); await start(f);
      const key = `renovate:head:17:1:${'a'.repeat(40)}`;
      const old = `renovate-admission:17:1:${'a'.repeat(40)}`;
      const legacy = { activityId: f.activityId, ownerKey: f.proof.ownerKey, private: 'PRIVATE_RETIRED' };
      await r.enter(native => native.storage.put(old, legacy));
      expect(await read(f, [key])).toEqual([{ key, status: 'absent', version: null }]);
      r.reconstruct(); f.activity = f.restart(); await f.drainBackground();
      expect(await read(f, [key])).toEqual([{ key, status: 'absent', version: null }]);
      expect(await r.enter(native => native.storage.get(old))).toEqual(legacy);
    }, { ...application, registryAdapter: r.adapter });
  }));

  it.each(['expired', 'cancelled', 'wrong-generation', 'release', 'configuration', 'disabled', 'credentials'] as const)(
    '%s caller cannot read or mutate a retained app value', fault => withRegistry(async r => {
      await fixture(async f => {
        r.attach(f); await start(f);
        const version = await create(f, 'retained', { owner: 'original' });
        const headers: Record<string, string> = {};
        if (fault === 'expired') f.expire();
        if (fault === 'cancelled') { await f.activity.cancelDrive(); await f.drainBackground(); }
        if (fault === 'wrong-generation') f.capability = f.staleCapability;
        if (fault === 'release') f.changeInferenceAuthority('digest');
        if (fault === 'configuration') f.changeInferenceAuthority('installation');
        if (fault === 'disabled') f.revoke();
        if (fault === 'credentials') headers.authorization = 'Bearer unrelated-caller';
        const before = await r.enter(native => native.storage.list());
        await denied(await callback(f, { operation: 'read', keys: ['retained'] }, headers));
        await denied(await callback(f, { operation: 'compare-exchange', expected: [{ key: 'retained', version }],
          writes: [{ key: 'retained', value: 'must-not-replace-original' }] }, headers));
        expect(await r.enter(native => native.storage.list())).toEqual(before);
      }, { ...application, registryAdapter: r.adapter });
    }));

  it.each([
    { operation: 'read', keys: ['x'], ownerKey: 'forged', installationId: 'foreign' },
    { operation: 'read', keys: ['x'], namespace: 'registry', safe: true },
    { operation: 'compare-exchange', expected: [], writes: [{ key: 'x', value: true }] },
    { operation: 'compare-exchange', expected: [{ key: 'x', version: null }, { key: 'x', version: null }], writes: [{ key: 'x', value: true }] },
    { operation: 'read', keys: ['x'.repeat(1024 * 1024)] },
    { operation: 'compare-exchange', expected: [{ key: 'new', version: null }], writes: [{ key: 'new', value: 'x'.repeat(1024 * 1024) }] },
    { operation: 'compare-exchange', expected: [{ key: 'x', version: null }], writes: [{ key: 'x', value: 1 }, { key: 'x', value: 2 }] },
  ])('rejects untrusted authority/unbounded or ambiguous atomic input %# without altering state', body => withRegistry(async r => {
    await fixture(async f => {
      r.attach(f); await start(f); await create(f, 'x', 'original');
      const before = await read(f, ['x']);
      await denied(await callback(f, body));
      expect(await read(f, ['x'])).toEqual(before);
    }, { ...application, registryAdapter: r.adapter });
  }));
});

// REQ-OPERATOR-061 AC3/5: the existing private OPERATOR binding transports
// explicit coordination, but never caller-selected scope or historical actors.
describe('shared coordination callback wire', () => {
  const options = { ...application, applicationConfiguration: { repository: 'acme/updates' },
    applicationWriteRepositoriesPath: '/repository' };

  it('A publishes processed coordination and a different authorized login sees no private value', () => withRegistry(async r => {
    await fixture(async a => {
      r.attach(a); await start(a);
      const key = 'exact-head-result';
      const value = { assessment: 'PRIVATE_ASSESSMENT', token: 'PRIVATE_TOKEN', activityId: a.activityId };
      const coordination = { state: 'processed', outcome: 'NOT_MERGED',
        target: { repository: 'acme/updates', pullRequest: 17, head: 'b'.repeat(40) } };
      const response = await cas(a, [{ key, version: null }], [{ key, value, coordination }]);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ status: 'committed' });
      const [own] = await read(a, [key]);
      if (own.status !== 'value') throw Error('Expected private owner result');
      expect(own.value).toEqual(value);
      await fixture(async b => {
        r.attach(b); await start(b);
        expect(await read(b, [key])).toEqual([{ key, status: 'coordination', version: own.version, coordination }]);
        r.reconstruct();
        expect(await read(b, [key])).toEqual([{ key, status: 'coordination', version: own.version, coordination }]);
      }, { ...options, registryAdapter: r.adapter, preserveGlobalMocks: true,
        principal: { subject: 'foreign', email: 'foreign@example.test' } });
    }, { ...options, registryAdapter: r.adapter });
  }));

  it.each(['read-coordination', 'release-coordination'] as const)(
    '%s accepts only a key/version and rejects caller-selected history or scope', operation => withRegistry(async r => {
      await fixture(async f => {
        r.attach(f); await start(f);
        const key = 'held';
        const version = await create(f, key, { private: 'PRIVATE_FOREIGN_VALUE' });
        const send = (body: unknown) => f.inOwnContext(() => f.capability.fetch(genericWire('execution', body)));
        const before = await r.enter(native => native.storage.list());
        const response = await send({ operation, key, version });
        expect(response.status).toBe(200);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ status: 'unavailable' });
        for (const extra of [{ activityId: 'chosen-original' }, { ownerKey: 'f'.repeat(64) },
          { sourceId: 'chosen-source' }, { coordination: { scope: 'chosen-scope' } }, { version: null }]) {
          await denied(await send({ operation, key, version, ...extra }));
        }
        for (const extra of [{ scope: 'chosen-scope' }, { ownerKey: 'chosen-owner' }]) {
          await denied(await callback(f, { operation: 'compare-exchange', expected: [{ key, version }],
            writes: [{ key, value: 'replacement', coordination: { state: 'active' }, ...extra }] }));
        }
        expect(await r.enter(native => native.storage.list())).toEqual(before);
      }, { ...options, registryAdapter: r.adapter });
    }));
});

// REQ-OPERATOR-090/091: scoped application operations retain full private values,
// independently of current logging settings and without changing application state.
describe('application callback private raw capture', () => {
  it('REQ-OPERATOR-090/091/082/003/048: concurrent authorized state read preserves original authority and cold lossless binary capture', () => withRegistry(async r => {
    await fixture(async f => {
      r.attach(f); await start(f); await f.drainBackground();
      const opaque = { cursor: 'batch/漢🦊', pending: ['invoice-1'], password: 'PRIVATE_CONCURRENT_STATE', enabled: false };
      const version = await create(f, 'concurrent-opaque', opaque);
      await f.drainBackground();
      const admission = await f.activity.getAdmission();
      const plan = await f.activity.getRuntimePlan();
      if (!plan) throw Error('Missing original runtime plan');
      const binding = { activityId: f.activityId, generation: 1, ownerKey: f.proof.ownerKey,
        receiptDigest: Buffer.from(await crypto.subtle.digest('SHA-256',
          new TextEncoder().encode(JSON.stringify(plan.receipt)))).toString('hex') };
      const backing = new Uint8Array(64 * 1024 + 23);
      backing.fill(239);
      const body = backing.subarray(9, 9 + 64 * 1024);
      for (let index = 0; index < body.length; index++) body[index] = (index * 73 + 19) % 256;
      body.set(new TextEncoder().encode('password=SYNTHETIC_CONCURRENT_BINARY_SECRET\n'));
      const expectedBytes = Buffer.from(body);
      const expectedEntries = [{ key: 'concurrent-opaque', status: 'value', version, value: opaque }];
      const [entries] = await Promise.all([
        read(f, ['concurrent-opaque']),
        f.inOwnContext(() => f.activity.retainDispatcherInferenceObservation(binding, 'concurrent-native-body',
          { body, neighbor: 'KEEP_CONCURRENT_BINARY_NEIGHBOR' })),
      ]);
      expect(entries).toEqual(expectedEntries);
      await f.drainBackground();
      expect(await f.activity.getAdmission()).toEqual(admission);
      expect(await f.activity.getRuntimePlan()).toEqual(plan);
      expect(f.sent).toEqual([]);

      f.activity = f.restart(); await f.drainBackground();
      const records: Array<{ stage: string; value: unknown }> = [];
      await f.mutateEvidence(async native => {
        const scope = { ownerKey: f.proof.ownerKey,
          scope: { kind: 'activity' as const, activityId: f.activityId, generation: 1 } };
        const storage = await createOwnerRawCaptureStorage(f.environment, native, async () => {});
        let cursor: string | undefined;
        do {
          const page = await discoverRawCaptures({ scope, storage, cursor,
            authorize: async requested => { expect(requested).toEqual(scope); } });
          expect(page.status).toBe('complete');
          for (const binding of page.bindings) {
            const archive = await readRawCapture({ binding, storage });
            expect(archive.status).toBe('complete'); records.push(...archive.records);
          }
          cursor = page.cursor ?? undefined;
        } while (cursor);
        const encrypted = await native.list({ prefix: 'operator-raw' });
        expect(encrypted.size).toBeGreaterThan(0);
        for (const value of encrypted.values()) expect(value).toMatch(/^v1:[A-Za-z0-9+/]+={0,2}$/);
      });
      const captured = records.filter(record => record.stage === 'concurrent-native-body');
      expect(captured).toEqual([{ stage: 'concurrent-native-body', value: {
        body: { binary: { type: 'Uint8Array', encoding: 'base64', data: expectedBytes.toString('base64') } },
        neighbor: 'KEEP_CONCURRENT_BINARY_NEIGHBOR',
      } }]);
      const value = captured[0].value as { body: { binary: { data: string } } };
      expect(Buffer.from(value.body.binary.data, 'base64')).toEqual(expectedBytes);
      expect(records).toContainEqual({ stage: 'dispatcher-application-response', value: { entries: expectedEntries } });
      expect(await read(f, ['concurrent-opaque'])).toEqual(expectedEntries);
      expect(await f.activity.getAdmission()).toEqual(admission);
      expect(await f.activity.getRuntimePlan()).toEqual(plan);
      expect(f.sent).toEqual([]);
    }, { ...application, registryAdapter: r.adapter, applicationConfiguration: configuration, loggingEnabled: true });
  }));

  it.each([true, false])('original logging=%s controls recovered state payloads', loggingEnabled => withRegistry(async r => {
    const opaque = { password: 'PRIVATE_APPLICATION_PASSWORD', headers: { authorization: 'Bearer PRIVATE_APPLICATION_TOKEN' },
      body: '漢🦊é'.repeat(6000), nested: { values: [null, false, 0, { tail: 'PRIVATE_APPLICATION_TAIL' }] } };
    await fixture(async f => {
      r.attach(f);
      expect(await start(f)).toMatchObject({ ok: true });
      await f.drainBackground();
      const admission = await f.activity.getAdmission();
      const plan = await f.activity.getRuntimePlan();
      // Only the admitted policy controls payload retention, not later settings.
      f.setCurrentLogging(!loggingEnabled);
      const exchange = { operation: 'compare-exchange', expected: [{ key: 'opaque', version: null }],
        writes: [{ key: 'opaque', value: opaque }] };
      const committed = await callback(f, exchange);
      expect(committed.status).toBe(200);
      expect(await committed.json()).toEqual({ status: 'committed' });
      const retained = await read(f, ['opaque']);
      expect(retained).toEqual([{ key: 'opaque', status: 'value', version: expect.any(String), value: opaque }]);
      await f.drainBackground();
      const registryBefore = await r.enter(native => native.storage.list());
      let activityBefore = new Map<string, unknown>();
      await f.mutateEvidence(async storage => {
        activityBefore = new Map([...await storage.list()].filter(([key]) => !key.startsWith('operator-raw')));
      });
      // No installed context endpoint can expose a delivery token or a receipt.
      expect((await f.capability.fetch(genericWire('context', {}))).status).toBe(403);

      // Discover from encrypted owner/run locators, not a receipt or console ID;
      // the existing reader authenticates, decrypts and reconstructs every frame.
      const records: Array<{ stage: string; value: unknown }> = [];
      await f.mutateEvidence(async native => {
        const scope = { ownerKey: f.proof.ownerKey,
          scope: { kind: 'activity' as const, activityId: f.activityId, generation: 1 } };
        const storage = await createOwnerRawCaptureStorage(f.environment, native, async () => {});
        let cursor: string | null = null;
        do {
          const page = await discoverRawCaptures({ scope, storage, cursor: cursor ?? undefined,
            authorize: async requested => { expect(requested).toEqual(scope); } });
          expect(page.status).toBe('complete');
          for (const binding of page.bindings) {
            const archive = await readRawCapture({ binding, storage });
            expect(archive.status).toBe('complete');
            records.push(...archive.records);
          }
          cursor = page.cursor;
        } while (cursor);
        const encrypted = await native.list({ prefix: 'operator-raw' });
        if (loggingEnabled) {
          expect(encrypted.size).toBeGreaterThan(0);
          for (const value of encrypted.values()) expect(value).toMatch(/^v1:[A-Za-z0-9+/]+={0,2}$/);
        } else {
          expect(encrypted.size).toBe(0);
        }
      });
      if (loggingEnabled) {
        expect(records).toContainEqual({ stage: 'dispatcher-application-request',
          value: { path: '/v1/dispatcher/state', body: exchange } });
        expect(records).toContainEqual({ stage: 'dispatcher-application-response', value: { entries: retained } });
        expect(records.map(record => record.stage)).not.toContain('dispatcher-application-context');
      } else {
        expect(records).toEqual([]);
      }
      expect(await read(f, ['opaque'])).toEqual(retained);
      expect(await r.enter(native => native.storage.list())).toEqual(registryBefore);
      expect(await f.activity.getAdmission()).toEqual(admission);
      expect(await f.activity.getRuntimePlan()).toEqual(plan);
      await f.drainBackground();
      await f.mutateEvidence(async storage => {
        expect(new Map([...await storage.list()].filter(([key]) => !key.startsWith('operator-raw')))).toEqual(activityBefore);
      });
    }, { ...application, registryAdapter: r.adapter, loggingEnabled, applicationConfiguration: configuration });
  }));
});

// The caller observes a complete original through the real Registry. No model,
// delivery, loader or previous installation participates in this read.
describe('historical execution callback capture policy', () => {
  it.each([
    [true, true], [true, false], [false, true], [false, false], ['unproven', true],
  ] as const)('original=%s current=%s does not copy historical responses into the current archive',
    (originalLogging, currentLogging) => withRegistry(async r => {
      const result = { token: 'SYNTHETIC_ORIGINAL_RESULT_秘密🧪', body: '尾'.repeat(6000) };
      await fixture(async original => {
        r.attach(original);
        const plan = await original.activity.getRuntimePlan();
        if (!plan) throw Error('Missing original runtime plan');
        await drive(original);
        expect(await original.activity.collectBrowserResult()).toMatchObject({ ok: true, detail: { result } });
        await original.drainBackground();
        if (originalLogging === 'unproven') {
          await original.mutateEvidence(async storage => {
            const state = await storage.get<Record<string, any>>('admission');
            state!.receipt.selection.operator.policy.loggingEnabled = 'invalid';
            await storage.put('admission', state);
            await r.enter(async native => {
              native.storage.sql.exec('UPDATE operator_admissions SET data=? WHERE activity_id=?',
                JSON.stringify(state!.receipt), original.activityId);
            });
          });
        }
        const privateState = 'SYNTHETIC_ORIGINAL_PRIVATE_STATE';
        let before = new Map<string, unknown>();
        await original.mutateEvidence(async storage => {
          const state = await storage.get<Record<string, unknown>>('admission');
          await storage.put('admission', { ...state, privateEvidence: { token: privateState } });
          before = new Map([...await storage.list()].filter(([key]) => !key.startsWith('operator-raw')));
        });
        const oldRequests = [...original.sent];
        await fixture(async current => {
          routeHistoricalActivity(current, original);
          r.attach(current); await start(current);
          const version = await readVersion(current, 'original', { activityId: original.activityId });
          const response = await current.inOwnContext(() => current.capability.fetch(genericWire('execution',
            { operation: 'read', key: 'original', activityId: original.activityId, version })));
          expect(response.status).toBe(200);
          expect(response.headers.get('cache-control')).toBe('no-store');
          const text = await response.text();
          expect(JSON.parse(text)).toMatchObject({ status: 'value', activityId: original.activityId,
            terminal: { generation: 1, releaseDigest: original.artifactDigest, inputDigest: plan.receipt.intentDigest,
              collected: true, settled: true, unknownEffects: false, checkpoint: null, result } });
          expect(text).not.toContain(privateState);
          await current.drainBackground();
          const readRecords = async (f: DispatcherFixture) => {
            const records: Array<{ stage: string; value: unknown }> = [];
            await f.inOwnContext(() => f.mutateEvidence(async native => {
              const storage = await createOwnerRawCaptureStorage(f.environment, native, async () => {});
              const scope = { ownerKey: f.proof.ownerKey,
                scope: { kind: 'activity' as const, activityId: f.activityId, generation: 1 } };
              let cursor: string | undefined;
              do {
                const page = await discoverRawCaptures({ scope, storage, cursor, authorize: async () => {} });
                expect(page.status).toBe('complete');
                for (const binding of page.bindings) {
                  const archive = await readRawCapture({ binding, storage });
                  expect(archive.status).toBe('complete'); records.push(...archive.records);
                }
                cursor = page.cursor ?? undefined;
              } while (cursor);
            }));
            return records;
          };
          const historical = (await readRecords(original)).filter(record => record.stage.startsWith('application-execution-'));
          if (originalLogging === true && currentLogging) {
            expect(JSON.stringify(historical)).toContain(result.token);
            expect(JSON.stringify(historical)).toContain(privateState);
          } else expect(historical).toEqual([]);
          const currentRecords = await readRecords(current);
          if (currentLogging) expect(currentRecords).toContainEqual({ stage: 'dispatcher-application-response', value: {
            entries: [{ key: 'original', status: 'value', version, value: { activityId: original.activityId } }],
          } });
          const currentArchive = JSON.stringify(currentRecords);
          expect(currentArchive).not.toContain(result.token);
          expect(currentArchive).not.toContain(privateState);
          await original.inOwnContext(() => original.mutateEvidence(async storage => {
            expect(new Map([...await storage.list()].filter(([key]) => !key.startsWith('operator-raw')))).toEqual(before);
          }));
          expect(original.sent).toEqual(oldRequests);
        }, { ...application, registryAdapter: r.adapter, preserveGlobalMocks: true, loggingEnabled: currentLogging });
      }, { ...application, registryAdapter: r.adapter, loggingEnabled: originalLogging !== false,
        applicationPlan: async ({ initialData }, capability) => {
          // Only the original's live step can stamp its Activity and delivery on the private envelope.
          const { activityId } = initialData as InitialData;
          const claim = await capability.fetch(genericWire('state', { operation: 'compare-exchange',
            expected: [{ key: 'original', version: null }], writes: [{ key: 'original', value: { activityId } }] }));
          expect(claim.status).toBe(200);
          expect(await claim.json()).toEqual({ status: 'committed' });
          return { kind: 'complete', checkpoint: null, result };
        } });
    }));
});
