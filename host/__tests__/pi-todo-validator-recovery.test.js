import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { check, create, criterion, done, fixture, proof, request } from '../__fixtures__/pi-todo-validator.mjs';

const edit = (...criteria) => ({ action: 'update', id: 1, metadata: { validation: { files: ['result.md'], criteria } } });
const get = h => h.call({ action: 'get', id: 1 }, { readText: true });
const run = h => h.call({ command: check });
const start = { action: 'update', id: 1, status: 'in_progress' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd });
const commit = cwd => { git(cwd, 'add', 'result.md'); git(cwd, 'commit', '-qm', 'First commit'); };

for (const checking of [false, true]) test(`REQ-AGENT-347 AC6: invalid nested edit preserves proof and live review (checking=${checking})`, async t => {
  const h = await fixture(t);
  await h.prepare();
  if (checking) { await h.call(done); await tick(); }
  const before = await h.list();
  const result = await h.call({ ...edit({ ...criterion, requirement: '' }), ...(checking && { status: 'pending' }) },
    { nested: true, allowBlock: true });
  assert.match(result, /Codeflare policy/i);
  assert.deepEqual(await h.list(), before);
  if (!checking) { await h.call(done); await tick(); }
  assert.ok(h.packet(0).evidence.some(e => e.output === proof));
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC5: packet-local check citations bind to the latest results, not provider call IDs', async t => {
  const h = await fixture(t);
  await h.prepare();
  const second = { ...criterion, id: 'M2', check: 'verify keyboard' };
  await h.revise(edit(criterion, second));
  await h.call({ command: check }, { error: true, output: 'Old failure' });
  await h.call({ command: second.check }, { output: 'Keyboard works' });
  await h.call({ command: check }, { nested: true });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  const receipts = packet.evidence.filter(e => e.kind === 'receipt');
  assert.deepEqual(receipts.map(e => [e.id, e.output]), [['result/0', 'Keyboard works'], ['result/1', proof]]);
  h.requests[0].finish(JSON.stringify({ attempt: packet.attempt, findings: [
    { id: 'M1', verdict: 'SATISFIED', evidence: ['file/0', 'result/1'], reason: 'Fits' },
    { id: 'M2', verdict: 'SATISFIED', evidence: ['file/0', 'result/0'], reason: 'Reachable' },
  ] }));
  await tick();
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-344 AC1: get exposes scoped checks and complete actionable feedback after replay', async t => {
  const h = await fixture(t);
  await h.prepare();
  assert.match(await h.call({ action: 'update', id: 1, metadata: { other: 'UNRELATED_METADATA' } }, { allowBlock: true }), /Codeflare policy/);
  const before = await get(h);
  for (const field of [criterion.id, criterion.requirement, check, 'result.md', 'captured']) assert.ok(before.includes(field), field);
  assert.doesNotMatch(before, /UNRELATED_METADATA/);
  await h.call(done);
  await tick();
  await h.settle(0, false, `${'Good observation. '.repeat(21)}Fix keyboard wrapping.\nPreserve the draft.`);
  assert.ok(h.states.at(-1).tasks[0].reason.length <= 240);
  await h.emit('session_compact');
  assert.match(await get(h), /Good observation.*Fix keyboard wrapping. Preserve the draft/s);
  assert.equal(h.messages.length, 1);
});

test('REQ-AGENT-347 AC3: unsafe evidence prevents review without leaking or losing the cause', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await h.call(create);
  await h.call(start);
  writeFileSync(join(h.cwd, 'result.md'), 'Authorization: Bearer PRIVATE_SENTINEL');
  await run(h);
  const refusal = await h.call(done, { readText: true });
  assert.match(refusal, /unsafe/i);
  assert.doesNotMatch(JSON.stringify([await get(h), h.messages, h.states]), /PRIVATE_SENTINEL/);
  assert.equal(h.requests.length, 0);
  writeFileSync(join(h.cwd, 'result.md'), 'Safe replacement');
  await run(h);
  await h.call(done);
  await tick();
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC5: unsafe result invalidates the last receipt and explains the capture failure', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ command: check }, { output: 'token=PRIVATE_SENTINEL' });
  assert.match(await get(h), /unsafe/i);
  assert.doesNotMatch(await get(h), /PRIVATE_SENTINEL/);
  await h.call(done);
  await tick();
  assert.equal(h.requests.length, 0);
  assert.equal((await h.list())[0].status, 'in_progress');
  await run(h);
  await h.call(done);
  await tick();
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-352 AC7: invalid evaluator output is not an implementation finding', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  await tick();
  h.requests[0].finish('not JSON PRIVATE_SENTINEL');
  await tick();
  assert.equal(h.states.at(-1).tasks[0].validation, 'unverified');
  assert.match(await get(h), /review.*JSON/i);
  assert.doesNotMatch(JSON.stringify(h.messages), /PRIVATE_SENTINEL|address the gap/i);
  assert.equal((await h.list())[0].status, 'pending');
});

