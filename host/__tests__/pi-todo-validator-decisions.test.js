import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, create, criterion, done, fixture, proof, request } from '../__fixtures__/pi-todo-validator.mjs';

const domain = ['Which domain?', 'gallery.example'];
async function decide(h, ...choices) {
  const questions = choices.map(([question, label]) => ({ question, header: 'Choice',
    options: [label, 'Alternative'].map(label => ({ label, description: label })) }));
  const answers = choices.map(([question, answer], questionIndex) => ({ questionIndex, question, answer, kind: 'option', automatic: true }));
  await h.emit('tool_result', { toolName: 'ask_user_question', toolCallId: 'outer/1', parentToolCallId: 'outer',
    isError: false, input: { questions }, details: { answers, cancelled: false, automatic: true }, content: [] });
}
async function start(h, id) {
  await h.call({ action: 'update', id, status: 'in_progress' });
  await h.call({ command: check });
}
async function submit(h, id) {
  const index = h.requests.length;
  await h.call({ ...done, id });
  await tick();
  assert.equal(h.requests.length, index + 1);
  return h.packet(index);
}

const edit = (id, description) => ({ action: 'update', id, description });

async function amendChecking(h, edits) {
  assert.equal(h.requests[0].options.signal.aborted, false, 'input alone must not revoke the check');
  assert.equal((await h.list())[0].status, 'completed');
  await h.revise({ action: 'update', id: 1, status: 'pending', ...edits });
  const [task] = await h.list();
  assert.equal(task.id, 1);
  assert.equal(task.status, 'pending');
  for (const [key, value] of Object.entries(edits)) assert.deepEqual(task[key], value);
  assert.equal(h.requests[0].options.signal.aborted, true);
}

test('REQ-AGENT-341 AC6/7: amending the checking Todo revokes delayed acceptance and its final wait', async t => {
  const h = await fixture(t);
  h.manager.appendCustomEntry('goal-state', { goal: { id: 'g', status: 'active' } });
  h.workflow('goal', 'active');
  await h.prepare();
  await h.call(done);
  await tick();
  assert.equal(h.gate().hold('g'), true);
  const before = await h.list();
  assert.match(await h.call({ ...edit(1, 'Invalid self-dependency'), status: 'pending', addBlockedBy: [1] }, { nested: true, allowBlock: true }), /Codeflare policy/);
  assert.deepEqual(await h.list(), before);
  assert.equal(h.requests[0].options.signal.aborted, false);
  assert.equal(h.states.at(-1).running, 1);
  assert.equal(h.gate().waiting(), true);
  const correction = 'Correction: keep Send visible in landscape too.';
  await h.input(correction);
  assert.equal(h.gate().waiting(), true);
  const description = 'Keep Send visible in portrait and landscape.';
  await amendChecking(h, { description });
  await h.settle(0, true);
  assert.notEqual(h.states.at(-1).tasks.find(row => row.id === 1)?.validation, 'accepted');
  await h.emit('agent_settled');
  assert.equal(h.gate().waiting(), false);
  assert.deepEqual(h.messages, []);
  assert.equal((await h.list())[0].status, 'pending');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.equal(h.packet(1).task.description, description);
  assert.equal(h.packet(1).task.id, 1);
  assert.doesNotMatch(JSON.stringify(h.packet(1)), /Correction:|No desktop changes/);
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.deepEqual(h.messages, []);
});

async function twoTasks(t, sibling = 'Keyboard access', subject = create.subject) {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  const { action, ...a } = create;
  await h.call({ action, tasks: [{ ...a, subject }, { ...a, subject: sibling }] });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  return h;
}

