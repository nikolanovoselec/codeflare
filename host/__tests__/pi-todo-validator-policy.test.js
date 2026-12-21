import assert from 'node:assert/strict';
import test from 'node:test';
import { check, create, done, fixture } from '../__fixtures__/pi-todo-validator.mjs';

async function denied(h, args, nested = false) {
  const before = await h.list();
  const warnings = [];
  const notify = h.ctx.ui.notify;
  h.ctx.ui.notify = (message, level) => warnings.push({ message, level });
  const reason = await h.call(args, { nested, allowBlock: true, readText: true });
  h.ctx.ui.notify = notify;
  assert.match(reason, /Codeflare policy/);
  assert.deepEqual(warnings, [{ message: reason, level: 'warning' }]);
  assert.deepEqual(await h.list(), before);
}

test('REQ-AGENT-325: Validator warns once per refusal without adding a chat turn', async t => {
  const h = await fixture(t);
  await h.control('resume');
  const warnings = [];
  h.ctx.ui.notify = (message, level) => warnings.push({ message, level });
  await h.call(create);
  await h.call({ ...done, status: 'in_progress' });
  await h.list();
  await h.call({ command: 'ordinary failure' }, { error: true, output: 'Codeflare policy' });
  assert.deepEqual(warnings, []);
  const refused = await h.call(done, { readText: true });
  assert.match(refused, /No current proof/);
  const [blocked] = await h.emit('tool_call', { toolName: 'goal_complete', toolCallId: 'goal', input: {} });
  assert.equal(blocked.block, true);
  h.manager.appendCustomEntry('goal-state', { goal: { id: 'g', status: 'active' } });
  h.workflow('goal', 'active');
  assert.equal(h.gate().pending(), true);
  assert.equal(h.gate().hold('g'), false);
  assert.deepEqual(warnings, [
    { message: 'No current proof. Rerun the declared checks while in progress.', level: 'warning' },
    { message: blocked.reason, level: 'warning' },
    { message: 'Goal completion rejected: Todo validation is outstanding.', level: 'warning' },
  ]);
  assert.deepEqual(h.messages, []);
  assert.equal((await h.list())[0].status, 'in_progress');
});

test('REQ-AGENT-353 AC1: lock definitions without blocking intake or remediation', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ action: 'create', tasks: [{ subject: 'Independent', metadata: create.metadata }, { subject: 'Follow-up', blockedBy: [1], metadata: create.metadata }] });
  await h.call({ action: 'update', id: 1, activeForm: 'Verifying' });
  const read = () => h.call({ action: 'get', id: 1 }, { readText: true });
  const original = await read();
  assert.ok(original.includes(check));
  const validation = create.metadata.validation;
  const replacement = { ...validation, criteria: [{ ...validation.criteria[0], check: 'echo pass' }] };
  for (const change of [{ metadata: { validation: replacement } }, { subject: 'Reduced' }, { description: 'Easy' }, { metadata: { validation: null } },
    { owner: 'new' }, { addBlockedBy: [2], activeForm: 'Mixed' }, { removeBlockedBy: [1] }]) {
    await denied(h, { ...done, ...change }, true);
    await denied(h, { action: 'update', id: 1, ...change });
  }
  assert.equal(await read(), original);
  await denied(h, { action: 'delete', id: 2 });
  await denied(h, { ...done, status: 'deleted' });
  await h.call(done);
  await denied(h, { action: 'delete', id: 1 });
  await denied(h, { action: 'update', id: 1, activeForm: 'Checking' });
  await denied(h, { ...done, status: 'pending', subject: 'Changed' });
  await h.settle(0, false);
  await denied(h, { action: 'update', id: 1, metadata: { validation: {} } });
  await denied(h, { action: 'clear' });
  await h.call({ ...done, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  await h.settle(1, true);
  await denied(h, { action: 'clear' });
  await h.call({ action: 'delete', id: 1 });
  assert.deepEqual((await h.list()).filter(t => t.status !== 'deleted').map(t => t.id), [2, 3]);
  await h.control('pause');
  await h.call({ action: 'update', id: 2, description: 'User correction' });
  assert.equal((await h.list()).find(t => t.id === 2).description, 'User correction');
  await h.call({ action: 'clear' });
  assert.deepEqual(await h.list(), []);
});

