import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { completionPath, writeCompletion } from '../../preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/review-completion-state.mjs';

const ROOT = join(import.meta.dirname, '../..');
const STOP = join(ROOT, 'preseed/agents/claude/plugins/codeflare-hooks/scripts/enforce-review-spawn.sh');
const REMINDER = join(ROOT, 'preseed/agents/claude/plugins/codeflare-hooks/scripts/git-push-review-reminder.sh');
const STATE = join(ROOT, 'preseed/agents/claude/plugins/codeflare-hooks/scripts/lib/review-completion-state.mjs');
const roots = [];

function temp(prefix) {
  const value = mkdtempSync(join(tmpdir(), prefix));
  roots.push(value);
  return value;
}

function git(repo, ...args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
}

function setup() {
  const home = temp('claude-stop-home-');
  const repo = temp('claude-stop-repo-');
  const bin = temp('claude-stop-bin-');
  git(repo, 'init', '-q');
  git(repo, 'branch', '-M', 'feature');
  git(repo, 'config', 'user.name', 'Test User');
  git(repo, 'config', 'user.email', 'test@example.test');
  mkdirSync(join(repo, 'sdd/spec'), { recursive: true });
  writeFileSync(join(repo, 'sdd/README.md'), '# SDD\n');
  writeFileSync(join(repo, 'README.md'), '# repo\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'base');
  writeFileSync(join(repo, 'src.ts'), 'export const changed = true;\n');
  writeFileSync(join(repo, 'sdd/spec/review.md'), '# review\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'change');
  const head = git(repo, 'rev-parse', 'HEAD');
  const transcript = join(repo, 'transcript.jsonl');
  writeFileSync(transcript, `${JSON.stringify({ type: 'session', cwd: repo })}\n`);
  const gh = join(bin, 'gh');
  writeFileSync(gh, `#!/usr/bin/env bash
case "$1 $2" in
  "repo view") printf '%s\\n' '{"nameWithOwner":"owner/repo","url":"https://github.com/owner/repo"}' ;;
  "pr view")
    pr=42
    if [ -n "$PR_IDENTITY_FIXTURE" ]; then
      count=$(wc -l < "$PR_IDENTITY_FIXTURE")
      printf '\\n' >> "$PR_IDENTITY_FIXTURE"
      if [ "$count" -ge "$PR_CHANGE_AFTER" ]; then pr=43; fi
      if [ "$count" = 2 ] && [ -n "$PR_PRUNE_FIXTURE" ]; then
        PR_IDENTITY_FIXTURE= node "$PR_PRUNE_FIXTURE" status --cwd "$PWD" > "$PR_IDENTITY_FIXTURE.status" || exit 1
      fi
    fi
    printf '%s\\n' '{"state":"OPEN","isDraft":false,"baseRefName":"main","headRefName":"feature","headRefOid":"'"\${PR_HEAD}"'","number":'"$pr"',"url":"https://github.com/owner/repo/pull/'"$pr"'"}' ;;
  *) exit 1 ;;
esac
`);
  chmodSync(gh, 0o755);
  const env = {
    ...process.env,
    HOME: home,
    PATH: `${bin}:${process.env.PATH}`,
    PR_HEAD: head,
    CODEFLARE_REVIEW_SESSION_DIR: join(home, 'review-session'),
    CODEFLARE_SYNC_DAEMON_PIDFILE: join(home, 'missing.pid'),
  };
  return { home, repo, head, transcript, env };
}

function invoke(script, fx, input) {
  return spawnSync('bash', [script], {
    cwd: fx.repo,
    env: fx.env,
    input: JSON.stringify({
      cwd: fx.repo,
      transcript_path: fx.transcript,
      session_id: 'session-1',
      ...input,
    }),
    encoding: 'utf8',
  });
}

function start(fx) {
  invoke(REMINDER, fx, { hook_event_name: 'SessionStart' });
  return invoke(REMINDER, fx, {
    hook_event_name: 'PostToolUse',
    tool_use_id: 'push-1',
    tool_input: { command: 'git push origin feature' },
  });
}

function stop(fx, extra = {}) {
  return invoke(STOP, fx, { hook_event_name: 'Stop', ...extra });
}

function append(fx, ...entries) {
  appendFileSync(fx.transcript, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
}

function call(id, name, input) {
  return { type: 'message', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } };
}

function toolResult(id, isError = false) {
  return {
    type: 'message',
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'started' }],
    },
  };
}

