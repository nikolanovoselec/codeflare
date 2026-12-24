// Behavioural tests for preseed/.../graphify/scripts/safe-graphify-update.sh
//
// Strategy: replace the real `graphify` binary on PATH with a tiny shell
// stub that prints back its env + args + the inherited RLIMIT_AS cap.
// The wrapper script `exec`s graphify, so the stub captures exactly what
// the wrapper set up. Gut-check: remove `ulimit -v` from the wrapper and
// the AS_LIMIT assertions fail; remove `export GRAPHIFY_MAX_WORKERS` and
// the workers assertions fail; remove the `exec graphify update "$@"`
// line and stdout becomes empty.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(
  __dirname,
  '../../preseed/agents/claude/plugins/graphify/scripts/safe-graphify-update.sh',
);

// Build a temp PATH dir containing a fake `graphify` that dumps its
// invocation state. Returns the dir + a cleanup callback.
function fakeGraphify() {
  const dir = mkdtempSync(join(tmpdir(), 'fake-graphify-'));
  const stub = join(dir, 'graphify');
  // The stub prints lines the test can grep. `ulimit -v` reflects the
  // RLIMIT_AS the wrapper applied (inherited across exec). We print it
  // before exiting so the wrapper's `exec graphify ...` is observable.
  writeFileSync(
    stub,
    `#!/usr/bin/env bash
echo "MAX_WORKERS=\${GRAPHIFY_MAX_WORKERS:-unset}"
echo "AS_LIMIT_KB=$(ulimit -v)"
echo "VIZ_LIMIT=$GRAPHIFY_VIZ_NODE_LIMIT"
echo "NICE=$(nice)"
echo "ARGV_COUNT=$#"
echo "ARGV=$*"
exit 0
`,
    { mode: 0o755 },
  );
  chmodSync(stub, 0o755);
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function runWrapper({ script = SCRIPT, args = ['.'], env = {} } = {}) {
  const { dir, cleanup } = fakeGraphify();
  try {
    const r = spawnSync('bash', [script, ...args], {
      encoding: 'utf8',
      timeout: 5_000,
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        ...env,
      },
    });
    return r;
  } finally {
    cleanup();
  }
}

// REQ-AGENT-215: Knowledge-Graph Capability (Graphify)

