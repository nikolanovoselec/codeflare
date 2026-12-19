import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { check, create, criterion, done, fixture, proof, request } from '../__fixtures__/pi-todo-validator.mjs';

const domain = ['Which domain?', 'gallery.example'];
const phone = ['Todo #1: which width?', '360px'];
const keyboard = ['Keyboard access: which key?', 'Tab'];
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

test('REQ-AGENT-341 AC3: opt-in retains concise requirements and automatic decisions in order', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.emit('session_shutdown', { reason: 'resume' });
  await h.emit('session_start', { reason: 'resume' });
  assert.equal(h.states.at(-1).state, 'paused');
  await h.input('Unrelated private note before opt-in.');
  await h.input('Offline-only.');
  await h.control('resume');
  await h.input('Keep captions visible.');
  await decide(h, domain);
  await h.input('Drop the animation. Use a fade instead.');
  await decide(h, keyboard);
  await h.control('pause');
  await h.control('resume');
  await h.call(create);
  await start(h, 1);
  const packet = await submit(h, 1);
  assert.deepEqual(packet.instructions, ['Offline-only.', 'Keep captions visible.', 'Drop the animation. Use a fade instead.']);
  assert.deepEqual(packet.decisions.map(d => [d.answer, d.automatic, d.after]), [[domain[1], true, 2], ['Tab', true, 3]]);
  await h.settle(0, true);
});

test('REQ-AGENT-341 AC3/6: only a task edit assigns a correction and invalidates proof', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ ...create, subject: 'Keyboard access' });
  await start(h, 2);
  const correction = 'No animation, please.';
  await h.input(correction);
  await decide(h, phone);
  await h.call(edit(1, '360px, no animation'));
  const sibling = await submit(h, 2);
  assert.deepEqual(sibling.instructions, [request]);
  assert.deepEqual(sibling.decisions, []);
  assert.ok(sibling.evidence.some(e => e.kind === 'receipt'));
  await h.settle(0, true);
  await h.call({ command: check }, { output: 'Updated width verified' });
  const packet = await submit(h, 1);
  assert.deepEqual(packet.instructions, [request, correction]);
  assert.deepEqual(packet.decisions.map(d => d.answer), ['360px']);
  assert.equal(packet.amendments.at(-1).description, '360px, no animation');
  assert.deepEqual(packet.evidence.filter(e => e.kind === 'receipt').map(e => e.output), ['Updated width verified']);
  await h.settle(1, true);
});

test('REQ-AGENT-341 AC3/6: chat does not cancel a check but editing that Todo revokes the stale verdict', async t => {
  const h = await fixture(t);
  await h.prepare();
  await submit(h, 1);
  await h.input('Scratch that. Any update on Todo #1?');
  assert.equal(h.states.at(-1).running, 1);
  await h.input('320px instead.');
  await h.call({ ...edit(1, '320px instead of 360px'), status: 'pending' });
  await h.settle(0, true);
  assert.notEqual(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.equal((await h.list())[0].status, 'pending');
  await start(h, 1);
  const packet = await submit(h, 1);
  assert.equal(packet.original.description, create.description);
  assert.equal(packet.candidate.after.description, '320px instead of 360px');
  assert.equal(packet.instructions.at(-1), '320px instead.');
  await h.settle(1, true);
});

test('REQ-AGENT-341 AC3: unsafe choices stay private and require a safe task amendment', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await decide(h, domain, ['Which key?', 'token=PRIVATE_SENTINEL']);
  await h.call(create);
  await h.input('Todo #1: thanks for the update.');
  await start(h, 1);
  await h.call(done);
  assert.equal(h.requests.length, 0);
  await h.input('Tab.');
  await h.call(edit(1, 'Use Tab for keyboard navigation.'));
  await h.call({ command: check });
  const packet = await submit(h, 1);
  assert.deepEqual(packet.decisions.map(d => d.answer), [domain[1]]);
  assert.doesNotMatch(JSON.stringify([h.manager.getBranch(), h.requests[0].context]), /PRIVATE_SENTINEL|Which key/);
  await h.settle(0, true);
});

