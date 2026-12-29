import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setImmediate } from 'node:timers/promises';
import * as ci from '../../preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs';

const input = { repo: 'org/site', workflowId: 456, run: 123, branch: 'develop', head: 'a'.repeat(40) };
const run = { event: 'workflow_dispatch', id: input.run, workflow_id: input.workflowId, head_branch: input.branch,
  head_sha: input.head, repository: { full_name: input.repo }, status: 'queued' };
const done = { ...run, status: 'completed', conclusion: 'success' };
const reply = row => ({ exitCode: 0, stdout: JSON.stringify(row) });

// Exercise the exact request that crosses the public background-agent boundary.
test('standalone deployments get isolated visible ci-monitor requests, not PR requests', () => {
  const request = ci.resolveDeploymentRequest({ ...input, target: 'enterprise-integration' });
  assert.deepEqual(request, { subagent_type: 'ci-monitor', run_in_background: true, inherit_context: false,
    description: 'Watch enterprise-integration #123', prompt: JSON.stringify(input) });
  assert.equal(ci.resolveDeploymentRequest(input), null);
  assert.equal(ci.resolveDeploymentRequest({ ...input, target: 'integration', pr: 1 }), null);
  for (const patch of [{ repo: '../org/site' }, { repo: 'org/..' }, { branch: 'a;exit' }, { workflowId: undefined },
    { workflowId: 1.5 }, { run: -1 }, { head: 'abc' }, { target: 'unsafe\nlabel' }]) {
    assert.equal(ci.resolveDeploymentRequest({ ...input, target: 'integration', ...patch }), null);
  }
});

test('the deployment CLI follows the requested run even when another deployment shares its head', t => {
  const bin = mkdtempSync(join(tmpdir(), 'deployment-cli-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../../preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs', import.meta.url));
  const environment = { encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}` }, timeout: 5000 };
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const runs = { 'repos/org/site/actions/runs/123': ${JSON.stringify(done)},
  'repos/org/site/actions/runs/124': ${JSON.stringify({ ...done, id: 124, conclusion: 'cancelled' })} };
console.log(JSON.stringify(runs[process.argv.at(-1)]));`, { mode: 0o755 });
  const cli = (mode, fields) => execFileSync(process.execPath,
    [script, mode, ...Object.entries(fields).map(([k, v]) => `${k}=${v}`)], environment);
  for (const [id, outcome] of [[123, 'success'], [124, 'cancelled']]) {
    const request = JSON.parse(cli('deployment-request', { ...input, run: id, target: 'integration' }));
    const report = cli('deployment', JSON.parse(request.prompt));
    assert.match(report, new RegExp(`^DEPLOYMENT_RESULT ${outcome}\\n.*actions/runs/${id}\\n$`));
  }
});

test('standalone receipts neither satisfy nor invalidate PR CI on the same head', async t => {
  const hooks = registerHooks({ resolve(specifier, context, next) {
    return next(specifier === './guard-helpers.js' && context.parentURL?.endsWith('/review-helpers.ts')
      ? new URL('./guard-helpers.ts', context.parentURL).href : specifier, context);
  } });
  t.after(() => hooks.deregister());
  const { reviewTranscriptFacts } = await import('../../preseed/agents/pi/extensions/review-helpers.ts');
  const request = ci.resolveDeploymentRequest({ ...input, target: 'integration' });
  const { head, repo } = input;
  const facts = args => reviewTranscriptFacts({ sessionFile: '/fixture/session.jsonl', activeBoundaryToolUseId: 'push',
    reviewHead: head, requiredLanes: [], ci: { repository: repo, prNumber: 42, head, repo: '/checkout' }, entries: [
      { type: 'custom_message', customType: 'pr-boundary-launch-plan', details: { head, boundaryToolUseId: 'push', ciEvent: 'push' } },
      { type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'deploy', name: 'subagent', arguments: args }] } },
      { type: 'message', message: { role: 'toolResult', toolCallId: 'deploy', toolName: 'subagent', isError: false } },
      { type: 'custom_message', customType: 'subagent-notification', content:
        `<task-notification><tool-use-id>deploy</tool-use-id><status>Done</status><result>CI_RESULT success\npr=42 head=${head} repo=${repo}</result></task-notification>` },
    ] });
  const standalone = facts(request);
  assert.equal(standalone.ciRequired, true);
  assert.equal(standalone.ciLaunched, false);
  assert.equal(standalone.ciTerminal, false);
  assert.deepEqual(standalone.launchIssues, []);
  for (const patch of [{ pr: 42 }, { cwd: '/checkout' }, { workflowId: -1 }, { run: 124 }, { branch: 'a;exit' }]) {
    assert.equal(facts({ ...request, prompt: JSON.stringify({ ...input, ...patch }) }).launchIssues.length, 1);
  }
});

function monitor(rows, extra = {}) {
  let now = 0;
  return ci.monitorDeployment({ ...input, clock: { now: () => now }, sleep: async ms => { now += ms; },
    runner: async (command, args) => {
      if (command !== 'gh' || args.join(' ') !== 'api --hostname github.com repos/org/site/actions/runs/123') throw new Error('unexpected command');
      return rows.length > 1 ? rows.shift() : rows[0];
    }, ...extra });
}

