import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Leave reporting time before the agent's fifteen-minute command cap.
const POLL_MS = 15_000, EMPTY_LIMIT_MS = 5 * 60_000, TOTAL_LIMIT_MS = 14 * 60_000;
const CHECK_FIELDS = 'bucket,link,name,state,workflow';
const CHECK_BUCKETS = new Set(['pass', 'fail', 'pending', 'skipping', 'cancel']);

export function runCommand(command, args, options = {}) {
  return new Promise((done) => {
    execFile(command, args, { cwd: options.cwd, encoding: 'utf8', timeout: options.timeout ?? 60_000,
      killSignal: options.killSignal ?? 'SIGTERM' }, (error, stdout, stderr) => {
      done({ stdout: stdout ?? '', stderr: stderr ?? '',
        exitCode: typeof error?.code === 'number' ? error.code : error ? 1 : 0 });
    });
  });
}

function parseJson(result) {
  try { return JSON.parse(result.stdout); }
  catch { return null; }
}

function validCheckUrl(value) {
  if (typeof value !== 'string') return false;
  try { return ['https:', 'http:'].includes(new URL(value).protocol); }
  catch { return false; }
}

function validCheckRow(row) {
  return row !== null
    && typeof row === 'object'
    && !Array.isArray(row)
    && CHECK_BUCKETS.has(row.bucket)
    && ['name', 'state'].every((field) => typeof row[field] === 'string' && row[field].trim())
    && typeof row.workflow === 'string'
    && validCheckUrl(row.link);
}

function clean(value) { return String(value ?? '').replace(/\s+/g, ' ').trim(); }

function summary(status, { repo, pr, head, reason = '', currentHead = '', rows = [] }) {
  const details = [`pr=${pr}`, `head=${head}`];
  if (repo) details.push(`repo=${repo}`);
  if (reason) details.push(reason);
  if (currentHead) details.push(`current_head=${currentHead}`);
  const lines = [`CI_RESULT ${status}`, details.join(' ')];
  const shown = status === 'success' ? rows.slice(0, 6) : rows;
  for (const row of shown) {
    lines.push(
      `check bucket=${clean(row.bucket)} name=${clean(row.name)} workflow=${clean(row.workflow)} state=${clean(row.state)} link=${clean(row.link)}`,
    );
  }
  return `${lines.join('\n')}\n`;
}

async function readPrState({ repo, pr, runner, cwd, timeout = 60_000 }) {
  try {
    const result = await runner(
      'gh',
      ['pr', 'view', String(pr), '--repo', repo, '--json', 'headRefOid,mergeable'],
      { cwd, timeout },
    );
    const value = parseJson(result);
    return result.exitCode === 0 && typeof value?.headRefOid === 'string' ? value : null;
  } catch {
    return null;
  }
}

export async function resolveCiMonitorRequest({ event, changed, repo, pr: requestedPr, head: expectedHead, cwd, reviewState, runner = runCommand } = {}) {
  if (!['push', 'pr-create'].includes(event)
    || changed !== true
    || !repo
    || !cwd
    || !/^[0-9a-f]{40}$/i.test(expectedHead ?? '')
    || !['launched', 'not-required'].includes(reviewState)
    || !Number.isInteger(requestedPr)
    || requestedPr <= 0) return null;

  const lookupArgs = ['pr', 'view', String(requestedPr), '--repo', repo, '--json', 'number,state,baseRefName,headRefOid'];
  let result;
  try {
    result = await runner(
      'gh',
      lookupArgs,
      { cwd },
    );
  } catch {
    return null;
  }
  const resolvedPr = parseJson(result);
  if (
    !resolvedPr ||
    resolvedPr.state !== 'OPEN' ||
    !['main', 'master', 'develop'].includes(resolvedPr.baseRefName) ||
    !Number.isInteger(resolvedPr.number) ||
    resolvedPr.number !== requestedPr ||
    !/^[0-9a-f]{40}$/i.test(resolvedPr.headRefOid ?? '') ||
    resolvedPr.headRefOid !== expectedHead
  ) return null;

  return {
    subagent_type: 'ci-monitor',
    description: `Monitor PR #${resolvedPr.number} CI`,
    prompt: JSON.stringify({ repo, pr: resolvedPr.number, head: resolvedPr.headRefOid, cwd }),
    run_in_background: true,
    inherit_context: false,
  };
}

