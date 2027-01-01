import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
  h.ctx.mode = 'rpc';
  const warnings = [];
  h.ctx.ui.notify = (message, level) => warnings.push({ message, level });
  await h.call(create);
  await h.call({ ...done, status: 'in_progress' });
  await h.list();
  await h.call({ command: 'ordinary failure' }, { error: true, output: 'Codeflare policy' });
  assert.deepEqual(warnings, []);
  writeFileSync(join(h.cwd, 'result.md'), 'bad\0');
  const refused = await h.call(done, { readText: true });
  assert.match(refused, /Validator.*#1.*no .*work.*read.*retry/i);
  const [blocked] = await h.emit('tool_call', { toolName: 'goal_complete', toolCallId: 'goal', input: {} });
  assert.equal(blocked.block, true);
  h.manager.appendCustomEntry('goal-state', { goal: { id: 'g', status: 'active' } });
  h.workflow('goal', 'active');
  assert.equal(h.gate().pending(), true);
  assert.equal(h.gate().hold('g'), false);
  assert.deepEqual(warnings, [
    { message: refused.replace(/^Error: /, ''), level: 'warning' },
    { message: blocked.reason, level: 'warning' },
    { message: 'Goal completion rejected: Todo validation is outstanding.', level: 'warning' },
  ]);
  assert.deepEqual(h.messages, []);
  assert.equal((await h.list())[0].status, 'in_progress');
});

test('REQ-AGENT-348 AC1: a locked correction directs the agent to stop, not queue a replacement', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.call(create);
  const before = await h.list();
  const correction = { action: 'update', id: 1, subject: 'Use the revised layout' };
  const reason = await h.call(correction, { allowBlock: true, readText: true });
  assert.match(reason, /stop.*replacement.*\/validator pause/i);
  assert.deepEqual(await h.list(), before);
  await h.control('pause');
  await h.call(correction);
  assert.deepEqual(await h.list(), [{ ...before[0], subject: correction.subject }]);
});

for (const mode of ['tui', 'rpc']) test(`REQ-AGENT-353 AC5: strict graph freezes mutations but permits validation and retry in ${mode}`, async t => {
  const key = 'CODEFLARE_STRICT_GRAPH_VALIDATION';
  const previous = process.env[key];
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  process.env[key] = 'true';
  const h = await fixture(t, { mode: mode === 'tui' ? 'default' : 'advanced' });
  h.ctx.mode = mode;
  delete process.env[key]; // A running session retains its startup choice.
  await h.call(create);
  await h.call({ ...create, subject: 'Independent' });
  await h.call({ ...done, id: 2 });
  await h.control('resume');
  const start = { ...done, status: 'in_progress' };
  const link = { action: 'update', id: 1, addBlockedBy: [2] };
  for (const nested of [false, true]) {
    for (const mutation of [create, { action: 'create', tasks: [{ subject: 'Extra' }] }, link,
      { ...start, subject: 'Replacement' }, { ...start, activeForm: 'Rename' }, { ...done, metadata: { extra: true } },
      { action: 'delete', id: 2 }, { ...done, id: 2, status: 'deleted' }]) {
      await denied(h, mutation, nested);
    }
  }
  assert.match(await h.call({ action: 'get', id: 1 }, { readText: true }), /Phone layout/);
  await h.call(start);
  await denied(h, { ...start, status: 'pending' });
  await h.file('result.md', 'First pass');
  await h.call(done, { nested: true });
  await h.settle(0, false);
  assert.equal((await h.list())[0].status, 'pending');
  await h.call(start, { nested: true });
  await h.file('result.md', 'Send stays visible');
  await h.call(done);
  await h.settle(1, true);
  assert.equal((await h.list())[0].status, 'completed');
  await h.emit('session_compact');
  await denied(h, { action: 'delete', id: 1 });
  await denied(h, { action: 'clear' }, true);
  await h.control('pause');
  await h.call({ action: 'clear' });
  await h.call({ action: 'create', tasks: [{ subject: 'First' }, { subject: 'Second' }] });
  await h.call(link);
  await h.control('resume');
  await denied(h, { action: 'update', id: 1, removeBlockedBy: [2] });
  assert.deepEqual((await h.list())[0].blockedBy, [2]);
});

