import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { getPriority, setPriority } from 'node:os';
import { isMainThread } from 'node:worker_threads';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';

// Linux schedules threads individually. Favor only the input loop: changing the
// host or shell priority would also penalize every new Pi launched from it.
export default function inputPriority(pi: ExtensionAPI) {
  if (process.platform !== 'linux' || !isMainThread) return;
  pi.on('session_start', (_, ctx) => {
    const classic = ctx.mode === 'tui' && ctx.hasUI;
    const vibe = ctx.mode === 'rpc' && process.env.CODEFLARE_PI_WEB_DAEMON === '1';
    if ((!classic && !vibe) || pi.getAllTools().some(tool => tool.name === 'ask_parent')) return;
    try {
      // Respect any existing policy or explicit niceness. Reset on fork must
      // succeed first so neither helpers nor future workers inherit the boost.
      if (getPriority(0) !== 0 || !/^policy\s*:\s*0$/m.test(readFileSync('/proc/thread-self/sched', 'utf8'))) return;
      execFileSync('/usr/bin/chrt', ['--other', '--reset-on-fork', '--pid', '0', String(process.pid)], { stdio: 'ignore' });
      setPriority(0, -5);
    } catch {
      // Restricted containers may deny negative nice. Keep ordinary scheduling
      // and the independent tool/maintenance priority reductions in that case.
    }
  });
}
