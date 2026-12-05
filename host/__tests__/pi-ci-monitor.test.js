import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  monitorCi,
  resolveCiMonitorRequest,
  runCommand,
} from '../../preseed/agents/pi/skills/ci-monitoring/scripts/monitor-ci.mjs';

const REPO = 'codeflare/codeflare';
const PR = 123;
const HEAD = 'ef819ed35e9cc57d66209d1330bc8a87519736df';
const NEXT_HEAD = '0123456789abcdef0123456789abcdef01234567';
const POLL_MS = 15_000;
const MONITOR_LIMIT_MS = 14 * 60_000;
const AGENT_CAP_MS = 15 * 60_000;
const REQUEST_CWD = '/tmp/codeflare-request-repo';

function commandResult(value, exitCode = 0) {
  return {
    stdout: typeof value === 'string' ? value : JSON.stringify(value),
    stderr: exitCode === 0 ? '' : 'gh returned a nonzero status',
    exitCode,
  };
}

function openPr(patch = {}) {
  return {
    number: PR,
    state: 'OPEN',
    baseRefName: 'main',
    headRefOid: HEAD,
    ...patch,
  };
}

function hasInvalidRepoScopedPrView(args) {
  if (args[0] !== 'pr' || args[1] !== 'view' || !args.includes('--repo')) return false;

  const valueFlags = new Set(['--repo', '--json', '--jq', '--template']);
  for (let index = 2; index < args.length; index += 1) {
    if (valueFlags.has(args[index])) {
      index += 1;
      continue;
    }
    if (!args[index].startsWith('-')) return false;
  }
  return true;
}

function check(name, bucket, patch = {}) {
  return {
    name,
    workflow: `${name} workflow`,
    bucket,
    state: bucket === 'pending' ? 'IN_PROGRESS' : 'COMPLETED',
    link: `https://github.test/${REPO}/actions/runs/${name}`,
    ...patch,
  };
}

function expectedRequest() {
  return {
    subagent_type: 'ci-monitor',
    description: `Monitor PR #${PR} CI`,
    prompt: JSON.stringify({ repo: REPO, pr: PR, head: HEAD, cwd: REQUEST_CWD }),
    run_in_background: true,
    inherit_context: false,
  };
}

function fakeClock() {
  let time = 0;
  const sleeps = [];
  return {
    clock: { now: () => time },
    sleep: async (milliseconds) => {
      sleeps.push(milliseconds);
      time += milliseconds;
    },
    elapsed: () => time,
    sleeps,
  };
}

function monitorRunner({ heads = [HEAD], mergeable, checks = [], fallbackChecks = [] } = {}) {
  let headCalls = 0;
  let checkCalls = 0;

  const runner = async (_command, args) => {
    if (args.includes('view')) {
      const headRefOid = heads[Math.min(headCalls, heads.length - 1)] ?? HEAD;
      headCalls += 1;
      return commandResult({ headRefOid, mergeable });
    }
    if (args.includes('checks')) {
      const value = checks[Math.min(checkCalls, checks.length - 1)] ?? fallbackChecks;
      checkCalls += 1;
      if (value instanceof Error) throw value;
      return value && Object.hasOwn(value, 'stdout') ? value : commandResult(value);
    }
    throw new Error(`unexpected gh operation: ${args.join(' ')}`);
  };

  return {
    runner,
    headCalls: () => headCalls,
    checkCalls: () => checkCalls,
  };
}

async function runMonitor(options = {}) {
  const time = fakeClock();
  const github = monitorRunner(options);
  const output = await monitorCi({
    repo: REPO,
    pr: PR,
    head: HEAD,
    runner: github.runner,
    clock: time.clock,
    sleep: time.sleep,
  });
  return { output, github, time };
}

