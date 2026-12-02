// Real behavioral tests for the host (container-side) half of REQ-TERM-002:
//   AC3 — the PTY is spawned as a login shell ("-l") with full-color terminal
//         emulation (name + TERM/COLORTERM env = xterm-256color / truecolor).
//   AC4 — raw PTY output flows to attached WebSocket clients WITHOUT JSON
//         wrapping, byte-for-byte.
//   AC5 — host-originated out-of-band control messages (restore, process-name)
//         are JSON objects carrying a leading `type` discriminator field.
//
// These REPLACE the readFileSync()+regex source-string assertions in
// host/__audits__/terminal-compound-key.audit.js for the host-side ACs that
// are reachable without a real PTY/WebSocket pair.
//
// Strategy (mirrors host/__tests__/session-process-name.test.js +
// session-resize-authority.test.js for the Session harness, and
// host/__tests__/metrics.test.js for the mock.module shape): mock node-pty so
// Session.start() runs its REAL spawn + onData broadcast wiring against a fake
// PTY whose data/exit handlers we capture and drive. The headless xterm
// terminal (@xterm/headless) is real, so the restore-state frame is exercised
// through the genuine serialize path.
//
// Gut-check: each assertion below fails if the named symbol is gutted — change
// `name: 'xterm-256color'` -> 'dumb', drop `-l`, JSON-wrap the raw send, or
// strip the `type` field, and the matching test goes red.
//
// Run with:
//   node --test host/__tests__/session-wire-protocol.test.js

import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import HeadlessPkg from '@xterm/headless';

// ── Mock node-pty so start() can run without forking a real PTY ──────────────
// spawn() records the (cmd, args, opts) it was called with and returns a fake
// PTY whose onData/onExit listeners we capture so we can drive output frames.
let lastSpawn = null;

function makeFakePty() {
  const pty = {
    pid: 4242,
    process: 'bash',
    _dataListeners: [],
    _exitListeners: [],
    _writes: [],
    onData(fn) { pty._dataListeners.push(fn); return { dispose() {} }; },
    onExit(fn) { pty._exitListeners.push(fn); return { dispose() {} }; },
    write(data) { pty._writes.push(data); },
    resize() {},
    kill() {},
    emitExit(exitCode) { for (const fn of pty._exitListeners) fn({ exitCode }); },
    emitData(data) { for (const fn of pty._dataListeners) fn(data); },
  };
  return pty;
}

const spawnMock = mock.fn((cmd, args, opts) => {
  const pty = makeFakePty();
  lastSpawn = { cmd, args, opts, pty };
  return pty;
});

mock.module('node-pty', {
  defaultExport: { spawn: spawnMock },
  namedExports: { spawn: spawnMock },
});

// Import the REAL compiled Session after the mock is registered.
const { Session } = await import('../dist/session.js');
const { AGENT_EVENT_FRAMES } = await import('../dist/agent-events.js');
const { createActivityTracker } = await import('../dist/activity-tracker.js');

function createWs(readyState = 1) {
  return {
    readyState,
    sent: [],
    send(data) { this.sent.push(data); },
    close() {},
  };
}

it('coordinates Vibe attention alongside Code and never grants PTY authority to Vibe', () => {
  const session = new Session('sess-1');
  const code = createWs();
  const vibe = { ...createWs(), once() {} };
  try {
    session.clients.add(code);
    session.attachAttentionClient(vibe);
    assert.equal(session.canResize(vibe), false);
    session.enqueueAgentEvent('goal-blocked');
    const event = JSON.parse(vibe.sent[0]);
    assert.deepEqual(JSON.parse(code.sent[0]), event);
    session.submitAgentEventDisposition(event.eventId, code, 'display-request');
    session.submitAgentEventDisposition(event.eventId, vibe, 'suppress');
    assert.deepEqual(session.drainAgentEvents({ ackEventIds: [], final: true }).events, []);
    session.enqueueAgentEvent('input-required');
    const question = JSON.parse(vibe.sent.at(-1));
    session.submitAgentEventDisposition(question.eventId, code, 'display-request');
    session.submitAgentEventDisposition(question.eventId, vibe, 'display-request');
    const grants = [...code.sent, ...vibe.sent].map(text => JSON.parse(text))
      .filter(message => message.type === 'agent-event-display-granted');
    assert.equal(grants.length, 1);
    assert.equal(grants[0].eventId, question.eventId);
  } finally { session.kill(); }
});

