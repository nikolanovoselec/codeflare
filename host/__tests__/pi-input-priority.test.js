import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { getPriority } from 'node:os';
import test from 'node:test';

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
  test(`REQ-AGENT-271 AC6: Pi input scheduling isolates ${mode} ${kind} web=${web}`, { skip: process.platform !== 'linux' }, () => {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', probe, mode, kind], {
      env: { ...process.env, CODEFLARE_PI_WEB_DAEMON: web ? '1' : '0' }, input: 'typing', encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    const { initial, foreground, child, input } = JSON.parse(result.stdout);
    assert.equal(initial, getPriority(0));
    const interactive = kind === 'root' && (mode === 'tui' || web);
    const canBoost = initial === 0 && spawnSync('/bin/sh', ['-c', 'exec /usr/bin/renice -n -5 -p "$$"']).status === 0;
    assert.equal(foreground, interactive && canBoost ? -5 : initial);
    assert.equal(child, initial, 'a direct child must never inherit the input boost');
    assert.equal(input, 'typing');
  });
}
