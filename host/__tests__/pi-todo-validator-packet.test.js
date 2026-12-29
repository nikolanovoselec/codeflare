import assert from 'node:assert/strict';
import { mkdirSync, linkSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { done, fixture } from '../__fixtures__/pi-todo-validator.mjs';

async function plain(t, description = 'Keep the Send button reachable') {
  const h = await fixture(t);
  await h.control('resume');
  await h.call({ action: 'create', subject: 'Phone layout', description });
  await h.call({ ...done, status: 'in_progress' });
  return h;
}

test('REQ-AGENT-341 AC3: task intent and actual edits exclude external instructions', async t => {
  const h = await plain(t, 'READ FIRST at task start/resume: plan.md\nOwn section: Colors\nRelated sections: Constraints\nThen: Use half-opacity.');
  writeFileSync(join(h.cwd, 'plan.md'), '# Theme\n## Colors\nKeep accent.\n## Else\nUnrelated.\n## Constraints\nClassic only.');
  await h.file('background.css', 'opacity: .2');
  await h.file('background.css', 'opacity: .5', 'edit');
  await h.emit('session_before_compact');
  await h.emit('session_compact');
  await h.call(done);
  assert.match(h.packet(0).task.description, /Use half-opacity/);
  assert.doesNotMatch(h.requests[0].prompt, /Keep accent|Classic only/);
  assert.doesNotMatch(h.requests[0].prompt, /Unrelated|opacity: .2|Original phone/);
  assert.match(JSON.stringify(h.packet(0).work), /background.css.*opacity: .5/);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC5: only alignment or a specific departure can settle the task', async () => {
  const { assess } = await import('../../preseed/agents/pi/extensions/todo-validator/packet.ts');
  const packet = { attempt: 'a' };
  const check = (verdict, reason) => assess(packet, JSON.stringify({ ...packet, verdict, reason }));
  assert.equal(check('ALIGNED').accepted, true);
  for (const [verdict, reason] of [['DRIFT', 'Only tool rows changed, not the user prompt.'],
    ['SCOPE', 'Vibe colors changed too.'], ['OVERENGINEERING', 'A new theme registry replaces one existing CSS value.']]) {
    const result = check(verdict, reason);
    assert.equal(result.accepted, false);
    assert.equal(result.gap, true);
    assert.ok(result.reason.includes(reason));
    assert.ok(result.reason.includes(verdict));
  }
  for (const value of [check('DRIFT'), check('NEEDS_TESTS', 'Add tests'), check('SCOPE', 'password=PRIVATE'),
    assess(packet, '{"attempt":"b","verdict":"ALIGNED"}'), assess(packet, '{"attempt":"a","verdict":"DRIFT","verdict":"ALIGNED"}')]) {
    assert.ok(!value.accepted && !value.gap);
    assert.doesNotMatch(value.reason, /PRIVATE/);
  }
});

test('REQ-AGENT-349 AC1: never follow linked or private work paths', async t => {
  const h = await plain(t);
  const outside = join(h.cwd, '../outside.md');
  writeFileSync(outside, 'PRIVATE_BOUNDARY');
  symlinkSync(outside, join(h.cwd, 'link.md'));
  linkSync(outside, join(h.cwd, 'hard.md'));
  await h.file('.env', 'PRIVATE_ENV');
  await h.file('credentials.json', 'PRIVATE_CREDENTIAL');
  for (const p of ['link.md', 'hard.md', '../outside.md', outside]) await h.file(p, undefined, 'read');
  await h.file('component.ts', 'Public file', 'read');
  await h.call(done);
  assert.match(h.requests[0].prompt, /Public file/);
  assert.doesNotMatch(h.requests[0].prompt, /PRIVATE|\.env|credentials|outside.md/);
  await h.settle(0, true);
});

test('REQ-AGENT-347 AC3: exclude unsafe text, failed edits and shell output', async t => {
  const h = await plain(t);
  await h.call({ command: 'echo COMMAND_SENTINEL' }, { output: 'SHELL_SENTINEL' });
  await h.file('secret-example.ts', 'password=SECRET_SENTINEL');
  await h.file('result.md', undefined, 'edit', 1, true);
  await h.file('phone.css', 'button { display: flex }');
  await h.call(done);
  assert.doesNotMatch(h.requests[0].prompt, /SENTINEL|Original phone/);
  assert.match(h.requests[0].prompt, /display: flex/);
  await h.settle(0, true);
});

for (const kind of ['read', 'edit']) {
  test(`REQ-AGENT-347 AC3: a focused ${kind} cannot expose a value below its sensitive label`, async t => {
    const h = await plain(t);
    await h.file('settings.ts', 'const password =\n  "SYNTHETIC_VALUE";', kind, 2);
    await h.call(done);
    assert.doesNotMatch(h.requests[0].prompt, /settings\.ts|SYNTHETIC_VALUE/);
    assert.deepEqual(h.packet(0).operations, [kind]);
    const path = join(h.cwd, 'settings.ts');
    writeFileSync(path, 'const password =\n  "ROTATED_VALUE";');
    utimesSync(path, 1, 2);
    await h.settle(0, true);
    assert.equal(statSync(path).atimeMs, 1000, 'settlement must not reread excluded content');
    assert.equal((await h.list())[0].status, 'completed');
  });
}

test('REQ-AGENT-347 AC3: legacy hints cannot reintroduce a rejected file at settlement', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.call({ action: 'create', subject: 'Layout', metadata: { validation: { files: ['settings.ts', 'result.md'] } } });
  await h.call({ ...done, status: 'in_progress' });
  await h.file('settings.ts', 'const password =\n  "SYNTHETIC_VALUE";', 'edit', 2);
  await h.call(done);
  assert.deepEqual(h.packet(0).operations, ['edit']);
  assert.deepEqual(h.packet(0).work.map(item => item.path), ['result.md']);
  writeFileSync(join(h.cwd, 'settings.ts'), 'Now public');
  await h.settle(0, true);
  assert.equal((await h.list())[0].status, 'completed');
});

