/// <reference types="@cloudflare/vitest-plugin/types" />
import { afterEach, describe, expect, it } from 'vitest';
import { env, reset, runInDurableObject } from 'cloudflare:test';
import { ApplicationStateStore, type ApplicationStateBinding } from '../../operators/application-state';
import { applicationRecoveryPrefix, recoveryDigest } from '../../operators/application-recovery';

const key = `renovate:head:44:17:${'b'.repeat(40)}`;
const aliasKey = `renovate-admission:44:17:${'b'.repeat(40)}`;
afterEach(async () => { await reset(); });

async function fixture(run: (f: Awaited<ReturnType<typeof seed>>) => Promise<void>) {
  const namespace = (env as unknown as { TIMEKEEPER: DurableObjectNamespace }).TIMEKEEPER;
  await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => run(await seed(state.storage)));
}
async function seed(storage: DurableObjectStorage) {
  const a: ApplicationStateBinding = { sourceId: '23', installationId: 'install', ownerKey: 'a'.repeat(64),
    activityId: 'activity-a', generation: 1, deadline: Date.now() + 60_000 };
  const b = { ...a, ownerKey: 'b'.repeat(64), activityId: 'activity-b', generation: 2 };
  const legacy = { sourceId: a.sourceId, installationId: a.installationId, ownerKey: a.ownerKey,
    activityId: 'old', private: 'PRIVATE_ORIGINAL' };
  await storage.put(aliasKey, legacy);
  const storageKey = `${await applicationRecoveryPrefix(a.sourceId)}${await recoveryDigest(key)}`;
  const store = (binding: ApplicationStateBinding) => new ApplicationStateStore(storage, binding, {
    authorize: async () => true, validateSnapshot: () => true,
  });
  const owner = store(a), other = store(b);
  const exchange = (target: ApplicationStateStore, version: string | null, value: { [key: string]: string }) =>
    target.compareExchange({ expected: [{ key, version }], writes: [{ key, value }] });
  return { storage, storageKey, legacy, a, b, owner, other, exchange, store };
}

describe('REQ-OPERATOR-211: parent-selected claim origin', () => {
  it('pins the first delivery across later updates but not a new attempt', () => fixture(async f => {
    const origin = { deliveryDigest: 'a'.repeat(64) };
    const later = { deliveryDigest: 'b'.repeat(64) };
    const initial = (await f.owner.read([key]))[0];
    expect(await f.exchange(f.store({ ...f.a, originDelivery: origin }), ('version' in initial ? initial.version : null), { state: 'claimed' }))
      .toEqual({ status: 'committed' });
    for (const activityId of [f.a.activityId, 'replacement']) {
      const target = f.store({ ...f.a, activityId, originDelivery: later });
      const current = (await target.read([key]))[0];
      expect(current.status).toBe('value');
      expect(await f.exchange(target, ('version' in current ? current.version : null), { state: 'published', deliveryDigest: 'forged' }))
        .toEqual({ status: 'committed' });
      expect(await f.storage.get(f.storageKey)).toMatchObject({ activityId,
        originDelivery: activityId === f.a.activityId ? origin : later });
      expect((await target.read([key]))[0]).not.toHaveProperty('originDelivery');
    }
  }));
});