test('REQ-AGENT-349 AC4: greenfield nested project accepts fresh checks after init and first commit, never an old receipt', async t => {
  const h = await fixture(t);
  const dir = join(h.cwd, 'site');
  mkdirSync(dir);
  writeFileSync(join(dir, 'result.md'), 'Site');
  await h.control('resume');
  await h.input(request);
  await h.call({ ...create, metadata: { validation: { criteria: [criterion], files: ['site/result.md'] } } });
  await h.call(start);
  await run(h);
  git(dir, 'init', '-q');
  await h.call({ command: 'initialize project' });
  await h.call(done);
  await tick();
  assert.notEqual((await h.list())[0].status, 'completed');
  await run(h);
  assert.match(await get(h), /captured/);
  commit(dir);
  await h.call({ command: 'create first commit' });
  await h.call(done);
  await tick();
  assert.notEqual((await h.list())[0].status, 'completed');
  await run(h);
  await h.call(done);
  await tick();
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-349 AC3: an unborn repository is reviewable but replacing its Git directory is not', async t => {
  const h = await fixture(t);
  git(h.cwd, 'init', '-q');
  await h.prepare();
  await h.call(done);
  await tick();
  assert.equal(h.packet(0).evidence.find(e => e.kind === 'file').head, null);
  renameSync(join(h.cwd, '.git'), join(h.cwd, 'saved'));
  git(h.cwd, 'init', '-q');
  await h.settle(0, true);
  assert.equal((await h.list())[0].status, 'pending');
  await h.call(start);
  await run(h);
  await h.call(done);
  assert.equal(h.requests.length, 1);
  assert.notEqual((await h.list())[0].status, 'completed');
});

test('REQ-AGENT-349 AC3: do not adopt a populated checkout in place of an unversioned workspace', async t => {
  const h = await fixture(t);
  await h.prepare();
  git(h.cwd, 'init', '-q');
  commit(h.cwd);
  await run(h);
  await h.call(done);
  assert.notEqual((await h.list())[0].status, 'completed');
  assert.equal(h.requests.length, 0);
});

for (const replacement of ['unborn', 'populated']) test(`REQ-AGENT-349 AC3: a description edit cannot authorize a substituted ${replacement} checkout`, async t => {
  const h = await fixture(t);
  if (replacement === 'unborn') git(h.cwd, 'init', '-q');
  await h.prepare();
  if (replacement === 'unborn') renameSync(join(h.cwd, '.git'), join(h.cwd, 'saved'));
  git(h.cwd, 'init', '-q');
  if (replacement === 'populated') commit(h.cwd);
  await h.revise({ action: 'update', id: 1, description: 'Also keep Send visible in landscape.' });
  await run(h);
  await h.call(done);
  await tick();
  assert.equal((await h.list())[0].status, 'in_progress');
  assert.equal(h.requests.length, 0);
  assert.match(await get(h), /checkout|repository|baseline/i);
});

test('REQ-AGENT-349 AC3: a reordered file list preserves retained checkout trust after a failed capture', async t => {
  const h = await fixture(t);
  await h.prepare();
  git(h.cwd, 'init', '-q');
  commit(h.cwd);
  writeFileSync(join(h.cwd, 'added.md'), 'invalid\0text');
  const validation = { files: ['added.md', 'result.md'], criteria: [criterion] };
  await h.revise({ action: 'update', id: 1, metadata: { validation } });
  writeFileSync(join(h.cwd, 'added.md'), 'New evidence');
  await h.emit('session_compact');
  await run(h);
  await h.call(done);
  await tick();
  assert.equal((await h.list())[0].status, 'in_progress');
  assert.equal(h.requests.length, 0);
});

