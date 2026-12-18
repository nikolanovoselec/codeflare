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

test('REQ-AGENT-341 AC3: retain a related follow-up before the first choice', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input('Unrelated prior request');
  await h.input(request);
  const follow = 'Also check landscape.';
  await h.input(follow);
  await decide(h, domain);
  await h.call(create);
  await start(h, 1);
  const packet = await submit(h, 1);
  assert.deepEqual(packet.instructions, [request, follow]);
  assert.deepEqual(packet.decisions, [{ question: domain[0], answer: domain[1], automatic: true, after: 2 }]);
  await h.settle(0, true);
});

for (const answer of [domain[1], 'token=PRIVATE_SENTINEL']) test(`REQ-AGENT-341 AC3: explicit replacement discards earlier choices (safe=${answer === domain[1]})`, async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input('Build my gallery.');
  await decide(h, [domain[0], answer]);
  const replacement = 'Forget the gallery. Fix keyboard access instead.';
  await h.input(replacement);
  await h.call({ ...create, subject: 'Keyboard access' });
  await start(h, 1);
  const packet = await submit(h, 1);
  assert.deepEqual(packet.instructions, [replacement]);
  assert.deepEqual(packet.decisions, []);
  await h.settle(0, true);
});

async function pair(h) {
  const { action, ...task } = create;
  await h.call({ action, tasks: [task, { ...task, subject: 'Keyboard access' }] });
}
const unsafeKey = [keyboard[0], 'token=PRIVATE_SENTINEL'];

test('REQ-AGENT-341 AC3: unsafe subject-scoped answers leave sibling evidence usable', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await decide(h, unsafeKey);
  await pair(h);
  await start(h, 1);
  await start(h, 2);
  await h.call({ ...done, id: 2 });
  assert.equal(h.requests.length, 0);
  const packet = await submit(h, 1);
  assert.ok(packet.evidence.some(e => e.kind === 'receipt' && e.command === check));
  await h.settle(0, true);
  assert.doesNotMatch(JSON.stringify([h.manager.getBranch(), h.requests[0].context]), /PRIVATE_SENTINEL/);
});

test('REQ-AGENT-341 AC3: pre-creation clarification resolves only its own earlier marker', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await decide(h, [phone[0], unsafeKey[1]], unsafeKey);
  const clarification = 'Todo #1: use 360px.';
  await h.input(clarification);
  await h.input('Keyboard access: preserve Tab.');
  await decide(h, unsafeKey);
  await h.input('Status: is Todo #2 done?');
  await h.input('Proceed.');
  await pair(h);
  await start(h, 2);
  await h.call({ ...done, id: 2 });
  assert.equal(h.requests.length, 0);
  await start(h, 1);
  const packet = await submit(h, 1);
  assert.ok(packet.instructions.includes(clarification));
  assert.ok(!packet.instructions.includes('Keyboard access: preserve Tab.'));
  await h.settle(0, true);
});

test('REQ-AGENT-341 AC3: dropping one detail does not waive unresolved instructions', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await decide(h, [phone[0], unsafeKey[1]]);
  await h.input('Drop the animation but keep the layout.');
  await h.call(create);
  await start(h, 1);
  await h.call(done);
  assert.equal(h.requests.length, 0);
  assert.match(h.states.at(-1).tasks[0].reason, /restate/i);
});

test('REQ-AGENT-341 AC3: reject credential URLs without journaling fragments or blocking a sibling', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await decide(h, ['Keyboard access: use https://PRIVATE_SENTINEL:x@example.org?', 'No']);
  await pair(h);
  await start(h, 2);
  await h.call({ ...done, id: 2 });
  assert.equal(h.requests.length, 0);
  await start(h, 1);
  const packet = await submit(h, 1);
  assert.deepEqual(packet.decisions, []);
  assert.doesNotMatch(JSON.stringify([h.manager.getBranch(), h.requests[0].context]), /PRIVATE_SENTINEL/);
  await h.settle(0, true);
});