// REQ-OPERATOR-210 AC3/4 and REQ-DISPATCHER-003 AC2/7: only the real
// Registry recovery transaction (covered in registry-application-recovery.test)
// can authorize vacancy. Application JSON alone must never do so.
describe('application state refuses unverified release and foreign evidence', () => {
  // REQ-OPERATOR-211 AC5: coordination is an explicit additive wire field,
  // not an instruction to expose or replace the private value.
  it.each([null, false, 0, 'processed', ['safe', 1], { state: 'processed', outcome: 'NOT_MERGED' }].map(coordination => ({ coordination })))(
    'accepts explicit JSON coordination $coordination without changing the owner-private read contract', ({ coordination }) => fixture(async f => {
      const request = { expected: [{ key: 'ordinary', version: null }],
        writes: [{ key: 'ordinary', value: { secret: 'PRIVATE_VALUE' }, coordination }] };
      expect(await f.owner.compareExchange(request)).toEqual({ status: 'committed' });
      expect(await f.owner.read(['ordinary'])).toEqual([{ key: 'ordinary', status: 'value',
        version: expect.stringMatching(/^[a-f0-9]{64}$/), value: { secret: 'PRIVATE_VALUE' } }]);
      expect(await f.storage.get(aliasKey)).toEqual(f.legacy);
    }));

  it.each([undefined, NaN, Infinity, new Date(0), { nested: undefined }, { nested: () => true }])(
    'rejects non-JSON coordination %# atomically, preserving existing and absent keys', coordination => fixture(async f => {
      expect(await f.owner.compareExchange({ expected: [{ key: 'ordinary', version: null }],
        writes: [{ key: 'ordinary', value: 'original' }] })).toEqual({ status: 'committed' });
      const [original] = await f.owner.read(['ordinary']);
      if (original.status !== 'value') throw Error('Expected original private state');
      const before = await f.storage.list();
      const request = { expected: [{ key: 'ordinary', version: original.version }, { key: 'new', version: null }],
        writes: [{ key: 'ordinary', value: 'replacement', coordination }, { key: 'new', value: true }] };
      // Deliberately malformed boundary input; production callers retain the typed JSON contract.
      await expect(f.owner.compareExchange(request as unknown as Parameters<ApplicationStateStore['compareExchange']>[0]))
        .rejects.toMatchObject({ code: 'invalid-request' });
      expect(await f.storage.list()).toEqual(before);
      expect(await f.owner.read(['ordinary', 'new'])).toEqual([original, { key: 'new', status: 'absent', version: null }]);
    }));

  it('coordination bytes share the existing bounded atomic write allowance', () => fixture(async f => {
    const before = await f.storage.list();
    const request = { expected: [{ key: 'first', version: null }, { key: 'second', version: null }],
      writes: [{ key: 'first', value: 'would-otherwise-fit' },
        { key: 'second', value: null, coordination: 'x'.repeat(64 * 1024) }] };
    await expect(f.owner.compareExchange(request)).rejects.toMatchObject({ code: 'invalid-request' });
    expect(await f.storage.list()).toEqual(before);
    expect(await f.owner.read(['first', 'second'])).toEqual([
      { key: 'first', status: 'absent', version: null }, { key: 'second', status: 'absent', version: null },
    ]);
  }));

  it.each(['active', 'reset'] as const)('an owner-written %s value cannot release its head to another principal', state => fixture(async f => {
    expect(await f.owner.read([key])).toEqual([{ key, status: 'absent', version: null }]);
    expect(await f.exchange(f.owner, null, { state, private: 'PRIVATE_PACKAGE_VALUE' })).toEqual({ status: 'committed' });
    const [owned] = await f.owner.read([key]);
    if (owned.status !== 'value') throw Error('Owner cannot read its state');
    const before = await f.storage.list();
    expect(await f.other.read([key])).toEqual([{ key, status: 'conflict' }]);
    expect(await f.exchange(f.other, owned.version, { state: 'active' })).toEqual({ status: 'conflict' });
    expect(await f.exchange(f.other, null, { state: 'active' })).toEqual({ status: 'conflict' });
    expect(await f.owner.read([key])).toEqual([owned]);
    expect(await f.storage.list()).toEqual(before);
  }));

  it.each(['malformed', 'old-overlay'] as const)('%s envelope is unavailable, not absence or vacancy, and cannot authorize any writes', kind => fixture(async f => {
    await f.storage.put(f.storageKey, kind === 'malformed' ? { value: { private: 'PRIVATE_MALFORMED' } }
      : { ...f.a, schemaVersion: 1, key, legacy: null, value: 'PRIVATE_OVERLAY' });
    const before = await f.storage.list();
    await expect(f.owner.read([key])).rejects.toMatchObject({ code: 'unavailable', message: 'Application state unavailable' });
    await expect(f.other.read([key])).rejects.toMatchObject({ code: 'unavailable', message: 'Application state unavailable' });
    await expect(f.owner.compareExchange({ expected: [{ key: 'unrelated', version: null }, { key, version: null }],
      writes: [{ key: 'unrelated', value: 'must-not-commit' }, { key, value: { state: 'active' } }] })).rejects.toMatchObject({ code: 'unavailable' });
    expect(await f.storage.list()).toEqual(before);
    expect(await f.owner.read(['unrelated'])).toEqual([{ key: 'unrelated', status: 'absent', version: null }]);
  }));

  it('never imports retired observations or claim overlays as authority for the new package', () => fixture(async f => {
    const old = `application-state:v1:${await recoveryDigest(f.a.sourceId)}:${await recoveryDigest(key)}`;
    await f.storage.put(old, { ...f.a, schemaVersion: 1, key, legacy: null, value: 'PRIVATE_OVERLAY' });
    const before = await f.storage.list();
    expect(await f.owner.read([key])).toEqual([{ key, status: 'absent', version: null }]);
    expect(await f.exchange(f.owner, 'e'.repeat(64), { state: 'reset' })).toEqual({ status: 'conflict' });
    expect(await f.storage.list()).toEqual(before);
  }));
});