test('REQ-AGENT-349 AC1/2: mixed edits bind only new paths at the new HEAD and forget removed paths', async t => {
  const h = await fixture(t);
  git(h.cwd, 'init', '-q');
  commit(h.cwd);
  await h.prepare();
  const declare = files => h.revise({ action: 'update', id: 1, metadata: { validation: { files, criteria: [criterion] } } });
  await declare(['result.md', 'discarded.md']);
  writeFileSync(join(h.cwd, 'added.md'), 'Added at the second commit');
  git(h.cwd, 'add', 'added.md');
  commit(h.cwd);
  await declare(['added.md', 'result.md']);
  writeFileSync(join(h.cwd, 'discarded.md'), 'Committed while out of scope');
  git(h.cwd, 'add', 'discarded.md');
  git(h.cwd, 'commit', '-qm', 'Restore the dropped path');
  await declare(['discarded.md', 'added.md', 'result.md']);
  await run(h);
  await h.call(done);
  await tick();
  const files = h.packet(0).evidence.filter(e => e.kind === 'file');
  assert.deepEqual(files.map(f => [f.path, f.contents[f.base.oid]]), [
    ['discarded.md', 'Committed while out of scope'],
    ['added.md', 'Added at the second commit'], ['result.md', 'Original phone layout'],
  ]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-349 AC1/2: a paused removal ends the binding even when the same file list returns', async t => {
  const h = await fixture(t);
  const path = join(h.cwd, 'extra.md');
  git(h.cwd, 'init', '-q');
  writeFileSync(path, 'Original extra');
  git(h.cwd, 'add', 'extra.md');
  commit(h.cwd);
  await h.prepare();
  const declare = files => h.call({ action: 'update', id: 1, metadata: { validation: { files, criteria: [criterion] } } });
  const both = ['result.md', 'extra.md'];
  await h.revise({ action: 'update', id: 1, metadata: { validation: { files: both, criteria: [criterion] } } });
  await h.control('pause');
  await declare(['result.md']);
  writeFileSync(path, 'Reintroduced extra');
  git(h.cwd, 'commit', '-qam', 'Change both files during pause');
  await declare(both);
  writeFileSync(path, 'At resume');
  git(h.cwd, 'commit', '-qam', 'Change extra before resume');
  await run(h);
  await h.emit('session_compact');
  assert.equal(h.requests.length, 0);
  await h.control('resume');
  writeFileSync(path, 'After resume');
  git(h.cwd, 'commit', '-qam', 'Change extra before proof');
  await run(h);
  await h.call(done);
  await tick();
  const files = h.packet(0).evidence.filter(e => e.kind === 'file');
  assert.deepEqual(files.map(f => [f.path, f.contents[f.base.oid]]), [
    ['result.md', 'Original phone layout'], ['extra.md', 'At resume'],
  ]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

// Persist the positional journal format from before per-path checkout identities.
async function positionalTask(t, count, kind = 'unversioned') {
  const h = await fixture(t, { persisted: true });
  const files = ['result.md', 'extra.md'].slice(0, count);
  if (count === 2) writeFileSync(join(h.cwd, 'extra.md'), 'Second deliverable');
  const validation = { files, criteria: [criterion] };
  await h.call({ ...create, metadata: { validation } });
  await h.call(start);
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const { dev, ino } = statSync(h.cwd);
  const revision = digest([create.subject, create.description, validation, undefined]);
  const root = kind === 'unversioned' ? null : h.cwd;
  let head = null, checkout;
  if (root) {
    git(root, 'init', '-q');
    if (kind === 'committed') {
      commit(root);
      head = git(root, 'rev-parse', 'HEAD').toString().trim();
    } else {
      const dot = statSync(join(root, '.git'));
      checkout = digest([root, dot.dev, dot.ino, git(root, 'symbolic-ref', 'HEAD').toString().trim()]);
    }
  }
  const scope = digest([h.cwd, 1, files, files.map(() => [root, dev, ino])]);
  const baseline = { scope, files: files.map(() => ({ head, checkout, index: null, worktree: null })) };
  h.manager.appendCustomEntry('codeflare:todo-validation', { checkpoint: { id: 1, revision, baseline } });
  await h.emit('session_shutdown', { reason: 'resume' });
  return h;
}

for (const count of [1, 2]) {
  test(`REQ-AGENT-349 AC5: a verified positional checkpoint resumes (file count: ${count})`, async t => {
    const h = await positionalTask(t, count);
    await h.emit('session_start', { reason: 'resume' });
    await h.control('resume');
    await run(h);
    await h.call(done);
    await tick();
    assert.equal(h.requests.length, 1);
    assert.equal(h.packet(0).evidence.filter(e => e.kind === 'file').length, count);
    await h.settle(0, true);
    assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  });

  for (const action of ['check', 'edit']) test(`REQ-AGENT-349 AC5: substitution before ${action} cannot rebind positional evidence (file count: ${count})`, async t => {
    const h = await positionalTask(t, count);
    git(h.cwd, 'init', '-q');
    commit(h.cwd);
    await h.emit('session_start', { reason: 'resume' });
    await h.control('resume');
    if (action === 'edit') await h.revise({ action: 'update', id: 1, description: 'Revised layout' });
    await run(h);
    await h.call(done);
    await tick();
    assert.equal((await h.list())[0].status, 'in_progress');
    assert.equal(h.requests.length, 0);
    assert.match(await get(h), /restore|original checkout/i);
  });
}

for (const edited of [false, true]) test(`REQ-AGENT-349 AC5: a rejected positional checkout can recover when the original Git directory returns (edited=${edited})`, async t => {
  const h = await positionalTask(t, 1, 'unborn');
  const dot = join(h.cwd, '.git'), original = join(h.cwd, 'original');
  renameSync(dot, original);
  git(h.cwd, 'init', '-q');
  await h.emit('session_start', { reason: 'resume' });
  await h.control('resume');
  await run(h);
  await h.call(done);
  await tick();
  assert.equal((await h.list())[0].status, 'in_progress');
  assert.equal(h.requests.length, 0);
  if (edited) await h.revise({ action: 'update', id: 1, description: 'Keep the landscape layout reachable.' });
  renameSync(dot, join(h.cwd, 'replacement'));
  renameSync(original, dot);
  await h.call({ command: check }, { output: 'Landscape passed after restoration' });
  await h.call(done);
  await tick();
  assert.equal(h.requests.length, 1);
  assert.equal(h.packet(0).task.description, edited ? 'Keep the landscape layout reachable.' : create.description);
  assert.deepEqual(h.packet(0).evidence.filter(e => e.kind === 'receipt').map(e => e.output), ['Landscape passed after restoration']);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-349 AC5: a positional commit without a Git directory identity needs explicit recovery', async t => {
  const h = await positionalTask(t, 1, 'committed');
  await h.emit('session_start', { reason: 'resume' });
  await h.control('resume');
  await h.revise({ action: 'update', id: 1, description: 'New brief' });
  await h.emit('session_compact');
  await run(h);
  await h.call(done);
  await tick();
  assert.equal((await h.list())[0].status, 'in_progress');
  assert.equal(h.requests.length, 0);
  assert.match(await get(h), /new Todo|new task/i);
});

test('REQ-AGENT-341 AC3/5: changing the proof method keeps the requirement and needs fresh evidence', async t => {
  const h = await fixture(t);
  await h.prepare();
  const revised = { ...criterion, check: 'read outline' };
  await h.revise(edit(revised));
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: revised.check }, { output: 'Outline covers the phone layout' });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  assert.deepEqual(packet.criteria, [revised]);
  assert.doesNotMatch(JSON.stringify(packet), /verify 360px/);
  assert.deepEqual(packet.evidence.filter(e => e.kind === 'receipt').map(e => e.command), [revised.check]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC5: a blocked check cannot leave a prior successful receipt active', async t => {
  const h = await fixture(t);
  await h.prepare();
  const event = { toolCallId: 'blocked', toolName: 'bash' };
  await h.emit('tool_execution_start', { ...event, args: { command: check } });
  await h.emit('tool_execution_end', { ...event, isError: true, result: { content: [{ type: 'text', text: 'PRIVATE_SENTINEL' }] } });
  await h.call(done);
  await tick();
  assert.equal((await h.list())[0].status, 'in_progress');
  assert.match(await get(h), /rerun|proof/i);
  assert.doesNotMatch(await get(h), /PRIVATE_SENTINEL/);
  assert.equal(h.requests.length, 0);
});

test('REQ-AGENT-341 AC4: nested starts allow same-task resumption and ignore stale sibling proof', async t => {
  const h = await fixture(t);
  await h.prepare();
  const nested = { nested: true };
  await h.call({ ...start, status: 'pending' }, nested);
  await h.call({ ...create, subject: 'Independent' }, nested);
  await h.call(start, nested);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ ...start, status: 'pending' }, nested);
  const next = { ...start, id: 2 };
  assert.match(await h.call(next, { nested: true, allowBlock: true }), /Codeflare policy.*#1/);
  writeFileSync(join(h.cwd, 'result.md'), 'Changed after the check');
  await h.call(next, nested);
  assert.deepEqual((await h.list()).map(row => row.status), ['pending', 'in_progress']);
});

async function twoPendingWithProof(t) {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ ...start, status: 'pending' });
  await h.call({ ...create, subject: 'Second task' });
  await h.call({ ...start, id: 2 });
  await h.call({ command: check }, { output: 'Sibling result' });
  await h.call({ ...start, id: 2, status: 'pending' });
  return h;
}