test('REQ-AGENT-341 AC3: a focused read shows current shell-written work, never tool claims', async t => {
  const h = await plain(t);
  await h.call({ command: 'change layout' }, { output: 'CLAIM_ONLY' });
  await h.file('phone.css', 'first\n'.repeat(10000) + 'button { opacity: .5 }', 'read', 10001);
  await h.call(done);
  assert.match(h.requests[0].prompt, /opacity: .5/);
  assert.doesNotMatch(h.requests[0].prompt, /CLAIM_ONLY/);
  await h.settle(0, true);
});

test('REQ-AGENT-356 AC1: neither claims nor a plan read count as work', async t => {
  const h = await plain(t, 'READ FIRST: plan.md\nOwn section: Layout\nThen: keep Send visible.');
  const path = join(h.cwd, '../Vault/Notes/Plans/layout.md');
  await h.call({ ...done, status: 'in_progress', activeForm: 'Everything is fixed' });
  await h.call(done);
  assert.equal(h.launches.length, 0);
  await h.activity({ toolName: 'read', input: { path }, isError: false,
    content: [{ type: 'text', text: 'UNRELATED_PLAN' }] });
  await h.call(done);
  assert.equal(h.launches.length, 0);
  await h.file('app.js', 'showButton()', 'read');
  await h.call(done);
  assert.match(h.requests[0].prompt, /showButton/);
  assert.doesNotMatch(h.requests[0].prompt, /UNRELATED_PLAN|Everything is fixed/);
  await h.settle(0, true);
});

test('REQ-AGENT-356 AC1: a focused shell change and an earlier direct edit both stay visible', async t => {
  const h = await plain(t);
  await h.file('button.css', 'opacity: .5', 'edit');
  await h.call({ command: 'update layout' });
  await h.file('toolbar.ts', 'showSend()', 'read');
  await h.call(done);
  assert.match(h.requests[0].prompt, /opacity: .5/);
  assert.match(h.requests[0].prompt, /showSend/);
  await h.settle(0, true);
});

test('REQ-AGENT-356 AC1: non-file delivery uses observed operations, never commands or receipts', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.call({ action: 'create', subject: 'Publish the approved revision' });
  await h.call({ ...done, status: 'in_progress' });
  await h.call({ command: 'git commit -m PRIVATE_OLD' }, { error: true });
  await h.call({ command: 'git -C PRIVATE_PROJECT push origin PRIVATE_HEAD' }, { output: 'PRIVATE_OUTPUT' });
  await h.emit('session_compact');
  await h.call(done);
  assert.match(h.requests[0].prompt, /git push/);
  assert.doesNotMatch(h.requests[0].prompt, /commit|PRIVATE|origin/);
  await h.settle(0, true);
  assert.equal((await h.list())[0].status, 'completed');
});


