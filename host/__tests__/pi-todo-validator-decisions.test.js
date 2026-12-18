import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { check, create, done, fixture, request } from '../__fixtures__/pi-todo-validator.mjs';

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

test('REQ-AGENT-341 AC3/6: scoped answers preserve sibling proof and running checks', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ ...create, subject: 'Keyboard access' });
  await h.call({ ...create, subject: 'Navigation' });
  await start(h, 2);
  await start(h, 3);
  await submit(h, 3);
  await decide(h, phone);
  await h.settle(0, true);
  assert.equal((await h.list())[2].status, 'completed');
  const sibling = await submit(h, 2);
  assert.deepEqual(sibling.decisions, []);
  assert.ok(sibling.evidence.some(e => e.kind === 'receipt' && e.command === check));
  await h.settle(1, true);
  await h.call({ command: check });
  const changed = await submit(h, 1);
  assert.deepEqual(changed.decisions.map(d => d.answer), ['360px']);
  await h.settle(2, true);
});

test('REQ-AGENT-341 AC3: mixed questionnaire choices follow their individual scopes', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ ...create, subject: 'Keyboard access' });
  await decide(h, phone, keyboard, domain);
  for (const id of [1, 2]) {
    await start(h, id);
    const packet = await submit(h, id);
    assert.deepEqual(packet.decisions.map(d => d.answer), [id === 1 ? '360px' : 'Tab', domain[1]]);
    await h.settle(id - 1, true);
  }
});

test('REQ-AGENT-341 AC3: pre-creation choices survive follow-ups but not a new task request', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input('Unrelated prior request');
  await h.input(request);
  await decide(h, domain);
  await h.input('Any news?');
  await h.input('Also check landscape.');
  await h.emit('session_compact');
  await h.call(create);
  await start(h, 1);
  const packet = await submit(h, 1);
  assert.deepEqual(packet.instructions, [request, 'Any news?', 'Also check landscape.']);
  assert.deepEqual(packet.decisions, [{ question: domain[0], answer: domain[1], automatic: true, after: 1 }]);
  await h.settle(0, true);
  await h.input('Separate request');
  await h.call(create);
  await start(h, 2);
  const next = await submit(h, 2);
  assert.deepEqual(next.instructions, ['Separate request']);
  assert.deepEqual(next.decisions, []);
  await h.settle(1, true);
});

test('REQ-AGENT-341 AC3: unsafe pre-creation answers block only their target until safe clarification', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await decide(h, [phone[0], 'token=PRIVATE_SENTINEL'], keyboard);
  await h.input('Go ahead.');
  const { action, ...task } = create;
  await h.call({ action, tasks: [task, { ...task, subject: 'Keyboard access' }] });
  await start(h, 1);
  await h.call(done);
  assert.equal(h.requests.length, 0);
  assert.match(h.states.at(-1).tasks[0].reason, /restate/i);
  await start(h, 2);
  const sibling = await submit(h, 2);
  assert.deepEqual(sibling.decisions.map(d => d.answer), ['Tab']);
  await h.settle(0, true);
  await decide(h, ['Todo #1: which domain?', domain[1]]);
  await h.call(done);
  assert.equal(h.requests.length, 1, 'another answer does not clear unsafe input');
  const safe = 'Todo #1: use 360px.';
  await h.input(safe);
  await h.call({ command: check });
  const packet = await submit(h, 1);
  assert.equal(packet.instructions[0], request);
  assert.equal(packet.instructions.at(-1), safe);
  assert.deepEqual(packet.decisions.map(d => d.answer), [domain[1]]);
  await h.settle(1, true);
  assert.doesNotMatch(JSON.stringify([h.manager.getBranch(), h.requests.map(r => r.context)]), /PRIVATE_SENTINEL/);
});

test('REQ-AGENT-341 AC3: successive creates from one request retain their applicable choices', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await decide(h, domain, ['Todo #2: which key?', 'token=PRIVATE_SENTINEL']);
  await h.call(create);
  await h.call({ ...create, subject: 'Keyboard access' });
  await start(h, 1);
  const first = await submit(h, 1);
  assert.deepEqual(first.decisions.map(d => d.answer), [domain[1]]);
  await h.settle(0, true);
  await start(h, 2);
  await h.call({ ...done, id: 2 });
  assert.equal(h.requests.length, 1);
  await h.input('Keyboard access: preserve Tab.');
  await h.call({ command: check });
  const second = await submit(h, 2);
  assert.deepEqual(second.decisions.map(d => d.answer), [domain[1]]);
  await h.settle(1, true);
});