async function amendChecking(h, edits) {
  assert.equal(h.requests[0].options.signal.aborted, false, 'input alone must not revoke the check');
  assert.equal((await h.list())[0].status, 'completed');
  await h.call({ action: 'update', id: 1, status: 'pending', ...edits });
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
  await h.call({ ...edit(1, 'Invalid self-dependency'), status: 'pending', addBlockedBy: [1] }, { nested: true });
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
  assert.deepEqual(h.packet(1).instructions, [request, correction]);
  assert.equal(h.packet(1).original.description, create.description);
  assert.deepEqual(h.packet(1).amendments.map(row => row.description), [description]);
  assert.equal(h.packet(1).candidate.after.id, 1);
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-341 AC3/6: editing two Todos shares context and revokes the stale attempt', async t => {
  const h = await twoTasks(t);
  await h.call({ command: check });
  await h.call(done);
  await tick();
  const correction = 'Correction: it must also work in landscape.';
  await h.input(correction);
  await amendChecking(h, { description: 'Keep Send visible in landscape.' });
  await h.call({ action: 'update', id: 2, description: 'Keep Tab accessible in landscape.' });
  await h.settle(0, true);
  assert.deepEqual((await h.list()).map(task => task.status), ['pending', 'pending']);
  for (const id of [1, 2]) {
    await h.call({ action: 'update', id, status: 'in_progress' });
    await h.call({ command: check });
    await h.call({ ...done, id });
    await tick();
    assert.deepEqual(h.packet(id).instructions, [request, correction]);
    assert.deepEqual(h.packet(id).contextual, [1]);
    await h.settle(id, true);
  }
  assert.deepEqual(h.states.at(-1).tasks.map(row => row.validation), ['accepted', 'accepted']);
});

test('REQ-AGENT-341 AC3: Daily Meow accepts contextual photo changes and verified timeout decisions', async t => {
  const h = await fixture(t);
  await h.control('resume');
  const initial = 'Build my gallery with my cat photos.';
  await h.input(initial);
  const { action, ...task } = create;
  await h.call({ action, tasks: ['Launch', 'Build gallery', 'Test', 'Publish', 'Deploy'].map(subject => ({ ...task, subject })) });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check }, { output: 'Launch verified' });
  const question = 'Which domain?';
  const answer = 'novoselec.ch';
  const input = { questions: [{ header: 'Domain', question, options: [answer, 'example.org'].map(label => ({ label, description: label })) }] };
  const details = { automatic: true, cancelled: false, answers: [{ questionIndex: 0, kind: 'option', question, automatic: true, answer }] };
  const event = { toolName: 'ask_user_question', input, details, isError: false, content: [] };
  await h.emit('tool_result', { ...event, toolCallId: 'failed', isError: true });
  await h.emit('tool_result', { ...event, toolCallId: 'cancelled', details: { ...details, cancelled: true } });
  await h.emit('tool_result', { ...event, toolCallId: 'domain' });
  const photo = 'Chooses random pgotos online';
  await h.input(photo);
  await h.input('Im back. Whats the problem?');
  await h.input('Modify the task then');
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).instructions, [initial]);
  assert.deepEqual(h.packet(0).decisions, []);
  assert.ok(h.packet(0).evidence.some(e => e.output === 'Launch verified'));
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  const description = 'Use licensed online cat photos with visible credits.';
  await h.call({ action: 'update', id: 2, description, status: 'in_progress' });
  await h.emit('session_compact');
  await h.call({ command: check });
  await h.call({ ...done, id: 2 });
  await tick();
  assert.equal(h.requests.length, 2);
  const packet = h.packet(1);
  assert.equal(packet.original.subject, 'Build gallery');
  assert.equal(packet.original.description, create.description);
  assert.deepEqual(packet.amendments.map(row => row.description), [description]);
  assert.equal(packet.candidate.after.description, description);
  assert.deepEqual(packet.instructions, [initial, photo, 'Im back. Whats the problem?', 'Modify the task then']);
  assert.deepEqual(packet.decisions, [{ question, answer, automatic: true, after: 1 }]);
  await h.settle(1, true);
  assert.deepEqual((await h.list()).map(row => row.status), ['completed', 'completed', 'pending', 'pending', 'pending']);
});

const attachment = [{ type: 'image', data: 'PRIVATE_IMAGE_SENTINEL', mimeType: 'image/png' }];

function assertPrivate(h) {
  // The SDK owns the original user transcript. No copy belongs in a journal or a check.
  const journal = h.manager.getBranch().filter(entry => entry.type === 'custom');
  assert.doesNotMatch(JSON.stringify([journal, h.requests.map(r => r.context), h.states, h.messages, h.notices]),
    /PRIVATE_SENTINEL|PRIVATE_IMAGE_SENTINEL|SECRET_SENTINEL|Image could not be processed|Match the attached layout|use the screenshot|Before replacement/);
}

