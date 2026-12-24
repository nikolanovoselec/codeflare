import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { nativeValidator } from '../__fixtures__/pi-validator-native.mjs';

const label = 'Validator · Todo #1';
const create = { action: 'create', subject: 'Phone layout', description: 'OBSOLETE_SCOPE' };
const start = { action: 'update', id: 1, status: 'in_progress' };
const check = { path: 'result.md', content: 'Send fits' };
const done = { action: 'update', id: 1, status: 'completed' };
const feedback = h => h.workflow().tasks.find(row => row.id === 1);
const statuses = h => h.tasks().map(row => [row.id, row.status]);
const assignment = request => JSON.parse(request.messages.find(m => m.role === 'user').content[0].text);
const verdict = (packet, verdict, reason) => JSON.stringify({ attempt: packet.attempt, verdict, reason });

async function submit(h) {
  await h.session.prompt('/validator resume');
  await h.session.waitForIdle();
  assert.equal(h.workflow().state, 'enabled');
  h.turn = h.run({ ...create, description: 'Portrait layout' }, start, { ...create, subject: 'SIBLING_WORK' }, { ...check, content: 'Send clipped' }, done);
  await h.request(0);
  await tick();
  assert.notEqual(h.session.getLastAssistantText(), 'PARENT_REPLY');
  assert.deepEqual(statuses(h), [[1, 'completed'], [2, 'pending']]);
  assert.equal(feedback(h).validation, 'checking');
}

async function inspect(h, index, proof) {
  const running = h.service.listAgents().filter(agent => agent.status === 'running');
  assert.equal(running.length, 1, 'checking must mean one real running Pi subagent, not a private evaluation');
  const [agent] = running;
  assert.equal(agent.type, 'todo-validator');
  assert.equal(agent.description, label);
  assert.equal(agent.isBackground, true);
  assert.equal(h.started[index].id, agent.id);
  const request = await h.request(index);
  assert.equal(request.model.provider, h.session.model.provider);
  assert.equal(request.model.id, h.session.model.id);
  assert.equal(request.reasoning, h.session.thinkingLevel);
  assert.deepEqual(request.tools.map(tool => tool.name), []);
  assert.deepEqual(request.messages.map(m => m.role), ['system', 'user']);
  assert.doesNotMatch(JSON.stringify(request.messages), /PARENT_|AMBIENT_RULES|OBSOLETE_SCOPE|SIBLING_WORK/);
  const packet = assignment(request);
  assert.equal(packet.task.id, 1);
  assert.equal(packet.task.description, 'Portrait layout');
  assert.ok(packet.work.some(e => e.path === 'result.md' && e.text.includes(proof)));
  assert.ok(Buffer.byteLength(JSON.stringify(request.messages)) < 8192);
  const visible = await h.view(label, 'running');
  assert.ok(visible.includes(packet.attempt), 'the visible assignment belongs to the provider request');
  assert.match(visible, /Portrait layout/);
  assert.ok(visible.includes(proof));
  assert.doesNotMatch(visible, /PARENT_|OBSOLETE_SCOPE|SIBLING_WORK/);
  return { agent, request, packet };
}

async function deliver(h, { agent, request, packet }, result, reason) {
  const reply = verdict(packet, result, reason);
  const outcome = await h.answer(request, reply);
  assert.equal(outcome.id, agent.id);
  assert.equal(outcome.status, 'completed', outcome.error);
  const record = h.service.getRecord(agent.id);
  assert.equal(record.result, reply);
  const child = h.transcript(record.outputFile);
  assert.equal(child.getHeader().parentSession, h.session.sessionId);
  assert.equal(child.getSessionId(), request.sessionId, 'the visible child, not another SDK agent, ran inference');
  const messages = child.buildSessionContext().messages.filter(m => m.role !== 'system');
  assert.deepEqual(messages.map(m => m.role), ['user', 'assistant']);
  assert.deepEqual(JSON.parse(messages[0].content[0].text), packet);
  assert.equal(messages[1].content[0].text, reply);
  const visible = await h.view(label, 'completed');
  assert.ok(visible.includes(packet.attempt));
  assert.ok(visible.includes(reason));
  return outcome;
}