function notification(id, status, result = '') {
  return {
    type: 'message',
    message: {
      role: 'user',
      content: `<task-notification><tool-use-id>${id}</tool-use-id><status>${status}</status>${result}</task-notification>`,
    },
  };
}

function triage(extra = '') {
  return {
    type: 'message',
    message: {
      role: 'assistant',
      content: [{
        type: 'text',
        text: `| FINDING | VALIDITY | PROPOSED FIX | PROPORTIONALITY | MINIMAL DECISION |\n|---|---|---|---|---|${extra}`,
      }],
    },
  };
}

function round(fx, options = {}) {
  const lanes = ['code-reviewer', 'spec-reviewer', 'doc-updater'];
  const entries = [];
  for (const lane of lanes) {
    const id = `lane-${lane}`;
    const runner = join(fx.home, '.claude/plugins/codeflare-hooks/scripts/run-review-lane.sh');
    let command = `CODEFLARE_REVIEW_CI=push CODEFLARE_REVIEW_HEAD=${fx.head} bash ${runner} --lane ${lane} --boundary-pr 42 --base main > /tmp/${lane}.md 2>&1`;
    let name = 'Bash';
    let role = 'assistant';
    if (lane === 'code-reviewer') {
      if (options.malformed === 'substitute-runner') command = command.replace(runner, '/tmp/run-review-lane.sh');
      if (options.malformed === 'missing-boundary') command = command.replace('CODEFLARE_REVIEW_CI=push ', '');
      if (options.malformed === 'extra-environment') command = `PATH=/tmp ${command}`;
      if (options.malformed === 'quoted') command = `printf '%s' '${command}'`;
      if (options.malformed === 'wrong-pr') command = command.replace('--boundary-pr 42', '--boundary-pr 43');
      if (options.malformed === 'wrong-lane') command = command.replace('--lane code-reviewer', '--lane doc-updater');
      if (options.malformed === 'wrong-base') command = command.replace('--base main', '--base develop');
      if (options.malformed === 'wrong-range') {
        command = command.replace('--base main', `--range ${'f'.repeat(40)}..${fx.head}`);
      }
      if (options.malformed === 'wrong-tool') name = 'Agent';
      if (options.malformed === 'wrong-role') role = 'user';
    }
    const launch = call(id, name, {
      command,
      run_in_background: options.malformed !== 'foreground',
    });
    launch.message.role = role;
    entries.push(
      launch,
      toolResult(id, options.failedLaunch === lane || (lane === 'code-reviewer' && options.malformed === 'failed-receipt')),
      notification(id, options.failedLane === lane ? 'Failed' : 'Completed'),
    );
  }
  const ci = 'ci-1';
  const ciResult = options.ciResult ?? 'success';
  const ciInput = {
    subagent_type: 'ci-monitor', run_in_background: true,
    prompt: JSON.stringify({ repo: 'owner/repo', pr: 42, head: fx.head, cwd: fx.repo }),
  };
  let ciName = 'Agent';
  let ciRole = 'assistant';
  if (options.ciMalformed === 'wrong-tool') ciName = 'Bash';
  if (options.ciMalformed === 'wrong-role') ciRole = 'user';
  if (options.ciMalformed === 'foreground') ciInput.run_in_background = false;
  if (options.ciMalformed === 'wrong-agent') ciInput.subagent_type = 'code-reviewer';
  if (options.ciMalformed === 'quoted-json') ciInput.prompt = `echo '${ciInput.prompt}' ci-monitor`;
  if (['cwd', 'repo', 'pr', 'head'].includes(options.ciMalformed)) {
    const request = JSON.parse(ciInput.prompt);
    request[options.ciMalformed] = { cwd: '/wrong', repo: 'owner/wrong', pr: 43, head: 'f'.repeat(40) }[options.ciMalformed];
    ciInput.prompt = JSON.stringify(request);
  }
  const ciCall = call(ci, ciName, ciInput);
  ciCall.message.role = ciRole;
  entries.push(ciCall);
  if (options.ciMalformed !== 'missing-receipt') entries.push(toolResult(ci, options.ciMalformed === 'failed-receipt'));
  const terminal = notification(options.ciMalformed === 'wrong-terminal-id' ? 'unrelated-ci' : ci, 'Completed',
    `<result>CI_RESULT ${ciResult}\npr=42 head=${fx.head} repo=owner/repo</result>`);
  if (options.ciMalformed === 'assistant-terminal') terminal.message.role = 'assistant';
  if (options.ciMalformed === 'embedded-identity') terminal.message.content =
    `<task-notification><tool-use-id>${ci}</tool-use-id><status>Completed</status><result>CI_RESULT success extra\nnot-pr=42 head=${fx.head} repo=owner/repo suffix</result></task-notification>`;
  if (options.ciTextBlocks) terminal.message.content = [{ type: 'text', text: `${terminal.message.content}\nRead the output file for details.` }];
  entries.push(terminal);
  if (options.withTriage !== false) {
    const proposedFix = options.formattedCi ? `\`CI_RESULT ${ciResult}\`` : `CI_RESULT ${ciResult}`;
    entries.push(triage(ciResult === 'failure' || ciResult === 'timeout'
      ? `\n| Exact-head CI | valid | ${proposedFix} | proportional | fix |`
      : ''));
  }
  append(fx, ...entries);
}