it('confirmed dialog settlement cannot clear a later or unrelated attention event', () => {
  const session = new Session('sess-1');
  try {
    session.enqueueAgentEvent('input-required');
    session.enqueueAgentEvent('goal-blocked');
    const drain = () => session.drainAgentEvents({ ackEventIds: [] }).events;
    const [original, goal] = drain();
    const settle = session.captureAgentEventCancellation('input-required');
    session.enqueueAgentEvent('input-required');
    const later = drain().find(event => event.eventId !== original.eventId && event.eventId !== goal.eventId);
    assert.ok(later);
    settle();
    assert.deepEqual(drain().map(event => event.eventId), [goal.eventId, later.eventId]);
  } finally { session.kill(); }
});

// ── REQ-TERM-002 AC3: login shell + full-color terminal emulation ───────────

describe('REQ-TERM-002 AC3: PTY spawned as a full-color login shell', () => {
  it('buildPtyEnv() exposes TERM=xterm-256color and COLORTERM=truecolor', () => {
    const env = new Session('sess-1', 'Terminal').buildPtyEnv('1');
    assert.equal(env.TERM, 'xterm-256color', 'TERM must select 256-color emulation');
    assert.equal(env.COLORTERM, 'truecolor', 'COLORTERM must advertise truecolor');
  });

  it('start() spawns the PTY with name "xterm-256color" and the matching env', () => {
    spawnMock.mock.resetCalls();
    const session = new Session('sess-2', 'Terminal');
    session.start(120, 40);

    assert.equal(spawnMock.mock.callCount(), 1, 'PTY is spawned exactly once');
    assert.equal(lastSpawn.opts.name, 'xterm-256color',
      'pty.spawn must request the xterm-256color terminfo name');
    assert.equal(lastSpawn.opts.cols, 120);
    assert.equal(lastSpawn.opts.rows, 40);
    assert.equal(lastSpawn.opts.env.TERM, 'xterm-256color');
    assert.equal(lastSpawn.opts.env.COLORTERM, 'truecolor');

    session.kill();
  });

  it('start() passes the "-l" login-shell flag through to the spawned shell', () => {
    spawnMock.mock.resetCalls();
    // Default terminalArgs is "-l" (login shell) — assert it reaches argv.
    const session = new Session('sess-3', 'Terminal');
    session.start();

    assert.equal(lastSpawn.cmd, '/bin/bash', 'default shell is bash');
    assert.ok(lastSpawn.args.includes('-l'),
      `login-shell flag "-l" must be in the spawned argv, got ${JSON.stringify(lastSpawn.args)}`);

    session.kill();
  });

  it('REQ-TERM-006 AC5: failed runtime stop remains observable after local PTY and client cleanup', () => {
    const session = new Session('failed-stop', 'Terminal', false, {
      stopTerminalRuntime: () => { throw new Error('Named runtime stop failed'); },
    });
    session.start();
    let closed = false;
    session.clients.add({ close() { closed = true; } });
    assert.throws(() => session.kill(), /Named runtime stop failed/);
    assert.equal(session.isPtyAlive(), false);
    assert.equal(closed, true);
    assert.equal(session.clients.size, 0);
  });

  it('kill() invokes the injected terminal-runtime cleanup exactly once', () => {
    let stops = 0;
    const session = new Session('sess-herdr', 'Terminal', false, {
      stopTerminalRuntime: () => { stops += 1; },
    });
    session.start();
    session.kill();
    assert.equal(stops, 1);
  });

  it('start() forwards an explicitly configured terminalArgs string as argv', () => {
    spawnMock.mock.resetCalls();
    // A non-default args value proves args are split + forwarded, not hardcoded.
    const session = new Session('sess-4', 'Terminal', false, { terminalArgs: '-l --norc' });
    session.start();

    assert.deepEqual(lastSpawn.args, ['-l', '--norc'],
      'configured terminalArgs must be split on whitespace and forwarded to spawn');

    session.kill();
  });
});