test('REQ-AGENT-353 AC1: lock definitions without blocking intake or remediation', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ action: 'create', tasks: [{ subject: 'Independent', metadata: create.metadata }, { subject: 'Follow-up', blockedBy: [1], metadata: create.metadata }] });
  await h.call({ action: 'update', id: 1, activeForm: 'Verifying' });
  const read = () => h.call({ action: 'get', id: 1 }, { readText: true });
  const original = await read();
  assert.ok(!original.includes(check));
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
  await h.file('result.md', 'Send stays visible');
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

test('REQ-AGENT-353 AC2: a mixed list can be cleared after Validator pauses without completing pending tasks', async t => {
  const h = await fixture(t);
  await h.call(create);
  await h.call(done);
  await h.call({ ...create, subject: 'Still pending' });
  const before = await h.list();
  assert.deepEqual(before.map(task => task.status), ['completed', 'pending']);
  await h.control('resume');
  const reason = await h.call({ action: 'clear' }, { allowBlock: true, readText: true });
  assert.match(reason, /Validator is active.*completed.*\/validator pause/i);
  assert.deepEqual(await h.list(), before);
  await h.control('pause');
  await h.call({ action: 'clear' });
  assert.deepEqual(await h.list(), []);
});

test('REQ-AGENT-353 AC2: a paused full reset discards activity before identical ID reuse', async t => {
  const h = await fixture(t);
  const task = { action: 'create', subject: 'Check the layout' };
  const start = { ...done, status: 'in_progress' };
  await h.control('resume');
  await h.call(task);
  await h.call(start);
  await h.call({ command: check });
  await h.control('pause');
  await h.call({ action: 'clear' });
  await h.call(task);
  await h.call(start);
  await h.control('resume');
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  assert.match(h.notices.at(-1), /no usable local work/i);
  await h.call({ command: check });
  await denied(h, { action: 'clear' });
  await h.call(done);
  assert.deepEqual(h.packet(0).operations, ['shell']);
  await h.settle(0, true);
  assert.equal((await h.list())[0].status, 'completed');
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
  await h.file('result.md', 'Send stays visible');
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

test('REQ-AGENT-353 AC6: only explicit Validator transitions steer the agent privately', async t => {
  const h = await fixture(t);
  for (const command of ['', 'pause', 'resume', 'resume', '', 'unknown']) await h.control(command);
  await h.emit('session_before_compact');
  await h.emit('session_compact');
  h.ctx.isIdle = () => false;
  await h.control('pause');
  await h.control('pause');
  assert.deepEqual(h.toggles.map(m => [m.content, m.display, m.deliverAs, m.triggerTurn]), [
    ['Validator resumed.', false, 'steer', true],
    ['Validator paused.', false, 'steer', true],
  ]);
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-353 AC6: plain and legacy tasks activate together without repair', async t => {
  const h = await fixture(t);
  await h.call({ action: 'create', subject: 'Plain task' });
  await h.call({ ...create, metadata: { validation: { criteria: ['Fits'], files: ['absent.md'] } } });
  const before = await h.list();
  await h.control('resume');
  await h.emit('session_before_compact');
  await h.emit('session_compact');
  assert.equal(h.states.at(-1).state, 'enabled');
  assert.deepEqual(h.messages, []);
  await denied(h, { action: 'update', id: 2, metadata: create.metadata });
  assert.deepEqual(await h.list(), before);
});

test('REQ-AGENT-353 AC7: ordinary batches use native atomic creation', async t => {
  const h = await fixture(t);
  await h.control('resume');
  const tasks = [{ subject: 'One' }, { subject: 'Two' }];
  await h.call({ action: 'create', tasks: [tasks[0], { ...tasks[1], blockedBy: [99] }] });
  assert.deepEqual(await h.list(), []);
  await h.call({ action: 'create', tasks }, { nested: true });
  assert.deepEqual((await h.list()).map(t => t.subject), ['One', 'Two']);
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-356 AC2: terminal reports missing input once and accepts a focused retry', async t => {
  const h = await fixture(t);
  h.ctx.mode = 'tui';
  await h.control('resume');
  await h.call({ action: 'create', subject: 'Explain review reminders' });
  await h.call({ ...done, status: 'in_progress' });
  h.notices.length = 0;
  const error = await h.call(done, { readText: true });
  assert.match(error, /Validator.*#1.*no .*work.*read.*retry/i);
  assert.deepEqual(h.notices, []);
  assert.deepEqual(h.messages, []);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.file('review.ts', 'showReminder()', 'read');
  await h.call(done);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});