function markerStatus(fx) {
  const output = execFileSync('node', [STATE, 'status', '--cwd', fx.repo], { cwd: fx.repo, env: fx.env, encoding: 'utf8' });
  return JSON.parse(output).completion.status;
}

afterEach(() => {
  for (const value of roots.splice(0)) rmSync(value, { recursive: true, force: true });
});

describe('Claude current-round completion enforcement', () => {
  it('REQ-AGENT-244 AC4: a separate clone honors the same user-scoped completion', () => {
    const origin = setup();
    const repo = temp('claude-stop-clone-');
    git(origin.repo, 'clone', '-q', '--no-local', origin.repo, repo);
    const clone = { ...origin, repo, transcript: join(repo, 'transcript.jsonl') };

    const before = invoke(REMINDER, clone, { hook_event_name: 'SessionStart', session_id: 'clone-before-mark' });
    assert.equal(before.status, 0);
    assert.match(JSON.parse(before.stdout).hookSpecificOutput.additionalContext, /Reason: no saved completion\./);

    const options = { cwd: origin.repo, env: origin.env, encoding: 'utf8' };
    const mark = JSON.parse(execFileSync('node', [STATE, 'mark', '--cwd', origin.repo], options));
    assert.equal(mark.written, true);
    const path = completionPath(mark.identity, join(origin.home, '.codeflare/review-state/v1'));
    const marker = JSON.parse(readFileSync(path, 'utf8'));
    assert.equal(marker.head, origin.head);

    const status = JSON.parse(execFileSync('node', [STATE, 'status', '--cwd', repo], { ...options, cwd: repo }));
    assert.equal(status.repo, git(repo, 'rev-parse', '--show-toplevel'));
    assert.deepEqual(status.completion, { status: 'complete', marker });
    const after = invoke(REMINDER, clone, { hook_event_name: 'SessionStart', session_id: 'clone-after-mark' });
    assert.equal(after.status, 0);
    assert.equal(after.stdout, '', 'the shared exact marker suppresses the separate clone’s startup prompt');
  });

  it('writes marker immediately before separate Remediation reminder after terminal triage', () => {
    for (const ciTextBlocks of [false, true]) {
      const fx = setup();
      start(fx);
      round(fx, { ciTextBlocks });
      const result = stop(fx);
      assert.equal(result.status, 2);
      assert.match(result.stderr, /Review complete for repo:feature\. Remediation:/);
      assert.match(result.stderr, /Combine authorized additions and accepted fixes in the very next push/);
      assert.match(result.stderr, /If neither exists, do not edit, commit or push/);
      assert.equal(markerStatus(fx), 'complete');
    }
  });

  it('REQ-AGENT-244 AC2: ordinary status cleanup during final verification preserves handoff', () => {
    const fx = setup();
    start(fx);
    round(fx);
    const counter = join(fx.home, 'pr-lookups');
    writeFileSync(counter, '');
    const result = stop({ ...fx, env: { ...fx.env, PR_IDENTITY_FIXTURE: counter, PR_CHANGE_AFTER: '99', PR_PRUNE_FIXTURE: STATE } });
    assert.equal(JSON.parse(readFileSync(`${counter}.status`, 'utf8')).completion.status, 'missing');
    assert.equal(result.status, 2);
    assert.match(result.stderr, /Remediation:/);
    assert.equal(markerStatus(fx), 'complete');
  });

  it('REQ-AGENT-244 AC2: does not release Remediation if retention removes the marker', () => {
    const fx = setup();
    start(fx);
    round(fx);
    const root = join(fx.home, '.codeflare/review-state/v1');
    const now = new Date(Date.now() + 60_000);
    for (let i = 0; i < 10; i++) {
      writeCompletion({ gitHost: 'github.com', repository: 'owner/repo', pr: 43, branch: 'feature', base: 'main',
        head: String(i).repeat(40) }, { root, now: () => now });
    }
    const result = stop(fx);
    assert.equal(result.status, 0);
    assert.doesNotMatch(result.stderr, /Remediation:/);
    assert.equal(markerStatus(fx), 'changed');
  });

  it('REQ-AGENT-244 AC2: does not acknowledge a different PR during Claude Stop', () => {
    for (const changeAfter of ['1', '2']) {
      const fx = setup();
      start(fx);
      round(fx);
      const counter = join(fx.home, 'pr-lookups');
      writeFileSync(counter, '');
      const drifting = { ...fx, env: { ...fx.env, PR_IDENTITY_FIXTURE: counter, PR_CHANGE_AFTER: changeAfter } };
      const result = stop(drifting);
      assert.equal(result.status, 0);
      assert.doesNotMatch(result.stderr, /Remediation:/);
      assert.equal(markerStatus(fx), 'missing');
      assert.equal(markerStatus(drifting), 'missing');
    }
  });

  it('REQ-AGENT-170 AC1: requires structured successful background CI launch and its exact terminal identity', () => {
    for (const ciMalformed of ['wrong-tool', 'wrong-role', 'foreground', 'wrong-agent', 'quoted-json', 'cwd', 'repo', 'pr', 'head',
      'missing-receipt', 'failed-receipt', 'wrong-terminal-id', 'assistant-terminal', 'embedded-identity']) {
      const fx = setup();
      start(fx);
      round(fx, { ciMalformed });
      assert.equal(stop(fx).status, 0, ciMalformed);
      assert.notEqual(markerStatus(fx), 'complete', ciMalformed);
    }
  });

  it('does not reuse completed lane launches after the exact PR head advances', () => {
    const fx = setup();
    start(fx);
    round(fx);
    writeFileSync(join(fx.repo, 'next.ts'), 'export const next = true;\n');
    git(fx.repo, 'add', '.');
    git(fx.repo, 'commit', '-m', 'next head');
    fx.head = git(fx.repo, 'rev-parse', 'HEAD');
    fx.env = { ...fx.env, PR_HEAD: fx.head };

    const result = stop(fx);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.notEqual(markerStatus(fx), 'complete');
  });

  it('rejects otherwise-complete rounds with noncanonical launch evidence', () => {
    for (const malformed of [
      'substitute-runner',
      'missing-boundary',
      'extra-environment',
      'quoted',
      'foreground',
      'failed-receipt',
      'wrong-pr',
      'wrong-lane',
      'wrong-base',
      'wrong-range',
      'wrong-tool',
      'wrong-role',
    ]) {
      const fx = setup();
      start(fx);
      round(fx, { malformed });
      const result = stop(fx);
      assert.equal(result.status, 0, malformed);
      assert.notEqual(markerStatus(fx), 'complete', malformed);
    }
  });

  it('blocks with canonical triage instruction when terminal evidence is untriaged', () => {
    const fx = setup();
    start(fx);
    round(fx, { withTriage: false });
    const result = stop(fx);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /publish the canonical triage table/);
    assert.match(result.stderr, /reject unsupported or overengineered proposals/);
    assert.match(result.stderr, /cheapest independent check/);
    assert.match(result.stderr, /defer valid low-impact findings when another review cycle costs more than the fix delivers/);
    assert.match(result.stderr, /report the gap without publishing the final triage table/);
    assert.notEqual(markerStatus(fx), 'complete');
  });

  it('REQ-AGENT-170 AC3: a material evidence gap pauses Claude review without completion or FIX', () => {
    const fx = setup();
    start(fx);
    round(fx, { withTriage: false });
    const gap = { type: 'text', text: 'Review evidence gap: the deployed image identity is not available.' };
    append(fx, { type: 'message', message: { role: 'user', content: [gap] } });
    assert.equal(stop(fx).status, 2);
    append(fx, { type: 'message', message: { role: 'assistant', content: [gap] } });
    const paused = stop(fx);
    assert.equal(paused.status, 0);
    assert.doesNotMatch(paused.stderr, /Remediation:/);
    assert.notEqual(markerStatus(fx), 'complete');

    append(fx, triage());
    const completed = stop(fx);
    assert.equal(completed.status, 2);
    assert.match(completed.stderr, /Review complete for repo:feature\. Remediation:/);
    assert.equal(markerStatus(fx), 'complete');
  });

  it('requires exact CI failure and timeout rows and accepts directive formatting', () => {
    for (const ciResult of ['failure', 'timeout']) {
      const missing = setup();
      start(missing);
      round(missing, { ciResult, withTriage: false });
      append(missing, triage());
      const missingResult = stop(missing);
      assert.equal(missingResult.status, 2);
      assert.match(missingResult.stderr, /publish the canonical triage table/);
      assert.doesNotMatch(missingResult.stderr, /Review complete for/);
      assert.notEqual(markerStatus(missing), 'complete');

      const mismatched = setup();
      start(mismatched);
      round(mismatched, { ciResult, withTriage: false });
      const wrongResult = ciResult === 'failure' ? 'timeout' : 'failure';
      append(mismatched, triage(`\n| Exact-head CI | valid | CI_RESULT ${wrongResult} | proportional | fix |`));
      const rejected = stop(mismatched);
      assert.equal(rejected.status, 2);
      assert.match(rejected.stderr, /publish the canonical triage table/);
      assert.doesNotMatch(rejected.stderr, /Review complete for/);
      assert.notEqual(markerStatus(mismatched), 'complete');

      for (const formattedCi of [false, true]) {
        const fx = setup();
        start(fx);
        round(fx, { ciResult, formattedCi });
        const accepted = stop(fx);
        assert.equal(accepted.status, 2);
        assert.match(accepted.stderr, /Review complete for repo:feature\. Remediation:/);
        assert.doesNotMatch(accepted.stderr, /publish the canonical triage table/);
        assert.equal(markerStatus(fx), 'complete');
      }
    }
  });

  it('clears stopped or failed work without missing-work output', () => {
    const fx = setup();
    start(fx);
    round(fx, { failedLane: 'spec-reviewer' });
    const before = Number(readFileSync(join(fx.env.CODEFLARE_REVIEW_SESSION_DIR, `${checksum('session-1')}.offset`), 'utf8'));
    const result = stop(fx);
    const after = Number(readFileSync(join(fx.env.CODEFLARE_REVIEW_SESSION_DIR, `${checksum('session-1')}.offset`), 'utf8'));
    assert.equal(result.status, 0);
    assert.equal(result.stderr, '');
    assert.ok(after > before);
    assert.notEqual(markerStatus(fx), 'complete');
  });

  it('ignores PreToolUse, child sessions, old transcript rounds, and unlaunched rounds', () => {
    const fx = setup();
    round(fx);
    start(fx);
    assert.equal(stop(fx).status, 0);
    assert.equal(invoke(STOP, fx, { hook_event_name: 'PreToolUse' }).status, 0);
    assert.equal(stop(fx, { agent_type: 'Explore' }).status, 0);
    const fresh = setup();
    start(fresh);
    assert.equal(stop(fresh).status, 0);
  });

  it('does not emit FIX when exact head drifts before marker write', () => {
    const fx = setup();
    start(fx);
    round(fx);
    fx.env = { ...fx.env, PR_HEAD: 'f'.repeat(40) };
    const result = stop(fx);
    assert.equal(result.status, 0);
    assert.notEqual(markerStatus({ ...fx, env: { ...fx.env, PR_HEAD: fx.head } }), 'complete');
  });
});

function checksum(value) {
  return execFileSync('cksum', { input: value, encoding: 'utf8' }).trim().split(' ')[0];
}