describe('REQ-TERM-026 AC3: Claude notification focus independence', () => {
  it('preserves focus bytes and does not synthesize focus-out on detach', (t) => {
    const session = new Session('claude-focus', 'Terminal');
    t.after(() => { if (session.isPtyAlive()) session.kill(); });
    const ws = createWs();
    session.attach(ws);
    const pty = lastSpawn.pty;

    session.write('\x1b[I\x1b[O');
    assert.deepEqual(pty._writes, ['\x1b[I\x1b[O']);

    session.detach(ws);
    assert.deepEqual(pty._writes, ['\x1b[I\x1b[O']);
  });
});

// Production write boundary: use the existing spawn fixture above, not a
// duplicate classifier. Activity comes from the real tracker, not a call spy.
describe('REQ-SESSION-005 AC2-AC4: Session.write PTY bytes and input activity', () => {
  const inputCases = [
    ['plain word', 'hello'], ['command', 'ls\r'], ['single character', 'a'],
    ['space', ' '], ['tilde', '~'], ['CJK', '日本語'], ['emoji', '😀'],
    ['Enter', '\r'], ['newline', '\n'], ['Backspace', '\x7f'],
    ['legacy Backspace', '\x08'], ['Tab', '\t'], ['Ctrl+C', '\x03'],
    ['Ctrl+Z', '\x1a'], ['Ctrl+D', '\x04'],
    ['Up', '\x1b[A'], ['Down', '\x1b[B'], ['Right', '\x1b[C'],
    ['Left', '\x1b[D'], ['Home', '\x1b[H'], ['End', '\x1b[F'],
    ['F5', '\x1b[15~'], ['Delete', '\x1b[3~'], ['Insert', '\x1b[2~'],
    ['Page Up', '\x1b[5~'], ['Page Down', '\x1b[6~'],
    ['SS3 Up', '\x1bOA'], ['SS3 F1', '\x1bOP'],
    ['Alt+a', '\x1ba'], ['Alt+f', '\x1bf'],
    ['left mouse press', '\x1b[<0;10;20M'], ['right mouse press', '\x1b[<2;5;5M'],
  ];

  for (const [name, data] of inputCases) {
    it(`forwards ${name} unchanged and advances real lastInputAt`, t => {
      t.mock.timers.enable({ apis: ['Date'], now: 1000 });
      const activity = createActivityTracker();
      const session = new Session('classified-input', 'Terminal', false, { activityTracker: activity });
      t.after(() => session.kill());
      session.start();
      const pty = lastSpawn.pty;
      assert.equal(activity.getActivityInfo(null).lastInputAt, null);

      session.write(data);
      assert.deepEqual(pty._writes, [data]);
      assert.equal(activity.getActivityInfo(null).lastInputAt, 1000);
      t.mock.timers.tick(250);
      session.write(data);
      assert.deepEqual(pty._writes, [data, data]);
      assert.equal(activity.getActivityInfo(null).lastInputAt, 1250);
    });
  }

  // Only CPR, OSC 10/11/12 and DA1 are stripped by the approved production
  // response filter. Other protocol chatter is forwarded but never activity.
  const responseCases = [
    ['CPR', '\x1b[10;5R', ''],
    ['OSC 10 BEL', '\x1b]10;rgb:ffff/ffff/ffff\x07', ''],
    ['OSC 11 BEL', '\x1b]11;rgb:0000/0000/0000\x07', ''],
    ['OSC 12 ST', '\x1b]12;rgb:ffff/0000/0000\x1b\\', ''],
    ['DA1', '\x1b[?1;2c', ''],
    ['DA2', '\x1b[>1;2c', '\x1b[>1;2c'],
    ['DA3', '\x1b[=1c', '\x1b[=1c'],
    ['DCS', '\x1bP1$r\x1b\\', '\x1bP1$r\x1b\\'],
    ['mouse motion', '\x1b[<32;10;20M', '\x1b[<32;10;20M'],
    ['mouse drag', '\x1b[<35;10;20M', '\x1b[<35;10;20M'],
    ['mouse release', '\x1b[<0;10;20m', '\x1b[<0;10;20m'],
    ['window size', '\x1b[8;24;80t', '\x1b[8;24;80t'],
    ['mode report', '\x1b[?1;2$y', '\x1b[?1;2$y'],
    ['focus in', '\x1b[I', '\x1b[I'], ['focus out', '\x1b[O', '\x1b[O'],
    ['combined reports', '\x1b[I\x1b[?1;2c', '\x1b[I'],
    ['empty string', '', ''], ['lone ESC', '\x1b', '\x1b'], ['NUL', '\x00', '\x00'],
  ];

  for (const [name, data, forwarded] of responseCases) {
    it(`handles ${name} PTY bytes without changing real lastInputAt`, t => {
      t.mock.timers.enable({ apis: ['Date'], now: 1000 });
      const activity = createActivityTracker();
      const session = new Session('protocol-response', 'Terminal', false, { activityTracker: activity });
      t.after(() => session.kill());
      session.start();
      const pty = lastSpawn.pty;

      session.write(data);
      const expected = forwarded ? [forwarded] : [];
      assert.deepEqual(pty._writes, expected);
      assert.equal(activity.getActivityInfo(null).lastInputAt, null);
      session.write('x');
      assert.equal(activity.getActivityInfo(null).lastInputAt, 1000);
      t.mock.timers.tick(250);
      session.write(data);
      assert.deepEqual(pty._writes, [...expected, 'x', ...expected]);
      assert.equal(activity.getActivityInfo(null).lastInputAt, 1000);
    });
  }

  for (const [name, data, forwarded] of [
    ['text then CPR', 'hello\x1b[10;5R', 'hello'],
    ['focus then Enter', '\x1b[I\r', '\x1b[I\r'],
    ['DA1 inside text', 'a\x1b[?1;2cb', 'ab'],
    ['all stripped responses inside text', 'a\x1b[10;5R\x1b]11;rgb:0/0/0\x07\x1b[?1;2cb', 'ab'],
  ]) {
    it(`filters mixed ${name} while advancing real lastInputAt`, t => {
      t.mock.timers.enable({ apis: ['Date'], now: 1000 });
      const activity = createActivityTracker();
      const session = new Session('mixed-input', 'Terminal', false, { activityTracker: activity });
      t.after(() => session.kill());
      session.start();
      const pty = lastSpawn.pty;
      session.write('baseline');
      t.mock.timers.tick(250);
      session.write(data);
      assert.deepEqual(pty._writes, ['baseline', forwarded]);
      assert.equal(activity.getActivityInfo(null).lastInputAt, 1250);
    });
  }
});