async function assertNeedsReplacement(h, id = 1) {
  const before = h.requests.length;
  await h.call({ ...done, id });
  await tick();
  assert.equal(h.requests.length, before);
  assert.equal((await h.list()).find(row => row.id === id).status, 'in_progress');
  assert.match(h.states.at(-1).tasks.find(row => row.id === id).reason, /description|criteria|instruction|clarif|unsafe|restate/i);
  assertPrivate(h);
}

for (const repair of ['description', 'criteria']) test(`REQ-AGENT-347: a ${repair} amendment repairs withheld-only input without a new message`, async t => {
  const h = await fixture(t);
  await h.control('resume');
  if (repair === 'description') await h.input('', 'interactive', attachment);
  else await h.input('token=PRIVATE_SENTINEL');
  await h.call(create);
  await start(h, 1);
  await assertNeedsReplacement(h);
  const replacement = repair === 'description' ? { description: 'Keep Send visible at 360px.' }
    : { metadata: { validation: { ...create.metadata.validation, criteria: [{ ...criterion, edges: ['360px', 'portrait'] }] } } };
  await h.call({ action: 'update', id: 1, ...replacement });
  await h.emit('session_compact');
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress', 'pre-repair proof is stale');
  await h.call({ command: check }, { output: 'After repair' });
  const packet = await submit(h, 1);
  assert.deepEqual(packet.instructions, []);
  assert.deepEqual(packet.decisions, []);
  assert.equal(packet.amendments.length, 1);
  assert.deepEqual(packet.evidence.filter(e => e.kind === 'receipt').map(e => e.output), ['After repair']);
  assertPrivate(h);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-347 AC4: cosmetic edits cannot supply a withheld requirement', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input('', 'interactive', attachment);
  await h.call(create);
  await start(h, 1);
  const change = async item => {
    const validation = { ...create.metadata.validation, criteria: [item] };
    await h.call({ action: 'update', id: 1, metadata: { validation } });
    await h.call({ command: check });
  };
  const { edges, id, requirement, check: command } = criterion;
  await change({ edges, id, requirement, check: command });
  await assertNeedsReplacement(h);
  await change({ ...criterion, note: 'No change to the requirement' });
  await assertNeedsReplacement(h);
  await h.call(edit(1, ` ${create.description} `));
  await h.call({ command: check });
  await assertNeedsReplacement(h);
  await h.call(edit(1, 'No  desktop\nchanges'));
  await h.call({ command: check });
  await assertNeedsReplacement(h);
  await change({ ...criterion, edges: [...edges, 'portrait'] });
  const packet = await submit(h, 1);
  assert.deepEqual(packet.criteria[0].edges, [...edges, 'portrait']);
  await h.settle(0, true);
  assertPrivate(h);
});

test('REQ-AGENT-347 AC4: a repair survives a later subject edit but not new unsupported input', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input('', 'interactive', attachment);
  await h.call(create);
  await start(h, 1);
  await h.call(edit(1, 'Keep Send above the keyboard.'));
  await h.emit('session_compact');
  await h.call({ action: 'update', id: 1, subject: 'Phone controls' });
  await h.call({ command: check });
  const packet = await submit(h, 1);
  assert.deepEqual(packet.instructions, []);
  assert.equal(packet.candidate.after.description, 'Keep Send above the keyboard.');
  await h.settle(0, false);
  await h.input('', 'interactive', attachment);
  await h.call({ action: 'update', id: 1, subject: 'Phone controls and rotation', status: 'in_progress' });
  await h.call({ command: check });
  await assertNeedsReplacement(h);
  await h.call(edit(1, 'Keep Send above the keyboard after rotation too.'));
  await h.call({ command: check });
  await submit(h, 1);
  await h.settle(1, true);
  assertPrivate(h);
});

test('REQ-AGENT-341 AC3: an unsafe original needs an actual description edit after opt-in', async t => {
  const h = await fixture(t);
  await h.input('Use the phone layout with token=PRIVATE_SENTINEL');
  await h.call(create);
  await h.control('resume');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check });
  await assertNeedsReplacement(h);
  const text = 'Todo #1: keep Send visible at 360px.';
  await h.input(text);
  await h.call({ action: 'update', id: 1, description: create.description, metadata: create.metadata });
  await h.call({ command: check });
  await assertNeedsReplacement(h);
  const description = 'Keep Send visible at 360px without desktop changes.';
  await h.call({ action: 'update', id: 1, description });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).instructions, [text]);
  assert.equal(h.packet(0).candidate.after.description, description);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assertPrivate(h);
});