test('REQ-AGENT-341 AC3/5: chat, rejected updates and non-contract edits leave the current proof intact', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.input('Todo #1: also support landscape.');
  assert.match(await h.call({ ...edit(1, 'Rejected change'), addBlockedBy: [1] }, { allowBlock: true }), /Codeflare policy/);
  await h.call({ action: 'update', id: 1, activeForm: 'Checking the layout' });
  await h.call({ action: 'update', id: 1, status: 'pending' });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  assert.doesNotMatch(JSON.stringify(packet), /also support landscape|Rejected change/);
  assert.ok(packet.evidence.some(e => e.output === proof));
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

const keyboardValidation = { ...create.metadata.validation, criteria: [{ ...criterion, edges: [...criterion.edges, 'Tab order'] }] };
for (const state of ['accepted', 'checking', 'edited', 'unrelated']) {
  test(`REQ-AGENT-352 AC3: dependent review sees only prior acceptance of the exact prerequisite (${state})`, async t => {
    const h = await twoTasks(t);
    if (state !== 'unrelated') await h.revise({ action: 'update', id: 2, addBlockedBy: [1] });
    await h.call({ command: check });
    await submit(h, 1);
    if (state === 'checking') {
      assert.match(await h.call({ ...done, id: 2, status: 'in_progress' }, { allowBlock: true }), /Codeflare policy.*#1/);
    }
    await h.settle(0, true);
    if (state === 'edited') {
      await h.control('pause');
      await h.call({ action: 'update', id: 1, metadata: { accepted: true } });
      await h.control('resume');
      assert.equal(h.states.at(-1).tasks[0].validation, 'unverified');
      assert.match(await h.call({ ...done, id: 2, status: 'in_progress' }, { allowBlock: true }), /Codeflare policy.*#1/);
      return;
    }
    await start(h, 2);
    const packet = await submit(h, 2);
    assert.deepEqual(packet.dependencies.map(task => [task.id, task.status]), state === 'unrelated' ? [] : [[1, 'completed']]);
    assert.deepEqual(packet.acceptedDependencyIds, ['accepted', 'checking'].includes(state) ? [1] : []);
    await h.settle(1, true);
  });
}
for (const [subject, sibling, correction] of [
  ['Phone layout', 'Layout', 'Match Layout: keep portrait.'],
  ['Fix redirect (#2)', 'Keyboard access', 'Use the same query string as #2.'],
  ['Phone: Layout', 'Phone: Layout', 'Phone: Layout: preserve portrait.'],
]) test(`REQ-AGENT-341 AC3/6: editing ${subject} leaves checking sibling ${sibling} alone`, async t => {
  const h = await twoTasks(t, sibling, subject);
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await h.call({ command: check });
  await h.call({ ...done, id: 2 });
  await tick();
  assert.equal(h.states.at(-1).tasks[0].validation, 'checking');
  await h.input(correction);
  assert.match(await h.call(edit(1, correction), { allowBlock: true }), /Codeflare policy/);
  assert.equal(h.requests[0].options.signal.aborted, false);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks.find(row => row.id === 2).validation, 'accepted');
  assert.equal((await h.list())[1].status, 'completed');
  await h.revise(edit(1, correction));
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.equal(h.packet(1).task.description, correction);
  await h.settle(1, true);
  assert.deepEqual(h.messages, []);
});

for (const [field, edit] of [
  ['subject', { subject: 'Narrow portrait layout' }],
  ['description', { description: 'Verify portrait at 320px.' }],
  ['validation', { metadata: { validation: keyboardValidation } }],
  ['dependency', { addBlockedBy: [2] }],
]) test(`REQ-AGENT-341 AC3/5: only the amended task needs proof newer than its ${field} edit`, async t => {
  const h = await twoTasks(t);
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  const correction = 'Apply this after checking #2.';
  await h.input(correction);
  await h.call({ command: check }, { output: 'Before amendment' });
  if (field === 'dependency') await h.call({ action: 'update', id: 1, ...edit });
  else assert.match(await h.call({ action: 'update', id: 1, ...edit }, { allowBlock: true }), /Codeflare policy/);
  await h.call({ ...done, id: 2 });
  await tick();
  assert.doesNotMatch(JSON.stringify(h.packet(0)), /Apply this after/);
  assert.ok(h.packet(0).evidence.some(e => e.output === 'Before amendment'));
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks.find(row => row.id === 2).validation, 'accepted');
  if (field !== 'dependency') await h.revise({ action: 'update', id: 1, ...edit });
  await h.call(done);
  await tick();
  assert.equal(h.requests.length, 1);
  assert.notEqual((await h.list())[0].status, 'completed', 'old proof cannot support the new obligation');
  assert.match(h.states.at(-1).tasks.find(row => row.id === 1).reason, /rerun|proof|check/i);
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check }, { output: 'After amendment' });
  await h.call(done);
  await tick();
  const retry = h.requests.length - 1;
  assert.equal(h.packet(retry).task.id, 1);
  assert.ok(h.packet(retry).evidence.some(e => e.output === 'After amendment'));
  await h.settle(retry, true);
  assert.equal(h.states.at(-1).tasks.find(row => row.id === 1).validation, 'accepted');
});

