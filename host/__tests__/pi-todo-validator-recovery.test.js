import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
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
  const result = await h.call({ ...edit({ ...criterion, requirement: 'New meaning' }), ...(checking && { status: 'pending' }) },
    { nested: true, allowBlock: true });
  assert.match(result, /M1.*(new|distinct).*ID/i);
  assert.deepEqual(await h.list(), before);
  if (!checking) { await h.call(done); await tick(); }
  assert.ok(h.packet(0).evidence.some(e => e.output === proof));
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3/5: a corrected legacy conflict reaches review with the original decision and fresh replacement', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.control('pause'); // Prior image or an ordinary RPIV edit while paused.
  await h.call(edit({ ...criterion, requirement: 'Changed under old ID' }));
  await h.control('resume');
  await run(h);
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  assert.match(await get(h), /M1.*verify 360px/s);
  const question = 'Replace the formatting check with direct review?', answer = 'Review directly';
  await h.emit('tool_result', { toolName: 'ask_user_question', isError: false, content: [],
    input: { questions: [{ question, options: [{ label: answer }, { label: 'Cancel' }] }] },
    details: { cancelled: false, answers: [{ questionIndex: 0, question, kind: 'option', answer }] } });
  const replacement = { ...criterion, id: 'M2', check: 'read outline' };
  await h.call(edit(criterion, replacement));
  await h.emit('session_compact');
  await h.call({ command: replacement.check }, { output: 'All sources match' });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  assert.equal(packet.decisions[0].answer, answer);
  assert.deepEqual(packet.criteria, [criterion, replacement]);
  assert.match(JSON.stringify(packet.amendments), /Changed under old ID/);
  assert.deepEqual(packet.evidence.filter(e => e.kind === 'receipt').map(e => e.output), ['All sources match']);
  h.requests[0].finish(JSON.stringify({ attempt: packet.attempt, findings: [
    { id: 'M1', verdict: 'SUPERSEDED', correction: 'decision/0', replacement: 'M2', reason: 'Approved direct review' },
    { id: 'M2', verdict: 'SATISFIED', evidence: packet.evidence.map(e => e.id), reason: 'Readback proves the outline' },
  ] }));
  await tick();
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC5: packet-local check citations bind to the latest results, not provider call IDs', async t => {
  const h = await fixture(t);
  await h.prepare();
  const second = { ...criterion, id: 'M2', check: 'verify keyboard' };
  await h.call(edit(criterion, second));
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
  await h.call({ action: 'update', id: 1, metadata: { other: 'UNRELATED_METADATA' } });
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
  writeFileSync(join(h.cwd, 'result.md'), 'Authorization: Bearer PRIVATE_SENTINEL');
  await h.call(create);
  await h.call(start);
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

test('REQ-AGENT-344 AC3: invalid evaluator output is not an implementation finding', async t => {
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

test('REQ-AGENT-341 AC6: greenfield nested project accepts fresh checks after init and first commit, never an old receipt', async t => {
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

test('REQ-AGENT-341 AC6: an unborn repository is reviewable but replacing its Git directory is not', async t => {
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

test('REQ-AGENT-341 AC6: do not adopt a populated checkout in place of an unversioned workspace', async t => {
  const h = await fixture(t);
  await h.prepare();
  git(h.cwd, 'init', '-q');
  commit(h.cwd);
  await run(h);
  await h.call(done);
  assert.notEqual((await h.list())[0].status, 'completed');
  assert.equal(h.requests.length, 0);
});

test('REQ-AGENT-341 AC3/5: changing the proof method keeps the requirement and needs fresh evidence', async t => {
  const h = await fixture(t);
  await h.prepare();
  const revised = { ...criterion, check: 'read outline' };
  await h.call(edit(revised));
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: revised.check }, { output: 'Outline covers the phone layout' });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  assert.deepEqual(packet.criteria, [revised]);
  assert.deepEqual(packet.original.metadata.validation.criteria, [criterion]);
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

test('REQ-AGENT-341 AC5: a pending sibling retains proof while another task runs the same check', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ ...start, status: 'pending' });
  await h.call({ ...create, subject: 'Second task' });
  await h.call({ ...start, id: 2 });
  await h.call({ command: check }, { output: 'Sibling result' });
  await h.call({ ...start, id: 2, status: 'pending' });
  await h.call(start);
  await h.call(done);
  await tick();
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.packet(0).evidence.filter(e => e.kind === 'receipt').map(e => e.output), [proof]);
  await h.settle(0, true);
});

test('REQ-AGENT-341 AC3: a valid correction survives malformed paused edits without dropping prior obligations', async t => {
  const h = await fixture(t);
  await h.prepare();
  const keyboard = { ...criterion, id: 'M2', requirement: 'Keep Tab reachable', check: 'verify keyboard' };
  const broken = { ...criterion, check: '' };
  const oversized = Array.from({ length: 25 }, (_, i) => ({ ...criterion, id: `extra${i}` }));
  await h.control('pause');
  await h.call(edit(criterion, criterion));
  await h.call(edit(broken, keyboard));
  await h.call(edit(...oversized));
  await h.control('resume');
  await run(h);
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  assert.equal(h.requests.length, 0);
  for (const invalid of [edit(broken), edit(criterion, criterion), edit({ ...criterion, edges: null }), edit(...oversized)]) {
    assert.match(await h.call(invalid, { allowBlock: true }), /criteria/i);
  }
  await h.call(edit(criterion));
  await h.emit('session_compact');
  await run(h);
  await h.call({ command: keyboard.check });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  assert.deepEqual(packet.criteria, [criterion, keyboard]);
  assert.deepEqual(packet.amendments[1].metadata.validation.criteria, [broken, keyboard]);
  assert.deepEqual(packet.amendments[2].metadata.validation.criteria, oversized);
  h.requests[0].finish(JSON.stringify({ attempt: packet.attempt, findings: packet.criteria.map(({ id }) => ({
    id, verdict: 'SATISFIED', evidence: packet.evidence.map(e => e.id), reason: 'Both checks passed' })) }));
  await tick();
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

for (const reversed of [false, true]) test(`REQ-AGENT-344 AC1/3: keep a cited failed assertion and separate proof needs (reversed=${reversed})`, async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(edit(criterion, { ...criterion, id: 'M2', requirement: 'Keep contrast', check: 'verify contrast' }));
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
