import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientSource } from '../../scripts/operator-package/dispatcher-runtime.mjs';

// Exercise the actual module injected into the private Worker. No network or SDK.
const { application, Operations, TransportDenied, UnknownEffect } =
  await import(`data:text/javascript;base64,${Buffer.from(clientSource).toString('base64')}`);
const key = 'reports/current.txt';
const text = 'Approved — résumé 🦊\n';
const step = value => new Request('https://operator.internal/step', { method: 'POST',
  headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });

test('REQ-OPERATOR-220/230: the hosted client reads and writes relative keys through OPERATOR only', async () => {
  const entry = application({ async plan(_step, api) {
    await api.storageWrite('save', key, text);
    const body = await api.storageRead('inspect', key);
    return { kind: 'complete', checkpoint: null, result: { body } };
  } });
  const requests = [];
  const response = await entry.fetch(step({ kind: 'settled', checkpoint: null, settlement: { status: 'answered', assessment: {} },
    initialData: { settings: { sourceResponseBytes: 512 } }, evidence: [] }), { OPERATOR: { async fetch(request) {
    const body = await request.json();
    requests.push({ method: request.method, url: request.url, headers: [...request.headers], body });
    return Response.json(body.operation === 'write' ? { written: true } : { body: text });
  } } });
  const wire = { method: 'POST', url: 'https://operator.internal/v1/dispatcher/storage', headers: [['content-type', 'application/json']] };
  assert.deepEqual(requests, [
    { ...wire, body: { operationId: 'save', operation: 'write', key, body: text } },
    { ...wire, body: { operationId: 'inspect', operation: 'read', key } },
  ]);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { kind: 'complete', checkpoint: null, result: { body: text } });
});

test('REQ-OPERATOR-048: absence, empty data, denial and lost write acknowledgements stay distinct', async () => {
  const client = body => new Operations(async () => ({ status: 200, body }));
  for (const body of [null, '']) assert.equal(await client({ body }).storageRead('read', key), body);
  await assert.rejects(client({ body: 'data', bucket: 'foreign' }).storageRead('read', key));
  const denied = new Operations(async () => ({ status: 403, body: { reason: 'policy-denied', disposition: 'operation-local' } }));
  await assert.rejects(denied.storageRead('read', key), TransportDenied);
  await assert.rejects(denied.storageWrite('write', key, text), TransportDenied);
  await assert.rejects(client({ written: false }).storageWrite('write', key, text), UnknownEffect);
  const lost = new Operations(async () => { throw Error('lost response'); });
  await assert.rejects(lost.storageWrite('write', key, text), UnknownEffect);
});

test('REQ-OPERATOR-247: only application code can submit an exact Catalog decision', async () => {
  const pin = { id: 'submission-one', revision: 1, controlsRevision: 3, bundleDigest: 'a'.repeat(64),
    manifestDigest: 'b'.repeat(64), fingerprint: 'c'.repeat(64) };
  const pending = { items: [{ pin, valid: true }], cursor: null };
  const client = new Operations(async (path, body) => {
    assert.equal(path, '/v1/dispatcher/catalog-review');
    if (body.operation === 'pending') return { status: 200, body: pending };
    assert.deepEqual(body, { operation: 'decide', pin, decision: 'flag', reason: 'Verify access.' });
    return { status: 200, body: { status: 'flagged', revision: 2 } };
  });
  const { items } = await client.pendingReviews();
  assert.deepEqual(await client.decideReview(items[0].pin, 'flag', 'Verify access.'), { status: 'flagged', revision: 2 });
  const lost = new Operations(async () => { throw Error('lost response'); });
  await assert.rejects(lost.decideReview(pin, 'approve', 'Checked.'), UnknownEffect);
  const entry = application({
    tool(_step, api) { return { canReview: 'pendingReviews' in api || 'decideReview' in api }; },
    plan(_step, api) { return { canDecide: typeof api.decideReview === 'function' }; },
  });
  for (const [kind, status, canDecide] of [['prepare', undefined, false], ['settled', 'failed', false], ['settled', 'answered', true]]) {
    const result = await entry.fetch(step({ kind, settlement: { status }, initialData: { settings: { sourceResponseBytes: 512 } } }), { OPERATOR: {} });
    assert.deepEqual(await result.json(), { canDecide });
  }
  const response = await entry.fetch(step({ kind: 'tool', name: 'lookup', args: {} }), { OPERATOR: {} });
  assert.deepEqual(await response.json(), { canReview: false });
});

test('REQ-OPERATOR-230: a read-only model tool cannot acquire the application storage writer', async () => {
  const entry = application({ async tool(_step, api) { return { writable: typeof api.storageWrite === 'function' }; } });
  const response = await entry.fetch(step({ kind: 'tool', name: 'lookup', args: {} }), { OPERATOR: {} });
  assert.deepEqual(await response.json(), { writable: false });
});
