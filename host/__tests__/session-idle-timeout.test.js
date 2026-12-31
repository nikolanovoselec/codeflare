import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { Session } = await import('../dist/session.js');
const { PREWARM_SESSION_ID, SessionManager } = await import('../dist/session-manager.js');
const { createPiWebHandoff } = await import('../dist/pi-web-handoff.js');
const MAX_IDLE_MS = 12 * 60 * 60 * 1000;

it('REQ-AGENT-311 AC5: Code remains available after an adopted primary spends twelve hours in Vibe', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const manager = new SessionManager();
  t.after(() => manager.killAll());
  const tracker = { recordClientConnected() {}, recordAllClientsDisconnected() {},
    recordInput() { assert.fail('retaining the launcher must not count as user input'); } };
  const prewarm = new Session(PREWARM_SESSION_ID, 'Terminal', false, { managedPiPrimary: true, activityTracker: tracker });
  manager.sessions.set(PREWARM_SESSION_ID, prewarm);
  const primary = manager.getOrCreate('workspace-1', 'Code');
  const secondary = manager.getOrCreate('workspace-2', 'Shell', true);
  const launcher = { pid: 123, process: 'bash', kill() { this.exited = true; } };
  primary.ptyProcess = launcher;
  secondary.ptyProcess = { pid: 124, process: 'bash', kill() {} };
  const ws = { readyState: 1, send() {}, close() {} };
  const saved = { id: 'existing', cwd: '/workspace', path: '/sessions/existing.jsonl' };
  const handoff = createPiWebHandoff({ generation: 7, initialSurface: 'terminal',
    stopWork: async () => {}, waitForIdle: async () => {}, release: async () => saved,
    open: async (surface, ref) => surface === 'chat' || (ref === saved && manager.get('workspace-1')?.ptyProcess === launcher),
  });
  primary.attach(ws);
  assert.equal((await handoff.switchWorkspace({ generation: 7, requestId: 'to-vibe', target: 'chat' })).surface, 'chat');
  primary.detach(ws, manager);
  secondary.attach(ws);
  secondary.detach(ws, manager);
  t.mock.timers.tick(MAX_IDLE_MS + 1);
  manager.cleanupDeadSessions();
  assert.equal(manager.get('workspace-2'), undefined, 'secondary terminals still expire');
  assert.equal(manager.get('workspace-1'), prewarm);
  assert.ok(primary.disconnectedAt);
  assert.equal((await handoff.switchWorkspace({ generation: 7, requestId: 'to-code', target: 'terminal' })).surface, 'terminal');
  primary.attach(ws);
  assert.equal(primary.ptyProcess, launcher);
  assert.equal(primary.disconnectedAt, null);
  manager.killAll();
  assert.equal(launcher.exited, true, 'explicit shutdown still owns the primary');
});

describe('REQ-SESSION-004 AC4: PTY safety net respects the maximum idle preset', () => {
  for (const configured of [undefined, 60_000, Number.NaN, Number.POSITIVE_INFINITY]) {
    it(`keeps a disconnected PTY alive for twelve hours with configured safety ${configured}`, t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const session = new Session('idle-test-1', 'Terminal', false, { ptyKeepaliveMs: configured });
      let alive = true;
      session.ptyProcess = { pid: 123, process: 'bash', resize() {}, write() {}, kill() { alive = false; } };
      const ws = { readyState: 1, send() {}, close() {} };
      session.clients.add(ws);
      session.detach(ws);
      t.mock.timers.tick(MAX_IDLE_MS - 1);
      assert.equal(alive, true);
      assert.equal(session.isPtyAlive(), true);
      t.mock.timers.tick(1);
      assert.equal(alive, false);
      assert.equal(session.isPtyAlive(), false);
      t.mock.timers.reset();
    });
  }
});
