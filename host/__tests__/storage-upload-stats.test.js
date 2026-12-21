import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invalidateUploadStats } from '../../src/routes/storage/upload-stats.ts';

const throttle = new Error('KV DELETE failed: 429 Too Many Requests');

test('REQ-STOR-014 AC3: a throttled upload invalidates only its own bucket after the write window', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const cached = new Set(['storage-stats:owner', 'storage-stats:other']);
  const kv = { async delete(key) {
    if (Date.now() < 1000) throw throttle;
    cached.delete(key);
  } };
  const result = invalidateUploadStats(kv, 'owner');
  await Promise.resolve();
  t.mock.timers.tick(1000);
  await result;
  assert.deepEqual([...cached], ['storage-stats:other']);
});

async function advanceRetryWindow(t) {
  for (let second = 0; second < 15; second++) {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(1000);
  }
}

test('REQ-STOR-014 AC3: a burst outlasting the first retry still clears the owner cache', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const cached = new Set(['storage-stats:owner', 'storage-stats:other']);
  const result = invalidateUploadStats({ async delete(key) {
    if (Date.now() < 8000) throw throttle;
    cached.delete(key);
  } }, 'owner');
  await Promise.all([result, advanceRetryWindow(t)]);
  assert.deepEqual([...cached], ['storage-stats:other']);
});

test('REQ-STOR-014 AC3: persistent throttling surfaces the final failure instead of reporting success', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 });
  const busy = new Error('KV DELETE failed: 429 Too Many Requests');
  const result = invalidateUploadStats({ async delete() { throw Date.now() >= 15000 ? busy : throttle; } }, 'owner');
  await Promise.all([assert.rejects(result, error => error === busy), advanceRetryWindow(t)]);
});

test('REQ-STOR-014 AC3: an unrelated cache error propagates immediately', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const denied = new Error('KV DELETE failed: 403 Forbidden');
  const kv = { async delete() { throw denied; } };
  await assert.rejects(invalidateUploadStats(kv, 'owner'), error => error === denied);
});