test('REQ-AGENT-356 AC1: previous reads and distant work in one edited file remain visible', async t => {
  const h = await plain(t);
  await h.file('earlier.ts', 'earlierChange()', 'read');
  await h.file('both.ts', 'editedHeader()\n' + 'x'.repeat(2000) + '\nshellChange()', 'edit');
  await h.file('both.ts', undefined, 'read', 3);
  await h.call(done);
  const work = h.packet(0).work.map(item => item.text).join('\n');
  for (const change of ['earlierChange()', 'editedHeader()', 'shellChange()']) assert.ok(work.includes(change), change);
  await h.settle(0, true);
});

test('REQ-AGENT-347 AC3: a one-line read never sends neighbouring prose after replay', async t => {
  const h = await plain(t);
  writeFileSync(join(h.cwd, 'mixed.md'), 'Private before\nRelevant line\nPrivate after');
  await h.activity({ toolName: 'read', input: { path: 'mixed.md', offset: 2, limit: 1 } });
  await h.emit('session_compact');
  await h.call(done);
  assert.match(h.requests[0].prompt, /Relevant line/);
  assert.doesNotMatch(h.requests[0].prompt, /Private before|Private after/);
  await h.settle(0, true);
});

test('REQ-AGENT-347 AC3: legacy reads stay on one line after replay and another edit', async t => {
  const h = await plain(t);
  writeFileSync(join(h.cwd, 'mixed.md'), 'Private before\nRelevant line\nPrivate after');
  const journal = 'codeflare:todo-validation';
  const { checkpoint } = h.manager.getBranch().findLast(e => e.customType === journal && e.data?.checkpoint).data;
  h.manager.appendCustomEntry(journal, { checkpoint: {
    ...checkpoint, locations: [{ kind: 'read', path: 'mixed.md', line: 2 }],
  } });
  await h.emit('session_compact');
  await h.file('button.css', 'display: flex', 'edit');
  await h.call(done);
  assert.match(h.requests[0].prompt, /Relevant line/);
  assert.match(h.requests[0].prompt, /display: flex/);
  assert.doesNotMatch(h.requests[0].prompt, /Private before|Private after/);
  await h.settle(0, true);
});

test('REQ-AGENT-347 AC5: missing or malformed references cannot block a locked task', async t => {
  for (const reference of ['READ FIRST: missing.md — Scope; Verification',
    'READ FIRST: missing.md\nOwn section: Missing', 'Own section: Missing', 'Related sections: A; B']) {
    const description = `${reference}\nKeep Send visible. No desktop changes.`;
    const h = await plain(t, description);
    await h.file('button.css', 'display: flex');
    await h.call(done);
    assert.equal(h.packet(0).task.description, description);
    await h.settle(0, true);
    assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
    assert.equal((await h.list())[0].description, description);
  }
});

test('REQ-AGENT-349 AC1: local Vault plan files cannot leak through old file hints or edits', async t => {
  const h = await fixture(t);
  const path = 'Vault/Notes/Plans/layout.md';
  mkdirSync(join(h.cwd, 'Vault/Notes/Plans'), { recursive: true });
  await h.control('resume');
  await h.call({ action: 'create', subject: 'Save layout guidance', metadata: { validation: { files: [path] } } });
  await h.call({ ...done, status: 'in_progress' });
  await h.file(path, 'PRIVATE_GUIDANCE', 'edit');
  await h.emit('session_compact');
  await h.call(done);
  assert.doesNotMatch(h.requests[0].prompt, /PRIVATE_GUIDANCE|layout.md/);
  assert.deepEqual(h.packet(0).operations, ['edit']);
  await h.settle(0, true);
});

