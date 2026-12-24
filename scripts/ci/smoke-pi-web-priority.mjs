// Offline fixtures only. Observe the real Node process before entrypoint code
// or Pi's session_start hook can change its priority, then again at readiness.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { getPriority } from 'node:os';
import { join } from 'node:path';

export function hasDefaultScheduling(nice) {
  return nice === 0 && /^policy\s*:\s*0$/m.test(readFileSync('/proc/thread-self/sched', 'utf8'));
}

export function priorityProbe(home) {
  const inherited = getPriority(0);
  // Test scheduling support in a disposable child, not the harness. Even
  // without CAP_SYS_NICE, the reset flag can distinguish a bypassed launcher.
  const control = hasDefaultScheduling(inherited) && spawnSync('/bin/sh', ['-c', `
    /usr/bin/chrt --other --reset-on-fork --pid 0 $$ || exit 1
    /usr/bin/chrt --pid $$
    /usr/bin/renice -n -5 -p $$
  `], { encoding: 'utf8' });
  const boost = control && control.status === 0;
  const checkReset = control && control.stdout.includes('SCHED_RESET_ON_FORK');
  const expected = boost ? -5 : inherited;
  const preload = join(home, 'priority.cjs');
  writeFileSync(preload, `
    if (require('node:worker_threads').isMainThread && process.argv[1]) {
      const { execFileSync } = require('node:child_process');
      const startup = require('node:os').getPriority(0);
      const child = Number(execFileSync('/usr/bin/nice'));
      const reset = ${checkReset} && execFileSync('/usr/bin/chrt', ['--pid', String(process.pid)]).includes('SCHED_RESET_ON_FORK');
      require('node:fs').writeFileSync(__filename + '.' + process.pid, JSON.stringify({ startup, child, reset }));
    }
  `);
  return {
    expected,
    nodeOptions: `${process.env.NODE_OPTIONS ?? ''} --require=${preload}`.trim(),
    verify(pid, running = getPriority(pid)) {
      const { startup, child, reset } = JSON.parse(readFileSync(`${preload}.${pid}`, 'utf8'));
      assert.deepEqual({ startup, running, child }, { startup: expected, running: expected, child: inherited });
      if (checkReset) assert.ok(reset, 'reset on fork at launch');
      console.log(`Pi scheduling: ${boost ? 'boost' : 'fallback'}; startup=${startup} running=${running} helper=${child}`);
    },
  };
}