test('REQ-AGENT-341 AC3/6: an unsafe amendment cancels stale work and needs safe task-local proof', async t => {
  const h = await fixture(t);
  await h.prepare();
  const prior = 'Keep landscape support too.';
  await h.input(prior);
  await h.call({ action: 'update', id: 1, description: 'Support both orientations.' });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  await h.input('Different boundary: Authorization: Bearer PRIVATE_SENTINEL');
  await amendChecking(h, { subject: 'Narrow phone layout' });
  await h.settle(0, true);
  assert.equal((await h.list())[0].status, 'pending');
  await h.emit('session_compact');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.input('Todo #1: token=PRIVATE_SENTINEL');
  await h.call({ command: check }, { output: 'Before replacement' });
  await assertNeedsReplacement(h);
  const text = 'Keep Send fully visible at 320px.';
  await h.input(text);
  await h.call({ action: 'update', id: 1, description: 'Support both orientations at 320px and 360px.' });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: check }, { output: 'Both widths passed' });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(1).instructions, [request, prior, text]);
  assert.ok(h.packet(1).evidence.some(e => e.output === 'Both widths passed'));
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assertPrivate(h);
});

test('REQ-AGENT-341 AC3: chat and subject edits cannot replace an image; changed criteria can', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await h.call({ ...create, subject: 'Phone: Layout (#2)' });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.input('', 'interactive', attachment);
  await h.call({ action: 'update', id: 1, subject: 'Phone: Layout' });
  for (const message of ['Status: is Todo #1 done?', 'Todo #1: place Send above the keyboard.']) {
    await h.input(message);
    await h.call({ command: check });
    await assertNeedsReplacement(h);
  }
  const revised = { ...criterion, edges: [...criterion.edges, 'Send above the open keyboard'] };
  const validation = { ...create.metadata.validation, criteria: [revised] };
  await h.call({ action: 'update', id: 1, metadata: { validation } });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).original.metadata.validation.criteria, [criterion]);
  assert.deepEqual(h.packet(0).criteria, [revised]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assertPrivate(h);
});

test('REQ-AGENT-341 AC3: replacing a captioned instruction clears only the edited task', async t => {
  const h = await fixture(t);
  await h.input(request);
  await h.input('Match the attached layout.', 'rpc', attachment);
  const { action, ...task } = create;
  await h.call({ action, tasks: [task, { ...task, subject: 'Keyboard access' }] });
  await h.control('resume');
  for (const id of [1, 2]) await h.call({ action: 'update', id, status: 'in_progress' });
  await h.emit('session_compact');
  await h.input('Still follow the screenshot.');
  await h.call({ command: check });
  await assertNeedsReplacement(h);
  const description = 'Place Send on the right, fully visible at 360px.';
  await h.call({ action: 'update', id: 1, description });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.equal(h.packet(0).candidate.after.description, description);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks.find(row => row.id === 1).validation, 'accepted');
  await assertNeedsReplacement(h, 2);
});

test('REQ-AGENT-341 AC3/6: a description edit can replace an image and cancel a live check without scripted chat', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  await tick();
  await h.input('', 'interactive', attachment);
  const description = 'Keep Send above the keyboard at 360px.';
  await amendChecking(h, { description });
  await h.settle(0, true);
  assert.equal((await h.list())[0].status, 'pending');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(1).instructions, [request]);
  assert.equal(h.packet(1).amendments.at(-1).description, description);
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assertPrivate(h);
});

test('REQ-AGENT-341 AC3/5: an SDK image hint cannot hide a correction or lend its task old proof', async t => {
  const h = await fixture(t);
  await h.prepare();
  const caption = 'Todo #1: use the screenshot.';
  await h.input(caption, 'rpc', attachment, { text: `${caption}\n\nImage could not be processed`, images: [] });
  await h.call({ action: 'update', id: 1, subject: 'Phone keyboard layout' });
  await h.call({ command: check }, { output: 'Before keyboard change' });
  await assertNeedsReplacement(h);
  const description = 'Keep Send above the keyboard at 360px.';
  await h.call({ action: 'update', id: 1, description });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).instructions, [request]);
  assert.equal(h.packet(0).candidate.after.description, description);
  assert.doesNotMatch(JSON.stringify(h.packet(0)), /Before keyboard change/);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assertPrivate(h);
});