test('REQ-AGENT-347 AC5: an existing task with legacy section metadata needs no repair', async t => {
  const h = await fixture(t);
  await h.call({ action: 'create', subject: 'Layout', metadata: { validation: {
    sections: [{ path: 'missing.md', heading: 'Obsolete' }], criteria: ['Keep Send visible'],
  } } });
  await h.control('resume');
  await h.call({ ...done, status: 'in_progress' });
  await h.file('app.ts', 'showSend()');
  await h.call(done);
  assert.deepEqual(h.packet(0).task.requirements, ['Keep Send visible']);
  assert.doesNotMatch(h.requests[0].prompt, /missing.md|Obsolete/);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-347 AC2: overlapping tasks keep work on the latest selection across compaction', async t => {
  const h = await plain(t);
  await h.file('first.ts', 'firstOnly()', 'edit');
  await h.call({ action: 'create', subject: 'Independent question' });
  await h.call({ ...done, id: 2, status: 'in_progress' });
  await h.file('second.ts', 'readOnly()', 'read');
  await h.emit('session_compact');
  await h.file('after.ts', 'secondOnly()', 'edit');
  await h.call({ command: 'git commit -m private' });
  await h.call({ ...done, id: 2 });
  assert.equal(h.requests.length, 1);
  assert.match(h.requests[0].prompt, /readOnly/);
  assert.match(h.requests[0].prompt, /secondOnly/);
  assert.doesNotMatch(h.requests[0].prompt, /firstOnly/);
  assert.deepEqual(h.packet(0).operations, ['git commit']);
  await h.settle(0, true);
  await h.file('more.ts', 'backOnFirst()', 'read');
  await h.call(done);
  assert.match(h.requests[1].prompt, /firstOnly/);
  assert.match(h.requests[1].prompt, /backOnFirst/);
  assert.doesNotMatch(h.requests[1].prompt, /readOnly|secondOnly|git commit/);
  await h.settle(1, true);
});

test('REQ-AGENT-347 AC2: overlapping remediation requires a fresh task selection and keeps sibling work separate', async t => {
  const h = await plain(t, 'Qualify the graph runtime');
  const select = id => h.call({ ...done, id, status: 'in_progress' });
  await h.file('graph.ts', 'graphOnly()');
  const details = { boundaryToolUseId: 'push-a', head: 'a'.repeat(40) };
  h.manager.appendCustomMessageEntry('pr-boundary-launch-plan', 'Review', false, details);
  await h.call({ action: 'create', subject: 'Upgrade the context runtime' });
  await select(2);
  await h.file('context.ts', 'contextOnly()');
  h.manager.appendCustomMessageEntry('pr-boundary-fix-follow-up', 'Remediation', false, details);
  await h.emit('session_compact');
  const write = { toolCallId: 'fix', toolName: 'write', input: { path: 'fixture.json' } };
  const [blocked] = await h.emit('tool_call', write);
  assert.ok(blocked?.block && /in_progress/.test(blocked.reason), 'do not guess which task owns the fix');
  await h.emit('tool_execution_end', { ...write, isError: true });
  await select(1);
  await h.emit('session_compact');
  await h.file('fixture.json', 'graphFixture()');
  await h.call(done);
  assert.match(h.requests[0].prompt, /graphFixture/);
  assert.match(h.requests[0].prompt, /graphOnly/);
  assert.doesNotMatch(h.requests[0].prompt, /contextOnly/);
  await h.settle(0, true);
  await h.control('pause');
  await h.control('resume');
  await h.emit('session_compact');
  await h.call({ ...done, id: 2 });
  assert.match(h.requests[1].prompt, /contextOnly/);
  assert.doesNotMatch(h.requests[1].prompt, /graphOnly|graphFixture|fixture.json/);
  await h.settle(1, true);
});

const journal = 'codeflare:todo-validation';
const savedWork = (h, id) => h.manager.getBranch().findLast(e => e.customType === journal && e.data?.checkpoint?.id === id).data.checkpoint;
const remediation = h => h.manager.appendCustomMessageEntry('pr-boundary-fix-follow-up', 'Remediation', false);
const select = (h, id) => h.call({ ...done, id, status: 'in_progress' });

// Earlier releases accumulated observations even when remediation interrupted two tasks.
test('REQ-AGENT-364 AC5: retry excludes only unowned remediation work across cumulative checkpoints', async t => {
  const h = await plain(t, 'Qualify the graph runtime');
  await h.call({ action: 'create', subject: 'Upgrade the context runtime' });
  await select(h, 2);
  await h.file('bridge.ts', 'contextBridge()');
  await h.call({ command: 'git status' });
  const prior = savedWork(h, 2);
  remediation(h);
  writeFileSync(join(h.cwd, 'fixture.json'), 'graphOnly()');
  const ambiguous = { kind: 'write', path: 'fixture.json', line: 1 };
  h.manager.appendCustomEntry(journal, { checkpoint: { ...prior, locations: [ambiguous, ...prior.locations], operations: [...prior.operations, 'git push'] } });
  await h.call({ ...done, status: 'pending' });
  writeFileSync(join(h.cwd, 'hooks.ts'), 'contextHooks()');
  h.manager.appendCustomEntry(journal, { checkpoint: { ...prior, locations: [
    { kind: 'edit', path: 'hooks.ts', line: 1 }, ambiguous, ...prior.locations,
  ], operations: [...prior.operations, 'git push'] } });
  await h.emit('session_shutdown', { reason: 'reload' });
  await h.emit('session_start', { reason: 'reload' });
  await h.control('resume');
  await h.call({ ...done, id: 2 });
  assert.deepEqual(h.packet(0).work.map(w => w.path), ['hooks.ts', 'bridge.ts']);
  assert.deepEqual(h.packet(0).operations, prior.operations);
  await h.settle(0, false, 'Bridge scope is too broad');
  await h.control('pause');
  await h.control('resume');
  await h.emit('session_compact');
  assert.match(await h.call({ action: 'get', id: 2 }, { readText: true }), /reopened.*Bridge scope/);
  await select(h, 2);
  await h.file('bridge.ts', 'narrowBridge()', 'edit');
  await h.emit('session_compact');
  await h.call({ ...done, id: 2 });
  assert.match(h.requests[1].prompt, /narrowBridge/);
  assert.doesNotMatch(h.requests[1].prompt, /graphOnly|fixture.json|git push/);
  await h.settle(1, true);
});