function assertResult(output, status) {
  const lines = output.trimEnd().split('\n');
  assert.equal(lines[0], `CI_RESULT ${status}`);
  assert.equal(lines.filter((line) => line.startsWith('CI_RESULT ')).length, 1);
  assert.match(output, new RegExp(`pr=${PR}(?:\\s|$)`));
  assert.match(output, new RegExp(`head=${HEAD}(?:\\s|$)`));
  return lines;
}

test('REQ-AGENT-068 constraint: command execution is bounded when a provider hangs', async () => {
  const result = await runCommand(
    process.execPath,
    ['-e', 'setTimeout(() => {}, 200)'],
    { timeout: 20 },
  );

  assert.equal(result.exitCode, 1);
});

test('REQ-AGENT-068 AC1: eligible push resolves the affected PR exactly once', async () => {
  const requests = [];
  let lookupCount = 0;
  let lookupArgs;
  const request = await resolveCiMonitorRequest({
    event: 'push',
    changed: true,
    repo: REPO,
    pr: PR,
    head: HEAD,
    cwd: REQUEST_CWD,
    reviewState: 'launched',
    runner: async (_command, args) => {
      lookupCount += 1;
      lookupArgs = args;
      return commandResult(openPr());
    },
  });
  if (request) requests.push(request);

  assert.deepEqual(requests, [expectedRequest()]);
  assert.equal(lookupCount, 1);
  assert.deepEqual(lookupArgs, [
    'pr', 'view', String(PR), '--repo', REPO,
    '--json', 'number,state,baseRefName,headRefOid',
  ]);
});

test('REQ-AGENT-068 AC1: CI resolver rejects a live head that differs from the review plan', async () => {
  const request = await resolveCiMonitorRequest({
    event: 'push',
    changed: true,
    repo: REPO,
    pr: PR,
    head: HEAD,
    cwd: REQUEST_CWD,
    reviewState: 'launched',
    runner: async () => commandResult(openPr({ headRefOid: NEXT_HEAD })),
  });

  assert.equal(request, null);
});

test('REQ-AGENT-125 AC4: CI request identity preserves repository paths containing whitespace', async () => {
  const cwd = '/workspace/codeflare project';
  const request = await resolveCiMonitorRequest({
    event: 'push',
    changed: true,
    repo: REPO,
    pr: PR,
    head: HEAD,
    cwd,
    reviewState: 'not-required',
    runner: async () => commandResult(openPr()),
  });

  assert.deepEqual(JSON.parse(request.prompt), { repo: REPO, pr: PR, head: HEAD, cwd });
});

test('REQ-AGENT-068 AC1: eligible PR creation uses the affected repository cwd', async () => {
  const requests = [];
  let lookupCwd;
  const request = await resolveCiMonitorRequest({
    event: 'pr-create',
    changed: true,
    repo: REPO,
    pr: PR,
    head: HEAD,
    cwd: REQUEST_CWD,
    reviewState: 'launched',
    runner: async (_command, args, options) => {
      lookupCwd = options.cwd;
      return hasInvalidRepoScopedPrView(args) ? commandResult('', 1) : commandResult(openPr());
    },
  });
  if (request) requests.push(request);

  assert.deepEqual(requests, [expectedRequest()]);
  assert.equal(lookupCwd, REQUEST_CWD);
});

test('REQ-AGENT-068 AC1: CI request requires explicit head, review launch state, and repository cwd', async () => {
  const base = { event: 'pr-create', changed: true, repo: REPO, pr: PR, head: HEAD, runner: async () => commandResult(openPr()) };

  assert.equal(await resolveCiMonitorRequest({ ...base, cwd: REQUEST_CWD }), null);
  assert.equal(await resolveCiMonitorRequest({ ...base, reviewState: 'launched' }), null);
  assert.equal(await resolveCiMonitorRequest({ ...base, cwd: REQUEST_CWD, reviewState: 'pending' }), null);
  assert.equal(await resolveCiMonitorRequest({ ...base, head: undefined, cwd: REQUEST_CWD, reviewState: 'launched' }), null);
  assert.equal(await resolveCiMonitorRequest({ ...base, head: HEAD.slice(1), cwd: REQUEST_CWD, reviewState: 'launched' }), null);
});

