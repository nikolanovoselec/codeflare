import assert from 'node:assert/strict';
import { linkSync, symlinkSync, writeFileSync } from 'node:fs';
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

test('REQ-AGENT-341 AC3: plain task follows actual edits and named plan sections', async t => {
  const h = await plain(t, 'READ FIRST at task start/resume: plan.md\nOwn section: Colors\nRelated sections: Constraints\nThen: Use half-opacity.');
  writeFileSync(join(h.cwd, 'plan.md'), '# Theme\n## Colors\nKeep accent.\n## Else\nUnrelated.\n## Constraints\nClassic only.');
  await h.file('background.css', 'opacity: .2');
  await h.file('background.css', 'opacity: .5', 'edit');
  await h.emit('session_before_compact');
  await h.emit('session_compact');
  await h.call(done);
  assert.match(JSON.stringify(h.packet(0).plan), /Keep accent.*Classic only/);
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
  writeFileSync(join(h.cwd, 'plan.md'), '# Layout\nKeep Send reachable\n# Other\nUNRELATED_PLAN');
  await h.call({ ...done, status: 'in_progress', activeForm: 'Everything is fixed' });
  await h.call(done);
  assert.equal(h.launches.length, 0);
  await h.file('plan.md', undefined, 'read');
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