for (const script of [SCRIPT, resolve(__dirname, '../../preseed/agents/pi/scripts/safe-graphify-update.sh')]) {
  const runtime = script.includes('/pi/') ? 'Pi' : 'Claude';
  test(`REQ-AGENT-127: ${runtime} safe refresh requires explicit HTML opt-in`, () => {
    for (const [args, limit, expected] of [
      [[], '', '0'], [[], '1234', '0'], [['--html'], '', '100000'], [['--html'], '1234', '1234'],
    ]) {
      const result = runWrapper({ script, args: ['repo path', ...args, '--force'],
        env: { GRAPHIFY_VIZ_NODE_LIMIT: limit } });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /^ARGV_COUNT=3$/m);
      assert.match(result.stdout, /^ARGV=update repo path --force$/m);
      assert.equal(result.stdout.match(/^VIZ_LIMIT=(.*)$/m)?.[1], expected);
    }
  });

  test(`${runtime} packaged refresh writes graph and report with optional HTML`, {
    skip: !existsSync('/usr/local/bin/graphify'),
  }, t => {
    const dir = mkdtempSync(join(tmpdir(), 'graphify-refresh-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'sample.py'), 'def foo(): return 1\ndef bar(): return foo()\n');
    for (const html of [false, true]) {
      const r = spawnSync('bash', [script, '.', ...(html ? ['--html'] : [])], {
        cwd: dir, encoding: 'utf8', timeout: 15000,
        env: { HOME: dir, PATH: '/usr/local/bin:/usr/bin:/bin', PYTHONDONTWRITEBYTECODE: '1' },
      });
      assert.equal(r.status, 0, r.stderr + r.stdout);
      const out = join(dir, 'graphify-out');
      assert.ok(JSON.parse(readFileSync(join(out, 'graph.json'))).nodes.length);
      assert.ok(readFileSync(join(out, 'GRAPH_REPORT.md'), 'utf8').trim());
      assert.equal(existsSync(join(out, 'graph.html')), html, r.stderr + r.stdout);
    }
  });

  test(`REQ-AGENT-215: ${script.includes('/pi/') ? 'Pi' : 'Claude'} graph update preserves managed skills against upstream auto-refresh`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'graphify-managed-skill-'));
    const skill = join(dir, 'SKILL.md');
    const managed = '# Managed user guidance\n';
    writeFileSync(skill, managed);
    writeFileSync(join(dir, 'graphify'), `#!/usr/bin/env bash
if [ "\${GRAPHIFY_NO_AUTO_REFRESH:-0}" != "1" ]; then
  printf 'upstream replacement\\n' > "$MANAGED_SKILL"
fi
`, { mode: 0o755 });
    try {
      const result = spawnSync('bash', [script, '.'], {
        encoding: 'utf8', timeout: 5_000,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, MANAGED_SKILL: skill, GRAPHIFY_NO_AUTO_REFRESH: '0' },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(skill, 'utf8'), managed, 'upstream refresh must not replace managed guidance');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test('safe-graphify-update.sh: defaults set GRAPHIFY_MAX_WORKERS=1 and ulimit -v=1500000', () => {
  const r = runWrapper({ args: ['.'] });
  assert.equal(r.status, 0, `wrapper exit ${r.status}: ${r.stderr}`);
  assert.match(r.stdout, /^MAX_WORKERS=1$/m);
  assert.match(r.stdout, /^NICE=19$/m);
  assert.match(r.stdout, /^AS_LIMIT_KB=1500000$/m);
});

test('safe-graphify-update.sh: forwards "update" subcommand + path arg unchanged', () => {
  const r = runWrapper({ args: ['/some/path'] });
  assert.equal(r.status, 0, r.stderr);
  // The stub's $0 was `graphify`, so $* contains everything AFTER `graphify`
  // i.e. `update /some/path`. The wrapper's `exec graphify update "$@"`
  // is what produces this shape.
  assert.match(r.stdout, /^ARGV=update \/some\/path$/m);
  assert.match(r.stdout, /^ARGV_COUNT=2$/m);
});

test('safe-graphify-update.sh: forwards extra flags (--no-cluster, --force) to graphify', () => {
  const r = runWrapper({ args: ['.', '--no-cluster', '--force'] });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^ARGV=update \. --no-cluster --force$/m);
  assert.match(r.stdout, /^ARGV_COUNT=4$/m);
});

test('safe-graphify-update.sh: GRAPHIFY_SAFE_WORKERS env overrides default worker count', () => {
  const r = runWrapper({ args: ['.'], env: { GRAPHIFY_SAFE_WORKERS: '4' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^MAX_WORKERS=4$/m);
});

test('safe-graphify-update.sh: GRAPHIFY_SAFE_RLIMIT_KB env overrides default cap', () => {
  const r = runWrapper({ args: ['.'], env: { GRAPHIFY_SAFE_RLIMIT_KB: '1500000' } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^AS_LIMIT_KB=1500000$/m);
});

test('safe-graphify-update.sh: RLIMIT_AS cap actually fires on out-of-budget allocation', () => {
  // Replace the fake graphify with one that tries to allocate >cap MB
  // and observe that the kernel kills it. This proves the wrapper's
  // ulimit is not a no-op; it really applies to the exec'd child.
  const dir = mkdtempSync(join(tmpdir(), 'fake-graphify-mem-'));
  const stub = join(dir, 'graphify');
  // Cap will be 100 MB (102400 KB). The stub tries to allocate 200 MB
  // via Python and is expected to die with MemoryError or be killed.
  writeFileSync(
    stub,
    `#!/usr/bin/env bash
python3 -c "
import sys
try:
    b = bytearray(200_000_000)
    print('ALLOCATED', len(b))
    sys.exit(0)
except MemoryError:
    print('MEMORY_ERROR_AS_EXPECTED')
    sys.exit(42)
"
`,
    { mode: 0o755 },
  );
  chmodSync(stub, 0o755);
  try {
    const r = spawnSync('bash', [SCRIPT, '.'], {
      encoding: 'utf8',
      timeout: 5_000,
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GRAPHIFY_SAFE_RLIMIT_KB: '102400', // 100 MB cap
      },
    });
    // Either the child caught MemoryError (exit 42, stdout includes the
    // expected message) or the kernel killed it harder (non-zero exit,
    // no ALLOCATED line). Both prove the cap fired. The forbidden state
    // is "ALLOCATED 200000000" in stdout with exit 0 - that would mean
    // ulimit was a no-op.
    assert.doesNotMatch(r.stdout, /^ALLOCATED 200000000$/m, 'cap did not fire -200 MB allocation succeeded under 100 MB cap');
    assert.notEqual(r.status, 0, 'cap did not fire -wrapper exited 0 on out-of-budget allocation');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The external timeout CLI duration is an intentional process-boundary contract.
// A short override exercises real timeout termination without a ten-minute CI wait.
for (const name of ['safe-graphify-update.sh', 'build-graphify-ast.sh']) {
  const script = resolve(__dirname, '../../preseed/agents/pi/scripts', name);
  test(`REQ-AGENT-023: ${name} defaults to the 600-second timeout CLI contract`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'graphify-timeout-default-'));
    writeFileSync(join(dir, 'timeout'), `#!/usr/bin/env bash
[ "$1" = 600 ] || exit 91
shift
exec "$@"
`, { mode: 0o755 });
    writeFileSync(join(dir, 'graphify'), '#!/usr/bin/env bash\necho WORK_COMPLETED\n', { mode: 0o755 });
    try {
      const result = spawnSync('bash', [script, dir], {
        encoding: 'utf8', timeout: 5_000,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`,
          GRAPHIFY_BUILD_TIMEOUT: '', GRAPHIFY_PYTHON: join(dir, 'graphify') },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /WORK_COMPLETED/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test(`REQ-AGENT-023: ${name} terminates overdue work and propagates timeout failure`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'graphify-timeout-enforced-'));
    writeFileSync(join(dir, 'graphify'), '#!/usr/bin/env bash\necho WORK_STARTED\nsleep 5\necho WORK_COMPLETED\n', { mode: 0o755 });
    try {
      const result = spawnSync('bash', [script, dir], {
        encoding: 'utf8', timeout: 5_000,
        env: { ...process.env, PATH: `${dir}:${process.env.PATH}`,
          GRAPHIFY_BUILD_TIMEOUT: '0.2', GRAPHIFY_PYTHON: join(dir, 'graphify') },
      });
      assert.equal(result.status, 124, result.stderr);
      assert.match(result.stdout, /WORK_STARTED/);
      assert.doesNotMatch(result.stdout, /WORK_COMPLETED|official unlabeled graph/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

test('Claude label preparation runs graph Python at nice 19', t => {
  const dir = mkdtempSync(join(tmpdir(), 'graphify-label-priority-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const python = join(dir, 'python');
  writeFileSync(python, '#!/bin/sh\nnice\n', { mode: 0o755 });
  const r = spawnSync('bash', [join(dirname(SCRIPT), 'local-graphify-labels.sh'), 'prepare', dir], {
    encoding: 'utf8', env: { ...process.env, GRAPHIFY_PYTHON: python },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), '19');
});
