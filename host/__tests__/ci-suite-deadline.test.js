import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { FixtureTimeout, startStockFixture } from '../../scripts/ci/smoke-pi-web-startup.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BOUNDED_SUITE = join(ROOT, 'scripts/ci/run-bounded-suite.sh');

describe('REQ-OPS-045: Workers module transport', () => {
  it('reduces the generated seed payload without changing any exported data', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'worker-seed-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const { loadWorkerSeed } = await import('../../scripts/ci/load-worker-seed.mjs');
    const seed = join(ROOT, 'src/lib/agent-seed.generated.ts');
    assert.equal(loadWorkerSeed(join(dir, 'agent-seed.generated.ts')), undefined);
    const code = loadWorkerSeed(seed, dir);
    const payload = readdirSync(dir).find(name => name.endsWith('.mjs'));
    assert.ok(payload, 'the compressed data must travel outside the repeated Vitest module');
    assert.ok(Buffer.byteLength(code) + readFileSync(join(dir, payload)).length < readFileSync(seed).length);
    const copy = join(dir, 'transport.mts');
    writeFileSync(copy, code);
    const fingerprint = async path => createHash('sha256').update(JSON.stringify(await import(pathToFileURL(path).href))).digest('hex');
    assert.equal(await fingerprint(copy), await fingerprint(seed));
  });
});

describe('REQ-OPS-023 AC3: sparse summary checkout', () => {
  it('requires committed tests even when absent from disk and ignores untracked files', async t => {
    const { NODE_SUITE_FILES } = await import('../../vitest.node-suite.mjs');
    const cwd = mkdtempSync(join(tmpdir(), 'suite-tree-'));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
    git('init', '-q');
    const absent = 'src/nested/a test.test.ts';
    for (const file of [...NODE_SUITE_FILES, absent]) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), '');
    }
    git('add', 'src');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
    rmSync(join(cwd, absent));
    writeFileSync(join(cwd, 'src/untracked.test.ts'), '');
    const reports = join(cwd, 'reports');
    mkdirSync(join(reports, 'backend-shard-1'), { recursive: true });
    const check = files => {
      writeFileSync(join(reports, 'backend-shard-1/report.json'), JSON.stringify({ testResults: files.map(name => ({ name })) }));
      return spawnSync(process.execPath, [join(ROOT, 'scripts/ci/check-suite-completeness.mjs'), reports,
        JSON.stringify({ backend: 'success', frontend: 'skipped', landing: 'skipped', 'browser-ide': 'skipped' }), '--git-tree'], { cwd, encoding: 'utf8' });
    };
    const missing = check(NODE_SUITE_FILES);
    assert.equal(missing.status, 1);
    assert.ok(missing.stderr.includes(absent), missing.stderr);
    const complete = check([...NODE_SUITE_FILES, absent]);
    assert.equal(complete.status, 0, complete.stderr);
  });
});

describe('REQ-OPS-165: pinned input archives', () => {
  it('reuses verified bytes offline and refuses damaged, oversized or mismatched archives', t => {
    const dir = mkdtempSync(join(tmpdir(), 'verified-archive-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const source = join(dir, 'fixture');
    writeFileSync(source, 'verified');
    const digest = createHash('sha256').update('verified').digest('hex');
    const read = limit => spawnSync('python3', ['-c', `
from verified_archive import read_archive
print(read_archive('${pathToFileURL(source).href}', '${digest}', ${limit}).decode())
`], { cwd: join(ROOT, 'scripts/ci'), encoding: 'utf8', env: { PATH: process.env.PATH, CI_ARCHIVE_DIR: dir } });
    assert.equal(read(8).stdout.trim(), 'verified');
    rmSync(source);
    assert.equal(read(8).stdout.trim(), 'verified');
    assert.match(read(7).stderr, /exceeds/);
    writeFileSync(join(dir, digest), 'tampered');
    assert.match(read(8).stderr, /digest mismatch/);
  });

  it('checks npm archive integrity and exact manifest agreement even on cache hits', t => {
    const dir = mkdtempSync(join(tmpdir(), 'locked-archive-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const pkg = { version: '1.2.3', integrity: 'sha512-' + createHash('sha512').update('verified').digest('base64') };
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ packages: { 'node_modules/yaml': pkg } }));
    const archive = join(dir, 'yaml.tgz');
    const npm = join(dir, 'npm');
    writeFileSync(npm, `#!/bin/sh
      [ "$*" = "pack --ignore-scripts --prefer-offline --pack-destination $CI_ARCHIVE_DIR yaml@1.2.3" ] || exit 1
      printf verified > "$CI_ARCHIVE_DIR/yaml-1.2.3.tgz"
    `, { mode: 0o755 });
    const read = version => {
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ devDependencies: { yaml: version } }));
      return spawnSync('python3', [join(ROOT, 'scripts/ci/verified_archive.py'), 'yaml'], {
        cwd: dir, encoding: 'utf8', env: { PATH: `${dir}:/usr/bin:/bin`, CI_ARCHIVE_DIR: dir },
      });
    };
    const cold = read(pkg.version);
    assert.equal(cold.status, 0, cold.stderr);
    assert.equal(readFileSync(archive, 'utf8'), 'verified');
    writeFileSync(npm, '#!/bin/sh\nexit 1\n');
    assert.equal(read(pkg.version).status, 0);
    assert.match(read('1.2.4').stderr, /pin and lock disagree/);
    writeFileSync(archive, 'tampered');
    assert.match(read(pkg.version).stderr, /digest mismatch/);
  });
});