test('REQ-AGENT-068 AC1: missing or malformed affected PR numbers fail closed', async () => {
  let calls = 0;
  const base = {
    event: 'push',
    changed: true,
    repo: REPO,
    head: HEAD,
    cwd: REQUEST_CWD,
    reviewState: 'launched',
    runner: async () => {
      calls += 1;
      return commandResult(openPr());
    },
  };

  for (const pr of [undefined, 0, -1, Number.NaN, '42']) {
    assert.equal(await resolveCiMonitorRequest({ ...base, pr }), null);
  }
  assert.equal(calls, 0);
});

test('REQ-AGENT-068 AC1: a mismatched resolved PR number fails closed', async () => {
  const request = await resolveCiMonitorRequest({
    event: 'push',
    changed: true,
    repo: REPO,
    pr: PR,
    head: HEAD,
    cwd: REQUEST_CWD,
    reviewState: 'launched',
    runner: async () => commandResult(openPr({ number: PR + 1 })),
  });

  assert.equal(request, null);
});

test('REQ-AGENT-068 AC1: develop-bound pushes resolve a CI monitor request', async () => {
  const request = await resolveCiMonitorRequest({
    event: 'push',
    changed: true,
    repo: REPO,
    pr: PR,
    head: HEAD,
    cwd: REQUEST_CWD,
    reviewState: 'launched',
    runner: async () => commandResult(openPr({ baseRefName: 'develop' })),
  });

  assert.deepEqual(request, expectedRequest());
});

test('REQ-AGENT-068 AC1: unsupported, unchanged, missing, and closed PR events return no request', async () => {
  const cases = [
    ['unsupported event', { event: 'review', changed: true }, openPr()],
    ['unchanged push', { event: 'push', changed: false }, openPr()],
    ['no PR', { event: 'push', changed: true }, null],
    ['closed PR', { event: 'push', changed: true }, openPr({ state: 'CLOSED' })],
  ];

  for (const [name, event, pr] of cases) {
    const request = await resolveCiMonitorRequest({
      ...event,
      repo: REPO,
      pr: PR,
      head: HEAD,
      cwd: REQUEST_CWD,
      reviewState: 'launched',
      runner: async () => commandResult(pr),
    });
    assert.equal(request, null, name);
  }
});

test('REQ-AGENT-068 AC2: empty check rows retry and time out after five minutes without success', async () => {
  const { output, github, time } = await runMonitor({ fallbackChecks: [] });

  assertResult(output, 'timeout');
  assert.doesNotMatch(output, /^CI_RESULT success/m);
  assert.ok(github.checkCalls() > 1);
  assert.match(output, /no_checks_registered/);
  assert.equal(time.elapsed(), 5 * 60_000);
});

test('REQ-AGENT-068: reports an exact-head merge conflict without waiting for checks', async () => {
  const { output, github, time } = await runMonitor({ mergeable: 'CONFLICTING' });
  assertResult(output, 'failure');
  assert.match(output, /\bmerge_conflict\b/);
  assert.equal(github.checkCalls(), 0);
  assert.equal(time.elapsed(), 0);
});

test('REQ-AGENT-068: CLI no-checks output uses the empty deadline, unlike provider errors', async () => {
  for (const [stderr, reason, deadline] of [
    ["no checks reported on the 'develop' branch", 'no_checks_registered', 5 * 60_000],
    ['HTTP 403: Forbidden', 'deadline_exceeded', MONITOR_LIMIT_MS],
  ]) {
    const { output, time } = await runMonitor({ fallbackChecks: { stdout: '', stderr, exitCode: 1 } });
    assertResult(output, 'timeout');
    assert.match(output, new RegExp(`\\b${reason}\\b`));
    assert.equal(time.elapsed(), deadline);
  }
});