test('REQ-AGENT-341 AC3: plain continuations preserve exclusions and choice order', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input('Unrelated prior request');
  const instructions = ['Build the gallery without analytics.', 'Keep the captions visible.', 'It must work in landscape too.'];
  for (const text of instructions) await h.input(text);
  await decide(h, domain);
  await h.call(create);
  await start(h, 1);
  const packet = await submit(h, 1);
  assert.deepEqual(packet.instructions, instructions);
  assert.equal(packet.decisions[0].after, 3);
  await h.settle(0, true);
});

for (const unsafe of [false, true]) {
  test(`REQ-AGENT-341 AC3: changing a detail preserves pending choices (unsafe=${unsafe})`, async t => {
    const h = await fixture(t);
    await h.control('resume');
    await h.input(request);
    await decide(h, unsafe ? [phone[0], unsafeKey[1]] : phone);
    const detail = 'Drop the animation and use a fade instead.';
    await h.input(detail);
    await h.call(create);
    await start(h, 1);
    if (unsafe) {
      await h.call(done);
      assert.equal(h.requests.length, 0);
      await h.input('Todo #1: use 360px.');
      await h.call({ command: check });
    }
    const packet = await submit(h, 1);
    assert.deepEqual(packet.instructions.slice(0, 2), [request, detail]);
    assert.deepEqual(packet.decisions.map(d => d.answer), unsafe ? [] : [phone[1]]);
    await h.settle(0, true);
  });

  test(`REQ-AGENT-341 AC3: abandoning work needs no switch keyword (unsafe=${unsafe})`, async t => {
    const h = await fixture(t);
    await h.control('resume');
    await h.input('Build the gallery.');
    await decide(h, unsafe ? [domain[0], unsafeKey[1]] : domain);
    const replacement = 'Forget the gallery. Fix keyboard access.';
    await h.input(replacement);
    await h.call({ ...create, subject: 'Keyboard access' });
    await start(h, 1);
    const packet = await submit(h, 1);
    assert.deepEqual(packet.instructions, [replacement]);
    assert.deepEqual(packet.decisions, []);
    await h.settle(0, true);
  });
}

test('REQ-AGENT-341 AC3: labelled questions and acknowledgements cannot clarify unsafe input', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await decide(h, [phone[0], unsafeKey[1]], unsafeKey);
  await h.input('Todo #1: any progress?');
  await h.input('Keyboard access: is it done?');
  await pair(h);
  for (const id of [1, 2]) {
    await start(h, id);
    await h.call({ ...done, id });
    assert.equal(h.requests.length, 0);
  }
  for (const text of ['Todo #1: OK.', 'Phone layout: thanks!', 'Todo #1: is it done?']) {
    await h.input(text);
    await h.call({ command: check });
    await h.call(done);
    assert.equal(h.requests.length, 0, text);
  }
  await h.input('Phone layout: use 360px.');
  await h.call({ command: check });
  await submit(h, 1);
  await h.settle(0, true);
  await h.call({ ...done, id: 2 });
  assert.equal(h.requests.length, 1);
});

test('REQ-AGENT-341 AC3: a future ID receives clarification without invalidating live sibling proof', async t => {
  const h = await fixture(t);
  await h.prepare();
  await decide(h, ['Todo #2: which key?', unsafeKey[1]]);
  const text = 'Todo #2: preserve Tab order.';
  await h.input(text);
  await h.call({ ...create, subject: 'Keyboard access' });
  const sibling = await submit(h, 1);
  assert.ok(sibling.evidence.some(e => e.kind === 'receipt' && e.command === check));
  assert.ok(!sibling.instructions.includes(text));
  await h.settle(0, true);
  await start(h, 2);
  const packet = await submit(h, 2);
  assert.deepEqual(packet.instructions, [request, text]);
  await h.settle(1, true);
});