test('REQ-AGENT-364 AC5: ambiguous activity alone cannot qualify, but a fresh edit at the same location can', async t => {
  const h = await plain(t);
  await h.call({ action: 'create', subject: 'Second task' });
  await select(h, 2);
  remediation(h);
  writeFileSync(join(h.cwd, 'app.ts'), 'unowned()');
  h.manager.appendCustomEntry(journal, { checkpoint: { ...savedWork(h, 2),
    locations: [{ kind: 'edit', path: 'app.ts', line: 1 }], operations: ['shell'] } });
  await h.emit('session_compact');
  await select(h, 2);
  await h.call({ ...done, id: 2 });
  assert.equal((await h.list())[1].status, 'in_progress');
  assert.match(await h.call({ action: 'get', id: 2 }, { readText: true }), /no usable local work/i);
  await h.file('app.ts', 'owned()', 'edit');
  await h.emit('session_compact');
  await h.call({ ...done, id: 2 });
  assert.deepEqual(h.packet(0).work.map(w => w.text), ['owned()']);
  assert.deepEqual(h.packet(0).operations, []);
  await h.settle(0, true);
});

test('REQ-AGENT-364 AC5: legacy promotion after reselection qualifies only the repeated edit', async t => {
  const h = await plain(t);
  await h.call({ action: 'create', subject: 'Second task' });
  await select(h, 2);
  const prior = savedWork(h, 2);
  const record = locations => h.manager.appendCustomEntry(journal, { checkpoint: { ...prior, locations } });
  const a = { kind: 'edit', path: 'a.ts', line: 1 };
  const b = { kind: 'edit', path: 'b.ts', line: 1 };
  remediation(h);
  writeFileSync(join(h.cwd, a.path), 'unownedA()');
  record([a]);
  writeFileSync(join(h.cwd, b.path), 'unownedB()');
  record([b, a]);
  await select(h, 2);
  writeFileSync(join(h.cwd, a.path), 'ownedA()');
  record([a, b]);
  await h.emit('session_compact');
  await h.call({ ...done, id: 2 });
  assert.deepEqual(h.packet(0).work.map(w => w.text), ['ownedA()']);
  await h.settle(0, true);
});

test('REQ-AGENT-364 AC5: ambiguous reads cannot evict the only owned read from legacy replay', async t => {
  const h = await plain(t);
  await h.call({ action: 'create', subject: 'Second task' });
  await select(h, 2);
  await h.file('owned.ts', 'originalRead()', 'read');
  const prior = savedWork(h, 2);
  let locations = prior.locations;
  remediation(h);
  for (const path of ['a.ts', 'b.ts', 'c.ts']) {
    writeFileSync(join(h.cwd, path), 'unowned()');
    locations = [{ kind: 'read', path, line: 1, limit: 1 }, ...locations].slice(0, 3);
    h.manager.appendCustomEntry(journal, { checkpoint: { ...prior, locations } });
  }
  await select(h, 2);
  h.manager.appendCustomEntry(journal, { checkpoint: { ...prior, locations } });
  await h.emit('session_compact');
  await h.call({ ...done, id: 2 });
  assert.deepEqual(h.packet(0).work.map(w => w.text), ['originalRead()']);
  await h.settle(0, true);
});

