import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { check, create, criterion, done, fixture, proof, request } from '../__fixtures__/pi-todo-validator.mjs';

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
  assert.deepEqual(h.launches, []);
});

test('REQ-AGENT-341 AC1: default off, incompatible images and child sessions never start checks', async t => {
  for (const options of [{}, { missing: 'service' }, { missing: 'hook' }, { child: true }]) {
    const h = await fixture(t, options);
    if (options.missing || options.child) await h.control('resume');
    if (options.child) assert.deepEqual(h.states, []);
    else assert.equal(h.states.at(-1)?.state, options.missing ? 'unavailable' : 'paused');
    await h.input(request);
    await h.call(create);
    await h.call(done);
    await tick();
    assert.equal((await h.list())[0].status, 'completed');
    assert.deepEqual(h.launches, []);
    assert.deepEqual(h.messages, []);
  }
});

test('REQ-AGENT-341 AC1/2: completing with Validator off neither queues a check nor backfills it on enable', async t => {
  const h = await fixture(t, { queued: true });
  await h.input(request);
  await h.call(create);
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  assert.deepEqual(h.launches, []);
  await h.control('resume');
  await tick();
  assert.equal(h.states.at(-1).state, 'enabled');
  assert.equal((await h.list())[0].status, 'completed');
  assert.deepEqual(h.launches, []);
  assert.deepEqual(h.states.at(-1).tasks, []);
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-341 AC2/3/4: delayed isolated rejection reopens A without losing B, then accepts fresh proof quietly', async t => {
  const h = await fixture(t);
  h.workflow('loop', 'enabled');
  h.manager.appendMessage({ role: 'user', content: 'UNRELATED_HISTORY', timestamp: Date.now() });
  await h.prepare();
  await h.input('Only hide next-turn submit, not Send.', 'rpc');
  await h.revise({ action: 'update', id: 1, description: 'Updated layout' }, { nested: true });
  await h.call({ command: check }, { nested: true });
  await h.input('SYNTHETIC_MAINTENANCE', 'extension');
  await h.call(done, { nested: true });
  await h.call({ ...create, subject: 'B', blockedBy: [1] });
  const next = { action: 'update', id: 2, status: 'in_progress' };
  assert.match(await h.call(next, { allowBlock: true }), /Codeflare policy.*#1/);
  await tick();
  assert.deepEqual((await h.list()).map(r => r.status), ['completed', 'pending']);
  assert.deepEqual(h.launches.map(agent => agent.type), ['todo-validator']);
  assert.equal(h.states.at(-1).running, 1);
  assert.equal(h.states.at(-1).tasks[0].validation, 'checking');
  const [{ id, options }] = h.launches;
  assert.equal(options.description, 'Validator · Todo #1');
  assert.equal(options.foreground, false);
  assert.equal(options.inheritContext, false);
  assert.notEqual(options.bypassQueue, true);
  // Native defaults inherit the parent. Explicit overrides must select that same model and reasoning.
  if (options.model !== undefined) assert.equal(options.model, `${h.ctx.model.provider}/${h.ctx.model.id}`);
  if (options.thinkingLevel !== undefined) assert.equal(options.thinkingLevel, h.ctx.thinkingLevel);
  assert.equal(h.service.getRecord(id).isBackground, true);
  assert.equal(h.service.getRecord(id).status, 'running');
  assert.doesNotMatch(JSON.stringify(h.launches), /UNRELATED_HISTORY|PARENT_SYSTEM_SENTINEL|PROJECT_RULE_SENTINEL|PROJECT_OVERRIDE|SYNTHETIC_MAINTENANCE/);
  const packet = h.packet(0);
  assert.doesNotMatch(JSON.stringify(packet), /Only hide next-turn submit|No desktop changes/);
  assert.deepEqual(packet.criteria, [criterion]);
  assert.equal(packet.task.description, 'Updated layout');
  assert.equal(packet.task.id, 1);
  assert.match(JSON.stringify(packet.evidence), /Phone layout after correction/);
  assert.ok(packet.evidence.some(e => e.output === proof));
  await h.settle(0, false);
  const rows = await h.list();
  assert.deepEqual(rows.map(r => [r.id, r.status]), [[1, 'pending'], [2, 'pending']]);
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
  assert.deepEqual(h.launches.map(agent => agent.options.description), ['Validator · Todo #1', 'Validator · Todo #1']);
  const retry = h.launches[1];
  assert.notEqual(retry.id, id);
  assert.equal(retry.type, 'todo-validator');
  assert.equal(retry.options.inheritContext, false);
  assert.equal(h.service.getRecord(retry.id).isBackground, true);
  assert.notEqual(h.packet(1).attempt, packet.attempt);
  assert.ok(h.packet(1).evidence.some(e => e.output === 'Now fits'));
  assert.doesNotMatch(retry.prompt, /Send clips|UNRELATED_HISTORY|SYNTHETIC_MAINTENANCE/);
  await h.settle(1, true, 'Now fits');
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  await h.call(next);
  assert.deepEqual((await h.list()).map(r => [r.id, r.status]), [[1, 'completed'], [2, 'in_progress']]);
  assert.equal(h.messages.length, 1, 'acceptance is quiet');
  await h.emit('session_compact');
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-352 AC5: display one compact unverified notice without provider details', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.revise({ action: 'update', id: 1, subject: 'Phone\nlayout ' + 'extra '.repeat(60) });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  h.requests[0].finish('private provider text', 'error');
  await tick();
  const visible = h.notices.filter(n => n.includes('#1'));
  assert.equal(visible.length, 1);
  assert.match(visible[0], /Validator.*#1.*Phone layout.*Unverified/);
  assert.doesNotMatch(visible[0], /[\r\n]|private provider text/);
  assert.ok(visible[0].length <= 180);
});

test('REQ-AGENT-341 AC6: only the assigned native agent can settle a completion, once', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  await tick();
  const [assigned] = h.launches;
  assert.ok(assigned, 'completion must launch a native Validator');
  // Same role, packet and valid attempt token, but a different agent ID.
  const other = h.service.spawn(assigned.type, assigned.prompt, assigned.options);
  assert.notEqual(other, assigned.id);
  await tick();
  await h.settle(1, false, 'Foreign rejection');
  assert.equal((await h.list())[0].status, 'completed');
  assert.equal(h.states.at(-1).tasks[0].validation, 'checking');
  assert.deepEqual(h.messages, []);
  await h.settle(0, true, 'Fits');
  await h.settle(0, false, 'Duplicate rejection');
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.equal((await h.list())[0].status, 'completed');
  assert.deepEqual(h.messages, []);
  assert.equal(h.notices.filter(n => n.includes('#1')).length, 1);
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
  await h.call({ action, tasks: [{ ...a, description, metadata: { validation } }, { ...a, subject: 'Sibling task only' }] });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.input('Todo #1: Also check portrait mode.');
  await h.revise({ action: 'update', id: 1, description: `${description}\nCheck portrait too.` });
  await h.emit('session_compact');
  await h.call({ command: check });
  const before = await h.list();
  for (const change of [{ description: 'New obligation' }, { metadata: { validation: null, approved: true } },
    { metadata: { validation: { ...validation, criteria: [{ ...criterion, edges: ['landscape'] }] } } }]) {
    const refusal = await h.call({ ...done, ...change }, { readText: true, allowBlock: true });
    assert.match(refusal, /Codeflare policy/);
    assert.deepEqual(await h.list(), before);
    assert.equal(h.requests.length, 0);
  }
  await h.call(done);
  await tick();
  assert.match(h.packet(0).task.description, /Check portrait too/);
  assert.match(JSON.stringify(h.packet(0).evidence), /No clipping/);
  assert.doesNotMatch(JSON.stringify(h.packet(0)), /Sibling/);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-344 AC1: after resume the agent can distinguish provisional work and reread the gap from Todo', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  await tick();
  await h.call({ ...create, subject: 'B', metadata: { validation: { files: ['result.md'],
    criteria: [{ ...criterion, id: 'M2', requirement: 'Keep Tab reachable', check: 'verify keyboard' }] } } });
  assert.match(await h.call({ action: 'list' }, { readText: true }), /#1.*checking/i);
  assert.doesNotMatch(await h.call({ action: 'list', status: 'pending' }, { readText: true }), /#1/);
  await h.settle(0, false);
  await h.emit('session_compact');
  const read = id => h.call({ action: 'get', id }, { readText: true });
  assert.match(await read(1), /#1.*pending.*M1.*Send clips at 360px/is);
  const sibling = await read(2);
  assert.match(sibling, /M2/);
  assert.doesNotMatch(sibling, /M1|Send clips|Validator:|checking/i);
  assert.equal(h.messages.length, 1);
  await h.emit('session_shutdown', { reason: 'resume' });
  await h.emit('session_start', { reason: 'resume' });
  assert.equal(h.states.at(-1).state, 'paused');
  assert.doesNotMatch(await read(1), /Validator:|Send clips|checking/i);
  await h.control('resume');
  assert.match(await read(1), /Validator: reopened.*M1.*Send clips at 360px/);
  assert.equal(h.requests.length, 1);
  assert.equal(h.messages.length, 1);
});

test('REQ-AGENT-341 AC5: an unchanged resubmission cannot spin after rejection or fabricate acceptance', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  await tick();
  await h.settle(0, false);
  assert.match(await h.call({ ...done, metadata: { accepted: true } }, { allowBlock: true }), /Codeflare policy/);
  await h.call(done);
  await tick();
  assert.equal((await h.list())[0].status, 'pending');
  assert.equal(h.requests.length, 1);
  assert.equal(h.messages.length, 1);
});

test('REQ-AGENT-341 AC4: a queued native Validator starts later and applies its verdict without relaunching', async t => {
  const h = await fixture(t, { queued: true });
  await h.prepare();
  await h.call(done);
  const [agent] = h.launches;
  assert.ok(agent, 'a queued completion must already have a native agent ID');
  assert.equal(h.service.getRecord(agent.id).status, 'queued');
  assert.equal(h.states.at(-1).queued, 1);
  await h.jobs[0]();
  assert.equal(h.states.at(-1).queued, 0);
  assert.equal(h.states.at(-1).running, 1);
  await h.settle(0, true, 'Fits');
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.equal(h.states.at(-1).running, 0);
  assert.deepEqual(h.launches.map(row => row.id), [agent.id]);
});

test('REQ-AGENT-341 AC4: queued checks allow task intake and cannot run after cancellation', async t => {
  const h = await fixture(t, { queued: true });
  await h.prepare();
  await h.call(done);
  await h.call({ ...create, subject: 'Next' });
  await tick();
  assert.equal(h.states.at(-1).queued, 1);
  assert.equal(h.states.at(-1).running, 0);
  assert.deepEqual(h.requests, []);
  await h.control('pause');
  await h.control('resume');
  await h.jobs[0]();
  assert.equal(h.service.getRecord(h.launches[0].id).status, 'stopped');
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
    if (['edit', 'delete', 'reuse'].includes(mode)) await h.control('pause');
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
    const notices = [...h.notices];
    await h.settle(0, false);
    assert.deepEqual(h.notices, notices);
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
    if (failure === 'provider error') {
      // A failed native run can carry partial text, even a plausible verdict.
      const { attempt, evidence } = h.packet(0);
      h.requests[0].finish(JSON.stringify({ attempt, findings: [{ id: 'M1', verdict: 'SATISFIED',
        reason: 'provider-private-text', evidence: evidence.map(e => e.id) }] }), 'error');
    }
    if (failure === 'invented criterion') await h.settle(0, true, 'Fine', 'X');
    if (failure === 'stale file') {
      writeFileSync(join(h.cwd, 'result.md'), 'Changed after evaluation started');
      await h.settle(0, true);
    }
    if (failure === 'failed tool' && h.requests[0]) await h.settle(0, true);
    await tick();
    assert.equal((await h.list())[0].status, 'pending');
    assert.notEqual(h.states.at(-1).tasks[0]?.validation, 'accepted');
    if (failure === 'provider error') assert.equal(h.states.at(-1).tasks[0].validation, 'unverified');
    assert.doesNotMatch(JSON.stringify(h.messages), /provider-private-text/);
  });
}

test('REQ-AGENT-341 AC3: a missing contract requires evidence rather than a guessed pass or repeated checks', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await h.call({ action: 'create', subject: 'Unspecified' }, { allowBlock: true });
  assert.deepEqual(await h.list(), []);
  assert.equal(h.requests.length, 0);
  assert.equal(h.messages.length, 1);
  assert.match(h.messages[0].content, /criteria/i);
  assert.equal(h.messages[0].display, false);
});

test('REQ-AGENT-341 AC4: a timed-out provider releases the slot without approving or retrying', async t => {
  const h = await fixture(t);
  await h.prepare();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await h.call(done);
  await tick();
  t.mock.timers.tick(600_001);
  await tick();
  assert.equal(h.service.getRecord(h.launches[0].id).status, 'stopped');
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
  await h.settle(0, true);
  assert.deepEqual(h.messages, []);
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

test('REQ-AGENT-341 AC4: late service registration enables only the owning manager', async t => {
  const h = await fixture(t, { missing: 'service' });
  assert.equal(h.states.at(-1).state, 'unavailable');
  h.bus.emit('codeflare:validator-service-ready', {});
  assert.equal(h.states.at(-1).state, 'unavailable');
  h.register();
  assert.equal(h.states.at(-1).state, 'paused');
  await h.emit('before_agent_start', { messageType: 'user', systemPrompt: 'Use native tools' });
  assert.equal(h.states.at(-1).state, 'paused');
  await h.prepare();
  await h.call(done);
  await tick();
  await h.settle(0, true);
  await h.revise({ action: 'update', id: 1, subject: 'Revised requirement' });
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
  assert.deepEqual(h.packet(1).criteria, [criterion]);
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

for (const early of [false, true]) test(`REQ-AGENT-341 AC3: only the current contract is reviewed after repair (${early ? 'before' : 'after'} opt-in)`, async t => {
  const h = await fixture(t);
  if (!early) await h.control('resume');
  await h.input(request);
  await h.call({ ...create, description: 'Preserve Send and keyboard.' });
  if (!early) await h.control('pause');
  await h.call({ action: 'update', id: 1, description: 'Preserve portrait too.' });
  if (early) await h.control('resume');
  await h.revise({ action: 'update', id: 1, status: 'in_progress', subject: 'Layout', description: 'Check only desktop.', metadata: create.metadata });
  await h.emit('session_compact');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  assert.equal(packet.task.subject, 'Layout');
  assert.doesNotMatch(JSON.stringify(packet), /Preserve portrait|Preserve Send and keyboard/);
  assert.equal(packet.task.description, 'Check only desktop.');
  assert.deepEqual(packet.criteria, [criterion]);
  assert.ok(packet.evidence.some(e => e.output === proof));
  await h.settle(0, false);
  assert.equal((await h.list())[0].status, 'pending');
});

test('REQ-AGENT-341 AC3: missing current plan evidence blocks submission', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  writeFileSync(join(h.cwd, 'plan.md'), '## Portrait\nFit the phone.');
  await h.call({ ...create, description: 'READ FIRST: plan.md\nOwn section: Portrait',
    metadata: { validation: { ...create.metadata.validation, sections: [{ path: 'plan.md', heading: 'Portrait' }] } } });
  writeFileSync(join(h.cwd, 'plan.md'), '## Landscape\nMissing portrait.');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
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
  await h.revise({ action: 'update', id: 1, status: 'in_progress', description: 'Retested phone layout' });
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

test('REQ-AGENT-341 AC3: resume uses only the restored current requirement after a revert', async t => {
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
  assert.equal(packet.task.description, create.description);
  assert.doesNotMatch(JSON.stringify(packet), /Also preserve landscape/);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3/5: obsolete commands do not enter review after repair', async t => {
  const h = await fixture(t);
  const intermediate = { ...criterion, id: 'M2', requirement: 'Keep Tab reachable', check: 'verify keyboard' };
  const newest = { ...criterion, id: 'M3', requirement: 'Preserve drafts', check: 'verify drafts' };
  await h.input(request);
  await h.call({ ...create, metadata: { validation: { criteria: [criterion] } } });
  await h.revise({ action: 'update', id: 1, metadata: { validation: { criteria: [intermediate] } } });
  await h.revise({ action: 'update', id: 1, status: 'in_progress',
    metadata: { validation: { criteria: [newest], files: ['result.md'] } } });
  for (const command of [check, intermediate.check, newest.check]) await h.call({ command });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).criteria, [newest]);
  assert.deepEqual(h.packet(0).evidence.filter(e => e.kind === 'receipt').map(e => e.command), [newest.check]);
  await h.settle(0, true, 'Draft preserved', 'M3');
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3: a newly declared deliverable needs a fresh check', async t => {
  const h = await fixture(t);
  const files = ['result.md', 'keys.md'];
  writeFileSync(join(h.cwd, 'keys.md'), 'Tab verified');
  await h.input(request);
  await h.call({ ...create, metadata: { validation: { files, criteria: [] } } });
  await h.revise({ action: 'update', id: 1, status: 'in_progress', metadata: create.metadata });
  await h.call({ command: check });
  await h.revise({ action: 'update', id: 1, metadata: { validation: { files, criteria: [criterion] } } });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  assert.deepEqual(h.requests, []);
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).evidence.filter(e => e.kind === 'file').map(e => e.path), files);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

for (const outcome of ['reopened', 'unverified']) test(`REQ-AGENT-341 AC4: independent work waits through ${outcome} until current acceptance`, async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ ...create, subject: 'Independent' });
  const next = { action: 'update', id: 2, status: 'in_progress' };
  async function blocked() {
    for (const status of ['in_progress', 'completed']) {
      const message = await h.call({ ...next, status }, { nested: true, allowBlock: true });
      assert.match(message, /Codeflare policy.*#1/);
    }
    assert.equal((await h.list())[1].status, 'pending');
  }
  let returned = false;
  const result = h.call(done, { readText: true }).then(text => { returned = true; return text; });
  await tick();
  assert.equal(returned, false);
  await blocked();
  if (outcome === 'reopened') await h.settle(0, false);
  else h.requests[0].finish('invalid');
  assert.match(await result, new RegExp(`#1 Validator: ${outcome}`));
  await h.emit('session_compact');
  await blocked();
  await h.call({ ...next, id: 1 });
  await h.call({ command: check });
  const retry = h.call(done, { nested: true, readText: true });
  await tick();
  await h.settle(0, true);
  await blocked();
  await h.settle(1, true);
  assert.match(await retry, /#1 Validator: accepted/);
  await h.call(next);
  assert.equal((await h.list())[1].status, 'in_progress');
});

test('REQ-AGENT-341 AC4: pausing cancels the queued wait and restores progression', async t => {
  const h = await fixture(t, { queued: true });
  await h.prepare();
  await h.call({ ...create, subject: 'Independent' });
  const result = h.call(done, { readText: true });
  await tick();
  const next = { ...done, id: 2, status: 'in_progress' };
  assert.match(await h.call(next, { allowBlock: true }), /Codeflare policy.*#1/);
  await h.control('pause');
  await result;
  await h.call(next);
  assert.deepEqual((await h.list()).map(t => t.status), ['pending', 'in_progress']);
});

test('REQ-AGENT-341 AC4: sibling preflight cannot start B alongside completion of A', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ ...create, subject: 'Independent' });
  const preflight = (toolCallId, input) => h.emit('tool_call', { toolCallId, toolName: 'todo', input });
  assert.deepEqual(await preflight('a', done), []);
  const blocks = await preflight('b', { ...done, id: 2, status: 'in_progress' });
  assert.ok(blocks.some(b => b.block && /Codeflare policy.*#1/.test(b.reason)));
  await h.emit('tool_execution_end', { toolName: 'todo', toolCallId: 'a', isError: true });
  await h.call({ ...done, id: 2, status: 'in_progress' });
});