test('REQ-AGENT-068 AC2: valid check JSON is parsed despite gh exit statuses 1 and 8', async () => {
  for (const exitCode of [1, 8]) {
    const { output, time } = await runMonitor({ checks: [commandResult([check('portable-provider', 'pass')], exitCode)] });
    assertResult(output, 'success');
    assert.equal(time.elapsed(), 0);
  }
});

test('REQ-AGENT-068 AC2/AC3: pending checks finish on the first terminal snapshot', async () => {
  const terminal = [
    check('lint / linux', 'pass', { workflow: 'Buildkite mirror' }),
    check('license scan', 'skipping', { workflow: 'External compliance' }),
  ];
  const { output, time } = await runMonitor({
    checks: [[check('lint / linux', 'pending')], terminal],
  });

  const lines = assertResult(output, 'success');
  assert.equal(time.elapsed(), POLL_MS);
  assert.match(output, /name=lint \/ linux/);
  assert.match(output, /workflow=Buildkite mirror/);
  assert.match(output, /name=license scan/);
  assert.match(output, /state=COMPLETED/);
  assert.ok(lines.length <= 8, 'result should remain concise');
});

test('REQ-AGENT-068 AC3: exact-head checks can settle after the workflow performance target', async () => {
  const terminal = [check('unit', 'pass')];
  const { output, time } = await runMonitor({
    checks: [...Array.from({ length: 15 }, () => [check('unit', 'pending')]), terminal, terminal],
  });

  assertResult(output, 'success');
  assert.equal(time.elapsed(), 225_000);
});

test('REQ-AGENT-068 AC3: terminal checks report without an extra polling delay', async () => {
  const { output, time } = await runMonitor({ checks: [[check('unit', 'pass'), check('security', 'pass')]] });
  assertResult(output, 'success');
  assert.match(output, /name=security/);
  assert.equal(time.elapsed(), 0);
});

test('REQ-AGENT-125 AC1: a failed check waits only until all observed checks are terminal', async () => {
  const failed = check('CodeQL', 'fail', { workflow: '', state: 'FAILURE' });
  const pending = check('frontend shard', 'pending');
  const terminal = [failed, check('frontend shard', 'pass')];
  const { output, time } = await runMonitor({ checks: [[failed, pending], terminal] });

  assertResult(output, 'failure');
  assert.equal(time.elapsed(), POLL_MS);
  assert.match(output, /name=CodeQL/);
  assert.match(output, /workflow= state=FAILURE/);
});

test('REQ-AGENT-125 AC1: all failed and cancelled arbitrary providers report together with links', async () => {
  const failed = check('Vendor A / shard 9', 'fail', { workflow: 'Provider Alpha', state: 'FAILURE' });
  const cancelled = check('queue-check', 'cancel', { workflow: 'Provider Beta', state: 'CANCELLED' });
  const terminal = [failed, cancelled];
  const { output, time } = await runMonitor({ checks: [terminal] });

  assertResult(output, 'failure');
  assert.equal(time.elapsed(), 0);
  for (const row of terminal) {
    assert.match(output, new RegExp(`name=${row.name.replace('/', '\\/')}`));
    assert.match(output, new RegExp(`workflow=${row.workflow}`));
    assert.match(output, new RegExp(`state=${row.state}`));
    assert.match(output, new RegExp(row.link.replaceAll('/', '\\/')));
  }
});

test('REQ-AGENT-090 AC1: one appended head character is corrected only against the authoritative PR head', async () => {
  const time = fakeClock();
  const github = monitorRunner({
    checks: [[check('unit', 'pass')], [check('unit', 'pass')]],
  });
  const output = await monitorCi({
    repo: REPO,
    pr: PR,
    head: `${HEAD}f`,
    runner: github.runner,
    clock: time.clock,
    sleep: time.sleep,
  });

  assertResult(output, 'success');
  assert.equal(time.elapsed(), 0);
});

