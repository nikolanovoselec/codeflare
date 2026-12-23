import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { getPriority, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { hasDefaultScheduling } from '../../scripts/ci/smoke-pi-web-priority.mjs';

const linux = { skip: process.platform !== 'linux' };
const launcher = fileURLToPath(new URL('../../image/pi-web/interactive-priority.sh', import.meta.url));

for (const inherited of [false, true]) {
  test(`REQ-AGENT-361 AC1: launch priority protects input without boosting helpers, inherited=${inherited}`, linux, t => {
    const args = ['/bin/sh', launcher, process.execPath, '--input-type=module', '-e', `
      import { getPriority } from 'node:os';
      import { execFileSync } from 'node:child_process';
      import { Worker } from 'node:worker_threads';
      import { once } from 'node:events';
      const startup = getPriority(0);
      const child = Number(execFileSync('/usr/bin/nice', { encoding: 'utf8' }));
      const worker = new Worker('require("node:worker_threads").parentPort.postMessage(require("node:os").getPriority(0))',
        { eval: true, execArgv: [] });
      const [thread] = await once(worker, 'message');
      console.log(JSON.stringify({ pid: process.pid, startup, child, thread, running: getPriority(0), args: process.argv.slice(1) }));
    `, '--', 'with spaces', '--session'];
    const initial = inherited ? Math.min(19, getPriority(0) + 5) : getPriority(0);
    const canBoost = hasDefaultScheduling(initial) && spawnSync('/bin/sh', ['-c',
      '/usr/bin/chrt --other --reset-on-fork --pid 0 $$ && /usr/bin/renice -n -5 -p $$']).status === 0;
    const expected = canBoost ? -5 : initial;
    const result = spawnSync('/usr/bin/nice', ['-n', inherited ? '5' : '0', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const observed = JSON.parse(result.stdout);
    t.diagnostic(`nice: inherited ${initial}, startup ${observed.startup}, helper ${observed.child}, worker ${observed.thread}`);
    assert.deepEqual(observed, { pid: result.pid, startup: expected, child: initial, thread: initial,
      running: expected, args: ['with spaces', '--session'] });
    if (!inherited) return t.test('interactive main thread outranks its helpers during startup and later work', {
      skip: canBoost ? false : `requires default scheduling and permission to boost; inherited ${initial}`,
    }, () => {
      assert.ok(observed.startup < observed.child);
      assert.ok(observed.running < observed.thread);
    });
  });
}

test('REQ-AGENT-361 AC3: retain explicit batch scheduling and nice', linux, t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-batch-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, 'policy.mjs');
  writeFileSync(target, `
    import { getPriority } from 'node:os';
    import { readFileSync } from 'node:fs';
    const policy = readFileSync('/proc/thread-self/sched', 'utf8').match(/^policy\\s*:\\s*(\\d+)/m);
    console.log(JSON.stringify({ policy: Number(policy[1]), nice: getPriority(0) }));
  `);
  const batch = args => spawnSync('/usr/bin/chrt', ['--batch', '0', process.execPath, ...args], { encoding: 'utf8' });
  const control = batch([target]);
  if (control.error?.code === 'ENOENT' || /Operation not permitted|Permission denied/.test(control.stderr)) {
    return t.skip('cannot establish SCHED_BATCH');
  }
  assert.equal(control.status, 0, control.stderr);
  const initial = JSON.parse(control.stdout);
  assert.deepEqual(initial, { policy: 3, nice: getPriority(0) });
  // The probe itself must inherit SCHED_BATCH, not just the command under test.
  const launched = batch(['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { spawnSync } from 'node:child_process';
    import { priorityProbe } from '${new URL('../../scripts/ci/smoke-pi-web-priority.mjs', import.meta.url).href}';
    const [home, launcher, target, baseline] = process.argv.slice(1);
    const priority = priorityProbe(home);
    const result = spawnSync('/bin/sh', [launcher, process.execPath, target], {
      env: { ...process.env, NODE_OPTIONS: priority.nodeOptions }, encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    const observed = JSON.parse(result.stdout);
    assert.deepEqual(observed, JSON.parse(baseline));
    priority.verify(result.pid, observed.nice);
  `, '--', dir, launcher, target, control.stdout]);
  assert.equal(launched.status, 0, launched.stderr);
  if (initial.nice !== 0) t.diagnostic('nonzero nice also inhibits the boost; policy guard not isolated');
});

test('REQ-AGENT-361 AC5: managed Pi restore lowers Git and helpers, not the launcher', linux, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pi-restore-priority-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = readFileSync(new URL('../../entrypoint.sh', import.meta.url), 'utf8');
  const fn = source.match(/^restore_startup_repositories\(\) \(\n[\s\S]*?^\)$/m)[0];
  writeFileSync(join(dir, 'git'), `#!/bin/sh
    /usr/bin/nice >> "$USER_WORKSPACE/priorities"
    /bin/sh -c '/usr/bin/nice' >> "$USER_WORKSPACE/priorities"
  `, { mode: 0o755 });
  for (const [surface, denied] of [['chat', false], ['terminal', false], ['', false], ['chat', true]]) {
    if (denied) writeFileSync(join(dir, 'renice'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const log = join(dir, 'priorities');
    writeFileSync(log, '');
    const r = spawnSync('/bin/bash', ['-ec', `${fn}\nrestore_startup_repositories\n/usr/bin/nice >> "$USER_WORKSPACE/priorities"`], {
      encoding: 'utf8', env: { PATH: `${dir}:/usr/bin:/bin`, USER_WORKSPACE: dir,
        CODEFLARE_PI_SURFACE: surface, GIT_CLONE_TARGETS: 'org/one org/two' },
    });
    assert.equal(r.status, 0, r.stderr);
    const normal = getPriority(0);
    const git = surface && !denied ? 19 : normal;
    const observed = readFileSync(log, 'utf8').trim().split('\n').map(Number);
    t.diagnostic(`${surface || 'unmanaged'}${denied ? ' denied' : ''} nice: Git ${observed[0]}, helper ${observed[1]}, launcher ${observed[4]}`);
    assert.deepEqual(observed, [git, git, git, git, normal]);
    if (surface && !denied) await t.test(`${surface} Git and helpers run below the launcher`, {
      skip: normal === 19 ? 'launcher already at lowest priority' : false,
    }, () => assert.ok(observed.slice(0, 4).every(nice => nice > observed[4])));
  }
});

// Run the actual extension in a disposable process, never change the test runner.
const extension = new URL('../../preseed/agents/pi/extensions/input-priority.ts', import.meta.url);
const probe = `
  import { execFileSync, spawn } from 'node:child_process';
  import { getPriority } from 'node:os';
  import start from '${extension.href}';
  const [mode, kind] = process.argv.slice(1);
  const initial = getPriority(0);
  const handlers = new Map();
  start({ on: (name, handler) => handlers.set(name, handler),
    getAllTools: () => kind === 'child' ? [{ name: 'ask_parent' }] : [] });
  const context = { mode, hasUI: mode === 'tui' };
  for (const reason of ['startup', 'reload']) await handlers.get('session_start')?.({ reason }, context);
  const foreground = getPriority(0);
  const child = Number(execFileSync('/usr/bin/nice', [], { encoding: 'utf8' }));
  // Exercise input while another runnable process consumes a bounded CPU slice.
  const busy = spawn('/bin/sh', ['-c', 'echo ready; i=0; while [ "$i" -lt 20000 ]; do i=$((i+1)); done']);
  busy.stdout.once('data', () => process.stdin.once('data', data => {
    console.log(JSON.stringify({ initial, foreground, child, input: data.toString() }));
  }));
`;

for (const [mode, kind, web] of [
  ['tui', 'root', false], ['rpc', 'root', true], ['rpc', 'root', false], ['tui', 'child', false], ['print', 'root', false],
]) {
  test(`REQ-AGENT-361 AC2: Pi input scheduling isolates ${mode} ${kind} web=${web}`, { skip: process.platform !== 'linux' }, () => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', probe, mode, kind], {
      env: { ...process.env, CODEFLARE_PI_WEB_DAEMON: web ? '1' : '0' }, input: 'typing', encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    const { initial, foreground, child, input } = JSON.parse(result.stdout);
    assert.equal(initial, getPriority(0));
    const interactive = kind === 'root' && (mode === 'tui' || web);
    const canBoost = hasDefaultScheduling(initial) && spawnSync('/bin/sh', ['-c', 'exec /usr/bin/renice -n -5 -p "$$"']).status === 0;
    assert.equal(foreground, interactive && canBoost ? -5 : initial);
    assert.equal(child, initial, 'a direct child must never inherit the input boost');
    assert.equal(input, 'typing');
  });
}