test('REQ-AGENT-353 AC2: cleanup permits accepted and unrelated completions, not unresolved work', async t => {
  const h = await fixture(t);
  await h.call(create);
  await h.call(done);
  await h.control('resume');
  await h.call({ ...create, subject: 'Checked' });
  await h.call({ ...done, id: 2, status: 'in_progress' });
  await h.call({ command: check });
  await h.call({ ...done, id: 2 });
  await h.settle(0, true);
  await h.emit('session_compact');
  await denied(h, { ...done, id: 2, status: 'deleted', description: 'Mixed edit' });
  await h.call({ ...done, status: 'deleted' }, { nested: true });
  assert.equal((await h.list()).find(t => t.id === 1).status, 'deleted');
  await h.call({ action: 'clear' });
  assert.deepEqual(await h.list(), []);
  await h.call(create);
  await h.call({ ...done, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  h.requests[1].finish('invalid');
  await h.control('pause');
  await h.call({ ...done, activeForm: 'Updated progress' });
  await h.emit('session_shutdown', { reason: 'reload' });
  await h.emit('session_start', { reason: 'reload' });
  await h.control('resume');
  assert.equal((await h.list())[0].status, 'pending');
  await denied(h, { action: 'delete', id: 1 });
  await denied(h, { ...done, status: 'deleted' }, true);
  await denied(h, { action: 'clear' });
});

test('REQ-AGENT-320 AC6/7: both Vibe cleanup drafts include unrelated completions', async () => {
  const { todoCleanupDraft } = await import('../../image/pi-web/codeflare-chrome/browser/index.js');
  const page = { dataset: { codeflareValidatorState: 'enabled' } };
  assert.equal(todoCleanupDraft(page), 'review open tasks, delete completed tasks that passed Validator or never required validation');
  assert.equal(todoCleanupDraft(page, true), 'create todos from open work and unfinished tasks, delete completed tasks that passed Validator or never required validation');
  page.dataset.codeflareValidatorState = 'paused';
  assert.equal(todoCleanupDraft(page), 'update and consolidate tasks if necessary, delete completed tasks');
});

test('REQ-AGENT-353 AC2: concurrent cleanup cannot remove newly created work', async t => {
  const h = await fixture(t);
  await h.control('resume');
  const preflight = (toolCallId, input) => h.emit('tool_call', { toolCallId, toolName: 'todo', input });
  for (const [first, second] of [[create, { action: 'clear' }], [{ action: 'clear' }, create]]) {
    assert.deepEqual(await preflight('one', first), []);
    const result = await preflight('two', second);
    assert.ok(result.some(r => r.block && /Codeflare policy/.test(r.reason)));
    await h.emit('tool_execution_end', { toolCallId: 'one', toolName: 'todo', isError: true });
  }
  await h.call(create);
  assert.equal((await h.list())[0].status, 'pending');
});

test('REQ-AGENT-341 AC6: recovered checking work needs fresh proof and only reopens its own row', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ ...create, subject: 'Independent' });
  await h.call(done);
  const startB = { ...done, id: 2, status: 'in_progress' };
  // Replay the branch at its durable checking entry, with no live reopen handle.
  await h.emit('session_compact');
  assert.deepEqual((await h.list()).map(t => t.status), ['pending', 'pending']);
  await h.settle(0, true);
  await denied(h, startB);
  await h.call({ ...done, status: 'in_progress' });
  assert.ok((await h.call(done)).error);
  await h.call({ command: check });
  await h.call(done);
  await h.settle(1, true);
  await h.call(startB);
  assert.deepEqual((await h.list()).map(t => t.status), ['completed', 'in_progress']);
});

