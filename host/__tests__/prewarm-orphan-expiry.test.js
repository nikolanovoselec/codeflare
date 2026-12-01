import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { handlePrewarmOrphanExpiry } from '../dist/prewarm-readiness.js';
import { createPiWebHandoff } from '../dist/pi-web-handoff.js';
import { createPiWebRuntime } from '../dist/pi-web-runtime.js';

function actions(calls) {
  return {
    disposeDataListener: () => calls.push('dispose-listener'),
    clearReadinessPoll: () => calls.push('clear-poll'),
    deleteSession: () => calls.push('delete-session'),
  };
}

describe('pre-warm orphan expiry', () => {
  it('REQ-AGENT-272 AC1: Classic Terminal starts after profile restore while cloning continues', { timeout: 3000 }, async () => {
    const home = mkdtempSync(join(tmpdir(), 'pi-web-clone-ready-'));
    let profileRestored = false;
    const runtimeDir = join(home, 'runtime');
    const owner = join(runtimeDir, 'owner.json');
    const cwd = join(home, 'workspace');
    const runtime = createPiWebRuntime({ sessionId: 'fixture123', generation: 7, initialSurface: 'terminal',
      terminalMode: 'classic', cwd, home, runtimeDir, profileRestored: () => profileRestored, cloneRestored: () => false });
    const boot = runtime.initialize();
    void boot.catch(() => {});
    try {
      await delay(200);
      assert.equal(existsSync(owner), false);
      assert.equal(runtime.status().phase, 'opening');
      profileRestored = true;
      await boot;
      const grant = JSON.parse(readFileSync(owner, 'utf8'));
      assert.equal(grant.generation, 7);
      assert.equal(grant.surface, 'terminal');
      assert.equal(grant.phase, 'active');
      assert.equal(grant.terminalTicket, 'initial');
      // No PTY runs in this fixture. Supply ordinary-quit evidence for the
      // issued ticket so Stop can retire it without waiting for a writer.
      const id = 'fixture-transcript';
      const path = join(home, '.pi/agent/sessions', `--${cwd.slice(1).replaceAll('/', '-')}--`, `empty_${id}.jsonl`);
      writeFileSync(join(runtimeDir, 'terminal.json'), JSON.stringify({ generation: 7, ticket: grant.terminalTicket,
        pid: process.pid, startTime: '0', instance: 'retired-fixture-writer', id, cwd, path, idle: true, quit: true,
        header: { type: 'session', version: 3, id, cwd, timestamp: new Date().toISOString() } }));
    } finally {
      try { await runtime.close(); }
      finally { rmSync(home, { recursive: true, force: true }); }
    }
  });
  for (const outcome of ['late prompt', 'on-time prompt read late', 'late question', 'answered question', 'unanswered question', 'subsequent question']) {
    it(`REQ-SESSION-015 AC7: initial Code readiness fences ${outcome}`, async t => {
      const home = mkdtempSync(join(tmpdir(), 'pi-code-ready-'));
      t.after(() => rmSync(home, { recursive: true, force: true }));
      const cwd = join(home, 'workspace');
      const runtimeDir = join(home, 'runtime');
      const runtime = createPiWebRuntime({ sessionId: 'fixture123', generation: 7, initialSurface: 'terminal',
        terminalMode: 'classic', cwd, home, runtimeDir, profileRestored: () => true, cloneRestored: () => false });
      await runtime.initialize();
      const id = 'fixture-transcript';
      const path = join(home, '.pi/agent/sessions', `--${cwd.slice(1).replaceAll('/', '-')}--`, `empty_${id}.jsonl`);
      const stat = readFileSync(`/proc/${process.pid}/stat`, 'utf8');
      const startTime = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      const receipt = { generation: 7, ticket: 'initial', pid: process.pid, startTime, instance: 'current-writer', id, cwd, path, idle: true };
      const writeReceipt = overrides => writeFileSync(join(runtimeDir, 'terminal.json'), JSON.stringify({ ...receipt, ...overrides }));
      const initial = (now) => runtime.initialTerminalStartup(1_000, 120_000, now);
      try {
        assert.equal(initial(118_000), 'pending');
        for (const invalid of [{ generation: 6 }, { ticket: 'old-ticket' }, { startTime: '0' }, { quit: true }, { released: true }]) {
          writeReceipt({ promptRenderedAt: 117_000, ...invalid });
          assert.equal(initial(118_000), 'pending');
        }
        writeReceipt({});
        assert.equal(initial(118_000), 'pending', 'writer registration is not a rendered input prompt');
        if (outcome === 'late prompt') {
          writeReceipt({ promptRenderedAt: 121_001 });
          assert.equal(initial(121_002), 'failed');
          writeReceipt({ promptRenderedAt: 120_000 });
          assert.equal(initial(122_000), 'failed', 'failure is final');
          return;
        }
        if (outcome === 'on-time prompt read late') {
          writeReceipt({ promptRenderedAt: 120_999 });
          assert.equal(initial(122_000), 'ready');
          return;
        }
        writeReceipt({ promptRenderedAt: 119_000 });
        const question = join(runtimeDir, 'terminal-startup-question.json');
        if (outcome === 'late question') {
          writeFileSync(question, JSON.stringify({ ...receipt, waiting: true, openedAt: 121_001 }));
          assert.equal(initial(122_000), 'failed', 'a late question fences the stale prompt without extending startup');
          return;
        }
        writeFileSync(question, JSON.stringify({ ...receipt, waiting: true, openedAt: 120_999 }));
        assert.equal(initial(122_000), 'question', 'a live question may cross the ordinary prompt cutoff');
        if (outcome === 'unanswered question') {
          assert.equal(initial(420_999), 'question');
          assert.equal(initial(421_000), 'failed');
          writeFileSync(question, JSON.stringify({ ...receipt, waiting: false }));
          assert.equal(initial(421_001), 'failed');
          return;
        }
        writeFileSync(question, JSON.stringify({ ...receipt, waiting: false, openedAt: 120_999, closedAt: 122_500 }));
        assert.equal(initial(123_000), 'pending', 'a pre-question receipt cannot certify readiness after the question');
        if (outcome === 'subsequent question') {
          // A second question near the end of the same Start retains the first opening time.
          writeFileSync(question, JSON.stringify({ ...receipt, waiting: true, openedAt: 120_999 }));
          assert.equal(initial(420_999), 'question', 'the second question can use the remaining allowance');
          assert.equal(initial(421_000), 'failed', 'a second question does not extend the cutoff');
          return;
        }
        writeReceipt({ promptRenderedAt: 122_500 });
        assert.equal(initial(123_000), 'ready');
        writeReceipt({ ticket: 'handoff-replacement' });
        assert.equal(initial(500_000), 'ready', 'startup evidence stays latched after the writer changes');
      } finally {
        writeReceipt({ startTime: '0', quit: true,
          header: { type: 'session', version: 3, id, cwd, timestamp: new Date().toISOString() } });
        await runtime.close();
      }
    });
  }

  it('REQ-TERM-035 AC5: orphan expiry terminates unbootstrapped Herdr after cleanup', () => {
    const moduleUrl = new URL('../dist/prewarm-readiness.js', import.meta.url).href;
    const script = `
      import { writeSync } from 'node:fs';
      import { handlePrewarmOrphanExpiry } from ${JSON.stringify(moduleUrl)};
      handlePrewarmOrphanExpiry('herdr', false, {
        disposeDataListener: () => writeSync(1, 'dispose-listener\\n'),
        clearReadinessPoll: () => writeSync(1, 'clear-poll\\n'),
        deleteSession: () => writeSync(1, 'delete-session\\n'),
      }, true);
      writeSync(1, 'unreachable\\n');
    `;

    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], { encoding: 'utf8' });

    assert.equal(result.status, 1);
    assert.equal(result.stderr, '');
    assert.deepEqual(result.stdout.trim().split('\n'), ['dispose-listener', 'clear-poll', 'delete-session']);
  });

  for (const mode of ['classic', 'herdr']) {
    it(`REQ-AGENT-272 AC2: idle ${mode} primary remains available for a Chat-to-Terminal switch after orphan expiry`, async () => {
      const saved = { id: 'native-id', cwd: '/workspace', path: '/sessions/native-id.jsonl' };
      let primaryAlive = true;
      let writer = 'chat';
      const handoff = createPiWebHandoff({
        generation: 7, initialSurface: 'chat', stopWork: async () => {}, waitForIdle: async () => {},
        release: async () => { writer = null; return saved; },
        open: async (surface, binding) => {
          if (!primaryAlive) return false;
          assert.equal(writer, null);
          assert.deepEqual(binding, saved);
          writer = surface;
          return true;
        },
      });
      handlePrewarmOrphanExpiry(mode, mode === 'herdr', {
        ...actions([]), deleteSession: () => { primaryAlive = false; },
      }, true);
      const switched = await handoff.switchTo({ generation: 7, requestId: 'retained-primary', target: 'terminal' });
      assert.equal(switched.phase, 'complete');
      assert.equal(writer, 'terminal');
    });
  }

  it('preserves ready orphan fallback for classic and bootstrapped Herdr', () => {
    const classicCalls = [];
    const herdrCalls = [];

    assert.equal(handlePrewarmOrphanExpiry('classic', false, actions(classicCalls)), 'ready');
    assert.equal(handlePrewarmOrphanExpiry('herdr', true, actions(herdrCalls)), 'ready');
    assert.deepEqual(classicCalls, ['dispose-listener', 'clear-poll', 'delete-session']);
    assert.deepEqual(herdrCalls, ['dispose-listener', 'clear-poll', 'delete-session']);
  });
});
