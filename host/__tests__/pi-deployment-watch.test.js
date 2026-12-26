import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { deploymentWatch } from '../../preseed/agents/pi/extensions/deployment-watch/watch.ts';

const input = { repository: 'org/site', workflowId: 456, run: 123, branch: 'develop', head: 'a'.repeat(40) };
const run = { event: 'workflow_dispatch', id: input.run, workflow_id: input.workflowId, head_branch: input.branch, head_sha: input.head, repository: { full_name: input.repository },
  name: 'Deploy integration (develop)', status: 'queued' };
function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  const alerts = [], entries = [], handlers = {};
  let next = run;
  const pi = {
    on: (name, fn) => { handlers[name] = fn; },
    getAllTools: () => [],
    appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data }),
    exec: async () => ({ code: 0, stdout: JSON.stringify(await next) }),
    sendMessage: (message, options) => alerts.push({ ...message, ...options }),
  };
  const ctx = { sessionManager: { getSessionId: () => 'owner', getBranch: () => entries } };
  const start = deploymentWatch(pi);
  handlers.session_start({}, ctx);
  return { alerts, start: (args = input) => start(args, ctx), set: value => { next = value; },
    shutdown: () => handlers.session_shutdown(), resume: (id = 'owner') => handlers.session_start({}, { sessionManager: { ...ctx.sessionManager, getSessionId: () => id } }),
    tick: async (ms = 31000) => { t.mock.timers.tick(ms); await setImmediate(); } };
}
for (const conclusion of ['success','failure','cancelled']) {
  test(`wakes the origin once on ${conclusion} without waiting for logs`, async t => {
    const w = fixture(t);
    w.start(); w.start(); await w.tick(0);
    assert.equal(w.alerts.length, 0);
    w.set({ ...run, status: 'completed', conclusion, name: 'DEPLOY' });
    await w.tick(); await w.tick();
    assert.equal(w.alerts.length, 1);
    assert.equal(w.alerts[0].triggerTurn, true);
    assert.equal(w.alerts[0].deliverAs, 'followUp');
    assert.match(w.alerts[0].content, new RegExp(conclusion));
    assert.ok(w.alerts[0].content.includes('org/site/actions/runs/123'));
  });
}
test('rejects unsafe targets and never accepts another revision', async t => {
  const w = fixture(t);
  assert.throws(() => w.start({ ...input, repository: '../org/site' }));
  w.set({ ...run, head_sha: 'b'.repeat(40), status: 'completed', conclusion: 'success' });
  w.start(); await w.tick(0);
  assert.match(w.alerts[0].content, /identity mismatch/);
  assert.doesNotMatch(w.alerts[0].content, /success/);
});
test('a hung read wakes the session with lost coverage, not a deployment verdict', async t => {
  const w = fixture(t);
  w.set(new Promise(() => {})); w.start(); await w.tick();
  assert.match(w.alerts[0].content, /unconfirmed/);
  assert.ok(w.alerts[0].triggerTurn);
});
test('resumes only in the owning session, suppresses stale replies and remembers completion', async t => {
  const w = fixture(t);
  let finish;
  w.set(new Promise(resolve => { finish = resolve; })); w.start(); w.shutdown();
  const done = { ...run, status: 'completed', conclusion: 'success' };
  finish(done); w.set(done); w.resume('fork'); await w.tick();
  assert.equal(w.alerts.length, 0);
  w.shutdown(); w.resume(); await w.tick(0);
  assert.equal(w.alerts.length, 1);
  w.shutdown(); w.resume(); await w.tick();
  assert.equal(w.alerts.length, 1);
});
test('transient status loss recovers, but persistent failure wakes without leaking command output', async t => {
  const w = fixture(t);
  w.set('untrusted response'); w.start(); await w.tick(0);
  w.set(run); await w.tick();
  w.set(null); await w.tick(); await w.tick();
  assert.equal(w.alerts.length, 0);
  await w.tick();
  assert.match(w.alerts[0].content, /unconfirmed: lost status access/);
  assert.doesNotMatch(w.alerts[0].content, /untrusted response/);
});
test('a queued deployment cannot silently outlive its deadline', async t => {
  const w = fixture(t);
  w.start(); await w.tick(0); await w.tick(30 * 60_000);
  assert.match(w.alerts[0].content, /unconfirmed: watch expired/);
});

test('rejects missing or different workflow identity on a successful matching revision', async t => {
  const w = fixture(t);
  assert.throws(() => w.start({ ...input, workflowId: undefined }));
  for (const workflow_id of [789, undefined]) {
    w.set({ ...run, workflow_id, status: 'completed', conclusion: 'success' });
    w.start(); await w.tick(0);
    assert.match(w.alerts.at(-1).content, /unconfirmed: identity mismatch/);
    assert.doesNotMatch(w.alerts.at(-1).content, /success/);
  }
  assert.equal(w.alerts.length, 2);
});

test('distinguishes PR checks from standalone deployments on the same workflow and revision', async t => {
  const w = fixture(t);
  for (const event of ['pull_request', 'pull_request_target', 'merge_group', undefined, 'workflow_run', 'workflow_dispatch', 'push']) {
    w.set({ ...run, event, status: 'completed', conclusion: 'success' });
    w.start(); await w.tick(0);
    const standalone = ['workflow_run', 'workflow_dispatch', 'push'].includes(event);
    assert.match(w.alerts.at(-1).content, standalone ? /Deployment success/ : /unconfirmed/);
  }
  assert.equal(w.alerts.length, 7);
});