for (const [field, entry] of [['subject', 'resume'], ['description', 'replay']]) {
  for (const prior of ['accepted', 'reopened']) test(`REQ-AGENT-353 AC4: a paused ${field} change supersedes ${prior} on ${entry}`, async t => {
    const h = await fixture(t);
    await h.prepare();
    await h.call({ ...create, subject: 'Independent' });
    await h.call(done);
    await h.settle(0, prior === 'accepted');
    assert.equal(h.states.at(-1).tasks[0].validation, prior);
    await h.control('pause');
    await h.call({ action: 'update', id: 1, [field]: 'Revised phone requirement' });
    if (prior === 'reopened') await h.call(done);
    if (entry === 'replay') {
      await h.emit('session_shutdown', { reason: 'reload' });
      await h.emit('session_start', { reason: 'reload' });
    }
    await h.control('resume');
    if (entry === 'replay') await h.emit('session_compact');
    assert.equal((await h.list())[0].status, 'completed');
    assert.ok(!h.states.at(-1).tasks.some(row => row.id === 1), 'no stale finding or inferred acceptance');
    await h.call({ ...done, id: 2, status: 'in_progress' });
    await h.call({ action: 'delete', id: 1 });
    assert.deepEqual((await h.list()).map(row => row.status), ['deleted', 'in_progress']);
  });
}

test('REQ-AGENT-341 AC6: recovery never reopens an unrelated completion reusing an ID', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  await h.control('pause');
  await h.call({ action: 'clear' });
  await h.call(create);
  await h.call(done);
  await h.emit('session_compact');
  await h.control('resume');
  await h.settle(0, false);
  assert.equal((await h.list())[0].status, 'completed');
  await h.call({ action: 'clear' });
  assert.deepEqual(await h.list(), []);
});

test('REQ-AGENT-353 AC6: paused edits with string criteria require repair before reactivation', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.call(create);
  await h.control('pause');
  const legacy = { files: ['result.md'], criteria: ['Fits on phones'], check };
  await h.call({ action: 'update', id: 1, metadata: { validation: legacy } });
  assert.deepEqual((await h.list())[0].metadata.validation, legacy);
  await h.control('resume');
  assert.equal(h.states.at(-1).state, 'paused');
  assert.equal(h.messages.at(-1).display, false);
  assert.match(h.messages.at(-1).content, /#1/);
  await h.call({ action: 'update', id: 1, metadata: create.metadata });
  assert.equal(h.states.at(-1).state, 'enabled');
  assert.deepEqual((await h.list())[0].metadata.validation, create.metadata.validation);
});