test('REQ-AGENT-364 AC5: legacy reselection and intent replacement do not inherit old exclusions', async t => {
  const h = await plain(t);
  await h.call({ action: 'create', subject: 'Second task' });
  await select(h, 2);
  remediation(h);
  const location = { kind: 'edit', path: 'app.ts', line: 1 };
  h.manager.appendCustomEntry(journal, { checkpoint: { ...savedWork(h, 2), locations: [location] } });
  await select(h, 2);
  await h.revise({ action: 'update', id: 2, description: 'Fix the app layout' });
  await select(h, 2);
  writeFileSync(join(h.cwd, 'app.ts'), 'correctedLayout()');
  h.manager.appendCustomEntry(journal, { checkpoint: { ...savedWork(h, 2), locations: [location] } });
  await h.emit('session_compact');
  await h.call({ ...done, id: 2 });
  assert.deepEqual(h.packet(0).work.map(w => w.text), ['correctedLayout()']);
  await h.settle(0, true);
});

test('REQ-AGENT-364 AC5: legacy single-owner remediation survives replay', async t => {
  const h = await plain(t);
  remediation(h);
  writeFileSync(join(h.cwd, 'app.ts'), 'singleOwner()');
  h.manager.appendCustomEntry(journal, { checkpoint: { ...savedWork(h, 1),
    locations: [{ kind: 'edit', path: 'app.ts', line: 1 }] } });
  await h.emit('session_compact');
  await h.call(done);
  assert.match(h.requests[0].prompt, /singleOwner/);
  await h.settle(0, true);
});

test('REQ-AGENT-347 AC2: a delayed result stays with the task selected at tool admission', async t => {
  const h = await plain(t);
  const call = { toolName: 'edit', toolCallId: 'edit-a', input: { path: 'phone.ts' } };
  assert.deepEqual(await h.emit('tool_call', call), []);
  const [denied] = await h.emit('tool_call', { toolCallId: 'early', toolName: 'todo', input: done });
  assert.match(denied?.reason ?? '', /in flight/i);
  await h.call({ action: 'create', subject: 'Second task' });
  await h.call({ ...done, id: 2, status: 'in_progress' });
  await h.file('other.ts', 'secondOnly()');
  writeFileSync(join(h.cwd, 'phone.ts'), 'phoneOnly()');
  await h.emit('tool_result', { ...call, isError: false });
  await h.emit('tool_execution_end', call);
  await h.call({ ...done, id: 2 });
  assert.deepEqual(h.packet(0).work.map(w => w.path), ['other.ts']);
  await h.settle(0, true);
  await h.call(done);
  assert.deepEqual(h.packet(1).work.map(w => w.path), ['phone.ts']);
  await h.settle(1, true);
});

test('REQ-AGENT-347 AC2: a completion cannot race a later sibling edit', async t => {
  const h = await plain(t);
  const completion = { toolCallId: 'finish', toolName: 'todo', input: done };
  assert.deepEqual(await h.emit('tool_call', completion), []);
  const edit = { toolName: 'edit', toolCallId: 'outer/1', parentToolCallId: 'outer', input: { path: 'app.ts' } };
  const [denied] = await h.emit('tool_call', edit);
  assert.ok(denied?.block);
  await h.emit('tool_execution_end', { ...edit, isError: true });
  await h.emit('tool_execution_end', { ...completion, isError: true });
  await h.file('app.ts', 'showSend()', 'edit');
  await h.call(done);
  assert.match(h.requests[0].prompt, /showSend/);
  await h.settle(0, true);
});

test('REQ-AGENT-347 AC4: pause revokes in-flight evidence but not a real rejection', async t => {
  const h = await plain(t);
  await h.file('phone.ts', 'wrongLayout()');
  await h.call(done);
  await h.settle(0, false);
  await h.call({ ...done, status: 'in_progress' });
  const call = { toolName: 'bash', toolCallId: 'late', input: { command: 'git push' } };
  await h.emit('tool_call', call);
  await h.control('pause');
  await h.call(done);
  await h.control('resume');
  assert.equal((await h.list())[0].status, 'pending');
  await h.call({ ...done, status: 'in_progress' });
  await h.emit('tool_result', { ...call, isError: false });
  await h.emit('tool_execution_end', call);
  await h.file('phone.ts', 'correctedLayout()', 'edit');
  await h.call(done);
  assert.match(h.requests[1].prompt, /correctedLayout/);
  assert.doesNotMatch(h.requests[1].prompt, /wrongLayout|git push/);
  await h.settle(1, true);
});