test('REQ-AGENT-341 AC3: opt-in retains the full original request but status changes do not bind later chat', async t => {
  const h = await fixture(t);
  const exclusion = 'Offline-only.';
  await h.input(exclusion);
  await h.input(request);
  await h.call(create);
  await h.input('Todo #1: please change this.');
  await h.control('resume');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).instructions, [exclusion, request]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3: an unsafe correction cannot be silently omitted to let an older requirement pass', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.input('Different boundary: Authorization: Bearer SECRET_SENTINEL');
  await h.call({ action: 'update', id: 1, subject: 'Revised phone layout' });
  await h.call({ command: check });
  await assertNeedsReplacement(h);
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
  await h.call({ action: 'update', id: 1, description: 'Rejected change', addBlockedBy: [1] });
  await h.call({ action: 'update', id: 1, subject: create.subject, description: create.description,
    metadata: { ...create.metadata, approved: true }, owner: 'agent', activeForm: 'Checking the layout' });
  await h.call({ action: 'update', id: 1, status: 'pending' });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  assert.deepEqual(packet.instructions, [request]);
  assert.deepEqual(packet.amendments, []);
  assert.ok(packet.evidence.some(e => e.output === proof));
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

const keyboardValidation = { ...create.metadata.validation, criteria: [{ ...criterion, edges: [...criterion.edges, 'Tab order'] }] };
for (const [field, edit] of [
  ['subject', { subject: 'Keyboard access and focus order' }],
  ['description', { description: 'Keep Tab accessible.' }],
  ['validation', { metadata: { validation: keyboardValidation } }],
  ['add dependency', { addBlockedBy: [1] }],
  ['remove dependency', { removeBlockedBy: [1] }],
]) test(`REQ-AGENT-341 AC3: only the amended sibling receives pending evidence (${field})`, async t => {
  const h = await twoTasks(t);
  if (edit.removeBlockedBy) await h.call({ action: 'update', id: 2, addBlockedBy: [1] });
  const correction = 'Use the same focus order as Todo #1.';
  await h.input(correction);
  await h.call({ action: 'update', id: 2, ...edit });
  await h.emit('session_compact');
  for (const id of [1, 2]) {
    if (id === 2) await h.call({ action: 'update', id, status: 'in_progress' });
    await h.call({ command: check });
    await h.call({ ...done, id });
    await tick();
    assert.equal(h.states.at(-1).tasks.find(row => row.id === id)?.validation, 'checking');
    const packet = h.packet(id - 1);
    assert.deepEqual(packet.instructions, id === 1 ? [request] : [request, correction]);
    if (id === 2) {
      const amendment = packet.amendments.at(-1);
      assert.equal(amendment.id, 2);
      if (edit.addBlockedBy || edit.removeBlockedBy) {
        assert.deepEqual(amendment.blockedBy ?? [], edit.addBlockedBy ?? []);
        if (edit.addBlockedBy) assert.deepEqual(packet.dependencies.map(task => task.id), [1]);
      } else if (edit.metadata) assert.deepEqual(packet.criteria, keyboardValidation.criteria);
      else assert.equal(amendment[field], edit[field]);
    }
    await h.settle(id - 1, true);
    assert.equal(h.states.at(-1).tasks.find(row => row.id === id).validation, 'accepted');
  }
});

for (const state of ['accepted', 'checking', 'edited', 'unrelated']) {
  test(`REQ-AGENT-341 AC4: dependent review sees only prior acceptance of the exact prerequisite (${state})`, async t => {
    const h = await twoTasks(t);
    if (state !== 'unrelated') await h.call({ action: 'update', id: 2, addBlockedBy: [1] });
    await h.call({ command: check });
    await submit(h, 1);
    if (state !== 'checking') await h.settle(0, true);
    if (state === 'edited') await h.call({ action: 'update', id: 1, metadata: { accepted: true } });
    await start(h, 2);
    const packet = await submit(h, 2);
    if (state === 'checking') await h.settle(0, true);
    assert.deepEqual(packet.dependencies.map(task => [task.id, task.status]), state === 'unrelated' ? [] : [[1, 'completed']]);
    assert.deepEqual(packet.acceptedDependencyIds, state === 'accepted' ? [1] : []);
    await h.settle(1, true);
  });
}

async function amendBoth(h) {
  await h.call({ action: 'update', id: 1, description: 'Check portrait layout.' });
  await h.call({ action: 'update', id: 2, description: 'Check Tab order.' });
}

test('REQ-AGENT-341 AC3: same-turn edits share context across compaction without leaking later edits', async t => {
  const h = await twoTasks(t);
  const shared = 'Apply that correction too.';
  await h.input(shared);
  await amendBoth(h);
  await h.emit('session_compact');
  await h.emit('agent_settled');
  const later = 'And at 320px.';
  await h.input(later);
  await h.call({ action: 'update', id: 1, description: 'Check portrait layout at 320px.' });
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await h.call({ command: check });
  for (const id of [1, 2]) {
    await h.call({ ...done, id });
    await tick();
    const packet = h.packet(id - 1);
    assert.deepEqual(packet.instructions, id === 1 ? [request, shared, later] : [request, shared]);
    assert.deepEqual(packet.contextual, [1]);
    assert.deepEqual(packet.amendments.map(row => row.description), id === 1
      ? ['Check portrait layout.', 'Check portrait layout at 320px.'] : ['Check Tab order.']);
    await h.settle(id - 1, true);
  }
});

for (const bound of [false, true]) test(`REQ-AGENT-341 AC3: paused correction targets only its pending sibling (bound=${bound})`, async t => {
  const h = await fixture(t);
  if (bound) await h.control('resume');
  await h.input(request);
  const { action, ...a } = create;
  await h.call({ action, tasks: [a, { ...a, subject: 'Keyboard access' }] });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.control('pause');
  const correction = 'Preserve Tab order.';
  await h.input(correction);
  await h.input('Todo #1: SYNTHETIC_MAINTENANCE', 'extension');
  await h.call({ action: 'update', id: 2, description: 'Preserve keyboard focus order.' });
  await h.input('UNRELATED_CHAT');
  await h.emit('session_compact');
  assert.equal(h.states.at(-1).state, 'paused');
  assert.deepEqual(h.requests, []);
  await h.control('resume');
  await h.control('pause');
  await h.control('resume');
  for (const id of [1, 2]) {
    if (id === 2) await h.call({ action: 'update', id, status: 'in_progress' });
    await h.call({ command: check });
    await h.call({ ...done, id });
    await tick();
    assert.deepEqual(h.packet(id - 1).instructions, id === 1 ? [request] : [request, correction]);
    await h.settle(id - 1, true);
  }
});

test('REQ-AGENT-341 AC3: a paused mixed correction remains contextual after resume', async t => {
  const h = await twoTasks(t);
  await h.control('pause');
  await h.input('Phone layout: portrait, Keyboard access: Tab');
  await amendBoth(h);
  await h.control('resume');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).contextual, [1]);
  await h.settle(0, true);
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await h.call({ command: check });
  await h.call({ ...done, id: 2 });
  await tick();
  assert.deepEqual(h.packet(1).instructions, [request, 'Phone layout: portrait, Keyboard access: Tab']);
  assert.deepEqual(h.packet(1).contextual, [1]);
  await h.settle(1, true);
});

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
  await h.call({ action: 'update', id: 1, description: correction });
  assert.equal(h.requests[0].options.signal.aborted, false);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks.find(row => row.id === 2).validation, 'accepted');
  assert.equal((await h.list())[1].status, 'completed');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(1).instructions, [request, correction]);
  await h.settle(1, true);
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-341 AC3: separate turns bind distinct evidence even with duplicate subjects', async t => {
  const h = await twoTasks(t, create.subject);
  const corrections = ['Make the first narrower.', 'Keep keyboard navigation on the other.'];
  for (const id of [1, 2]) {
    await h.input(corrections[id - 1]);
    await h.call({ action: 'update', id, description: id === 1 ? 'Check narrow screens.' : 'Check keyboard access.' });
    await h.emit('agent_settled');
  }
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await h.call({ command: check });
  for (const id of [1, 2]) {
    await h.call({ ...done, id });
    await tick();
    assert.deepEqual(h.packet(id - 1).instructions, [request, corrections[id - 1]]);
    await h.settle(id - 1, true);
  }
});