for (const id of [2, 1]) test(`REQ-AGENT-341 AC4: nested work follows the latest active Todo #${id} when both retain proof`, async t => {
  const h = await twoPendingWithProof(t);
  if (id === 1) { // Resuming without a new check must also change priority.
    await h.call(start);
    await h.call({ ...start, status: 'pending' });
  }
  const sibling = { ...start, id: id === 2 ? 1 : 2 };
  const blocked = async () => assert.match(await h.call(sibling, { nested: true, allowBlock: true }), new RegExp(`Codeflare policy.*#${id}`));
  await blocked();
  await h.call({ ...start, id }, { nested: true });
  await h.call({ ...done, id }, { nested: true });
  await tick();
  assert.equal(h.packet(0).task.id, id);
  assert.equal(h.packet(0).evidence.find(e => e.kind === 'receipt').output, id === 1 ? proof : 'Sibling result');
  await blocked();
  assert.equal((await h.list()).find(row => row.id === sibling.id).status, 'pending');
  await h.settle(0, true);
  await h.call(sibling, { nested: true });
});

test('REQ-AGENT-341 AC5: a pending sibling retains proof while another task runs the same check', async t => {
  const h = await twoPendingWithProof(t);
  await h.call(start);
  await h.call(done);
  await tick();
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.packet(0).evidence.filter(e => e.kind === 'receipt').map(e => e.output), [proof]);
  await h.settle(0, true);
});

