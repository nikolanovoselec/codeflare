import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { create, done, fixture } from '../__fixtures__/pi-todo-validator.mjs';

const get = h => h.call({ action: 'get', id: 1 }, { readText: true });
const start = { ...done, status: 'in_progress' };

test('REQ-AGENT-344 AC1: get shows the current deviation after replay without proof instructions', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  await h.verdict(0, 'OVERENGINEERING', 'A separate server for one color is unnecessary.');
  await h.emit('session_compact');
  const text = await get(h);
  assert.match(text, /reopened.*OVERENGINEERING.*separate server/);
  assert.doesNotMatch(text, /Checks captured|Validation: \{|verify 360px|evidence repair/);
  assert.equal((await h.list())[0].status, 'pending');
});

test('REQ-AGENT-352 AC7: invalid evaluator output is not an implementation finding', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  h.requests[0].finish('not JSON PRIVATE_SENTINEL');
  await tick();
  assert.equal(h.states.at(-1).tasks[0].validation, 'unverified');
  assert.doesNotMatch(JSON.stringify(h.messages), /PRIVATE_SENTINEL/);
  assert.equal((await h.list())[0].status, 'pending');
});

test('REQ-AGENT-349 AC2: changed work or checkout invalidates the running assignment', async t => {
  for (const change of ['file', 'checkout', 'plan', 'plan suffix']) {
    const h = await fixture(t);
    await h.control('resume');
    mkdirSync(join(h.cwd, 'site/.git'), { recursive: true });
    const heading = '# Layout\nKeep Send reachable' + (change === 'plan suffix' ? ' '.repeat(1600) + 'Original tail' : '');
    writeFileSync(join(h.cwd, 'plan.md'), heading);
    await h.call({ action: 'create', subject: 'Mobile', description: 'READ FIRST: plan.md\nOwn section: Layout' });
    await h.call(start);
    await h.file('site/app.ts', 'renderSend()');
    await h.call(done);
    if (change === 'file') writeFileSync(join(h.cwd, 'site/app.ts'), 'renderNothing()');
    if (change === 'checkout') {
      renameSync(join(h.cwd, 'site/.git'), join(h.cwd, 'other'));
      mkdirSync(join(h.cwd, 'site/.git'));
    }
    if (change === 'plan suffix') {
      assert.doesNotMatch(h.requests[0].prompt, /Original tail/);
      writeFileSync(join(h.cwd, 'plan.md'), heading.replace('Original tail', 'Changed tail'));
    }
    if (change === 'plan') writeFileSync(join(h.cwd, 'plan.md'), '# Layout\nRemove Send');
    await h.settle(0, true);
    if (change.startsWith('plan')) {
      assert.equal(h.states.at(-1).tasks[0].validation, 'accepted', change);
      assert.equal((await h.list())[0].status, 'completed');
      continue;
    }
    assert.equal(h.states.at(-1).tasks[0].validation, 'unverified', change);
    assert.equal((await h.list())[0].status, 'pending');
  }
});

test('REQ-AGENT-349 AC3: starting a repository needs no special recovery', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.call({ action: 'create', subject: 'New project' });
  await h.call(start);
  await h.file('app.js', 'showButton()');
  const git = (...args) => execFileSync('git', args, { cwd: h.cwd });
  git('init', '-q');
  git('add', 'app.js');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Initial');
  await h.call(done);
  assert.match(h.requests[0].prompt, /showButton/);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

for (const id of [1, 2]) test(`REQ-AGENT-341 AC4: nested work follows latest active task #${id}`, async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call({ ...start, status: 'pending' });
  await h.call({ ...create, subject: 'Second task' });
  await h.call({ ...start, id: 2 });
  await h.file('other.md', 'Other task work');
  await h.call({ ...start, id: 2, status: 'pending' });
  if (id === 1) {
    await h.call(start);
    await h.call({ ...start, status: 'pending' });
  }
  const sibling = { ...start, id: id === 1 ? 2 : 1 };
  assert.match(await h.call(sibling, { nested: true, allowBlock: true }), new RegExp(`Codeflare policy.*#${id}`));
  await h.call({ ...start, id }, { nested: true });
  await h.call({ ...done, id }, { nested: true });
  assert.equal(h.packet(0).task.id, id);
  if (id === 1) assert.doesNotMatch(h.requests[0].prompt, /Other task work/);
  else assert.match(h.requests[0].prompt, /Other task work/);
  await h.settle(0, true);
  await h.call(sibling, { nested: true });
});

test('REQ-AGENT-356 AC2: Classic accepts isolated checkout work after compaction without a second warning or reread', async t => {
  const h = await fixture(t);
  h.ctx.mode = 'tui';
  await h.control('resume');
  await h.call({ action: 'create', subject: 'Update the website guide in isolation' });
  await h.call(start);
  mkdirSync(join(h.cwd, 'isolated'));
  writeFileSync(join(h.cwd, 'isolated/.git'), 'gitdir: /outside/PRIVATE_CHECKOUT');
  await h.file('isolated/brief.md', 'PRIVATE_COPY', 'edit');
  await h.emit('session_before_compact');
  await h.emit('session_compact');
  h.notices.length = 0;
  await h.call(done);
  assert.deepEqual(h.notices, []);
  assert.deepEqual(h.packet(0).operations, ['edit']);
  assert.doesNotMatch(h.requests[0].prompt, /PRIVATE_|isolated\/brief/);
  await h.settle(0, true);
  assert.equal((await h.list())[0].status, 'completed');
});

for (const companion of ['shell', 'read']) {
  test(`REQ-AGENT-356 AC2: isolated edits remain private and visible alongside a ${companion}`, async t => {
    const h = await fixture(t);
    await h.control('resume');
    await h.call({ action: 'create', subject: 'Update the website guide in isolation' });
    await h.call(start);
    mkdirSync(join(h.cwd, 'isolated'));
    writeFileSync(join(h.cwd, 'isolated/.git'), 'gitdir: /outside/PRIVATE_CHECKOUT');
    if (companion === 'shell') await h.call({ command: 'mkdir PRIVATE_TARGET' });
    else await h.file('guide.md', 'Public context', 'read');
    await h.file('isolated/brief.md', 'PRIVATE_COPY', 'edit');
    await h.call(done);
    const { operations, work } = h.packet(0);
    assert.deepEqual(operations, companion === 'shell' ? ['shell', 'edit'] : ['edit']);
    assert.deepEqual(work.map(item => item.text), companion === 'read' ? ['Public context'] : []);
    assert.doesNotMatch(h.requests[0].prompt, /PRIVATE_|isolated\/brief/);
    await h.settle(0, true);
  });
}
