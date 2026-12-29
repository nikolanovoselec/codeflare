import assert from 'node:assert/strict';
import test from 'node:test';
import { check, create, done, fixture } from '../__fixtures__/pi-todo-validator.mjs';

const update = { action: 'update', id: 1 };
const refuse = { allowBlock: true, readText: true };

test('REQ-AGENT-353 AC1: active additions preserve existing edges and native cycle protection', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.call(create);
  await h.call({ ...create, blockedBy: [1] });
  await h.call(create);
  const add = { ...update, id: 2, addBlockedBy: [3] };
  await h.call(add, { nested: true });
  assert.deepEqual((await h.list())[1].blockedBy, [1, 3]);
  const before = await h.list();
  for (const change of [{ ...update, addBlockedBy: [2] }, { ...add, removeBlockedBy: [1] },
    { ...add, status: 'in_progress' }, { ...add, subject: 'override' }, { ...update, addBlockedBy: [99] }]) {
    await h.call(change, refuse);
    assert.deepEqual(await h.list(), before);
  }
  await h.call({ ...update, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  await h.settle(0, true);
  const closed = await h.list();
  await h.call({ ...update, addBlockedBy: [3] }, refuse);
  assert.deepEqual(await h.list(), closed);
});

test('REQ-AGENT-356 AC1: a legacy file list cannot hide a scope expansion', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.file('billing.ts', 'enableNewBilling()');
  await h.call(done);
  assert.match(h.requests[0].prompt, /enableNewBilling/);
  await h.verdict(0, 'SCOPE', 'Billing is unrelated to the phone layout.');
  assert.equal((await h.list())[0].status, 'pending');
  assert.match((await h.call({ action: 'get', id: 1 }, refuse)), /SCOPE.*Billing/);
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0].display, false);
});

test('REQ-AGENT-356 AC2: retry on current work with no metadata mutation', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  h.requests[0].finish('unusable');
  assert.equal((await h.list())[0].status, 'pending');
  assert.match(await h.call({ ...update, metadata: { validation: null } }, refuse), /policy/i);
  await h.call({ ...update, status: 'in_progress' });
  await h.file('result.md', 'Send visible');
  await h.call(done);
  assert.match(h.requests[1].prompt, /Send visible/);
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.deepEqual((await h.list())[0].metadata, create.metadata);
});

for (const timing of ['before', 'after']) test(`REQ-AGENT-364 AC1: delayed work survives a prerequisite addition (${timing} Todo result)`, async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.call({ action: 'create', subject: 'Publish changes' });
  await h.call({ action: 'create', subject: 'Verify build' });
  await h.call({ ...update, status: 'in_progress' });
  const push = { toolName: 'bash', toolCallId: 'publish', input: { command: 'git push' } };
  assert.deepEqual(await h.emit('tool_call', push), []);
  const finish = async () => {
    await h.emit('tool_result', { ...push, isError: false });
    await h.emit('tool_execution_end', push);
  };
  await h.call({ ...update, addBlockedBy: [2] }, { beforeResult: timing === 'before' ? finish : undefined });
  if (timing === 'after') await finish();
  await h.call({ ...update, id: 2, status: 'in_progress' });
  await h.call({ command: check });
  await h.call({ ...done, id: 2 });
  assert.deepEqual(h.packet(0).operations, ['shell']);
  assert.match(await h.call(done, refuse), /policy.*#2/i);
  await h.settle(0, true);
  await h.call(done);
  assert.equal(h.requests.length, 2, 'the push alone qualifies as work');
  assert.deepEqual(h.packet(1).operations, ['git push']);
  assert.deepEqual(h.packet(1).acceptedDependencyIds, [2]);
  await h.settle(1, true);
});

test('REQ-AGENT-341 AC4: adding a prerequisite preserves the outstanding gate', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ ...create, subject: 'Prerequisite' });
  await h.call({ ...create, subject: 'Unrelated' });
  await h.call(done);
  await h.settle(0, false);
  await h.call({ ...update, addBlockedBy: [2] });
  const start = id => ({ ...update, id, status: 'in_progress' });
  await h.emit('session_compact');
  assert.match(await h.call(start(3), refuse), /policy.*#1/i);
  await h.call(start(2));
  await h.call({ ...done, id: 2 });
  await h.settle(1, true);
  assert.match(await h.call(start(3), refuse), /policy.*#1/i);
  await h.call(start(1));
  await h.file('result.md', 'Send fits');
  await h.call(done);
  await h.settle(2, true);
  await h.call(start(3));
  assert.equal((await h.list())[2].status, 'in_progress');
});