test('REQ-AGENT-341 AC3/6: a checking correction revokes only that attempt and requires fresh proof', async t => {
  const h = await twoTasks(t);
  h.workflow('loop', 'enabled');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.equal(h.states.at(-1).tasks[0].validation, 'checking');
  const correction = 'Todo #1: preserve portrait mode.';
  await h.input(correction);
  await amendChecking(h, { description: 'Preserve portrait mode.' });
  await h.settle(0, false, 'Stale rejection');
  await h.emit('agent_settled');
  assert.deepEqual((await h.list()).map(r => r.status), ['pending', 'pending']);
  assert.equal(h.states.at(-1).running, 0);
  assert.doesNotMatch(JSON.stringify(h.states.at(-1)), /Stale rejection/);
  assert.deepEqual(h.messages, [], 'the user correction already arrived, do not wake again');
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await h.call({ command: check });
  await h.call({ ...done, id: 2 });
  await tick();
  assert.doesNotMatch(JSON.stringify(h.packet(1)), /preserve portrait mode/i);
  await h.settle(1, true);
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.equal(h.packet(2).task.description, 'Preserve portrait mode.');
  assert.notEqual(h.packet(0).attempt, h.packet(2).attempt);
  await h.settle(2, true);
  assert.deepEqual(h.states.at(-1).tasks.map(r => r.validation), ['accepted', 'accepted']);
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-341 AC6/7: a correction to the last checking task cancels its final wait', async t => {
  const h = await fixture(t, { queued: true });
  h.manager.appendCustomEntry('goal-state', { goal: { id: 'g', status: 'active' } });
  h.workflow('goal', 'active');
  await h.prepare();
  await h.call(done);
  assert.equal(h.gate().hold('g'), true);
  await h.input('Phone layout: keep Send visible.');
  assert.equal(h.gate().waiting(), true);
  const description = 'Keep Send visible.';
  await h.revise({ action: 'update', id: 1, status: 'pending', description });
  assert.equal(h.gate().waiting(), false);
  await h.jobs[0]();
  await h.emit('agent_settled');
  const [task] = await h.list();
  assert.equal(task.status, 'pending');
  assert.equal(task.description, description);
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-347 AC2/3: only choices recorded on the current task reach review, even across pause and compaction', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.control('pause');
  await h.input('PRIVATE_CAPTION', 'interactive', [{ type: 'image', data: 'PRIVATE_IMAGE', mimeType: 'image/png' }]);
  await decide(h, domain, ['Unrelated question?', 'PRIVATE_CHOICE']);
  await h.call({ ...edit(1, 'Keep Send reachable on gallery.example (automatic choice).'), metadata: { other: 'PRIVATE_FIELD' } });
  await h.control('resume');
  await h.emit('session_compact');
  await h.call({ command: check });
  const packet = await submit(h, 1);
  assert.match(packet.task.description, /gallery.example \(automatic choice\)/);
  assert.doesNotMatch(JSON.stringify(packet), /PRIVATE_|Which domain|No desktop changes/);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-347 AC4/5: an edit replaces paths, sections, checks and edges on the same ID', async t => {
  const h = await fixture(t);
  await h.prepare();
  const updated = { ...criterion, requirement: 'Show source links', edges: ['offline'], check: 'verify links' };
  writeFileSync(join(h.cwd, 'spec.md'), '## Links\nWorking links\n## Other\nUnrelated');
  const validation = { files: ['links.md'], sections: [{ path: 'spec.md', heading: 'Links' }], criteria: [updated] };
  await h.revise({ ...edit(1, 'Provide a bibliography.'), metadata: { validation } });
  await h.call({ command: check });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  writeFileSync(join(h.cwd, 'links.md'), 'Sources verified');
  await h.call({ command: updated.check }, { output: 'Two valid links' });
  const packet = await submit(h, 1);
  assert.deepEqual(packet.criteria, [updated]);
  assert.deepEqual(packet.evidence.filter(e => e.kind === 'file').map(e => e.path), ['links.md']);
  assert.match(JSON.stringify(packet), /Working links/);
  assert.doesNotMatch(JSON.stringify(packet), /result.md|360px|Unrelated|No desktop changes/);
  writeFileSync(join(h.cwd, 'result.md'), 'Unrelated change');
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-347 AC6: later additions cancel a final wait without cancelling another review', async t => {
  const h = await fixture(t);
  h.manager.appendCustomEntry('goal-state', { goal: { id: 'g', status: 'active' } });
  h.workflow('goal', 'active');
  h.workflow('loop', 'enabled');
  await h.prepare();
  await submit(h, 1);
  assert.equal(h.gate().hold('g'), true);
  await h.call({ ...create, subject: 'Another outcome' });
  assert.equal(h.gate().waiting(), false);
  assert.match(await h.call({ ...done, id: 2, status: 'in_progress' }, { allowBlock: true }), /Codeflare policy.*#1/);
  await h.call({ ...create, subject: 'Third outcome' });
  await h.settle(0, true);
  assert.deepEqual(h.messages, []);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  await start(h, 2);
  assert.deepEqual((await h.list()).map(t => t.status), ['completed', 'in_progress', 'pending']);
  const second = await submit(h, 2);
  assert.equal(second.task.subject, 'Another outcome');
  await h.settle(1, true);
  await start(h, 3);
  await submit(h, 3);
  assert.equal(h.gate().hold('g'), true);
  await h.settle(2, true);
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0].triggerTurn, true);
});