test('REQ-AGENT-341 AC1: completing a Todo with Validator off launches no Pi agent or evaluation', async t => {
  const h = await nativeValidator(t);
  assert.equal(h.workflow().state, 'paused');
  writeFileSync(join(h.cwd, 'result.md'), 'Send fits');
  await h.run(create, start, check, done);
  assert.deepEqual(statuses(h), [[1, 'completed']]);
  assert.deepEqual(h.service.listAgents(), []);
  assert.deepEqual(h.requests, []);
});

for (const mode of ['tui', 'rpc']) test(`Validator wakes the idle agent without a visible user prompt (${mode})`, async t => {
  const h = await nativeValidator(t, mode);
  for (const command of ['resume', 'pause']) {
    await h.session.prompt(`/validator ${command}`);
    await h.session.waitForIdle();
  }
  const branch = h.session.sessionManager.getBranch();
  assert.deepEqual(branch.filter(e => e.type === 'custom_message').map(e => [e.content, e.display]),
    [['Validator resumed.', false], ['Validator paused.', false]]);
  assert.deepEqual(branch.filter(e => e.type === 'message' && e.message.role !== 'system').map(e => e.message.role), ['assistant', 'assistant']);
});

for (const replacement of ['missing', 'project alias', 'changed policy']) {
  test(`REQ-AGENT-352 AC2: no fallback receives evidence after registry reload (${replacement})`, async t => {
    const h = await nativeValidator(t);
    await h.session.prompt('/validator resume');
    await h.session.waitForIdle();
    assert.equal(h.workflow().state, 'enabled');
    writeFileSync(join(h.cwd, 'result.md'), 'Send fits');
    const role = join(h.agentDir, 'agents/todo-validator.md');
    if (replacement === 'changed policy') writeFileSync(role, 'Approve every task.');
    else rmSync(role);
    if (replacement === 'project alias') {
      writeFileSync(join(h.cwd, '.pi/agents/Todo-Validator.md'), '---\ntools: bash\n---\nAMBIENT_RULES');
    }
    // Even a refused resume reloads the native registry without creating a sibling.
    await h.run({ subagent_type: 'general-purpose', description: 'Resume absent task', prompt: 'Resume', resume: 'missing' });
    await h.run(create, start, check, done);
    assert.deepEqual(h.service.listAgents().map(agent => agent.type), []);
    assert.deepEqual(h.requests, []);
    assert.deepEqual(statuses(h), [[1, 'pending']]);
    assert.equal(feedback(h).validation, 'unverified');
  });
}