test('REQ-AGENT-353 AC6: repair open declarations privately before enabling Validator', async t => {
  const h = await fixture(t);
  await h.call({ action: 'create', subject: 'Already done' });
  await h.call(done);
  await h.call({ action: 'create', subject: 'Private title' });
  await h.call({ ...create, metadata: { validation: { files: [], criteria: [] } } });
  await h.control('resume');
  await h.control('resume');
  assert.equal(h.states.at(-1).state, 'paused');
  assert.deepEqual(h.notices, []);
  assert.equal(h.messages.length, 1);
  const [repair] = h.messages;
  assert.equal(repair.display, false);
  assert.equal(repair.triggerTurn, true);
  assert.match(repair.content, /#2.*#3/s);
  assert.doesNotMatch(repair.content, /#1|Private title/);
  const pending = await h.list();
  const rejected = await h.call({ action: 'create', tasks: [
    { subject: 'Valid', metadata: create.metadata }, { subject: 'Missing declaration' },
  ] }, { allowBlock: true, readText: true });
  assert.doesNotMatch(rejected, /repair|declaration|validation/i);
  assert.deepEqual(await h.list(), pending);
  assert.equal(h.messages.at(-1).display, false);
  assert.match(h.messages.at(-1).content, /retry the entire create/);
  const before = await h.list();
  for (const mutation of [{ ...done, id: 2 }, { ...done, id: 2, status: 'deleted' },
    { action: 'delete', id: 2 }, { action: 'clear' }]) {
    const reason = await h.call(mutation, { allowBlock: true });
    assert.match(reason, /Codeflare policy/i);
    assert.doesNotMatch(reason, /repair|declaration|validation/i);
    assert.deepEqual(h.notices, []);
    assert.deepEqual(await h.list(), before);
  }
  await h.call({ action: 'update', id: 2, metadata: create.metadata });
  assert.equal(h.states.at(-1).state, 'paused');
  await h.call({ action: 'update', id: 3, metadata: create.metadata });
  assert.equal(h.states.at(-1).state, 'enabled');
  assert.deepEqual(h.notices, []);
  assert.deepEqual((await h.list()).map(task => task.status), ['completed', 'pending', 'pending']);
  await denied(h, { action: 'update', id: 2, subject: 'Different scope' });
});

test('REQ-AGENT-353 AC5: pending repair only corrects invalid declarations without advancing past a finding', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  await h.settle(0, false);
  await h.control('pause');
  await h.call({ action: 'create', subject: 'Unverified draft', metadata: { category: 'layout' } });
  await h.control('resume');
  await h.call({ ...create, subject: 'Valid intake' });
  const before = await h.list();
  const repair = { action: 'update', id: 2, metadata: create.metadata };
  for (const change of [{ action: 'update', id: 1, subject: 'Different scope' },
    { action: 'update', id: 3, status: 'in_progress' }, { ...repair, id: 3 },
    { ...repair, status: 'in_progress' }, { ...repair, addBlockedBy: [1] },
    { ...repair, metadata: { ...create.metadata, category: null } }, { ...repair, metadata: { validation: {} } }]) {
    assert.match(await h.call(change, { allowBlock: true, nested: true, readText: true }), /Codeflare policy/);
    assert.deepEqual(await h.list(), before);
  }
  await h.call(repair);
  assert.equal(h.states.at(-1).state, 'enabled');
  assert.deepEqual(await h.list(), before.map(task => task.id === 2
    ? { ...task, metadata: { ...task.metadata, ...create.metadata } } : task));
  await denied(h, { action: 'update', id: 2, status: 'in_progress' });
});

for (const stop of ['pause', 'abort', 'tree']) test(`REQ-AGENT-353 AC6: ${stop} cancels pending activation`, async t => {
  const h = await fixture(t);
  await h.call({ action: 'create', subject: 'Open' });
  await h.control('resume');
  assert.equal(h.states.at(-1).state, 'paused');
  assert.equal(h.states.at(-1).repairing, true);
  if (stop === 'pause') await h.control('pause');
  else if (stop === 'abort') await h.emit('agent_settled', { aborted: true });
  else await h.emit('session_tree');
  assert.equal(h.states.at(-1).repairing, undefined);
  await h.call({ action: 'update', id: 1, metadata: create.metadata });
  assert.equal(h.states.at(-1).state, 'paused');
  await h.control('resume');
  assert.equal(h.states.at(-1).state, 'enabled');
  assert.equal(h.messages.length, 1);
});

for (const nested of [false, true]) test(`REQ-AGENT-353 AC7: malformed creates get a private retry without partial intake (nested=${nested})`, async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.call(create);
  const before = await h.list();
  const notices = [...h.notices];
  const { action, ...item } = create;
  for (const input of [{ action, subject: 'Private title' },
    { action, tasks: [item, { ...item, metadata: { validation: { criteria: [], files: ['result.md'] } } }] }]) {
    const reason = await h.call(input, { nested, allowBlock: true });
    assert.deepEqual(await h.list(), before);
    assert.deepEqual(h.notices, notices);
    const instruction = h.messages.at(-1);
    assert.equal(instruction.display, false);
    assert.equal(instruction.triggerTurn, true);
    assert.match(instruction.content, /retry.*metadata.validation/is);
    assert.doesNotMatch(instruction.content, /Private title/);
    assert.doesNotMatch(reason, /metadata|validation|repair/i);
    assert.equal(h.states.at(-1).state, 'enabled');
  }
  assert.equal(h.messages.length, 2);
  await h.call({ action, tasks: [item, { ...item, subject: 'Corrected' }] }, { nested });
  assert.deepEqual((await h.list()).map(task => task.id), [1, 2, 3]);
  await denied(h, { action: 'update', id: 1, subject: 'Altered' });
});