for (const paused of [false, true]) test(`REQ-AGENT-341 AC3: shared evidence stays with the two edited tasks (paused=${paused})`, async t => {
  const h = await twoTasks(t);
  await h.call({ ...create, subject: 'Navigation' });
  if (paused) await h.control('pause');
  const correction = 'Retain keyboard access like #3.';
  await h.input(correction);
  await amendBoth(h);
  if (paused) await h.control('resume');
  await h.call({ action: 'update', id: 3, status: 'in_progress' });
  await h.call({ command: check });
  await h.call({ ...done, id: 3 });
  await tick();
  assert.deepEqual(h.packet(0).instructions, [request]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks.find(row => row.id === 3).validation, 'accepted');
  for (const id of [1, 2]) {
    if (id === 2) await h.call({ action: 'update', id, status: 'in_progress' });
    await h.call({ command: check });
    await h.call({ ...done, id });
    await tick();
    assert.deepEqual(h.packet(id).instructions, [request, correction]);
    assert.deepEqual(h.packet(id).contextual, [1]);
    await h.settle(id, true);
    assert.equal(h.states.at(-1).tasks.find(row => row.id === id).validation, 'accepted');
  }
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
  await h.call({ action: 'update', id: 1, ...edit });
  await h.call({ ...done, id: 2 });
  await tick();
  assert.deepEqual(h.packet(0).instructions, [request]);
  assert.ok(h.packet(0).evidence.some(e => e.output === 'Before amendment'));
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks.find(row => row.id === 2).validation, 'accepted');
  await h.call(done);
  await tick();
  if (h.requests.length > 1) {
    assert.deepEqual(h.packet(1).instructions, [request, correction]);
    assert.ok(!h.packet(1).evidence.some(e => e.kind === 'receipt'));
    await h.settle(1, true);
  }
  assert.notEqual((await h.list())[0].status, 'completed', 'old proof cannot support the new obligation');
  assert.match(h.states.at(-1).tasks.find(row => row.id === 1).reason, /rerun|proof|check/i);
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check }, { output: 'After amendment' });
  await h.call(done);
  await tick();
  const retry = h.requests.length - 1;
  assert.deepEqual(h.packet(retry).instructions, [request, correction]);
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
  assert.deepEqual(h.packet(1).instructions, [request]);
  await h.settle(1, true);
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(2).instructions, [request, correction]);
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
  await h.call({ action: 'update', id: 1, status: 'pending', description });
  assert.equal(h.gate().waiting(), false);
  await h.jobs[0]();
  await h.emit('agent_settled');
  const [task] = await h.list();
  assert.equal(task.status, 'pending');
  assert.equal(task.description, description);
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-347 AC2: first opt-in isolates new work on a populated branch', async t => {
  const h = await fixture(t);
  await h.input('Preserve the draft.');
  await h.input(request);
  await h.call(create);
  await h.input('Unrelated paused private note.');
  await decide(h, ['Private pre-opt-in question?', 'Not for validation']);
  await h.input('Keep the editor keyboard accessible.');
  await h.control('resume');
  await decide(h, keyboard);
  await h.call({ ...create, subject: 'Editor navigation' });
  await h.emit('session_compact');
  await h.call(edit(2, 'Keep Tab within the editor.'));
  await start(h, 2);
  const current = await submit(h, 2);
  assert.deepEqual(current.instructions, ['Keep the editor keyboard accessible.']);
  assert.deepEqual(current.decisions, [{ question: keyboard[0], answer: 'Tab', automatic: true, after: 1 }]);
  await h.settle(0, true);
  await start(h, 1);
  const original = await submit(h, 1);
  assert.deepEqual(original.instructions, ['Preserve the draft.', request]);
  assert.deepEqual(original.decisions, []);
  assert.doesNotMatch(JSON.stringify([h.requests.map(r => r.context), h.manager.getBranch().filter(e => e.type === 'custom')]),
    /Unrelated paused private note|Private pre-opt-in question|Not for validation/);
  await h.settle(1, true);
});