test('REQ-AGENT-347 AC4: editing a rejected task removes its obsolete finding and does not send it back', async t => {
  const h = await fixture(t);
  await h.prepare();
  await submit(h, 1);
  await h.settle(0, false, 'OLD_REQUIREMENT');
  await h.revise(edit(1, 'Use the new layout'));
  await h.emit('session_compact');
  assert.doesNotMatch(await h.call({ action: 'get', id: 1 }, { readText: true }), /OLD_REQUIREMENT/);
  await start(h, 1);
  const packet = await submit(h, 1);
  assert.doesNotMatch(JSON.stringify(packet), /OLD_REQUIREMENT/);
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-347 AC4: a plain edit during review reopens the same task and survives history reduction', async t => {
  const { prepareLocalTranscriptTrim, validateTranscriptTrimCandidate } = await import('../../preseed/agents/pi/extensions/transcript-trim/engine.mjs');
  const h = await fixture(t, { persisted: true });
  await h.prepare();
  await submit(h, 1);
  await h.revise(edit(1, 'Support landscape too.'), { nested: true });
  await h.settle(0, true);
  const [task] = await h.list();
  assert.equal(task.status, 'pending');
  assert.equal(task.description, 'Support landscape too.');
  await start(h, 1);
  const packet = await submit(h, 1);
  assert.equal(packet.task.description, task.description);
  await h.settle(1, true);
  const branch = h.manager.getBranch();
  const ids = branch.map(e => e.id);
  const raw = [h.manager.getHeader(), ...branch].map(e => JSON.stringify(e)).join('\n') + '\n';
  const { candidate } = prepareLocalTranscriptTrim(raw, h.manager.getSessionId(), ids, 0);
  validateTranscriptTrimCandidate(raw, candidate, h.manager.getSessionId(), ids);
  assert.match(candidate, /Support landscape too/);
});