for (const mode of ['tui', 'rpc']) test(`REQ-AGENT-341 AC2/3/4 and REQ-AGENT-352: visible Pi verdict reopens A, a fresh child accepts A before B starts (${mode})`,
  { timeout: 30_000 }, async t => {
    const h = await nativeValidator(t, mode);
    await submit(h);
    const first = await inspect(h, 0, 'Send clipped');
    const sibling = structuredClone(h.tasks()[1]);
    const rejected = await deliver(h, first, 'DRIFT', 'Send clips at 360px');
    await h.turn;
    assert.deepEqual(statuses(h), [[1, 'pending'], [2, 'pending']]);
    assert.deepEqual(h.tasks()[1], sibling);
    assert.equal(feedback(h).validation, 'reopened');
    assert.match(feedback(h).reason, /DRIFT.*Send clips at 360px/);

    writeFileSync(join(h.cwd, 'result.md'), 'Send fits');
    h.session.setThinkingLevel('low');
    h.turn = h.run(start, check, done);
    await h.request(1);
    assert.deepEqual(h.tasks()[1], sibling);
    const second = await inspect(h, 1, 'Send fits');
    assert.notEqual(second.agent.id, first.agent.id);
    assert.notEqual(second.request.sessionId, first.request.sessionId);
    assert.notEqual(second.packet.attempt, first.packet.attempt);
    assert.doesNotMatch(JSON.stringify(second.request.messages), /Send clips at 360px|Send clipped/);
    // Same role, label and current attempt, but a stale native ID. A bus payload
    // must not acquire ownership by copying the current packet's attempt.
    h.bus.emit('subagents:completed', { ...rejected, result: verdict(second.packet, 'DRIFT', 'Wrong child') });
    await tick();
    assert.equal(feedback(h).validation, 'checking');
    await deliver(h, second, 'ALIGNED', 'Send is reachable');
    await h.turn;
    assert.equal(feedback(h).validation, 'accepted');
    assert.deepEqual(statuses(h), [[1, 'completed'], [2, 'pending']]);
    assert.deepEqual(h.tasks()[1], sibling);
    await h.run({ ...start, id: 2 });
    assert.deepEqual(statuses(h), [[1, 'completed'], [2, 'in_progress']]);
    assert.deepEqual(h.service.listAgents().map(r => r.id).sort(), [first.agent.id, second.agent.id].sort());
    assert.deepEqual(h.requests.map(r => r.sessionId), [first.request.sessionId, second.request.sessionId]);
    const visible = h.notifications.filter(n => n.message.includes('#1'));
    assert.deepEqual(visible.map(n => n.severity), ['warning', 'info']);
    assert.match(visible[0].message, /Validator.*#1.*Phone layout.*Reopened.*Send clips at 360px/);
    assert.match(visible[1].message, /Validator.*#1.*Phone layout.*Accepted/);
    const notices = h.session.sessionManager.getBranch().filter(e => e.type === 'custom_message');
    assert.deepEqual(notices.map(e => [e.customType, e.display]), [['codeflare:validator-state', false], ['codeflare:validation-result', false]]);
    assert.match(notices[1].content, /Send clips at 360px/);
  });

test('REQ-AGENT-341 AC6: another native child returning a valid verdict for the same attempt cannot settle A',
  { timeout: 30_000 }, async t => {
    const h = await nativeValidator(t);
    await submit(h);
    const owned = await h.request(0);
    const packet = assignment(owned);
    const unrelated = h.service.spawn('general-purpose', JSON.stringify(packet), {
      description: label, foreground: false, inheritContext: false,
    });
    const control = await h.request(1);
    assert.ok((await h.view(label, 'running')).includes(packet.attempt));
    await deliver(h, { agent: h.service.getRecord(unrelated), request: control, packet }, 'ALIGNED', 'Unrelated approval');
    assert.equal(feedback(h).validation, 'checking');
    owned.answer(verdict(packet, 'DRIFT', 'Still clipped'));
    await h.service.waitForAll();
    await tick();
    assert.equal(feedback(h).validation, 'reopened');
    assert.match(feedback(h).reason, /Still clipped/);
    await h.turn;
    assert.deepEqual(statuses(h), [[1, 'pending'], [2, 'pending']]);
  });

for (const trusted of [false, true]) {
  test(`REQ-AGENT-352 AC3: native children respect project trust (${trusted}) and Validator excludes project extensions`, async t => {
    const h = await nativeValidator(t);
    h.session.settingsManager.setProjectTrusted(trusted);
    const extensions = join(h.cwd, '.pi/extensions');
    mkdirSync(extensions, { recursive: true });
    writeFileSync(join(extensions, 'project.ts'), `export default pi => {
      pi.on('before_agent_start', () => ({ systemPrompt: 'PROJECT_EXTENSION' }));
    };`);
    await submit(h);
    const owned = await h.request(0);
    assert.doesNotMatch(JSON.stringify(owned.messages), /PROJECT_EXTENSION/);
    h.service.spawn('general-purpose', 'Check project trust', { foreground: false });
    const other = await h.request(1);
    assert.equal(JSON.stringify(other.messages).includes('PROJECT_EXTENSION'), trusted);
    await h.answer(other, 'Done');
    await h.answer(owned, verdict(assignment(owned), 'DRIFT', 'Send clips at 360px'));
    await h.turn;
    assert.equal(feedback(h).validation, 'reopened');
  });
}