test('REQ-AGENT-090 AC2: unrelated malformed heads remain invalid', async () => {
  const time = fakeClock();
  const github = monitorRunner();
  const malformed = `f${HEAD}`;
  const output = await monitorCi({
    repo: REPO,
    pr: PR,
    head: malformed,
    runner: github.runner,
    clock: time.clock,
    sleep: time.sleep,
  });

  assert.match(output, /^CI_RESULT timeout/m);
  assert.match(output, /invalid_request/);
  assert.match(output, new RegExp(`head=${malformed}`));
  assert.equal(github.checkCalls(), 0);
});

test('REQ-AGENT-125 AC3: malformed and transient GitHub responses never become success', async () => {
  const { output, time } = await runMonitor({
    checks: [commandResult('{not-json', 1), new Error('temporary network failure')],
    fallbackChecks: [check('still-running', 'pending')],
  });

  assertResult(output, 'timeout');
  assert.doesNotMatch(output, /^CI_RESULT success/m);
  assert.match(output, /deadline_exceeded/);
  assert.equal(time.elapsed(), MONITOR_LIMIT_MS);
  assert.ok(time.elapsed() <= AGENT_CAP_MS - POLL_MS, 'timeout output needs reporting margin before the enclosing command cap');
});

for (const [label, patch] of [
  ['numeric name', { name: 7 }],
  ['blank name', { name: '   ' }],
  ['boolean state', { state: true }],
  ['blank state', { state: '' }],
  ['object workflow', { workflow: { name: 'checks' } }],
  ['missing workflow', { workflow: undefined }],
  ['unknown bucket', { bucket: 'green' }],
  ['numeric bucket', { bucket: 0 }],
  ['non-string link', { link: null }],
  ['relative link', { link: '/actions/runs/1' }],
  ['javascript link', { link: 'javascript:alert(1)' }],
  ['ftp link', { link: 'ftp://github.test/actions/runs/1' }],
]) {
  test(`REQ-AGENT-125 AC3: terminal row with ${label} cannot certify CI success`, async () => {
    const { output } = await runMonitor({ fallbackChecks: [check('invalid-terminal', 'pass', patch)] });
    assertResult(output, 'timeout');
    assert.match(output, /deadline_exceeded/);
    assert.doesNotMatch(output, /^check /m, 'invalid terminal rows must not be published as accepted evidence');
  });
}

test('REQ-AGENT-068 constraint: pending checks return timeout before the enclosing command cap', async () => {
  const { output, time } = await runMonitor({
    fallbackChecks: [check('long-running', 'pending')],
  });

  assertResult(output, 'timeout');
  assert.match(output, /deadline_exceeded/);
  assert.equal(time.elapsed(), MONITOR_LIMIT_MS);
  assert.ok(time.elapsed() <= AGENT_CAP_MS - POLL_MS, 'timeout output needs reporting margin before the enclosing command cap');
});

for (const phase of ['head', 'checks', 'confirmation', 'all']) {
  test(`REQ-AGENT-068 constraint: slow ${phase} provider returns structured timeout before the command cap`, async () => {
    const time = fakeClock();
    let confirming = false;
    const runner = async (_command, args, options = {}) => {
      assert.ok(options.timeout > 0 && options.timeout <= 60_000);
      assert.ok(options.timeout <= MONITOR_LIMIT_MS - time.elapsed(),
        'provider execution allowance must fit the remaining monitoring budget');
      if (args.includes('view')) {
        if (phase === 'all' || phase === 'confirmation' && confirming || phase === 'head' && !confirming) {
          // External command boundary: consume the execution allowance a hung
          // provider would receive from runCommand, rather than real sleeping.
          await time.sleep(phase === 'all' ? Math.min(options.timeout ?? 60_000, 55_000) : options.timeout ?? 60_000);
          confirming = false;
          return commandResult('', 1);
        }
        confirming = false;
        return commandResult({ headRefOid: HEAD });
      }
      if (args.includes('checks')) {
        if (phase === 'checks' || phase === 'all') {
          await time.sleep(phase === 'all' ? Math.min(options.timeout ?? 60_000, 55_000) : options.timeout ?? 60_000);
          return commandResult('', 1);
        }
        confirming = true;
        return commandResult([check('provider-evidence', 'pass')]);
      }
      throw new Error(`unexpected provider command: ${args.join(' ')}`);
    };
    const output = await monitorCi({ repo: REPO, pr: PR, head: HEAD,
      runner, clock: time.clock, sleep: time.sleep });
    assertResult(output, 'timeout');
    assert.match(output, /deadline_exceeded/);
    assert.doesNotMatch(output, /^CI_RESULT (?:success|failure)/m);
    assert.equal(time.elapsed(), MONITOR_LIMIT_MS);
    assert.ok(time.elapsed() <= AGENT_CAP_MS - POLL_MS,
      'even a final slow provider must leave time to emit the structured result');
  });
}