export async function monitorCi({
  repo,
  pr,
  head,
  runner = runCommand,
  cwd,
  clock = { now: Date.now },
  sleep = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds)),
} = {}) {
  if (!repo || !Number.isInteger(pr)) {
    return summary('timeout', { repo, pr, head, reason: 'invalid_request' });
  }
  const startedAt = clock.now();
  const remainingMs = () => Math.max(0, TOTAL_LIMIT_MS - (clock.now() - startedAt));
  const commandOptions = () => ({ cwd, timeout: Math.max(1, Math.min(60_000, remainingMs())) });
  const waitForPoll = () => sleep(Math.min(POLL_MS, remainingMs()));
  if (!/^[0-9a-f]{40}$/i.test(head ?? '')) {
    const currentHead = /^[0-9a-f]{41}$/i.test(head ?? '')
      ? (await readPrState({ repo, pr, runner, ...commandOptions() }))?.headRefOid
      : null;
    if (!currentHead || head.slice(0, 40) !== currentHead) {
      return summary('timeout', { repo, pr, head, reason: 'invalid_request' });
    }
    head = currentHead;
  }
  const base = { repo, pr, head };

  while (remainingMs() > 0) {
    const before = await readPrState({ repo, pr, runner, ...commandOptions() });
    const beforeHead = before?.headRefOid;
    if (remainingMs() === 0) break;
    if (beforeHead && beforeHead !== head) {
      return summary('timeout', { ...base, reason: 'superseded', currentHead: beforeHead });
    }
    if (!beforeHead) {
      await waitForPoll();
      continue;
    }

    if (before.mergeable === 'CONFLICTING') return summary('failure', { ...base, reason: 'merge_conflict' });

    let rows = null;
    try {
      const result = await runner(
        'gh',
        ['pr', 'checks', String(pr), '--repo', repo, '--json', CHECK_FIELDS],
        commandOptions(),
      );
      const parsed = parseJson(result);
      if (Array.isArray(parsed) && parsed.every(validCheckRow)) rows = parsed;
      else if (result.exitCode === 1 && !result.stdout.trim()
        && /^no checks reported on the '.+' branch$/.test(result.stderr.trim())) rows = [];
    } catch {
      rows = null;
    }
    if (remainingMs() === 0) break;

    if (rows?.length === 0 && clock.now() - startedAt >= EMPTY_LIMIT_MS) {
      return summary('timeout', { ...base, reason: 'no_checks_registered' });
    }

    if (rows?.length) {
      const terminal = rows.every((row) => row.bucket !== 'pending');
      if (terminal) {
        const after = await readPrState({ repo, pr, runner, ...commandOptions() });
        const afterHead = after?.headRefOid;
        if (remainingMs() === 0) break;
        if (afterHead && afterHead !== head) {
          return summary('timeout', { ...base, reason: 'superseded', currentHead: afterHead });
        }
        if (!afterHead) {
          await waitForPoll();
          continue;
        }
        if (after.mergeable === 'CONFLICTING') return summary('failure', { ...base, reason: 'merge_conflict' });
        const failing = rows.filter((row) => ['fail', 'cancel'].includes(row.bucket));
        return failing.length
          ? summary('failure', { ...base, rows: failing })
          : summary('success', { ...base, rows });
      }
    }

    await waitForPoll();
  }

  return summary('timeout', { ...base, reason: 'deadline_exceeded' });
}

// Standalone runs never use PR checks or produce evidence for PR triage. The
// target is a display label only; every read verifies the dispatch identity.
export function resolveDeploymentRequest({ repo, workflowId, run, branch, head, target = 'run', pr } = {}) {
  if (pr !== undefined || typeof repo !== 'string' || !/^[\w-]+\/[\w.-]+$/.test(repo) || /\/\.{1,2}$/.test(repo)
    || !Number.isSafeInteger(workflowId) || workflowId <= 0 || !Number.isSafeInteger(run) || run <= 0
    || typeof branch !== 'string' || !/^[\w.-][\w./-]{0,254}$/.test(branch)
    || typeof head !== 'string' || !/^[0-9a-f]{40}$/.test(head)
    || typeof target !== 'string' || !/^[\w.-]{1,60}$/.test(target)) return null;
  return {
    subagent_type: 'ci-monitor', description: `Watch ${target} #${run}`,
    prompt: JSON.stringify({ repo, workflowId, run, branch, head }),
    run_in_background: true, inherit_context: false,
  };
}

