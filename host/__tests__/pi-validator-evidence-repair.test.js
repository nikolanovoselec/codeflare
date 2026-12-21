import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { check, create, criterion, done, fixture } from '../__fixtures__/pi-todo-validator.mjs';

const update = { action: 'update', id: 1 };
const validation = (files, criteria = [criterion]) => ({ validation: { files, criteria } });
const refuse = { allowBlock: true, readText: true };

test('REQ-AGENT-356 AC1: preflight rejects unusable evidence atomically but allows future files', async t => {
  const h = await fixture(t);
  await h.control('resume');
  const { action, ...item } = create;
  writeFileSync(join(h.cwd, 'large.md'), 'x'.repeat(1024 * 1024 + 1));
  symlinkSync('result.md', join(h.cwd, 'linked.md'));
  writeFileSync(join(h.cwd, 'staged.md'), 'PRIVATE_MARKER\0');
  const git = (...args) => execFileSync('git', args, { cwd: h.cwd });
  git('init', '-q');
  git('add', 'staged.md');
  writeFileSync(join(h.cwd, 'staged.md'), 'Clean working copy');
  for (const metadata of [validation(['large.md']), validation(['linked.md']), validation(['staged.md']),
    { validation: { ...item.metadata.validation, sections: [{ path: 'result.md', heading: 'Absent' }] } }]) {
    await h.call({ action, tasks: [item, { ...item, metadata }] }, refuse);
    assert.deepEqual(await h.list(), []);
    assert.equal(h.messages.at(-1).display, false);
    assert.match(h.messages.at(-1).content, /item.*2/i);
  }
  assert.doesNotMatch(JSON.stringify(h.messages), /PRIVATE_MARKER/);
  await h.call({ ...create, metadata: validation(['new/report.md']) });
  assert.equal((await h.list())[0].id, 1);
});