for (const conclusion of ['success', 'failure', 'cancelled', 'timed_out', 'skipped']) {
  test(`reports ${conclusion} with exact deployment identity before optional logs`, async () => {
    const result = await monitor([reply(run), reply({ ...run, status: 'in_progress' }), reply({ ...done, conclusion })]);
    assert.equal(result, `DEPLOYMENT_RESULT ${conclusion}\nrepo=org/site workflowId=456 run=123 branch=develop head=${input.head} https://github.com/org/site/actions/runs/123\n`);
  });
}

test('rejects missing or different workflow identity on a successful matching revision', async () => {
  for (const patch of [{ workflow_id: 789 }, { workflow_id: undefined }, { id: 124 }, { head_sha: 'b'.repeat(40) },
    { head_branch: 'main' }, { repository: { full_name: 'org/other' } }, { repository: {} }]) {
    assert.match(await monitor([reply({ ...done, ...patch })]), /^DEPLOYMENT_RESULT unconfirmed identity_mismatch/);
  }
  assert.match(await monitor([reply(done)], { repo: '../org/site' }), /^DEPLOYMENT_RESULT unconfirmed invalid_request/);
});

test('distinguishes PR checks from standalone deployments on the same workflow and revision', async () => {
  for (const event of ['pull_request', 'pull_request_target', 'merge_group', undefined, ' ', 'invented']) {
    assert.match(await monitor([reply({ ...done, event })]), /^DEPLOYMENT_RESULT unconfirmed/);
  }
  for (const event of ['workflow_run', 'workflow_dispatch', 'push']) {
    assert.match(await monitor([reply({ ...done, event })]), /^DEPLOYMENT_RESULT success/);
  }
  assert.match(await monitor([reply({ ...done, conclusion: 'unknown' })]), /^DEPLOYMENT_RESULT unconfirmed/);
});

test('transient status loss recovers, but persistent failure wakes without leaking command output', async () => {
  const bad = { exitCode: 1, stdout: JSON.stringify(done), stderr: 'untrusted response' };
  assert.match(await monitor([bad, bad, reply(run), bad, bad, reply(done)]), /^DEPLOYMENT_RESULT success/);
  const result = await monitor([bad, reply(null), { exitCode: 0, stdout: 'untrusted response' }, reply(done)]);
  assert.match(result, /^DEPLOYMENT_RESULT unconfirmed lost_status_access/);
  assert.doesNotMatch(result, /untrusted response|success|CI_RESULT/);
});

test('a hung read wakes the session with lost coverage, not a deployment verdict', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let finish;
  const result = monitor([new Promise(resolve => { finish = resolve; })]);
  await setImmediate();
  t.mock.timers.tick(25_000);
  await setImmediate();
  finish(reply(done));
  assert.match(await result, /^DEPLOYMENT_RESULT unconfirmed read_stalled/);
});

test('a queued deployment cannot silently outlive its deadline', async () => {
  let now = 0;
  const result = await monitor([reply(run)], { clock: { now: () => now }, sleep: async ms => { now += ms; } });
  assert.match(result, /^DEPLOYMENT_RESULT unconfirmed expired/);
  assert.equal(now, 30 * 60_000);
});

test('resumes only interrupted deployments in their owning session and ignores settled or superseded agents', async () => {
  const { default: register } = await import('../../preseed/agents/pi/extensions/deployment-recovery.ts');
  const entries = [], alerts = [], handlers = {};
  const pi = { on: (name, fn) => { handlers[name] = fn; }, getAllTools: () => [],
    appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data }),
    sendMessage: (message, options) => alerts.push({ ...message, ...options }) };
  const ctx = (id = 'owner') => ({ sessionManager: { getSessionId: () => id, getBranch: () => entries } });
  const launch = (agentId, target) => handlers.tool_result({ toolName: 'subagent', isError: false,
    input: ci.resolveDeploymentRequest({ ...target, target: 'integration' }), details: { subagentType: 'ci-monitor', status: 'background', agentId } }, ctx());
  const settle = (id, status) => entries.push({ type: 'custom', customType: 'subagents:record',
    data: { id, type: 'ci-monitor', status, completedAt: Date.now() } });
  register(pi);
  launch('first', input);
  launch('replacement', input);
  settle('first', 'completed');
  launch('other', { ...input, run: 124 });
  settle('other', 'completed');
  launch('stopped', { ...input, run: 125 });
  settle('stopped', 'stopped');
  launch('reloading', { ...input, run: 126 });
  settle('reloading', 'stopped');
  entries.push({ type: 'custom_message', customType: 'subagent-shutdown-notice',
    content: '- `reloading` (ci-monitor) "Watch integration #126": was running.' });
  handlers.session_start({}, ctx('fork'));
  assert.equal(alerts.length, 0);
  handlers.session_start({}, ctx());
  handlers.session_start({}, ctx());
  assert.equal(alerts.length, 2);
  assert.ok(alerts.every(a => a.triggerTurn && a.display && a.deliverAs === 'followUp'));
  assert.match(alerts[0].content, /ci-monitor.*123/);
  assert.match(alerts[1].content, /ci-monitor.*126/);
  assert.doesNotMatch(alerts.map(a => a.content).join(' '), /124|125/);
});