// ── REQ-TERM-002 AC4: raw PTY data flows unwrapped ──────────────────────────

describe('REQ-TERM-002 AC5: raw PTY output reaches clients without JSON wrapping', () => {
  it('REQ-SESSION-004 AC3: output and reconnect preserve the last genuine input timestamp', t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1000 });
    const activity = createActivityTracker();
    const session = new Session('idle-observation', 'Terminal', false, { activityTracker: activity });
    t.after(() => session.kill());
    const first = createWs();
    session.attach(first);
    assert.equal(activity.getActivityInfo(null).lastInputAt, null);
    session.write('x');
    assert.equal(activity.getActivityInfo(null).lastInputAt, 1000);

    t.mock.timers.tick(250);
    lastSpawn.pty.emitData('output while attached');
    assert.equal(first.sent.at(-1), 'output while attached');
    session.detach(first);
    const replacement = createWs();
    session.attach(replacement);
    lastSpawn.pty.emitData('output after reconnect');
    assert.equal(replacement.sent.at(-1), 'output after reconnect');
    assert.equal(activity.getActivityInfo(null).lastInputAt, 1000);

    t.mock.timers.tick(250);
    session.write('next input');
    assert.equal(activity.getActivityInfo(null).lastInputAt, 1500);
  });

  it('forwards a PTY data frame byte-for-byte to an attached OPEN client', () => {
    const session = new Session('sess-5', 'Terminal');
    const ws = createWs();
    // attach() starts the PTY (no ptyProcess yet) and wires onData broadcast.
    session.attach(ws);

    const before = ws.sent.length; // attach may send a restore/process-name frame
    const raw = '\x1b[32mhello\x1b[0m\r\n\x07'; // ANSI + control bytes, NOT JSON
    lastSpawn.pty.emitData(raw);

    assert.equal(ws.sent.length, before + 1, 'exactly one frame emitted for the PTY output');
    const frame = ws.sent[before];
    assert.equal(frame, raw, 'PTY output is delivered verbatim, not re-encoded');
    // It must NOT be a JSON control object — raw binary-clean passthrough.
    assert.equal(frame.startsWith('{'), false, 'raw PTY output is never JSON-wrapped');

    session.kill();
  });

  it('REQ-IDE-065: existing IDE clients receive binary PTY output and exit status; ordinary clients keep text', t => {
    const session = new Session('workspace1-1', 'Terminal');
    t.after(() => session.kill());
    const socket = () => ({ ...createWs(), frames: [], send(data, options) {
      this.frames.push({ data, binary: options?.binary ?? Buffer.isBuffer(data) });
    } });
    const ordinary = socket(), ide = socket();
    session.attach(ordinary);
    session.attach(ide, true);
    const data = '{"type":"progress","count":1}';
    lastSpawn.pty.emitData(data);
    assert.deepEqual(ide.frames.at(-1), { data, binary: true });
    assert.deepEqual(ordinary.frames.at(-1), { data, binary: false });
    lastSpawn.pty.emitExit(9);
    const exit = '\r\n[Process exited with code 9]\r\n';
    assert.deepEqual(ide.frames.at(-1), { data: exit, binary: true });
    assert.deepEqual(ordinary.frames.at(-1), { data: exit, binary: false });
  });

  it('does not push raw PTY data to a CLOSED client', () => {
    const session = new Session('sess-6', 'Terminal');
    const open = createWs(1);   // WebSocket.OPEN
    const closed = createWs(3); // WebSocket.CLOSED
    session.attach(open);
    session.attach(closed);

    const openBefore = open.sent.length;
    const closedBefore = closed.sent.length;
    lastSpawn.pty.emitData('payload-bytes');

    assert.equal(open.sent.length, openBefore + 1, 'open client receives the raw frame');
    assert.equal(closed.sent.length, closedBefore, 'closed client receives nothing');
    assert.equal(open.sent[openBefore], 'payload-bytes');

    session.kill();
  });
});