for (const activation of [true, false]) test(`REQ-AGENT-356 AC2: privately repair only bad evidence, activation=${activation}`, async t => {
  const h = await fixture(t);
  if (!activation) await h.control('resume');
  const bad = join(h.cwd, 'bad.md');
  writeFileSync(bad, 'Readable');
  await h.call({ ...create, metadata: validation(['result.md', 'bad.md']) });
  await h.call({ ...update, status: 'in_progress' });
  await h.call({ command: check });
  writeFileSync(bad, 'PRIVATE_MARKER\0');
  if (activation) await h.control('resume');
  else {
    await h.call({ ...update, metadata: validation(['result.md', 'other.md']) }, refuse);
    assert.deepEqual((await h.list())[0].metadata, validation(['result.md', 'bad.md']));
    await h.call(done, refuse);
  }
  assert.equal(h.messages.length, 1);
  assert.equal(h.messages[0].display, false);
  assert.match(h.messages[0].content, /#1.*file 2/i);
  assert.doesNotMatch(h.messages[0].content, /PRIVATE_MARKER/);
  const before = await h.list();
  const repair = { ...update, metadata: validation(['result.md', 'summary.md']) };
  for (const change of [{ ...repair, status: 'completed' }, { ...repair, description: 'different' },
    { ...update, metadata: validation(['summary.md']) },
    { ...update, metadata: validation(['result.md', 'summary.md'], [{ ...criterion, check: 'echo pass' }]) },
    { ...update, metadata: validation(['result.md', 'summary.md'], [{ ...criterion, edges: [] }]) },
    { ...update, metadata: validation(['result.md', 'summary.md'], [{ ...criterion, requirement: 'less' }]) }]) {
    await h.call(change, refuse);
    assert.deepEqual(await h.list(), before);
  }
  writeFileSync(join(h.cwd, 'summary.md'), 'Portrait measurements');
  await h.call(repair);
  assert.equal(h.states.at(-1).state, 'enabled');
  await h.call({ ...update, metadata: create.metadata }, refuse);
  assert.deepEqual((await h.list())[0].metadata, repair.metadata);
  await h.call(done, refuse);
  assert.equal(h.requests.length, 0);
  await h.call({ command: check });
  await h.call(done);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-353 AC1: active additions preserve existing edges and native cycle protection', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.call(create);
  await h.call({ ...create, blockedBy: [1] });
  await h.call(create);
  const add = { ...update, id: 2, addBlockedBy: [3] };
  await h.call(add, { nested: true });
  assert.deepEqual((await h.list())[1].blockedBy, [1, 3]);
  const before = await h.list();
  for (const change of [{ ...update, addBlockedBy: [2] }, { ...add, removeBlockedBy: [1] },
    { ...add, status: 'in_progress' }, { ...add, subject: 'override' }, { ...update, addBlockedBy: [99] }]) {
    await h.call(change, refuse);
    assert.deepEqual(await h.list(), before);
  }
  await h.call({ ...update, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  await h.settle(0, true);
  const closed = await h.list();
  await h.call({ ...update, addBlockedBy: [3] }, refuse);
  assert.deepEqual(await h.list(), closed);
});

test('REQ-AGENT-356 AC2: restoring a missing section resumes on reread without changing scope', async t => {
  const h = await fixture(t);
  const task = { ...create, metadata: { validation: { ...create.metadata.validation,
    sections: [{ path: 'spec.md', heading: 'Phone' }] } } };
  await h.call(task);
  await h.control('resume');
  await h.call({ ...update, metadata: create.metadata }, refuse);
  assert.deepEqual((await h.list())[0].metadata, task.metadata);
  assert.equal(h.states.at(-1).repairing, true);
  await h.emit('session_before_compact');
  await h.emit('session_compact');
  assert.equal(h.states.at(-1).repairing, true);
  writeFileSync(join(h.cwd, 'spec.md'), '## Phone\nKeep Send reachable.');
  await h.list();
  assert.equal(h.states.at(-1).state, 'enabled');
  assert.equal(h.messages.length, 1);
});

for (const edit of ['prerequisite', 'evidence', 'reactivation']) test(`REQ-AGENT-341 AC4: ${edit} amendment keeps unrelated work gated`, async t => {
  const h = await fixture(t);
  await h.prepare();
  writeFileSync(join(h.cwd, 'other.md'), 'Independent proof');
  await h.call({ ...create, metadata: validation(['other.md']), subject: 'Prerequisite' });
  await h.call({ ...create, metadata: validation(['other.md']), subject: 'Unrelated' });
  const start = id => ({ ...update, id, status: 'in_progress' });
  const unrelated = async () => assert.match(await h.call(start(3), refuse), /policy.*#1/i);
  if (edit === 'prerequisite') {
    await h.call(done);
    await h.settle(0, false);
    await h.call({ ...update, addBlockedBy: [2] });
  } else {
    if (edit === 'reactivation') {
      await h.call(done);
      await h.settle(0, false);
      await h.control('pause');
    }
    writeFileSync(join(h.cwd, 'result.md'), 'bad\0');
    if (edit === 'reactivation') await h.control('resume');
    else await h.call(done, refuse);
    writeFileSync(join(h.cwd, 'summary.md'), 'Portrait measurements');
    await h.call({ ...update, metadata: validation(['summary.md']) });
  }
  assert.equal(h.states.at(-1).state, 'enabled');
  await unrelated();
  await h.emit('session_compact');
  await unrelated();
  if (edit === 'prerequisite') {
    await h.call(start(2));
    await h.call({ command: check });
    await h.call({ ...done, id: 2 });
    await h.settle(1, true);
    await unrelated();
  }
  if (edit !== 'evidence') await h.call(start(1));
  await h.call({ command: check });
  await h.call(done);
  await h.settle(h.requests.length - 1, true);
  await h.call(start(3));
  assert.equal((await h.list())[2].status, 'in_progress');
});

for (const readable of [false, true]) test(`REQ-AGENT-356 AC2: restoring identical evidence after rejection requires fresh proof (readable=${readable})`, async t => {
  const h = await fixture(t);
  await h.prepare();
  const path = join(h.cwd, 'result.md');
  writeFileSync(path, readable ? 'different evidence' : 'bad\0');
  await h.call(done, refuse);
  writeFileSync(path, 'Phone layout after correction');
  await h.call(done);
  assert.equal(h.launches.length, 0);
  await h.call({ command: check });
  await h.call(done);
  await h.settle(0, true);
  assert.equal((await h.list())[0].status, 'completed');
});

test('REQ-AGENT-349 AC3: replacing the last rejected path cannot adopt a substituted checkout', async t => {
  const h = await fixture(t);
  const init = () => execFileSync('git', ['init', '-q'], { cwd: h.cwd });
  init();
  await h.prepare();
  const dot = join(h.cwd, '.git'), saved = join(h.cwd, 'original');
  renameSync(dot, saved);
  init();
  writeFileSync(join(h.cwd, 'result.md'), 'bad\0');
  writeFileSync(join(h.cwd, 'summary.md'), 'Portrait measurements');
  await h.call({ command: check });
  const repair = { ...update, metadata: validation(['summary.md']) };
  await h.call(repair, refuse);
  assert.deepEqual((await h.list())[0].metadata, create.metadata);
  renameSync(dot, join(h.cwd, 'substitute'));
  renameSync(saved, dot);
  await h.call(repair);
  assert.deepEqual((await h.list())[0].metadata, repair.metadata);
});

test('REQ-AGENT-341 AC4: independent outstanding tasks recover sequentially', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ ...create, subject: 'Second' });
  await h.call({ ...create, subject: 'Unrelated' });
  await h.call(done);
  await h.settle(0, false);
  await h.control('pause');
  const start = id => ({ ...update, id, status: 'in_progress' });
  await h.call(start(2));
  await h.control('resume');
  await h.call({ command: check }, { output: 'bad\0' });
  assert.equal(h.states.at(-1).tasks.filter(row => row.validation !== 'accepted').length, 2);
  await h.call({ ...update, id: 2, status: 'pending' });
  for (const id of [1, 2]) {
    assert.match(await h.call(start(3), refuse), /Codeflare policy/);
    await h.call(start(id));
    await h.call({ command: check });
    await h.call({ ...done, id });
    assert.match(await h.call(start(3), refuse), /Codeflare policy/);
    await h.settle(id, true);
  }
  await h.call(start(3));
  assert.equal((await h.list())[2].status, 'in_progress');
});

for (const firstCommit of [true, false]) test(`REQ-AGENT-356 AC2: repair in original Git checkout (firstCommit=${firstCommit})`, async t => {
  const h = await fixture(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', ...args], { cwd: h.cwd });
  git('init', '-q');
  await h.prepare();
  const path = join(h.cwd, 'result.md');
  writeFileSync(join(h.cwd, 'summary.md'), 'Portrait measurements');
  if (firstCommit) {
    git('add', 'summary.md');
    git('commit', '-qm', 'Initial report');
    writeFileSync(path, 'bad\0');
  } else {
    rmSync(path);
    symlinkSync('summary.md', path);
    git('add', 'result.md');
  }
  await h.call({ command: check });
  assert.equal(h.states.at(-1).tasks[0].validation, 'unverified');
  await h.call({ ...update, metadata: validation(['summary.md']) });
  await h.call({ command: check });
  await h.call(done);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-353 AC4: pending repair does not restore a superseded finding', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  await h.settle(0, false);
  await h.control('pause');
  await h.call({ ...create, subject: 'Independent', metadata: validation(['other.md']) });
  const revised = [{ ...criterion, requirement: 'Keep Send reachable in landscape' }];
  await h.call({ ...update, metadata: validation(['result.md'], revised) });
  writeFileSync(join(h.cwd, 'result.md'), 'bad\0');
  await h.control('resume');
  assert.equal(h.states.at(-1).repairing, true);
  writeFileSync(join(h.cwd, 'summary.md'), 'Landscape measurements');
  await h.call({ ...update, metadata: validation(['summary.md'], revised) });
  assert.equal(h.states.at(-1).state, 'enabled');
  await h.call({ ...update, id: 2, status: 'in_progress' });
  assert.deepEqual((await h.list()).map(task => task.status), ['pending', 'in_progress']);
  assert.equal(h.states.at(-1).tasks.some(row => row.id === 1), false);
});