test('REQ-AGENT-347 AC2: first opt-in preserves pending corrections to an existing Todo', async t => {
  const h = await fixture(t);
  await h.input(request);
  await h.call(create);
  await h.input('Match the attached layout.', 'rpc', attachment);
  const correction = 'Keep keyboard navigation too.';
  await h.input(correction);
  await h.control('resume');
  await h.call({ action: 'update', id: 1, subject: 'Phone controls' });
  await start(h, 1);
  await assertNeedsReplacement(h);
  await h.emit('session_compact');
  await h.call(edit(1, 'Keep Send above the keyboard with Tab access.'));
  await h.call({ command: check });
  const packet = await submit(h, 1);
  assert.deepEqual(packet.instructions, [request, correction]);
  assert.equal(packet.amendments.at(-1).description, 'Keep Send above the keyboard with Tab access.');
  assertPrivate(h);
  await h.settle(0, true);
});

test('REQ-AGENT-347 AC2: paused choices stay ordered and local to the amended Todo', async t => {
  const h = await twoTasks(t);
  await decide(h, domain);
  await h.control('pause');
  await h.emit('session_compact');
  await h.input('Check keyboard navigation.');
  await decide(h, keyboard);
  await h.call(edit(2, 'Use Tab on gallery.example.'));
  await h.call({ action: 'create', subject: 'Unchecked while paused' });
  await h.call({ ...done, id: 3 });
  assert.equal((await h.list())[2].status, 'completed');
  assert.equal(h.requests.length, 0);
  await h.control('resume');
  await start(h, 2);
  const updated = await submit(h, 2);
  assert.deepEqual(updated.decisions, [
    { question: domain[0], answer: domain[1], automatic: true, after: 1 },
    { question: keyboard[0], answer: 'Tab', automatic: true, after: 2 },
  ]);
  await h.settle(0, true);
  await h.call({ command: check });
  const sibling = await submit(h, 1);
  assert.deepEqual(sibling.instructions, [request]);
  assert.deepEqual(sibling.decisions, []);
  await h.settle(1, true);
});

