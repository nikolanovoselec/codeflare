import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DispatcherFacetLifecycle } from '../../src/operators/dispatcher-facet-lifecycle.ts';

function fixture() {
  const schedules = new Map();
  const holds = new Set();
  const agent = {
    async keepAlive() {
      const hold = Symbol();
      holds.add(hold);
      return () => holds.delete(hold);
    },
    scheduler: {
      async every(seconds, callback, payload, { idempotent }) {
        const existing = [...schedules.values()].find(s => s.callback === callback &&
          JSON.stringify(s.payload) === JSON.stringify(payload));
        if (existing && idempotent) return existing;
        const row = { id: crypto.randomUUID(), callback, payload, intervalSeconds: seconds };
        schedules.set(row.id, row);
        return row;
      },
      async list() { return [...schedules.values()]; },
      async get(id) { return schedules.get(id); },
      async cancel(id) { return schedules.delete(id); },
    },
  };
  return { holds, schedules, open: () => new DispatcherFacetLifecycle(agent) };
}

const path = [{ className: 'OperatorActivity', name: 'one' }, { className: 'FlueDispatcherAgent', name: 'dispatcher' }];

test('REQ-OPERATOR-048 AC7: overlapping holds and retirement release only the matching generation', async () => {
  const { holds, open } = fixture();
  const root = open();
  const first = await root.acquire(1);
  await root.acquire(1);
  const next = await root.acquire(2);
  root.release(2, first);
  assert.equal(holds.size, 3);
  root.release(1, first);
  root.release(1, first);
  assert.equal(holds.size, 2);
  await root.retire(1);
  assert.equal(holds.size, 1);
  root.release(2, next);
  assert.equal(holds.size, 0);
});

test('REQ-OPERATOR-048 AC2/AC7: cold recovery preserves a failed wake, then retires an empty child', async () => {
  const { schedules, open } = fixture();
  const root = open();
  await root.register(1, path, 'a');
  await root.register(1, path, 'a');
  assert.equal(schedules.size, 1);
  const [wake] = schedules.values();
  const cold = open();
  await assert.rejects(cold.recover(wake, async () => { throw new Error('unavailable'); }), /unavailable/);
  assert.ok(schedules.has(wake.id));
  await cold.recover(wake, async (generation, owner) => {
    assert.equal(generation, 1);
    assert.deepEqual(owner, path);
    return 1;
  });
  assert.ok(schedules.has(wake.id));
  await cold.recover(wake, async () => 0);
  assert.equal(schedules.size, 0);
});

test('REQ-OPERATOR-048 AC2/AC7: completion, stale wakes and retirement cannot cancel unrelated work', async () => {
  const { schedules, open } = fixture();
  const root = open();
  await root.register(1, path, 'a');
  const [old] = schedules.values();
  await root.register(2, path, 'a');
  await root.register(2, path, 'b');
  schedules.set('other', { id: 'other', callback: 'reconcileDispatcherLease', payload: { generation: 2 } });
  await root.unregister(1, 'a');
  await root.recover(old, async () => assert.fail('stale wake reached child'));
  assert.deepEqual([...schedules.values()].map(s => s.payload.runId), ['a', 'b', undefined]);
  await root.retire(2);
  assert.deepEqual([...schedules.keys()], ['other']);
});

test('REQ-OPERATOR-048 AC7: retirement fences queued and in-flight work without stopping a continuation', async () => {
  const { holds, schedules, open } = fixture();
  const root = open();
  await root.acquire(1);
  await root.register(1, path, 'active');
  await root.acquire(2);
  await root.register(2, path, 'continuation');
  const opening = root.acquire(1);
  const registering = root.register(1, path, 'late');
  const retired = root.retire(1);
  await Promise.all([retired, assert.rejects(opening, /retired/), assert.rejects(registering, /retired/)]);
  await assert.rejects(root.acquire(1), /retired/);
  await assert.rejects(root.register(1, path, 'queued'), /retired/);
  assert.equal(holds.size, 1);
  assert.deepEqual([...schedules.values()].map(s => s.payload.runId), ['continuation']);
});
