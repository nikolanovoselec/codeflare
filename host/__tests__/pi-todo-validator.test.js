import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { check, create, criterion, done, fixture, proof, queueKey, request } from '../__fixtures__/pi-todo-validator.mjs';

test('REQ-AGENT-341 AC3/5: a check covers only the selected passages frozen at submission', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  const plan = (fit, other) => writeFileSync(join(h.cwd, 'plan.md'), `## Fit\n${fit}\n## Other\n${other}`);
  plan('Portrait', 'First');
  const sections = [{ path: 'plan.md', heading: 'Fit' }];
  await h.call({ ...create, metadata: { validation: { ...create.metadata.validation, sections } } });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check }, { output: 'Only portrait passed' });
  plan('Portrait and landscape', 'First');
  await h.call(done);
  await tick();
  if (h.requests.length) {
    assert.ok(!h.packet(0).evidence.some(e => e.kind === 'receipt'));
    await h.settle(0, true);
  }
  assert.notEqual((await h.list())[0].status, 'completed');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check }, { output: 'Both orientations passed' });
  plan('Portrait and landscape', 'Unrelated change');
  await h.call(done);
  await tick();
  const i = h.requests.length - 1;
  assert.ok(h.packet(i).evidence.some(e => e.text?.includes('Portrait and landscape')));
  assert.ok(h.packet(i).evidence.some(e => e.output === 'Both orientations passed'));
  assert.doesNotMatch(JSON.stringify(h.packet(i)), /Unrelated change|Only portrait passed/);
  await h.settle(i, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

for (const mode of ['default', 'advanced']) test(`REQ-AGENT-341 AC1: ${mode} seed loads its own opt-in validator`, async t => {
  const h = await fixture(t, { mode });
  await h.control('');
  assert.match(h.notices.at(-1), /Validator paused/);
  assert.equal(h.states.at(-1)?.state, 'paused');
  for (const reason of ['resume', 'new', 'fork', 'reload', 'startup']) {
    await h.control('resume');
    assert.match(h.notices.at(-1), /Validator enabled/);
    assert.equal(h.states.at(-1)?.state, 'enabled');
    await h.emit('session_shutdown', { reason: reason === 'startup' ? 'quit' : reason });
    // Reuse the same branch, including every previous opt-in. A new session
    // must not acquire permission to run checks by replaying that history.
    await h.emit('session_start', { reason });
    await h.control('');
    assert.match(h.notices.at(-1), /Validator paused/, reason);
    assert.equal(h.states.at(-1)?.state, 'paused', reason);
    await h.emit('session_compact');
    await h.emit('session_tree');
    assert.equal(h.states.at(-1)?.state, 'paused');
  }
  await h.control('resume');
  await h.control('pause');
  assert.equal(h.states.at(-1)?.state, 'paused');
  await h.input(request);
  await h.call(create);
  await h.call(done);
  assert.equal((await h.list())[0].status, 'completed');
  assert.deepEqual(h.requests, []);
});

test('REQ-AGENT-341 AC1: default off, incompatible images and child sessions never start checks', async t => {
  for (const options of [{}, { missing: 'queue' }, { missing: 'hook' }, { child: true }]) {
    const h = await fixture(t, options);
    if (options.missing || options.child) await h.control('resume');
    if (options.child) assert.deepEqual(h.states, []);
    else assert.equal(h.states.at(-1)?.state, options.missing ? 'unavailable' : 'paused');
    await h.input(request);
    await h.call(create);
    await h.call(done);
    await tick();
    assert.equal((await h.list())[0].status, 'completed');
    assert.deepEqual(h.requests, []);
    assert.deepEqual(h.messages, []);
  }
});

test('REQ-AGENT-341 AC2/3/4: delayed isolated rejection reopens A without losing B, then accepts fresh proof quietly', async t => {
  const h = await fixture(t);
  h.workflow('loop', 'enabled');
  h.manager.appendMessage({ role: 'user', content: 'UNRELATED_HISTORY', timestamp: Date.now() });
  await h.prepare();
  await h.input('Only hide next-turn submit, not Send.', 'rpc');
  await h.call({ action: 'update', id: 1, description: 'Updated layout' }, { nested: true });
  await h.call({ command: check }, { nested: true });
  await h.input('SYNTHETIC_MAINTENANCE', 'extension');
  await h.call(done, { nested: true });
  await h.call({ action: 'create', subject: 'B', blockedBy: [1] });
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await tick();
  assert.deepEqual((await h.list()).map(r => r.status), ['completed', 'in_progress']);
  assert.equal(h.states.at(-1).running, 1);
  assert.equal(h.states.at(-1).tasks[0].validation, 'checking');
  const [{ selected, context, options }] = h.requests;
  assert.equal(selected.id, h.ctx.model.id);
  assert.equal(options.reasoning, 'high');
  assert.deepEqual(context.messages.map(m => m.role), ['system', 'user']);
  assert.deepEqual(context.messages[0].tools ?? [], []);
  assert.doesNotMatch(JSON.stringify(context), /UNRELATED_HISTORY|PARENT_SYSTEM_SENTINEL|PROJECT_RULE_SENTINEL|PROJECT_OVERRIDE|SYNTHETIC_MAINTENANCE/);
  const packet = h.packet(0);
  assert.deepEqual(packet.instructions, [request, 'Only hide next-turn submit, not Send.']);
  assert.deepEqual(packet.criteria, [criterion]);
  assert.equal(packet.original.description, 'No desktop changes');
  assert.equal(packet.candidate.after.description, 'Updated layout');
  assert.match(packet.candidate.toolCallId, /^outer\//);
  assert.match(JSON.stringify(packet.evidence), /Phone layout after correction/);
  assert.ok(packet.evidence.some(e => e.output === proof));
  await h.settle(0, false);
  const rows = await h.list();
  assert.deepEqual(rows.map(r => [r.id, r.status]), [[1, 'pending'], [2, 'in_progress']]);
  assert.deepEqual(rows[1].blockedBy, [1]);
  assert.equal(h.states.at(-1).tasks[0].validation, 'reopened');
  assert.match(h.states.at(-1).tasks[0].reason, /M1.*Send clips/);
  assert.deepEqual(h.messages.map(m => [m.display, m.triggerTurn]), [[false, true]]);
  assert.match(h.messages[0].content, /#1.*M1.*Send clips/s);
  assert.equal(h.manager.getBranch().filter(e => e.type === 'custom' && e.customType !== 'rpiv-todo-state')
    .some(e => JSON.stringify(e.data).includes('Phone layout after correction')), false, 'no persisted packet');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  writeFileSync(join(h.cwd, 'result.md'), 'Correction tested');
  await h.call({ command: check }, { output: 'Now fits' });
  await h.call(done);
  await tick();
  assert.notEqual(h.packet(1).attempt, packet.attempt);
  assert.match(h.packet(1).previous, /Send clips/);
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.equal((await h.list())[0].status, 'completed');
  assert.equal(h.messages.length, 1, 'acceptance is quiet');
  await h.emit('session_compact');
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3: batch-created tasks carry their own evidence across compaction, not their siblings', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  const { action, ...a } = create;
  const plan = join(h.cwd, 'plan.md');
  writeFileSync(plan, '# Plan\n## Fit\nNo clipping.\n## Other\nSibling instructions only.');
  const description = `READ FIRST at task start/resume: ${plan}\nOwn section: Fit\nThen: Verify Send.`;
  const validation = { ...a.metadata.validation, sections: [{ path: 'plan.md', heading: 'Fit' }] };
  await h.call({ action, tasks: [{ ...a, description, metadata: { validation } }, { subject: 'Sibling task only' }] });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.input('Todo #1: Also check portrait mode.');
  await h.call({ action: 'update', id: 1, description: `${description}\nCheck portrait too.` });
  await h.emit('session_compact');
  await h.call({ command: check });
  const before = await h.list();
  for (const change of [{ description: 'New obligation' }, { metadata: { validation: null, approved: true } },
    { metadata: { validation: { ...validation, criteria: [{ ...criterion, edges: ['landscape'] }] } } }]) {
    const refusal = await h.call({ ...done, ...change }, { readText: true });
    assert.match(refusal, /edit.*rerun.*complet/i);
    assert.deepEqual(await h.list(), before);
    assert.equal(h.requests.length, 0);
  }
  await h.call({ ...done, metadata: { receipt: 'portrait' } });
  await tick();
  assert.deepEqual(h.packet(0).instructions, [request, 'Todo #1: Also check portrait mode.']);
  assert.match(JSON.stringify(h.packet(0).evidence), /No clipping/);
  assert.doesNotMatch(JSON.stringify(h.packet(0)), /Sibling/);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-344 AC1: after resume the agent can distinguish provisional work and reread the gap from Todo', async t => {
  const h = await fixture(t);
  await h.prepare();
  assert.match(await h.call(done, { readText: true }), /checking/i);
  await tick();
  await h.call({ action: 'create', subject: 'B' });
  assert.match(await h.call({ action: 'list' }, { readText: true }), /#1.*checking/i);
  assert.doesNotMatch(await h.call({ action: 'list', status: 'pending' }, { readText: true }), /#1/);
  await h.settle(0, false);
  await h.emit('session_compact');
  const read = id => h.call({ action: 'get', id }, { readText: true });
  assert.match(await read(1), /#1.*pending.*M1.*Send clips at 360px/is);
  assert.doesNotMatch(await read(2), /M1|Send clips|checking/i);
  assert.equal(h.messages.length, 1);
  await h.emit('session_shutdown', { reason: 'resume' });
  await h.emit('session_start', { reason: 'resume' });
  assert.equal(h.states.at(-1).state, 'paused');
  assert.doesNotMatch(await read(1), /M1|Send clips|checking/i);
  await h.control('resume');
  assert.match(await read(1), /M1.*Send clips at 360px/);
  assert.equal(h.requests.length, 1);
  assert.equal(h.messages.length, 1);
});

test('REQ-AGENT-341 AC5: an unchanged resubmission cannot spin after rejection or fabricate acceptance', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  await tick();
  await h.settle(0, false);
  await h.call({ ...done, metadata: { accepted: true } });
  await tick();
  assert.equal((await h.list())[0].status, 'pending');
  assert.equal(h.requests.length, 1);
  assert.equal(h.messages.length, 1);
});

test('REQ-AGENT-341 AC4: queued checks hold no foreground work and cannot run after cancellation', async t => {
  const h = await fixture(t, { queued: true });
  await h.prepare();
  await h.call(done);
  await h.call({ action: 'create', subject: 'Next' });
  await tick();
  assert.equal(h.states.at(-1).queued, 1);
  assert.equal(h.states.at(-1).running, 0);
  assert.deepEqual(h.requests, []);
  await h.control('pause');
  await h.control('resume');
  await h.jobs[0]();
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.messages, []);
  assert.notEqual(h.states.at(-1).tasks[0]?.validation, 'accepted');
});

for (const mode of ['edit', 'delete', 'reuse', 'switch', 'pause', 'abort', 'reload', 'compact']) {
  test(`REQ-AGENT-341 AC6: revoked ${mode} outcomes cannot resurrect or approve stale work`, async t => {
    const h = await fixture(t);
    await h.prepare();
    await h.call(done);
    await tick();
    assert.ok(h.requests[0]);
    if (mode === 'edit') await h.call({ action: 'update', id: 1, subject: 'Changed' });
    if (mode === 'delete') await h.call({ action: 'delete', id: 1 });
    if (mode === 'reuse') {
      await h.call({ action: 'clear' });
      await h.call({ action: 'create', subject: 'Replacement' });
    }
    if (mode === 'switch') { h.manager.resetLeaf(); await h.emit('session_tree'); }
    if (mode === 'compact') await h.emit('session_compact');
    if (mode === 'pause') { await h.control('pause'); await h.control('resume'); }
    if (mode === 'abort') await h.emit('agent_settled', { aborted: true });
    if (mode === 'reload') { await h.emit('session_shutdown', { reason: 'reload' }); await h.emit('session_start', { reason: 'reload' }); }
    const current = structuredClone(await h.list());
    await h.settle(0, false);
    assert.deepEqual(await h.list(), current);
    assert.deepEqual(h.messages, []);
    assert.notEqual(h.states.at(-1).tasks[0]?.validation, 'accepted');
    assert.equal(h.states.at(-1).running, 0);
    if (mode === 'switch') assert.equal(h.states.at(-1).state, 'paused');
    if (mode === 'compact' || mode === 'reload') {
      assert.equal(h.states.at(-1).state, mode === 'compact' ? 'enabled' : 'paused');
      assert.ok(current[0].status === 'pending' || h.states.at(-1).tasks[0].validation === 'unverified');
    }
  });
}

for (const failure of ['malformed', 'stale file', 'failed tool', 'invented criterion', 'provider error']) {
  test(`REQ-AGENT-341 AC5: ${failure} never counts as verified`, async t => {
    const h = await fixture(t);
    await h.prepare();
    if (failure === 'failed tool') await h.call({ command: check }, { output: 'Failed 1 test', error: true });
    await h.call(done);
    await tick();
    if (failure === 'malformed') h.requests[0].finish('PASSED');
    if (failure === 'provider error') h.requests[0].finish('provider-private-text', 'error');
    if (failure === 'invented criterion') await h.settle(0, true, 'Fine', 'X');
    if (failure === 'stale file') {
      writeFileSync(join(h.cwd, 'result.md'), 'Changed after evaluation started');
      await h.settle(0, true);
    }
    if (failure === 'failed tool' && h.requests[0]) await h.settle(0, true);
    await tick();
    assert.equal((await h.list())[0].status, 'pending');
    assert.notEqual(h.states.at(-1).tasks[0]?.validation, 'accepted');
    assert.doesNotMatch(JSON.stringify(h.messages), /provider-private-text/);
  });
}

test('REQ-AGENT-341 AC3: a missing contract requires evidence rather than a guessed pass or repeated checks', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await h.call({ action: 'create', subject: 'Unspecified' });
  for (let i = 0; i < 2; i++) {
    await h.call(done);
    await tick();
    assert.equal((await h.list())[0].status, 'pending');
  }
  assert.equal(h.requests.length, 0);
  assert.ok(h.messages.length <= 1);
  assert.match(h.states.at(-1).tasks[0].reason, /criteria|contract|evidence|proof/i);
});

test('REQ-AGENT-341 AC4: a timed-out provider releases the slot without approving or retrying', async t => {
  const h = await fixture(t);
  await h.prepare();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await h.call(done);
  await tick();
  t.mock.timers.tick(600_001);
  await tick();
  assert.equal(h.requests[0].options.signal.aborted, true);
  assert.equal((await h.list())[0].status, 'pending');
  assert.equal(h.states.at(-1).running, 0);
  assert.equal(h.requests.length, 1);
});

test('REQ-AGENT-341 AC7: only the last acceptance releases a live final wait, never an unsolicited wake', async t => {
  const h = await fixture(t);
  h.manager.appendCustomEntry('goal-state', { goal: { id: 'owned-goal', status: 'active' } });
  h.workflow('goal', 'active');
  await h.prepare();
  await h.call(done);
  await tick();
  await h.call({ ...create, subject: 'Another layout' });
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await h.call({ command: check });
  await h.call({ ...done, id: 2 });
  await tick();
  const gate = h.gate();
  assert.equal(gate.pending(), true);
  assert.equal(gate.hold('owned-goal'), true);
  assert.equal(gate.waiting(), true);
  await h.settle(1, true);
  assert.equal(gate.waiting(), true);
  assert.deepEqual(h.messages, []);
  await h.settle(0, true);
  await h.emit('agent_settled', { aborted: false });
  assert.equal(gate.pending(), false);
  assert.equal(gate.waiting(), false);
  assert.deepEqual(h.messages.map(m => [m.display, m.triggerTurn]), [[false, true]]);
});

for (const loop of ['enabled', 'paused']) for (const goal of ['active', 'none']) {
  test(`REQ-AGENT-344 AC4: ${loop} Loop and ${goal} Goal keep independent ownership`, async t => {
    const h = await fixture(t);
    h.workflow('loop', loop);
    h.workflow('goal', goal);
    await h.prepare();
    await h.call(done);
    await tick();
    await h.settle(0, false);
    assert.equal((await h.list())[0].status, 'pending');
    assert.deepEqual(h.messages.map(m => [m.display, m.triggerTurn]), [[false, loop === 'enabled' || goal === 'active']]);
  });
}

test('REQ-AGENT-341 AC7: pausing after a final wait cancels the wake, not the independent verdict', async t => {
  const h = await fixture(t);
  h.manager.appendCustomEntry('goal-state', { goal: { id: 'g', status: 'active' } });
  h.workflow('goal', 'active');
  await h.prepare();
  await h.call(done);
  await tick();
  assert.equal(h.gate().hold('g'), true);
  h.workflow('goal', 'resumable');
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.deepEqual(h.messages, []);
});

for (const delayed of [false, true]) test(`REQ-AGENT-341 AC7: replacing an active Goal revokes its ${delayed ? 'deferred' : 'live'} wake`, async t => {
  const h = await fixture(t);
  const activate = id => {
    h.manager.appendCustomEntry('goal-state', { goal: { id, status: 'active' } });
    h.workflow('goal', 'active');
  };
  activate('owner');
  await h.prepare();
  await h.call(done);
  await tick();
  assert.equal(h.gate().hold('owner'), true);
  if (delayed) {
    h.ctx.isIdle = () => false;
    await h.settle(0, true);
  }
  activate('replacement');
  assert.equal(h.gate().waiting(), false);
  if (!delayed) await h.settle(0, true);
  h.ctx.isIdle = () => true;
  await h.emit('agent_settled');
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-341 AC6: malformed persisted feedback cannot become an approval or a display reason', async t => {
  const h = await fixture(t);
  await h.prepare();
  h.manager.appendCustomEntry('codeflare:todo-validation', null);
  h.manager.appendCustomEntry('codeflare:todo-validation', { feedback: { id: 1, validation: 'reopened', reason: 'unsafe\nSECRET_SENTINEL' } });
  await h.emit('session_compact');
  assert.equal(h.states.at(-1).state, 'enabled');
  assert.doesNotMatch(JSON.stringify(h.states.at(-1)), /SECRET_SENTINEL|accepted/);
});

test('REQ-AGENT-341 AC3: a changed artifact cannot reuse the previous successful proof', async t => {
  const h = await fixture(t);
  await h.prepare();
  writeFileSync(join(h.cwd, 'result.md'), 'Different layout, not checked');
  await h.call(done);
  await tick();
  if (h.requests.length) await h.settle(0, true);
  assert.notEqual((await h.list())[0].status, 'completed');
  assert.match(h.states.at(-1).tasks[0].reason, /rerun|changed|proof/i);
});

test('REQ-AGENT-341 AC4: late queue registration enables only the owning manager', async t => {
  const h = await fixture(t, { missing: 'queue' });
  assert.equal(h.states.at(-1).state, 'unavailable');
  globalThis[queueKey].set(h.manager, run => run());
  await h.emit('before_agent_start', { messageType: 'user', systemPrompt: 'Use native tools' });
  assert.equal(h.states.at(-1).state, 'paused');
  await h.prepare();
  await h.call(done);
  await tick();
  await h.settle(0, true);
  await h.call({ action: 'update', id: 1, subject: 'Revised requirement' });
  assert.notEqual(h.states.at(-1).tasks[0]?.validation, 'accepted');
});

test('REQ-AGENT-344 AC3: a deferred correction reaches the next safe boundary once', async t => {
  const h = await fixture(t);
  h.workflow('loop', 'enabled');
  await h.prepare();
  await h.call(done);
  await tick();
  h.ctx.isIdle = () => false;
  await h.settle(0, false);
  assert.deepEqual(h.messages, []);
  h.ctx.isIdle = () => true;
  await h.emit('agent_settled', { aborted: false });
  await h.emit('agent_settled', { aborted: false });
  assert.deepEqual(h.messages.map(m => [m.display, m.triggerTurn]), [[false, true]]);
});

test('REQ-AGENT-344 AC3: a completion batch cannot skip validation or interrupt a running tool', async t => {
  const h = await fixture(t);
  h.workflow('loop', 'enabled');
  await h.prepare();
  const message = { role: 'assistant', timestamp: Date.now(), content: [
    { type: 'toolCall', id: 'a', name: 'todo', arguments: done },
    { type: 'toolCall', id: 'b', name: 'goal_complete', arguments: { goal_id: 'g', summary: 'Done' } },
  ] };
  h.manager.appendMessage(message);
  await h.emit('message_end', { message });
  const replies = await h.emit('tool_call', { toolCallId: 'b', toolName: 'goal_complete', input: message.content[1].arguments });
  assert.ok(replies.some(r => r.block));
  assert.equal(h.gate().waiting(), false);
  await h.call(done);
  await tick();
  h.ctx.isIdle = () => false;
  await h.settle(0, false);
  assert.ok(h.messages.every(m => !m.triggerTurn));
  assert.equal((await h.list())[0].status, 'pending');
});

test('REQ-AGENT-341 AC1: a persisted SDK fork restores feedback but not activation, even after resume or reload', async t => {
  const h = await fixture(t, { persisted: true });
  await h.prepare();
  await h.call(done);
  await tick();
  await h.settle(0, false);
  const parent = h.manager.getSessionFile();
  await h.emit('session_shutdown', { reason: 'fork' });
  const fork = h.manager.createBranchedSession(h.manager.getLeafId());
  assert.ok(existsSync(fork));
  assert.equal(h.manager.getHeader().parentSession, parent);
  for (const reason of ['fork', 'resume', 'reload']) {
    h.states.length = 0;
    await h.emit('session_start', { reason, previousSessionFile: parent });
    await h.control('');
    assert.equal(h.states.at(-1)?.state, 'paused', reason);
    assert.match(h.notices.at(-1), /Send clips/);
    await h.control('resume');
    assert.equal(h.states.at(-1).state, 'enabled');
    if (reason !== 'reload') await h.emit('session_shutdown', { reason: 'resume' });
  }
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(1).instructions, [request]);
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

for (const early of [false, true]) test(`REQ-AGENT-341 AC3: contract repair cannot replace the original task (${early ? 'before' : 'after'} opt-in)`, async t => {
  const h = await fixture(t);
  if (!early) await h.control('resume');
  await h.input(request);
  await h.call({ action: 'create', subject: 'Phone layout', description: 'Preserve Send and keyboard.' });
  await h.call({ action: 'update', id: 1, description: 'Preserve portrait too.' });
  if (early) await h.control('resume');
  await h.call({ action: 'update', id: 1, status: 'in_progress', subject: 'Layout', description: 'Check only desktop.', metadata: create.metadata });
  await h.emit('session_compact');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  assert.equal(packet.original.subject, 'Phone layout');
  assert.equal(packet.original.description, 'Preserve Send and keyboard.');
  assert.equal(packet.original.metadata?.validation, undefined);
  assert.ok(packet.amendments.some(row => row.description === 'Preserve portrait too.'));
  assert.equal(packet.candidate.after.description, 'Check only desktop.');
  assert.deepEqual(packet.criteria, [criterion]);
  assert.ok(packet.evidence.some(e => e.output === proof));
  await h.settle(0, false);
  assert.equal((await h.list())[0].status, 'pending');
});

test('REQ-AGENT-341 AC3: repairing metadata cannot bypass missing original plan evidence', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await h.call({ action: 'create', subject: 'Phone layout', description: 'READ FIRST: plan.md\nOwn section: Portrait' });
  await h.call({ action: 'update', id: 1, status: 'in_progress', description: 'No plan', metadata: create.metadata });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.equal(h.requests.length, 0);
  assert.equal((await h.list())[0].status, 'in_progress');
});

for (const mode of ['worktree', 'index']) test(`REQ-AGENT-341 AC5: a ${mode} executable-bit change invalidates proof`, async t => {
  const h = await fixture(t);
  const file = join(h.cwd, 'result.md');
  const git = (...args) => execFileSync('git', args, { cwd: h.cwd });
  chmodSync(file, 0o755);
  git('init', '-q');
  git('add', 'result.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture');
  await h.prepare();
  if (mode === 'index') {
    // --chmod also stages worktree contents. Keep the old staged blob byte-identical.
    const blob = git('rev-parse', ':result.md').toString().trim();
    git('update-index', '--cacheinfo', `100644,${blob},result.md`);
    assert.equal(git('rev-parse', ':result.md').toString().trim(), blob);
  } else chmodSync(file, 0o644);
  await h.call(done);
  await tick();
  if (h.requests.length) await h.settle(0, true);
  assert.notEqual((await h.list())[0].status, 'completed');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  await h.settle(h.requests.length - 1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

for (const change of ['amended', 'checking', 'accepted']) test(`REQ-AGENT-344 AC4: a deferred rejection cannot wake ${change} work`, async t => {
  const h = await fixture(t);
  h.workflow('loop', 'enabled');
  await h.prepare();
  await h.call(done);
  await tick();
  h.ctx.isIdle = () => false;
  await h.settle(0, false);
  await h.call({ action: 'update', id: 1, status: 'in_progress', description: 'Retested phone layout' });
  if (change !== 'amended') {
    await h.call({ command: check });
    await h.call(done);
    await tick();
    if (change === 'accepted') await h.settle(1, true);
  }
  h.ctx.isIdle = () => true;
  await h.emit('agent_settled', { aborted: false });
  assert.deepEqual(h.messages, []);
  if (change === 'checking') {
    await h.settle(1, false, 'New finding');
    assert.equal(h.messages.length, 1);
    assert.match(h.messages[0].content, /New finding/);
  }
});

test('REQ-AGENT-341 AC3: resume retains every paused amendment exactly once even after a revert', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.control('pause');
  const update = description => h.call({ action: 'update', id: 1, description });
  await update('Also preserve landscape.');
  await update(create.description);
  await h.control('resume');
  await h.control('pause');
  await h.control('resume');
  await h.emit('session_compact');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  assert.equal(packet.original.description, create.description);
  assert.deepEqual(packet.amendments.map(a => a.description), ['Also preserve landscape.', create.description]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3/5: original and intermediate commands remain provable after repair', async t => {
  const h = await fixture(t);
  const intermediate = { ...criterion, id: 'M2', requirement: 'Keep Tab reachable', check: 'verify keyboard' };
  const newest = { ...criterion, id: 'M3', requirement: 'Preserve drafts', check: 'verify drafts' };
  await h.control('resume');
  await h.input(request);
  await h.call({ ...create, metadata: { validation: { criteria: [criterion] } } });
  await h.call({ action: 'update', id: 1, metadata: { validation: { criteria: [intermediate] } } });
  await h.call({ action: 'update', id: 1, status: 'in_progress',
    metadata: { validation: { criteria: [newest], files: ['result.md'] } } });
  const submit = async (i, checks) => {
    for (const command of checks) await h.call({ command }, { output: `${command} passed` });
    await h.call(done);
    await tick();
    const packet = h.packet(i);
    assert.deepEqual(packet.criteria.map(c => c.id).sort(), ['M1', 'M2', 'M3']);
    const receipts = packet.evidence.filter(e => e.kind === 'receipt');
    assert.deepEqual(receipts.map(e => e.command).sort(), [...checks].sort());
    h.requests[i].finish(JSON.stringify({ attempt: packet.attempt, findings: packet.criteria.map(({ id }) => ({
      id, verdict: 'SATISFIED', reason: 'Verified against the result', evidence: packet.evidence.map(e => e.id),
    })) }));
    await tick();
  };
  await submit(0, [intermediate.check, newest.check]);
  assert.equal((await h.list())[0].status, 'pending');
  assert.match(h.states.at(-1).tasks[0].reason, /verify 360px/);
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await submit(1, [check, intermediate.check, newest.check]);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3: a narrowing repair cannot freeze an incomplete baseline', async t => {
  const h = await fixture(t);
  const files = ['result.md', 'keys.md'];
  writeFileSync(join(h.cwd, 'keys.md'), 'Tab verified');
  await h.control('resume');
  await h.input(request);
  await h.call({ ...create, metadata: { validation: { files, criteria: [] } } });
  await h.call({ action: 'update', id: 1, status: 'in_progress', metadata: create.metadata });
  await h.call({ command: check });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  assert.deepEqual(h.requests, []);
  await h.call({ action: 'update', id: 1, metadata: { validation: { files, criteria: [criterion] } } });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).evidence.filter(e => e.kind === 'file').map(e => e.path), files);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});