// ── REQ-TERM-023: live terminal-1 event coordination ───────────────────────

describe('REQ-TERM-023 AC1 / REQ-TERM-028 AC1-AC4: Session owns primary-terminal event coordination', () => {
  it('announces one opaque event for an exact live terminal-1 frame while preserving raw bytes', (t) => {
    const session = new Session('origin-session-1', 'Terminal');
    t.after(() => { if (session.isPtyAlive()) session.kill(); });
    const ws = createWs();
    session.attach(ws);
    const before = ws.sent.length;

    lastSpawn.pty.emitData(AGENT_EVENT_FRAMES.piInputRequired);

    const emitted = ws.sent.slice(before);
    assert.equal(emitted.at(-1), AGENT_EVENT_FRAMES.piInputRequired,
      'the original PTY frame remains byte-for-byte visible');
    const controls = emitted
      .map((frame) => { try { return JSON.parse(frame); } catch { return null; } })
      .filter((message) => message?.type === 'agent-event');
    assert.equal(controls.length, 1, 'one event-specific coordination frame is announced');
    assert.equal(controls[0].kind, 'input-required');
    assert.match(controls[0].eventId, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(Object.keys(controls[0]).sort(), ['eventId', 'kind', 'type']);

    session.kill();
  });

  it('does not queue or announce an otherwise valid frame from a non-primary terminal', (t) => {
    const session = new Session('origin-session-2', 'Terminal');
    t.after(() => { if (session.isPtyAlive()) session.kill(); });
    const ws = createWs();
    session.attach(ws);
    const before = ws.sent.length;

    lastSpawn.pty.emitData(AGENT_EVENT_FRAMES.piInputRequired);

    const emitted = ws.sent.slice(before);
    assert.deepEqual(emitted, [AGENT_EVENT_FRAMES.piInputRequired],
      'non-primary terminal output is forwarded but never interpreted as an event');
    session.kill();
  });

  it('forwards malformed parser input unchanged and emits no event control message', (t) => {
    const session = new Session('malformed-session-1', 'Terminal');
    t.after(() => { if (session.isPtyAlive()) session.kill(); });
    const ws = createWs();
    session.attach(ws);
    const before = ws.sent.length;
    const malformed = '\x1b]777;notify;Pi;unreviewed body\x07';

    lastSpawn.pty.emitData(malformed);

    const emitted = ws.sent.slice(before);
    assert.deepEqual(emitted, [malformed]);
    session.kill();
  });

  it('a new attachment reconciles the pending event before active presence can suppress it', (t) => {
    const session = new Session('attach-reconcile-1', 'Terminal');
    t.after(() => { if (session.isPtyAlive()) session.kill(); });
    const first = createWs();
    session.attach(first);
    lastSpawn.pty.emitData(AGENT_EVENT_FRAMES.piInputRequired);
    const event = first.sent
      .map((frame) => { try { return JSON.parse(frame); } catch { return null; } })
      .find((message) => message?.type === 'agent-event');
    assert.ok(event?.eventId);

    const second = createWs();
    session.attach(second);
    const replayed = second.sent
      .map((frame) => { try { return JSON.parse(frame); } catch { return null; } })
      .find((message) => message?.type === 'agent-event' && message.eventId === event.eventId);
    assert.ok(replayed, 'the reconnecting client receives each unresolved event');
    assert.equal(first.sent.some((frame) => {
      try {
        const message = JSON.parse(frame);
        return message.type === 'agent-event-cancelled' && message.eventId === event.eventId;
      } catch {
        return false;
      }
    }), false, 'attachment alone does not discard an away notification');

    assert.equal(session.submitAgentEventDisposition(event.eventId, second, 'suppress'), true);
    const cancellation = first.sent
      .map((frame) => { try { return JSON.parse(frame); } catch { return null; } })
      .find((message) => message?.type === 'agent-event-cancelled' && message.eventId === event.eventId);
    assert.ok(cancellation, 'explicit active presence still suppresses every client');

    session.kill();
  });

  it('classified user input cancels pending and drained-unacknowledged events', (t) => {
    const activity = { recordClientConnected() {}, recordAllClientsDisconnected() {}, recordInput() {} };
    const session = new Session('input-cancel-1', 'Terminal', false, { activityTracker: activity });
    t.after(() => { if (session.isPtyAlive()) session.kill(); });
    const ws = createWs();
    session.attach(ws);
    lastSpawn.pty.emitData(AGENT_EVENT_FRAMES.piInputRequired);
    const event = ws.sent
      .map((frame) => { try { return JSON.parse(frame); } catch { return null; } })
      .find((message) => message?.type === 'agent-event');
    assert.ok(event?.eventId);

    session.write('x');
    const cancellation = ws.sent
      .map((frame) => { try { return JSON.parse(frame); } catch { return null; } })
      .find((message) => message?.type === 'agent-event-cancelled' && message.eventId === event.eventId);
    assert.ok(cancellation);

    session.kill();
  });
});

describe('REQ-TERM-044 AC1 / REQ-MOB-017 AC3: fullscreen mouse input survives attach', () => {
  for (const [name, sequence, expected] of [
    ['SGR', '\x1b[?1006h', ['\x1b[<64;11;3M', '\x1b[<65;11;3M']],
    ['SGR pixels', '\x1b[?1016h', ['\x1b[<64;105;45M', '\x1b[<65;105;45M']],
    ['disabled SGR', '\x1b[?1006h\x1b[?1006l', []],
    ['disabled pixels', '\x1b[?1016h\x1b[?1016l', []],
    ['terminal reset', '\x1b[?1006h\x1bc\x1b[?1049h\x1b[?1000h', []],
  ]) {
    it(`preserves ${name} wheel delivery before any renderer toggle, on first attach and reconnect`, async t => {
      const session = new Session(`fullscreen-${name}`, 'Terminal');
      session.start(); // Prewarm: fullscreen initializes before the first browser.
      const pty = lastSpawn.pty;
      t.after(() => session.kill());
      await new Promise(resolve => session.headlessTerminal.write('\x1b[?1049h\x1b[?1000h' + sequence, resolve));
      for (let attachment = 0; attachment < 2; attachment += 1) {
        const ws = createWs();
        session.attach(ws);
        const restore = ws.sent.map(frame => { try { return JSON.parse(frame); } catch { return null; } })
          .find(message => message?.type === 'restore');
        assert.ok(restore, 'application state must reach the attached client');
        const client = new HeadlessPkg.Terminal({ cols: 80, rows: 24, allowProposedApi: true });
        try {
          // Same reset + state replay contract as the browser restore handler.
          client.reset();
          await new Promise(resolve => client.write(restore.state, resolve));
          assert.equal(client.buffer.active.type, 'alternate', 'fullscreen is preserved');
          const binary = [];
          const before = pty._writes.length;
          client.onData(data => session.write(data));
          client.onBinary(data => binary.push(data));
          // Inject wheel input at xterm's common mouse service boundary, not a
          // fake encoder. DEFAULT emits onBinary (not the browser's forwarded
          // onData channel); SGR must deliver both directions to the PTY.
          for (const action of [0, 1]) client._core.coreMouseService.triggerMouseEvent({
            col: 10, row: 2, x: 105, y: 45, button: 4, action, ctrl: false, alt: false, shift: false,
          });
          assert.deepEqual(pty._writes.slice(before), expected);
          if (expected.length) assert.deepEqual(binary, []);
          else assert.deepEqual(binary, ['\x1b[M`+#', '\x1b[Ma+#']);
        } finally { client.dispose(); }
        session.detach(ws);
      }
    });
  }
});

// ── REQ-TERM-019 AC1: host control messages are JSON with a `type` field ────

describe('REQ-TERM-019 AC1: host-originated control frames are typed JSON', () => {
  it('attach() sends a restore frame as JSON carrying type="restore" once buffer has state', async () => {
    const session = new Session('sess-7', 'Terminal');
    const first = createWs();
    session.attach(first); // spawns PTY, real headless terminal now buffers output

    // Feed real PTY output so the headless serialize addon has state to restore.
    lastSpawn.pty.emitData('echo seeded-output\r\n');

    // @xterm/headless parses writes on its own async write queue, so serialize()
    // only reflects the fed data after that queue drains. Yield a macrotask so
    // the buffer is parsed before the next attach serializes it (also lets the
    // headless write timer settle so the test file exits instead of timing out).
    await new Promise((resolve) => setTimeout(resolve, 50));

    const second = createWs();
    session.attach(second);

    // The restore frame is the JSON control message attach() pushes to a newly
    // attached client when serialized buffer state exists.
    const restoreFrames = second.sent
      .map((s) => { try { return JSON.parse(s); } catch { return null; } })
      .filter((m) => m && m.type === 'restore');

    assert.equal(restoreFrames.length, 1, 'a single restore control frame is sent on attach');
    assert.equal(typeof restoreFrames[0].state, 'string',
      'restore frame carries the serialized buffer state as its payload');
    assert.ok(restoreFrames[0].state.length > 0, 'serialized restore state is non-empty');

    session.kill();
  });

  it('process-name control frames are JSON objects with a leading type discriminator', () => {
    const session = new Session('sess-8', 'Terminal');
    const ws = createWs();
    session.attach(ws);

    // Drive a foreground-process change so emitProcessNameIfChanged broadcasts.
    session.lastProcessName = 'bash';
    lastSpawn.pty.process = 'nvim';
    const emitted = session.emitProcessNameIfChanged();

    assert.equal(emitted, true, 'a process-name change is detected and emitted');
    const frames = ws.sent
      .map((s) => { try { return JSON.parse(s); } catch { return null; } })
      .filter((m) => m && m.type === 'process-name');
    assert.equal(frames.length >= 1, true, 'a process-name control frame is sent');
    const last = frames[frames.length - 1];
    assert.equal(last.type, 'process-name', 'frame is identifiable by its type field');
    assert.equal(last.processName, 'nvim', 'frame carries the new foreground process name');
    assert.equal(last.terminalId, 'sess-8', 'frame carries the compound terminal identity');

    session.kill();
  });
});