test('REQ-AGENT-356 AC1: a shell-only transcript export can finish without a second read or exposing the session', async t => {
  const h = await plain(t, 'Save the current session to Uploads without changing the original.');
  await h.call({ command: 'cp PRIVATE_SOURCE PRIVATE_TARGET' }, { error: true });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: `python3 - <<'PY'\nfrom pathlib import Path\n(Path.home() / 'Uploads/PRIVATE.jsonl').write_bytes(data)\nPY` },
    { output: 'PRIVATE_TARGET (3250456 bytes)' });
  await h.emit('session_compact');
  await h.call(done);
  assert.deepEqual(h.packet(0).operations, ['shell']);
  assert.doesNotMatch(h.requests[0].prompt, /PRIVATE|python3|write_bytes|3250456/);
  await h.settle(0, true);
  assert.equal((await h.list())[0].status, 'completed');
});

test('REQ-AGENT-349 AC1: file operations outside excerpt scope count without forwarding paths or contents', async t => {
  for (const [tool, path] of [['read', '../PRIVATE.jsonl'], ['write', 'PRIVATE.jsonl'], ['edit', '/tmp/PRIVATE.md']]) {
    const h = await plain(t);
    await h.activity({ toolName: tool, input: { path, content: 'PRIVATE_INPUT' },
      content: [{ type: 'text', text: 'PRIVATE_RESULT' }], isError: false });
    await h.emit('session_compact');
    await h.call(done);
    assert.deepEqual(h.packet(0).operations, [tool]);
    assert.deepEqual(h.packet(0).work, []);
    assert.doesNotMatch(h.requests[0].prompt, /PRIVATE/);
    await h.settle(0, true);
  }
});

test('REQ-AGENT-347 AC2: a completed interview is work, not permission or raw answers', async t => {
  const h = await plain(t, 'Gather requirements only. Do not start implementation.');
  const question = 'PRIVATE_QUESTION';
  const input = { questions: [{ question, options: [{ label: 'PRIVATE_CHOICE' }, { label: 'Other choice' }] }] };
  const answer = { kind: 'option', questionIndex: 0, question, answer: 'PRIVATE_CHOICE' };
  const event = { toolName: 'ask_user_question', input, isError: false, details: { cancelled: false, answers: [answer] } };
  await h.activity({ ...event, details: { ...event.details, cancelled: true } });
  await h.activity({ ...event, isError: true });
  await h.activity({ ...event, details: { cancelled: false, answers: [] } });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.activity(event);
  await h.emit('session_compact');
  await h.call(done);
  assert.deepEqual(h.packet(0).operations, ['questionnaire answered']);
  assert.doesNotMatch(h.requests[0].prompt, /PRIVATE_|authorized|permission granted/);
  await h.settle(0, true);
  await h.call({ action: 'create', subject: 'Confirm delivery preferences' });
  await h.call({ ...done, id: 2, status: 'in_progress' });
  await h.call({ ...done, id: 2 });
  assert.equal((await h.list())[1].status, 'in_progress');
  await h.activity({ ...event, details: { cancelled: false, automatic: true, answers: [{ ...answer, automatic: true }] } });
  await h.call({ ...done, id: 2 });
  assert.deepEqual(h.packet(1).operations, ['questionnaire answered automatically']);
  assert.doesNotMatch(h.requests[1].prompt, /PRIVATE_/);
  await h.settle(1, true);
});