test('REQ-AGENT-341 AC3: a valid correction survives malformed paused edits using only its current obligations', async t => {
  const h = await fixture(t);
  await h.prepare();
  const keyboard = { ...criterion, id: 'M2', requirement: 'Keep Tab reachable', check: 'verify keyboard' };
  const broken = { ...criterion, check: '' };
  await h.control('pause');
  await h.call(edit(criterion, criterion));
  await h.call(edit(broken, keyboard));
  await h.control('resume');
  assert.equal(h.states.at(-1).state, 'paused');
  assert.equal(h.messages.at(-1).display, false);
  assert.match(await h.call(done, { allowBlock: true }), /Codeflare policy/i);
  assert.equal((await h.list())[0].status, 'in_progress');
  assert.equal(h.requests.length, 0);
  const pending = await h.list();
  for (const invalid of [edit(broken), edit(criterion, criterion), edit({ ...criterion, edges: null })]) {
    assert.match(await h.call(invalid, { allowBlock: true }), /Codeflare policy/i);
    assert.deepEqual(await h.list(), pending);
    assert.equal(h.states.at(-1).state, 'paused');
  }
  await h.call(edit(criterion, keyboard));
  assert.equal(h.states.at(-1).state, 'enabled');
  await h.emit('session_compact');
  await run(h);
  await h.call({ command: keyboard.check });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  assert.deepEqual(packet.criteria, [criterion, keyboard]);
  h.requests[0].finish(JSON.stringify({ attempt: packet.attempt, findings: packet.criteria.map(({ id }) => ({
    id, verdict: 'SATISFIED', evidence: packet.evidence.map(e => e.id), reason: 'Both checks passed' })) }));
  await tick();
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

for (const reversed of [false, true]) test(`REQ-AGENT-344 AC1 and REQ-AGENT-352 AC7: keep a cited failed assertion and separate proof needs (reversed=${reversed})`, async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.revise(edit(criterion, { ...criterion, id: 'M2', requirement: 'Keep contrast', check: 'verify contrast' }));
  await h.call({ command: check }, { error: true, output: 'Assertion failed: Send clips at 360px' });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  const findings = [
    { id: 'M1', verdict: 'UNSATISFIED', evidence: packet.evidence.map(e => e.id),
      reason: 'Fix Send clipping at 360px. ' + 'The button extends past the viewport. '.repeat(120) },
    { id: 'M2', verdict: 'UNCLEAR', evidence: ['file/0'], reason: 'Measure contrast' },
  ];
  h.requests[0].finish(JSON.stringify({ attempt: packet.attempt, findings: reversed ? findings.reverse() : findings }));
  await tick();
  await h.emit('session_compact');
  assert.equal(h.messages.length, 1);
  const text = await get(h);
  assert.match(text, /pending.*reopened.*M1.*Fix Send clipping at 360px/s);
  assert.match(text, /M2 needs evidence: Measure contrast/);
});