const deploymentEvents = new Set(['workflow_dispatch', 'workflow_run', 'push', 'repository_dispatch', 'schedule', 'release', 'deployment']);
const conclusions = new Set(['success', 'failure', 'cancelled', 'timed_out', 'skipped', 'neutral', 'stale', 'startup_failure', 'action_required']);

export async function monitorDeployment({ runner = runCommand, clock = Date,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), ...target } = {}) {
  if (!resolveDeploymentRequest(target)) return 'DEPLOYMENT_RESULT unconfirmed invalid_request\n';
  const { repo, workflowId, run, branch, head } = target;
  const path = `repos/${repo}/actions/runs/${run}`;
  const result = status => `DEPLOYMENT_RESULT ${status}\nrepo=${repo} workflowId=${workflowId} run=${run} branch=${branch} head=${head} https://github.com/${repo}/actions/runs/${run}\n`;
  const deadline = clock.now() + 30 * 60_000;
  const remaining = () => Math.max(0, deadline - clock.now());
  let failures = 0;
  while (remaining() > 0) {
    // Bound even a child whose pipes never close after its command timeout.
    let timer, row;
    try {
      const stalled = new Promise(resolve => { timer = setTimeout(resolve, Math.min(25_000, remaining()), null); });
      const response = await Promise.race([stalled, runner('gh', ['api', '--hostname', 'github.com', path],
        { timeout: Math.min(15_000, remaining()), killSignal: 'SIGKILL' })]);
      if (response === null) return result('unconfirmed read_stalled');
      if (response.exitCode === 0) row = parseJson(response);
    } catch { /* Never echo provider output or treat a failed lookup as a verdict. */ }
    finally { clearTimeout(timer); }
    if (!remaining()) break;
    if (Number.isSafeInteger(row?.id)) {
      if (row.id !== run || row.workflow_id !== workflowId || row.head_branch !== branch || row.head_sha !== head
        || typeof row.repository?.full_name !== 'string' || row.repository.full_name.toLowerCase() !== repo.toLowerCase()) {
        return result('unconfirmed identity_mismatch');
      }
      if (!deploymentEvents.has(row.event)) return result('unconfirmed unexpected_event');
      if (row.status === 'completed') return result(conclusions.has(row.conclusion) ? row.conclusion : 'unconfirmed unknown_conclusion');
    }
    failures = Number.isSafeInteger(row?.id) && ['queued', 'waiting', 'pending', 'requested', 'in_progress'].includes(row.status)
      ? 0 : failures + 1;
    if (failures >= 3) return result('unconfirmed lost_status_access');
    await sleep(Math.min(30_000, remaining()));
  }
  return result('unconfirmed expired');
}

function cliOptions(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    const split = token.indexOf('=');
    if (split > 0) options[token.slice(0, split).replace(/^--/, '')] = token.slice(split + 1);
    else if (token.startsWith('--') && args[index + 1]) options[token.slice(2)] = args[++index];
  }
  if ('changed' in options) options.changed = options.changed === 'true';
  if ('pr' in options) options.pr = Number(options.pr);
  return options;
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  const options = cliOptions(args);
  if (mode === 'request') {
    const request = await resolveCiMonitorRequest(options);
    if (request) process.stdout.write(`${JSON.stringify(request)}\n`);
    return;
  }
  if (mode === 'monitor') {
    process.stdout.write(await monitorCi(options));
    return;
  }
  if (mode === 'deployment-request' || mode === 'deployment') {
    for (const key of ['workflowId', 'run']) options[key] = /^\d+$/.test(options[key]) ? Number(options[key]) : NaN;
    if (mode === 'deployment') {
      process.stdout.write(await monitorDeployment(options));
      return;
    }
    const request = resolveDeploymentRequest(options);
    if (request) process.stdout.write(`${JSON.stringify(request)}\n`);
    else { process.stderr.write('Invalid deployment target\n'); process.exitCode = 2; }
    return;
  }
  process.stderr.write('usage: monitor-ci.mjs request|monitor|deployment-request|deployment key=value ...\n');
  process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