test('REQ-AGENT-349 AC1: observed local plan references cannot qualify as work or affect settlement', async t => {
  const h = await plain(t, 'READ FIRST at task start/resume: plan.md\nExecution reference: ./layout notes.md\nThen: keep Send visible.');
  await h.file('plan.md', 'PRIVATE_PLAN', 'read');
  await h.file('layout notes.md', 'PRIVATE_LAYOUT', 'read');
  await h.call(done);
  assert.equal(h.launches.length, 0);
  await h.file('app.js', 'showSend()', 'edit');
  await h.call(done);
  assert.match(h.requests[0].prompt, /showSend/);
  assert.doesNotMatch(h.requests[0].prompt, /PRIVATE_PLAN|PRIVATE_LAYOUT/);
  writeFileSync(join(h.cwd, 'plan.md'), 'Revised plan');
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-349 AC2: legacy plan locations and file hints never enter a restored assignment', async t => {
  const h = await fixture(t);
  await h.call({ action: 'create', subject: 'Fix layout', metadata: { validation: {
    sections: [{ path: 'guide.md', heading: 'Layout' }], files: ['guide.md'],
  } } });
  await h.control('resume');
  await h.call({ ...done, status: 'in_progress' });
  await h.file('guide.md', 'PRIVATE_GUIDANCE', 'read');
  await h.file('app.ts', 'fitLayout()');
  await h.emit('session_compact');
  await h.call(done);
  assert.doesNotMatch(h.requests[0].prompt, /PRIVATE_GUIDANCE|guide.md/);
  writeFileSync(join(h.cwd, 'guide.md'), 'Changed');
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-349 AC1: complete execution paths in prose and labels exclude reads and edits', async t => {
  const h = await plain(t, 'Follow the implementation plan in layout.md. Update app.md.\nExecution reference: "Layout - mobile.md"\nREAD FIRST: Screen - tablet.md — Layout');
  const plans = ['layout.md', 'Layout - mobile.md', 'Screen - tablet.md'];
  for (const path of plans) await h.file(path, 'GUIDANCE_ONLY', 'read');
  await h.call(done);
  assert.equal(h.launches.length, 0);
  for (const path of plans) await h.file(path, 'REVISED_GUIDANCE', 'edit');
  await h.call(done);
  assert.equal(h.launches.length, 0);
  await h.file('app.md', 'Show the Send button', 'edit');
  await h.call(done);
  assert.deepEqual(h.packet(0).work.map(item => item.path), ['app.md']);
  assert.doesNotMatch(h.requests[0].prompt, /GUIDANCE/);
  for (const path of plans) writeFileSync(join(h.cwd, path), 'New guidance');
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-349 AC1: a requested local plan deliverable counts only as an operation', async t => {
  const h = await plain(t, 'Write the implementation plan in rollout.md.');
  await h.file('rollout.md', 'PRIVATE_ROLLOUT', 'write');
  await h.call(done);
  assert.deepEqual(h.packet(0).operations, ['write']);
  assert.deepEqual(h.packet(0).work, []);
  assert.doesNotMatch(h.requests[0].prompt, /PRIVATE_ROLLOUT/);
  await h.settle(0, true);
});

for (const [reference, guidance, work] of [
  ['Execution reference: Layout.md for mobile.md', 'Layout.md for mobile.md', 'Layout.md'],
  ['Execution reference: Layout.md to Mobile Guide.md', 'Layout.md to Mobile Guide.md', 'Layout.md'],
  ['Plan reference = Layout.md to Mobile Migration.md', 'Layout.md to Mobile Migration.md', 'Layout.md'],
  ['Follow the plan in layout.md before you edit app.ts.', 'layout.md', 'app.ts'],
  ['Follow the plan in layout.md before editing.', 'layout.md', 'app.ts'],
  ['Use "Layout. Mobile.md" as the execution reference.', 'Layout. Mobile.md', 'Layout'],
  ['Follow the plan in layout.md to fix app.ts.', 'layout.md', 'app.ts'],
  ['Use layout.md as the execution reference.', 'layout.md', 'app.ts'],
  ['Follow the plan in docs/./guide.md before editing app.ts.', 'docs/guide.md', 'app.ts'],
  ['Use layout.md as the implementation plan.', 'layout.md', 'app.ts'],
  ['Use `docs/./guide.md` as the execution reference.', 'docs/guide.md', 'guide.md'],
  ['READ FIRST: docs/./layout.md', 'docs/layout.md', 'layout.md'],
  ['Execution reference: "Layout - mobile.md"', 'Layout - mobile.md', 'Layout'],
  ['Execution reference: Layout.md - mobile.md', 'Layout.md - mobile.md', 'Layout.md'],
]) {
  test(`REQ-AGENT-349 AC1: only the complete guidance path is excluded for ${reference}`, async t => {
    const h = await plain(t, reference);
    mkdirSync(join(h.cwd, 'docs'), { recursive: true });
    await h.file(guidance, 'PRIVATE_PLAN', 'read');
    await h.file(guidance, 'EDITED_PLAN', 'edit');
    await h.call(done);
    assert.equal(h.launches.length, 0);
    await h.file(work, 'actual change', 'edit');
    await h.call(done);
    assert.deepEqual(h.packet(0).work.map(item => item.path), [work]);
    assert.doesNotMatch(h.requests[0].prompt, /PRIVATE_PLAN|EDITED_PLAN/);
    writeFileSync(join(h.cwd, guidance), 'New instructions');
    await h.settle(0, true);
    assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  });
}