describe('REQ-OPS-179: scheduled cache reclamation', () => {
  it('removes closed PR caches and superseded versions across pages without touching current caches', t => {
    const dir = mkdtempSync(join(tmpdir(), 'pr-cache-cleanup-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'gh'), `#!/bin/sh
      case "$*" in
        'api --paginate --slurp repos/owner/repo/actions/caches?per_page=100') printf '%s' "$PAGES" ;;
        'api repos/owner/repo/pulls/12') [ "$BROKEN" = 0 ] || exit 1; echo '{"state":"closed"}' ;;
        'api repos/owner/repo/pulls/13') echo '{"state":"open"}' ;;
        'api -H Accept: application/vnd.github.raw+json repos/owner/repo/contents/package-lock.json?ref=main') printf current ;;
        'api -H Accept: application/vnd.github.raw+json repos/owner/repo/contents/preseed/agents/pi/package-lock.json?ref=main') printf pi ;;
        'api -H Accept: application/vnd.github.raw+json repos/owner/repo/contents/image/pi-web/package-lock.json?ref=main') printf web ;;
        'api -H Accept: application/vnd.github.raw+json repos/owner/repo/contents/.github/workflow-tool-pins.json?ref=main') printf '%s' "$PINS" ;;
        'api --method DELETE repos/owner/repo/actions/caches/'*) echo "$4" >> removed ;;
        *) exit 2 ;;
      esac
    `, { mode: 0o755 });
    const main = 'refs/heads/main', develop = 'refs/heads/develop';
    const sha = data => createHash('sha256').update(data).digest();
    const current = `Linux-X64-root-${sha(sha('current')).toString('hex')}`;
    const stale = `Linux-X64-root-${'a'.repeat(64)}`;
    const pair = (a, b) => `Linux-X64-pi-web-npm-${sha(Buffer.concat([sha(a), sha(b)])).toString('hex')}`;
    const pins = Object.fromEntries(['zizmor', 'actionlint', 'rclone'].map(name =>
      [name, { version: '2.0.0', sha256: 'b'.repeat(64) }]));
    const pages = [
      [{ id: 1, ref: main, key: current }, { id: 2, ref: 'refs/pull/12/merge' }, { id: 3, ref: 'refs/pull/13/merge' },
        { id: 4, ref: 'refs/pull/12/head' }, { id: 5, ref: main, key: 'trivy-db-v2-2026-12-20' }],
      [{ id: 6, ref: 'refs/pull/12/merge' }, { id: 7, ref: main, key: 'trivy-db-v2-2026-12-21' },
        { id: 8, ref: develop, key: 'trivy-db-v2-2026-12-20' }, { id: 9, ref: main, key: stale },
        { id: 10, ref: 'refs/heads/other', key: stale }, { id: 11, ref: main, key: 'unknown' },
        { id: 12, ref: main, key: 'host-sandbox-apt-v2-noble-amd64-1.0-2026-W51' },
        { id: 13, ref: main, key: 'host-sandbox-apt-v2-noble-amd64-1.0-2026-W52' },
        { id: 14, ref: main, key: pair('pi', 'web') }, { id: 15, ref: main, key: pair('web', 'pi') },
        { id: 16, ref: main, key: current.replace('root', 'fuzz-root') },
        { id: 17, ref: main, key: stale.replace('root', 'fuzz-root') },
        { id: 18, ref: main, key: `Linux-X64-zizmor-1.0.0-${'a'.repeat(64)}` },
        { id: 19, ref: main, key: `Linux-X64-zizmor-2.0.0-${pins.zizmor.sha256}` },
        { id: 20, ref: main, key: `Linux-X64-rclone-v2.0.0-${'c'.repeat(64)}` },
        { id: 21, ref: main, key: `Linux-X64-rclone-v2.0.0-${pins.rclone.sha256}` },
        { id: 22, ref: main, key: `Linux-X64-actionlint-1.0.0-${'a'.repeat(64)}` },
        { id: 23, ref: main, key: `Linux-X64-actionlint-1.1.0-${'b'.repeat(64)}` }],
    ].map(actions_caches => ({ actions_caches }));
    const run = broken => spawnSync('python3', ['-I', join(ROOT, 'scripts/ci/cleanup-pr-caches.py')], {
      cwd: dir, encoding: 'utf8', env: { PATH: `${dir}:/usr/bin:/bin`, GITHUB_REPOSITORY: 'owner/repo',
        PAGES: JSON.stringify(pages), PINS: JSON.stringify(pins), BROKEN: broken },
    });
    writeFileSync(join(dir, 'removed'), '');
    assert.notEqual(run('1').status, 0);
    assert.equal(readFileSync(join(dir, 'removed'), 'utf8'), '');
    const result = run('0');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(join(dir, 'removed'), 'utf8').trim().split('\n'),
      [2, 5, 6, 9, 12, 15, 17, 18, 20].map(id => `repos/owner/repo/actions/caches/${id}`));
  });
});

describe('REQ-OPS-045: independent Pi qualification inputs', () => {
  it('requires both locked trees and the handoff image before qualification', t => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-prepare-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, 'preseed/agents/pi'), { recursive: true });
    mkdirSync(join(dir, 'image/pi-web'), { recursive: true });
    const base = `mirror.gcr.io/library/node:26@sha256:${'a'.repeat(64)}`;
    writeFileSync(join(dir, 'Dockerfile'), `FROM ${base}\n`);
    for (const command of ['npm', 'node', 'docker']) {
      writeFileSync(join(dir, command), `#!/bin/bash
        [[ $1 != image ]] || exit 1 # simulate a cold Docker store
        [[ $1 != build ]] || cat >/dev/null
        [[ $FAIL != "$1" && $FAIL != "$PWD" ]] || exit 7
      `, { mode: 0o755 });
    }
    function prepare(lane, failure) {
      const output = join(dir, 'outputs');
      writeFileSync(output, '');
      const result = spawnSync('bash', [join(ROOT, '.github/actions/prepare-pi-web/prepare.sh')], {
        cwd: dir, encoding: 'utf8', env: { PATH: `${dir}:/usr/bin:/bin`, FAIL: failure,
          GITHUB_OUTPUT: output, GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '1', PI_WEB_LANE: lane },
      });
      return { status: result.status, image: readFileSync(output, 'utf8').trim() };
    }
    for (const fail of [join(dir, 'preseed/agents/pi'), join(dir, 'image/pi-web'), 'build']) {
      assert.deepEqual(prepare('handoff', fail), { status: 7, image: '' });
    }
    assert.deepEqual(prepare('handoff', 'none'), { status: 0, image: 'image=pi-web-handoff:123-1' });
    assert.deepEqual(prepare('handoff-retry', 'build'), { status: 0, image: `image=${base}` });
    for (const lane of ['services', 'handoff-retry']) {
      assert.deepEqual(prepare(lane, 'pull'), { status: 7, image: '' });
    }
    assert.deepEqual(prepare('', 'pull'), { status: 0, image: '' });
    assert.deepEqual(prepare('services', '../../scripts/ci/smoke-pi-web-candidate.mjs'), { status: 7, image: '' });
    assert.deepEqual(prepare('', 'build'), { status: 0, image: '' });
  });
});
const REPORT_GATE = join(ROOT, 'scripts/ci/check-vitest-report.mjs');
const TEARDOWN_CRASH = '[vitest-pool]: Worker cloudflare-pool emitted error.\n';

// Linux CI can retain killed, orphaned children briefly as zombies. Those are
// dead (and cannot hold stdio open), even though kill(pid, 0) still succeeds.
function processState(pid) {
  try {
    const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).split(' ');
    return { state: fields[0], started: fields[19] };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ESRCH') return undefined;
    throw error;
  }
}

function ownedProcess(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined;
}

function killOwnedProcess(record) {
  if (!Number.isInteger(record?.pid) || !record.started || processState(record.pid)?.started !== record.started) return;
  try {
    process.kill(record.pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

// Both processes ignore TERM, emit heartbeats, and retain stdout/stderr. The
// parent records its child immediately after spawning so failure cleanup also
// owns a child that has not reached its first heartbeat yet.
const RESISTANT_COMMAND = `
  const { spawn } = require('node:child_process');
  const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
  const { join } = require('node:path');
  const root = process.argv[1];
  const role = process.argv[2] || 'parent';
  process.on('SIGTERM', () => {});
  function identity(pid) {
    const fields = readFileSync('/proc/' + pid + '/stat', 'utf8').split(') ').at(-1).split(' ');
    return { pid, started: fields[19] };
  }
  if (role === 'parent') writeFileSync(join(root, role + '.pid.json'), JSON.stringify(identity(process.pid)));
  function heartbeat() {
    appendFileSync(join(root, role + '.heartbeat'), 'tick\\n');
    process.stdout.write(role + ' stdout tick\\n');
    process.stderr.write(role + ' stderr tick\\n');
  }
  if (role === 'parent') {
    const child = spawn(process.execPath, ['-e', process.env.RESISTANT_COMMAND, root, 'child'], {
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    writeFileSync(join(root, 'child.pid.json'), JSON.stringify(identity(child.pid)));
  }
  heartbeat();
  setInterval(heartbeat, 25);
`;

describe('CI suite deadline and report-gate behavior', () => {
  it('preserves command status and complete combined logs; suppression changes only the live copy', () => {
    const work = mkdtempSync(join(tmpdir(), 'ci-suite-output-'));
    try {
      for (const status of [0, 23]) {
        for (const consoleOutput of ['/dev/stdout', '/dev/null']) {
          const log = join(work, 'captured log.txt');
          const result = spawnSync('bash', [
            BOUNDED_SUITE, '5s', log, consoleOutput,
            'bash', '-c', 'printf "%s\\n" "$1"; printf "%s" "$2" >&2; exit "$3"',
            'fixture', 'stdout with spaces\nsecond stdout line', 'stderr without final newline', String(status),
          ], { encoding: 'utf8', timeout: 7_000, killSignal: 'SIGKILL' });
          const expected = 'stdout with spaces\nsecond stdout line\nstderr without final newline';
          assert.equal(result.error, undefined);
          assert.equal(result.status, status, result.stderr);
          assert.equal(readFileSync(log, 'utf8'), expected);
          assert.equal(result.stdout, consoleOutput === '/dev/null' ? '' : expected);
          assert.equal(result.stderr, '');
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('accepts duration boundaries and rejects invalid budgets before running the command', () => {
    const work = mkdtempSync(join(tmpdir(), 'ci-suite-duration-'));
    try {
      const marker = join(work, 'command-ran');
      for (const duration of ['1s', '150s', '240s', '0s', '241s', '1.5s', '1m', '-1s', '']) {
        rmSync(marker, { force: true });
        const valid = ['1s', '150s', '240s'].includes(duration);
        const result = spawnSync('bash', [
          BOUNDED_SUITE, duration, join(work, 'run.log'), '/dev/null',
          'bash', '-c', 'printf ran > "$1"', 'fixture', marker,
        ], { encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL' });
        assert.equal(result.error, undefined);
        assert.equal(result.status, valid ? 0 : 2, `duration ${JSON.stringify(duration)}: ${result.stderr}`);
        assert.equal(existsSync(marker), valid, 'an invalid budget must not start the command');
        if (!valid) assert.match(result.stderr, /duration|budget/i);
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('kills a TERM-resistant command and its stdio-holding child within the whole-pipeline deadline', async () => {
    const work = mkdtempSync(join(tmpdir(), 'ci-suite-deadline-'));
    const log = join(work, 'captured.log');
    const started = performance.now();
    // Match the action's shell caller: an exec'ed timeout may itself receive
    // KILL, which bash exposes to the report gate as exit status 137.
    const runner = spawn('bash', [
      '-c', 'bash "$@"; exit "$?"', 'bounded-suite-test',
      BOUNDED_SUITE, '1s', log, '/dev/stdout', process.execPath, '-e', RESISTANT_COMMAND, work,
    ], {
      detached: true,
      env: { ...process.env, RESISTANT_COMMAND },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const runnerIdentity = { pid: runner.pid, started: processState(runner.pid)?.started };
    let stdout = '';
    let stderr = '';
    runner.stdout.on('data', chunk => { stdout += chunk; });
    runner.stderr.on('data', chunk => { stderr += chunk; });
    const closed = new Promise((resolveClose, reject) => {
      runner.once('error', reject);
      runner.once('close', (code, signal) => resolveClose({ code, signal }));
    });
    // Attach a handler immediately, including when startup fails before await.
    closed.catch(() => {});
    let watchdog;
    let cancelled = false;
    const overdue = new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(new Error(`suite pipeline did not close within 4s: ${stderr}`)), 4_000);
    });
    try {
      await Promise.race([(async () => {
        const heartbeatPaths = ['parent', 'child'].map(role => join(work, `${role}.heartbeat`));
        while (!heartbeatPaths.every(existsSync)) {
          if (cancelled) return;
          await delay(10);
        }
        const records = ['parent', 'child'].map(role => ownedProcess(join(work, `${role}.pid.json`)));
        const beforeTerm = heartbeatPaths.map(path => readFileSync(path, 'utf8'));
        for (const record of records) process.kill(record.pid, 'SIGTERM');
        await delay(100);
        for (const [index, path] of heartbeatPaths.entries()) {
          assert.ok(readFileSync(path, 'utf8').length > beforeTerm[index].length,
            'the fixture must keep running after TERM, not exit cooperatively');
        }
        const result = await closed;
        assert.deepEqual(result, { code: 137, signal: null }, stderr);
        assert.ok(performance.now() - started < 4_000, 'deadline must bound command and tee completion');
        const captured = readFileSync(log, 'utf8');
        for (const role of ['parent', 'child']) {
          for (const stream of ['stdout', 'stderr']) {
            assert.ok(stdout.includes(`${role} ${stream} tick\n`));
            assert.ok(captured.includes(`${role} ${stream} tick\n`), 'the deadline must retain the raw artifact');
          }
        }
        const stopped = [...heartbeatPaths, log].map(path => readFileSync(path, 'utf8'));
        await delay(200);
        assert.deepEqual([...heartbeatPaths, log].map(path => readFileSync(path, 'utf8')), stopped,
          'no descendant may keep writing after the suite returns');
        for (const record of records) {
          const current = processState(record.pid);
          assert.ok(!current || current.started !== record.started || ['Z', 'X'].includes(current.state),
            'the command and stdio-holding child must both be dead');
        }
      })(), overdue]);
    } finally {
      cancelled = true;
      clearTimeout(watchdog);
      for (const role of ['parent', 'child']) killOwnedProcess(ownedProcess(join(work, `${role}.pid.json`)));
      // This detached group belongs solely to this invocation. Check its
      // leader's identity before signalling, avoiding any recycled PID.
      if (runnerIdentity.started && processState(runner.pid)?.started === runnerIdentity.started) {
        try { process.kill(-runner.pid, 'SIGKILL'); } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
      runner.stdout.destroy();
      runner.stderr.destroy();
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('REQ-OPS-023 AC1: rejects contradictory report evidence before normal or tolerated success', () => {
    const work = mkdtempSync(join(tmpdir(), 'ci-suite-report-evidence-'));
    try {
      const report = join(work, 'report.json');
      const log = join(work, 'run.log');
      const passing = {
        numTotalTests: 1, numFailedTests: 0, numFailedTestSuites: 0,
        numPendingTests: 0, numTodoTests: 0,
        testResults: [{ name: 'example.test.ts', status: 'passed', assertionResults: [{ status: 'passed' }] }],
      };
      const cases = [
        ['clean', () => {}, 0],
        ['negative failure count', (value) => { value.numFailedTests = -1; }, 1],
        ['failed assertion', (value) => { value.testResults[0].assertionResults[0].status = 'failed'; }, 1],
        ['pending assertion', (value) => { value.testResults[0].assertionResults[0].status = 'pending'; }, 1],
        ['missing assertion outcome', (value) => { delete value.testResults[0].assertionResults[0].status; }, 1],
        ['failed file', (value) => { value.testResults[0].status = 'failed'; }, 1],
        ['missing file outcome', (value) => { delete value.testResults[0].status; }, 1],
      ];
      writeFileSync(log, TEARDOWN_CRASH);
      for (const status of [0, 1]) {
        for (const [name, mutate, expected] of cases) {
          const value = structuredClone(passing);
          mutate(value);
          writeFileSync(report, JSON.stringify(value));
          const result = spawnSync(process.execPath, [REPORT_GATE, String(status), report, log, 'true'], {
            encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL',
          });
          assert.equal(result.error, undefined);
          assert.equal(result.status, expected, `${name}, exit ${status}: ${result.stdout}${result.stderr}`);
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('rejects watchdog exits 124 and 137 despite passing JSON and tolerated teardown evidence', () => {
    const work = mkdtempSync(join(tmpdir(), 'ci-suite-watchdog-gate-'));
    try {
      const report = join(work, 'report.json');
      const log = join(work, 'run.log');
      writeFileSync(report, JSON.stringify({
        numTotalTests: 1,
        numFailedTests: 0,
        numFailedTestSuites: 0,
        numPendingTests: 0,
        numTodoTests: 0,
        testResults: [{
          name: join(work, 'example.test.ts'),
          status: 'passed',
          assertionResults: [{ status: 'passed' }],
        }],
      }));
      writeFileSync(log, TEARDOWN_CRASH);
      // The exit-1 control proves this is valid passing evidence and that the
      // known teardown carve-out still works, rather than a malformed fixture
      // causing the watchdog cases to fail for an unrelated reason.
      for (const [status, expected] of [[1, 0], [124, 1], [137, 1]]) {
        const result = spawnSync(process.execPath, [REPORT_GATE, String(status), report, log, 'true'], {
          encoding: 'utf8', timeout: 5_000, killSignal: 'SIGKILL',
        });
        assert.equal(result.error, undefined);
        assert.equal(result.status, expected, `exit ${status}: ${result.stdout}${result.stderr}`);
        if (status === 124 || status === 137) {
          assert.match(result.stderr, /interrupt|terminat|deadline|tim(?:e|ed)[ -]?out|watchdog/i);
          assert.ok(result.stderr.includes(String(status)), 'the rejection must identify the watchdog status');
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});


describe('REQ-OPS-045: bounded Chromium fixture startup recovery', () => {
  const startup = () => ({ documentRequests: 1, moduleRequests: 0, resultReported: false });
  const timeout = () => new FixtureTimeout('Fixture deadline elapsed');

  it('retries the pre-module stall only after the first browser closes', async () => {
    let closed = false;
    const result = await startStockFixture(async attempt => {
      if (attempt === 1) throw timeout();
      assert.ok(closed, 'never start a replacement alongside the stalled browser');
      return 'pass';
    }, async () => { closed = true; return true; }, startup());
    assert.equal(result, 'pass');
  });

  it('reports the second startup stall without a third launch', async () => {
    await assert.rejects(startStockFixture(async attempt => {
      if (attempt <= 2) throw timeout();
      return 'pass';
    }, async () => true, startup()), FixtureTimeout);
  });

  it('does not retry non-startup failures or a browser that did not close', async () => {
    for (const [error, counters, closed] of [
      [new Error('UI assertion failed'), startup(), true],
      [timeout(), { ...startup(), documentRequests: 0 }, true],
      [timeout(), { ...startup(), documentRequests: 2 }, true],
      [timeout(), { ...startup(), moduleRequests: 1 }, true],
      [timeout(), { ...startup(), resultReported: true }, true],
      [timeout(), startup(), false],
    ]) {
      await assert.rejects(startStockFixture(async attempt => {
        if (attempt === 1) throw error;
        return 'pass';
      }, async () => closed, counters), actual => actual === error);
    }
  });

  it('does not retry when a module request arrives during teardown', async () => {
    const counters = startup();
    const error = timeout();
    await assert.rejects(startStockFixture(async attempt => {
      if (attempt === 1) throw error;
      return 'pass';
    }, async () => { counters.moduleRequests++; return true; }, counters), actual => actual === error);
  });
});