test('REQ-AGENT-347 AC3: unsafe paused answers require repair without retaining private text', async t => {
  const h = await twoTasks(t);
  await h.control('pause');
  await decide(h, ['Private question?', 'token=PRIVATE_SENTINEL']);
  await h.call({ action: 'update', id: 1, subject: 'Phone controls' });
  await h.control('resume');
  await h.call({ command: check });
  await assertNeedsReplacement(h);
  await h.call(edit(1, 'Use only public example data.'));
  await h.call({ command: check });
  assert.deepEqual((await submit(h, 1)).decisions, []);
  await h.settle(0, true);
  assertPrivate(h);
  assert.doesNotMatch(JSON.stringify(h.manager.getBranch()), /Private question/);
});

test('REQ-AGENT-347 AC4: restoring an old edge or criterion is not a repair', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input('', 'interactive', attachment);
  const criteria = items => ({ validation: { ...create.metadata.validation, criteria: items } });
  const extra = { ...criterion, id: 'M2', requirement: 'Preserve keyboard navigation', edges: ['Tab order'] };
  await h.call({ ...create, metadata: criteria([criterion, extra]) });
  await start(h, 1);
  for (const items of [[{ ...criterion, edges: [] }], [criterion], [criterion, extra],
    [criterion, { ...extra, id: 'M3', requirement: 'Preserve  keyboard\nnavigation', edges: ['Tab  order'] }]]) {
    await h.call({ action: 'update', id: 1, metadata: criteria(items) });
    await h.call({ command: check });
    await assertNeedsReplacement(h);
  }
  await h.call(edit(1, 'No  desktop\nchanges'));
  await h.call({ command: check });
  await assertNeedsReplacement(h);
  const text = 'No desktop changes.\nKeep Send visible during rotation.';
  await h.call(edit(1, text));
  await h.call({ command: check });
  const packet = await submit(h, 1);
  assert.equal(packet.candidate.after.description, text);
  assert.deepEqual(packet.instructions, []);
  assertPrivate(h);
  await h.settle(0, false);
});

for (const target of ['description', 'criterion']) test(`REQ-AGENT-347 AC4: copying an earlier obligation into a ${target} cannot repair withheld input`, async t => {
  const h = await fixture(t);
  await h.prepare();
  const previous = 'Preserve the draft';
  const criteria = item => ({ metadata: { validation: { ...create.metadata.validation, criteria: [criterion, item] } } });
  const extra = { ...criterion, id: 'M2', requirement: previous, edges: [] };
  const update = fields => h.call({ action: 'update', id: 1, ...fields });
  await update(target === 'description' ? criteria(extra) : { description: previous });
  await update({ description: create.description, metadata: create.metadata });
  await h.input('', 'interactive', attachment);
  const copy = 'Preserve  the\ndraft';
  await update(target === 'description' ? { description: copy } : criteria({ ...extra, requirement: copy }));
  await h.call({ command: check });
  await assertNeedsReplacement(h);
  await update(criteria({ ...extra, id: 'M3', requirement: 'Save the draft before rotation' }));
  await h.call({ command: check });
  const packet = await submit(h, 1);
  assert.equal(packet.criteria.at(-1).requirement, 'Save the draft before rotation');
  assert.deepEqual(packet.instructions, [request]);
  assertPrivate(h);
  h.requests[0].finish(JSON.stringify({ attempt: packet.attempt, findings: packet.criteria.map(({ id }) => ({
    id, verdict: 'SATISFIED', reason: 'Verified against the result', evidence: packet.evidence.map(e => e.id),
  })) }));
  await tick();
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});