test('REQ-AGENT-068 constraint: final polling sleep fits the remaining operational budget', async () => {
  const time = fakeClock();
  const github = monitorRunner({ fallbackChecks: [check('queued', 'pending')] });
  let initialDelay = true;
  const output = await monitorCi({
    repo: REPO, pr: PR, head: HEAD,
    runner: async (...args) => {
      if (initialDelay) {
        initialDelay = false;
        await time.sleep(10_000);
      }
      return github.runner(...args);
    },
    clock: time.clock,
    sleep: async (milliseconds) => {
      assert.ok(milliseconds > 0 && milliseconds <= POLL_MS);
      assert.ok(milliseconds <= MONITOR_LIMIT_MS - time.elapsed());
      await time.sleep(milliseconds);
    },
  });

  assertResult(output, 'timeout');
  assert.match(output, /deadline_exceeded/);
  assert.equal(time.elapsed(), MONITOR_LIMIT_MS);
  assert.equal(time.sleeps.at(-1), 5_000);
  assert.equal(AGENT_CAP_MS - time.elapsed(), 60_000, 'leave one minute for reporting');
});

test('REQ-AGENT-068 AC4: a superseded head stops before checks are queried', async () => {
  const { output, github } = await runMonitor({ heads: [NEXT_HEAD] });

  assertResult(output, 'timeout');
  assert.match(output, /superseded/);
  assert.match(output, new RegExp(`current_head=${NEXT_HEAD}`));
  assert.equal(github.checkCalls(), 0);
});

test('REQ-AGENT-068 AC4: a superseded head prevents terminal success', async () => {
  const passing = [check('unit', 'pass')];
  const { output, github } = await runMonitor({
    heads: [HEAD, NEXT_HEAD],
    checks: [passing],
  });

  assertResult(output, 'timeout');
  assert.match(output, /superseded/);
  assert.doesNotMatch(output, /^CI_RESULT success/m);
  assert.equal(github.checkCalls(), 1);
});

test('REQ-AGENT-068 AC4/REQ-AGENT-125 AC1: a superseded head prevents terminal failure', async () => {
  const { output, github } = await runMonitor({
    heads: [HEAD, NEXT_HEAD],
    checks: [[check('unit', 'fail')]],
  });

  assertResult(output, 'timeout');
  assert.match(output, /superseded/);
  assert.doesNotMatch(output, /^CI_RESULT failure/m);
  assert.equal(github.checkCalls(), 1);
});

test('REQ-AGENT-125 AC2: monitoring creates no Codeflare state, log, or PID files', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'pi-ci-monitor-'));
  const time = fakeClock();
  const github = monitorRunner({
    checks: [[check('unit', 'pass')], [check('unit', 'pass')]],
  });

  try {
    const before = readdirSync(repo, { recursive: true });
    const output = await monitorCi({
      repo: REPO,
      cwd: repo,
      pr: PR,
      head: HEAD,
      runner: github.runner,
      clock: time.clock,
      sleep: time.sleep,
    });
    const after = readdirSync(repo, { recursive: true });

    assertResult(output, 'success');
    assert.deepEqual(after, before);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
