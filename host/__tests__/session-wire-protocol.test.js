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
import { once } from 'node:events';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import HeadlessPkg from '@xterm/headless';
import WebSocket, { WebSocketServer } from 'ws';
import { createPiWebProxy } from '../dist/pi-web-proxy.js';
import { PI_WEB_PORT } from '../dist/pi-web-services.js';
import { attachTerminalConnectionHandler } from '../dist/terminal-ws.js';
import { createUpgradeDispatcher } from '../dist/upgrade-dispatcher.js';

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
    _sizes: [],
    onData(fn) { pty._dataListeners.push(fn); return { dispose() {} }; },
    onExit(fn) { pty._exitListeners.push(fn); return { dispose() {} }; },
    write(data) { pty._writes.push(data); },
    resize(cols, rows) { pty._sizes.push([cols, rows]); },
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
    session.enqueueAgentEvent('input-required');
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

function attentionProxy(session, workflow = {}) {
  const runtime = {
    generation: 7, attachment: 'current', ready: true, cwd: '/fixture', binding: { id: 'pi-session' },
    handoff: { permits: () => true, admit: () => () => {} },
    onRevokeAttachment() {}, onWorkflowChange() {}, workflowState() {}, async close() {},
    ...workflow,
  };
  const proxy = createPiWebProxy({ sessionId: session.id, runtime, attentionSession: () => session, recordInput() {} });
  return { runtime, proxy, app: `/api/pi-web/${session.id}/g/7/a/current` };
}

async function listenOnLoopback(t, server) {
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await listening;
  const host = `127.0.0.1:${server.address().port}`;
  const origin = `http://${host}`;
  return { host, origin, headers: { Origin: origin, 'X-Forwarded-Host': host,
    'X-Forwarded-Proto': 'http', 'X-Codeflare-Pi-Generation': '7' } };
}

it('REQ-AGENT-317/334: only the requesting v2 socket sees live corrections and replacement revokes', { timeout: 5000 }, async t => {
  const session = new Session('workspace-1');
  const flags = { loop: 'enabled', goal: 'none', todo: 'active', running: 1, queued: 0 };
  const task = { id: 1, subject: 'Publish', status: 'pending', blockedBy: [] };
  const feedback = { validation: 'reopened', reason: 'Missing receipt' };
  const report = { flags: { ...flags, validator: 'enabled' }, todoView: {
    revision: 'r1', branchEpoch: 'branch', tasks: [{ ...task, ...feedback }],
  } };
  let changed;
  const { proxy, app, runtime } = attentionProxy(session, {
    onWorkflowChange: handler => { changed = handler; }, workflowState: () => report,
  });
  const server = http.createServer();
  server.on('upgrade', proxy.upgrade);
  const clients = [];
  t.after(async () => { for (const client of clients) client.terminate(); session.kill(); await proxy.close(); });
  const { host, headers } = await listenOnLoopback(t, server);
  const connect = query => {
    const client = new WebSocket(`ws://${host}${app}/_attention${query}`, { headers });
    clients.push(client);
    client.on('error', () => {});
    return client;
  };
  const read = client => once(client, 'message', { signal: AbortSignal.timeout(2000) }).then(([data]) => JSON.parse(data));
  for (const query of ['?cfWorkflow=3', '?cfWorkflow=2&cfWorkflow=2', '?cfWorkflow=2&extra=1']) {
    await assert.rejects(once(connect(query), 'open'), /409/);
  }
  const legacy = connect('');
  assert.deepEqual(await read(legacy), { type: 'workflow-state', ...flags });
  const current = connect('?cfWorkflow=2');
  assert.deepEqual(await read(current), { type: 'workflow-state', ...report.flags });
  const peer = connect('?cfWorkflow=2');
  assert.deepEqual(await read(peer), { type: 'workflow-state', ...report.flags });
  const open = async (client, requestId, tasks) => {
    const reply = read(client);
    client.send(JSON.stringify({ type: 'todo-open', requestId }));
    assert.deepEqual(await reply, { type: 'todo-list', requestId, revision: report.todoView.revision, tasks });
  };
  await open(legacy, 'old', [task]);
  await open(current, 'new', report.todoView.tasks);
  report.todoView.revision = 'r2';
  report.todoView.tasks[0].reason = 'New evidence needed';
  report.flags.queued = 1;
  const updates = [], otherLists = [];
  current.on('message', data => updates.push(JSON.parse(data)));
  for (const client of [legacy, peer]) client.on('message', data => {
    const message = JSON.parse(data);
    if (message.type === 'todo-list') otherLists.push(message);
  });
  const frames = Promise.all([read(legacy), read(peer)]);
  changed();
  const barrier = once(current, 'pong', { signal: AbortSignal.timeout(2000) });
  current.ping();
  await barrier;
  assert.deepEqual(await frames, [{ type: 'workflow-state', ...flags, queued: 1 }, { type: 'workflow-state', ...report.flags }]);
  assert.deepEqual(updates, [{ type: 'workflow-state', ...report.flags },
    { type: 'todo-list', requestId: 'new', revision: 'r2', tasks: report.todoView.tasks }]);
  report.todoView = { ...report.todoView, revision: 'r3', tasks: [task] };
  const correctionRemoved = read(current);
  changed();
  assert.deepEqual(await correctionRemoved, { type: 'todo-list', requestId: 'new', revision: 'r3', tasks: [task] });
  report.todoView = { revision: 'r4', branchEpoch: 'branch', tasks: null };
  const invalidated = Promise.all([read(current), read(legacy)]);
  changed();
  assert.deepEqual(await invalidated, ['new', 'old'].map(requestId => ({ type: 'todo-invalidated', requestId })));
  report.todoView = { revision: 'r5', branchEpoch: 'branch', tasks: [task] };
  await open(current, 'restored', [task]);
  const closed = Promise.all([legacy, current, peer].map(socket => once(socket, 'close')));
  runtime.attachment = 'replacement';
  changed();
  await closed;
  assert.deepEqual(otherLists, [], 'validation-only changes never send tasks to legacy or unopened sockets');
});

async function pendingTodoRefresh(t) {
  const session = new Session('workspace-1');
  const flags = { loop: 'paused', goal: 'none', todo: 'active' };
  const tasks = [{ id: 1, subject: 'Existing task', status: 'pending', blockedBy: [] }];
  let evidence = { flags, todoView: { revision: 'r1', branchEpoch: 'b1', tasks } };
  let workflowChanged;
  const { proxy, app } = attentionProxy(session, {
    onWorkflowChange: listener => { workflowChanged = listener; },
    workflowState: () => evidence,
  });
  const server = http.createServer();
  server.on('upgrade', proxy.upgrade);
  let socket;
  // Upgraded sockets must close before listenOnLoopback awaits HTTP shutdown.
  t.after(async () => { socket?.terminate(); session.kill(); await proxy.close(); });
  const { host, headers } = await listenOnLoopback(t, server);
  socket = new WebSocket(`ws://${host}${app}/_attention`, { headers });
  socket.on('error', () => {}); // The awaited frame reports failure; cleanup may also abort the upgrade.
  const read = () => once(socket, 'message', { signal: AbortSignal.timeout(2000) }).then(([data]) => JSON.parse(data));
  const send = body => socket.send(JSON.stringify(body));
  const frames = [];
  socket.on('message', data => frames.push(JSON.parse(data)));
  const confirmation = { type: 'workflow-state', ...flags };
  assert.deepEqual(await read(), confirmation);
  const list = read();
  send({ type: 'todo-open', requestId: 'exhausted' });
  const rows = { type: 'todo-list', requestId: 'exhausted', revision: 'r1', tasks };
  assert.deepEqual(await list, rows);

  evidence = undefined;
  send({ type: 'todo-close', requestId: 'exhausted', refreshWorkflow: true });
  const pong = once(socket, 'pong', { signal: AbortSignal.timeout(2000) });
  socket.ping(); // Barrier: the close-and-refresh has been processed before evidence returns.
  await pong;
  assert.deepEqual(frames, [confirmation, rows], 'no stale flags or task details while evidence is missing');

  return { socket, read, confirmation, restoreEvidence() {
    evidence = { flags, todoView: { revision: 'r2', branchEpoch: 'b2', tasks } };
    workflowChanged();
  }, workflowChanged };
}

it('REQ-AGENT-317 AC7: an exhausted Todo refresh waits on the same socket for confirmed flags', { timeout: 5000 }, async t => {
  const { read, confirmation, restoreEvidence } = await pendingTodoRefresh(t);
  const reconfirmed = read();
  restoreEvidence();
  assert.deepEqual(await reconfirmed, confirmation, 'unchanged flags reconfirm; retired task request stays closed');
});

it('REQ-AGENT-317 AC7: ordinary writer evidence loss revokes a pending Todo refresh', { timeout: 5000 }, async t => {
  const { socket, workflowChanged } = await pendingTodoRefresh(t);
  const closed = once(socket, 'close', { signal: AbortSignal.timeout(2000) });
  workflowChanged(); // Authority notification while the reconfirmation is still pending.
  await closed;
});

it('REQ-TERM-028 AC5: Host attention WebSocket handles dispositions, not PTY traffic, and refuses stale attachments', { timeout: 5000 }, async t => {
  const session = new Session('workspace-1');
  const { runtime, proxy, app } = attentionProxy(session);
  const terminalWss = new WebSocketServer({ noServer: true });
  const opened = new Set();
  const sessionManager = { getOrCreate: () => session, clients: new Map(), sessions: new Map([[session.id, session]]) };
  attachTerminalConnectionHandler(terminalWss, {
    sessionManager, onTerminalFocus: id => opened.add(id), log() {}, logWsEvent() {}, readiness: () => ({ terminalServiceReady: true }),
    keepalivePingMs: 60_000, maxControlMsgLength: 512,
  });
  const target = { host: '127.0.0.1', port: 1 };
  const dispatcher = createUpgradeDispatcher({ terminalWss, piWeb: proxy, openvscode: target, silverbullet: target,
    wsMaxPayload: 1024, log() {}, activityTracker: { recordInput() {} } });
  const server = http.createServer();
  server.on('upgrade', dispatcher.handleUpgrade);
  const savedToken = process.env.CONTAINER_AUTH_TOKEN;
  process.env.CONTAINER_AUTH_TOKEN = 'loopback-test-token';
  const sockets = [];
  t.after(async () => {
    if (savedToken === undefined) delete process.env.CONTAINER_AUTH_TOKEN;
    else process.env.CONTAINER_AUTH_TOKEN = savedToken;
    for (const ws of sockets) ws.terminate();
    session.kill();
    terminalWss.close();
    dispatcher.close();
    await proxy.close();
  });
  const { host, headers } = await listenOnLoopback(t, server);
  const connect = path => {
    const socket = new WebSocket(`ws://${host}${path}`, {
      headers: { ...headers, Authorization: 'Bearer loopback-test-token' }, handshakeTimeout: 2000,
    });
    socket.on('error', () => {}); // Failure is reported by the awaited upgrade or frame.
    sockets.push(socket);
    return socket;
  };
  const frame = ws => once(ws, 'message', { signal: AbortSignal.timeout(2000) }).then(([data]) => data.toString());
  const flush = async ws => {
    const pong = once(ws, 'pong', { signal: AbortSignal.timeout(2000) });
    ws.ping();
    await pong;
  };
  const send = (ws, body) => ws.send(JSON.stringify(body));
  const disposition = (ws, eventId, value) => send(ws, { type: 'agent-event-disposition', eventId, disposition: value });
  const code = connect(`/terminal?session=${session.id}`);
  await once(code, 'open');
  await flush(code); // Let the terminal's initial process/restore frames pass.
  const pty = lastSpawn.pty;
  const vibe = connect(`${app}/_attention`);
  const vibeFrames = [];
  vibe.on('message', data => vibeFrames.push(data.toString()));
  await once(vibe, 'open');

  const terminalOutput = frame(code);
  pty.emitData('code-only PTY output');
  assert.equal(await terminalOutput, 'code-only PTY output');
  code.send('code-only keystroke');
  send(code, { type: 'resize', cols: 120, rows: 35 });
  await flush(code);
  assert.equal(opened.size, 0, 'attachment and resize do not open the terminal');
  send(code, { type: 'focus' });
  await flush(code);
  assert.ok(opened.has(session.id), 'the visible Code pane has given its post-OPEN focus signal');
  const eventOnCode = frame(code);
  const eventOnVibe = frame(vibe);
  session.enqueueAgentEvent('input-required');
  const event = JSON.parse(await eventOnVibe);
  assert.equal(event.type, 'agent-event');
  assert.equal(event.kind, 'input-required');
  assert.deepEqual(JSON.parse(await eventOnCode), event);
  assert.deepEqual(vibeFrames, [JSON.stringify(event)], 'attention receives the shared event, not PTY output');
  vibe.send('not a PTY keystroke');
  send(vibe, { type: 'data', data: 'not terminal input' });
  send(vibe, { type: 'focus' });
  send(vibe, { type: 'resize', cols: 90, rows: 30 });
  const cancelled = frame(code);
  disposition(vibe, event.eventId, 'suppress');
  assert.deepEqual(JSON.parse(await cancelled), { type: 'agent-event-cancelled', eventId: event.eventId });
  assert.deepEqual(session.drainAgentEvents({ ackEventIds: [], final: true }).events, []);
  assert.deepEqual(pty._writes, ['code-only keystroke']);
  assert.deepEqual(pty._sizes, [[120, 35]]);

  const deniedBinary = once(vibe, 'close', { signal: AbortSignal.timeout(2000) });
  vibe.send(Buffer.from('not binary PTY input'));
  assert.equal((await deniedBinary)[0], 1008);
  assert.deepEqual(pty._writes, ['code-only keystroke']);

  // Change the runtime identity without revoking sockets to exercise the frame
  // fence on a connection that survived long enough to send one more disposition.
  const old = connect(`${app}/_attention`);
  await once(old, 'open');
  const pending = frame(old);
  session.enqueueAgentEvent('input-required');
  const { eventId, kind } = JSON.parse(await pending);
  assert.equal(kind, 'input-required');
  runtime.attachment = 'replacement';
  const staleClosed = once(old, 'close', { signal: AbortSignal.timeout(2000) });
  disposition(old, eventId, 'suppress');
  await staleClosed;
  assert.ok(session.drainAgentEvents({ ackEventIds: [], final: true }).events.some(event => event.eventId === eventId),
    'a disposition from the stale connection cannot suppress the queued alert');
  await assert.rejects(once(connect(`${app}/_attention`), 'open'), /Unexpected server response: 409/);
  await once(connect(`${app.replace(/\/current$/, '/replacement')}/_attention`), 'open');
});

it('REQ-TERM-028 AC7: detached Cancel clears only the input alert captured at dispatch', { timeout: 5000 }, async t => {
  const session = new Session('workspace-1');
  const { runtime, proxy, app } = attentionProxy(session);
  t.after(async () => { session.kill(); await proxy.close(); });
  const browserClosed = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const server = http.createServer((req, res) => {
    res.once('close', browserClosed.resolve);
    void proxy.handle(req, res).then(finished.resolve, finished.reject);
  });
  const { origin, headers } = await listenOnLoopback(t, server);
  const path = '/api/sessions/pi-session/dialogs/cancel';
  const upstream = new PassThrough();
  const receipt = Object.assign(new PassThrough(), { statusCode: 200, headers: { 'content-type': 'application/json' } });
  const nativeRequest = http.request;
  t.mock.method(http, 'request', (options, receive) => {
    if (options.hostname !== '127.0.0.1' || options.port !== PI_WEB_PORT || options.path !== path || options.method !== 'POST') {
      return nativeRequest(options, receive);
    }
    receive(receipt);
    receipt.write('{');
    return upstream;
  });
  const browser = new AbortController();
  t.after(() => { browser.abort(); receipt.destroy(); upstream.destroy(); });
  const pending = () => session.drainAgentEvents({ ackEventIds: [], final: true }).events.map(({ eventId }) => eventId);
  session.enqueueAgentEvent('input-required');
  session.enqueueAgentEvent('goal-blocked');
  const [original, unrelated] = pending();
  const response = await fetch(origin + app + path, { method: 'POST', signal: browser.signal,
    headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ cwd: runtime.cwd, dialogId: 'fixture-dialog' }) });
  assert.equal(response.status, 200);
  session.enqueueAgentEvent('input-required');
  const [, , later] = pending();
  assert.ok(later);
  assert.deepEqual(pending(), [original, unrelated, later]);
  browser.abort();
  await browserClosed.promise;
  receipt.end('"result":"closed"}');
  await finished.promise;
  assert.deepEqual(pending(), [unrelated, later]);
});

it('logs a stock WebSocket rejection and closes without leaking the response', { timeout: 5000 }, async t => {
  const session = new Session('workspace-1');
  const { proxy, app } = attentionProxy(session);
  t.after(async () => { session.kill(); await proxy.close(); });
  const upstream = await listenOnLoopback(t, http.createServer((_req, res) => {
    res.writeHead(403, { 'x-private': 'private-stock-header' }).end('private-stock-body');
  }));
  const server = http.createServer();
  server.on('upgrade', proxy.upgrade);
  const { host, headers } = await listenOnLoopback(t, server);
  const nativeRequest = http.request;
  t.mock.method(http, 'request', (options, receive) => nativeRequest(
    Number(options.port) === PI_WEB_PORT ? { ...options, port: Number(new URL(upstream.origin).port) } : options, receive));
  const records = [];
  t.mock.method(console, 'warn', output => records.push(JSON.parse(output)));
  const requestId = '97146664-64e9-4bf8-9835-ecc840abd784';
  const wire = [];
  const client = new WebSocket('ws://' + host + app + '/api/events', {
    headers: { ...headers, 'x-codeflare-vibe-request-id': requestId },
    finishRequest(request) {
      request.once('socket', socket => socket.on('data', chunk => wire.push(chunk)));
      request.end();
    },
  });
  client.on('error', () => {});
  const code = await new Promise(resolve => client.once('close', resolve));
  assert.equal(code, 1006);
  assert.equal(Buffer.concat(wire).length, 0, 'the rejected private response must not be sent downstream');
  assert.deepEqual(records, [{ message: 'Pi Web upstream failure', hop: 'container-host', requestId,
    operation: 'GET', kind: 'other', stage: 'websocket-handshake', cause: 'http-status', status: 403, rootCause: 'unknown' }]);
});

it('recovers passive reads and sends writer requests once on a fresh socket', { timeout: 5000 }, async t => {
  const session = new Session('workspace-1');
  const { runtime, proxy, app } = attentionProxy(session);
  t.after(async () => { session.kill(); await proxy.close(); });
  const server = http.createServer((req, res) => { void proxy.handle(req, res); });
  const { origin, headers } = await listenOnLoopback(t, server);
  const nativeRequest = http.request;
  const records = [];
  t.mock.method(console, 'warn', output => records.push(JSON.parse(output)));
  const requestId = '97146664-64e9-4bf8-9835-ecc840abd784';
  let unavailableAttempts = 0;
  let uncertain = false;
  let promptAttempts = 0;
  const stopDispatches = [];
  let refuseStop = false;
  let unreadUnavailable = false;
  let losePromptAck = false;
  t.mock.method(http, 'request', (options, receive) => {
    if (options.port !== PI_WEB_PORT) return nativeRequest(options, receive);
    const request = new PassThrough();
    request.reusedSocket = options.agent !== false && options.path !== '/assets/fresh.js';
    request.once('finish', () => {
      if (options.path === '/api/machines/local/navigation/projects') {
        const response = Object.assign(new PassThrough(), { statusCode: 502, headers: {} });
        receive(response);
        response.end('private navigation failure');
        return;
      }
      if (options.path.endsWith('/prompt')) promptAttempts++;
      const abort = options.path.endsWith('/abort');
      if (abort) {
        stopDispatches.push(options.method);
        if (refuseStop) {
          const response = Object.assign(new PassThrough(), { statusCode: 409, headers: { 'content-type': 'text/plain' } });
          receive(response);
          response.end('stock Stop refused');
          return;
        }
      }
      const reset = options.path === '/assets/still-down.js' ? ++unavailableAttempts <= 2
        : abort || (losePromptAck && options.path.endsWith('/prompt')) || (unreadUnavailable && options.path === '/api/sessions/unread') || options.agent !== false;
      if (reset) {
        request.emit('error', Object.assign(new Error('fixture reset'), { code: 'ECONNRESET' }));
        return;
      }
      const response = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
      receive(response);
      response.end(options.path === '/api/sessions/unread'
        ? JSON.stringify({ catalogId: 'fixture', catalogRevision: 1, sessions: [] })
        : options.method === 'POST' ? JSON.stringify({ accepted: true }) : 'asset');
    });
    return request;
  });
  runtime.markWebRequestUnconfirmed = () => { uncertain = true; };

  const navigation = await fetch(origin + app + '/api/machines/local/navigation/projects', { headers });
  assert.equal(navigation.status, 502);
  await navigation.text();
  assert.deepEqual(records.shift(), { message: 'Pi Web upstream failure', hop: 'container-host', operation: 'GET',
    kind: 'navigation-order', stage: 'stock-response', cause: 'http-status', status: 502, rootCause: 'unknown' });

  const asset = await fetch(origin + app + '/assets/main.js', { headers });
  assert.equal(asset.status, 200);
  assert.equal(await asset.text(), 'asset');
  const unread = await fetch(origin + app + '/api/sessions/unread', { headers });
  assert.equal(unread.status, 200);
  assert.deepEqual(await unread.json(), { catalogId: 'fixture', catalogRevision: 1, sessions: [] });
  for (const path of ['/assets/fresh.js', '/assets/still-down.js']) {
    const response = await fetch(origin + app + path, { headers });
    assert.equal(response.status, 503, path);
    assert.equal(response.headers.get('x-codeflare-pi-web-failure'), 'connection');
    assert.deepEqual(await response.json(), { error: 'Chat service unavailable' });
  }
  unreadUnavailable = true;
  const missedUnread = await fetch(origin + app + '/api/sessions/unread', { headers });
  assert.equal(missedUnread.status, 503);
  await missedUnread.text();
  const snapshot = await fetch(origin + app + '/api/sessions/pi-session/transcript-snapshot', { headers });
  assert.equal(snapshot.status, 200);
  await snapshot.text();
  assert.equal(uncertain, false);
  const sendPrompt = () => fetch(origin + app + '/api/sessions/pi-session/prompt', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', 'x-codeflare-vibe-request-id': requestId },
    body: JSON.stringify({ cwd: runtime.cwd, text: 'fixture' }),
  });
  const accepted = await sendPrompt();
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { accepted: true });
  assert.equal(uncertain, false);
  losePromptAck = true;
  const prompt = await sendPrompt();
  assert.equal(prompt.status, 503);
  assert.equal(promptAttempts, 2);
  assert.deepEqual(records.find(record => record.requestId === requestId), { message: 'Pi Web upstream failure',
    hop: 'container-host', requestId, operation: 'POST', kind: 'other', stage: 'awaiting-stock-headers',
    cause: 'connection', status: 503, transportCode: 'ECONNRESET' });
  assert.equal(uncertain, true);
  assert.deepEqual(await prompt.json(), { error: 'Chat service unavailable' });

  uncertain = false;
  const abort = await fetch(origin + app + '/api/sessions/pi-session/abort', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd: runtime.cwd }),
  });
  assert.equal(abort.status, 503);
  assert.equal(abort.headers.get('x-codeflare-pi-web-failure'), 'connection');
  assert.equal(abort.headers.get('x-codeflare-pi-web-stop-stage'), 'awaiting-stock-headers');
  assert.deepEqual(await abort.json(), { error: 'Chat service unavailable' });
  assert.deepEqual(stopDispatches, ['POST']);
  assert.equal(uncertain, true);

  refuseStop = true;
  const refused = await fetch(origin + app + '/api/machines/local/sessions/pi-session/abort', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd: runtime.cwd }),
  });
  assert.equal(refused.status, 409);
  assert.equal(await refused.text(), 'stock Stop refused');
  assert.equal(refused.headers.get('content-type'), 'text/plain');
  for (const header of ['x-codeflare-pi-web-failure', 'x-codeflare-pi-web-stop-stage', 'server-timing', 'x-request-id']) {
    assert.equal(refused.headers.has(header), false);
  }
  assert.deepEqual(stopDispatches, ['POST', 'POST']);
  assert.deepEqual(records.at(-1), { message: 'Pi Web upstream failure', hop: 'container-host',
    operation: 'POST', kind: 'stop', stage: 'stock-response', cause: 'http-status', status: 409, rootCause: 'unknown' });
});

it('REQ-AGENT-353 AC6: Chat enables plain tasks immediately and pause survives later edits', async t => {
  const { fixture } = await import('../__fixtures__/pi-todo-validator.mjs');
  const h = await fixture(t);
  await h.call({ action: 'create', subject: 'Check the mobile layout' });
  const session = new Session('workspace-1');
  const { runtime, proxy, app } = attentionProxy(session, {
    workflowState() {
      return { flags: { validator: h.states.at(-1).state } };
    },
  });
  t.after(async () => { session.kill(); await proxy.close(); });
  const { origin, headers } = await listenOnLoopback(t, http.createServer((req, res) => { void proxy.handle(req, res); }));
  const nativeRequest = http.request;
  t.mock.method(http, 'request', (options, receive) => {
    if (options.port !== PI_WEB_PORT) return nativeRequest(options, receive);
    const request = new PassThrough();
    request.once('finish', async () => {
      const { text } = JSON.parse(request.read().toString());
      await h.control(text.split(' ')[1]);
      const response = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
      receive(response);
      response.end(JSON.stringify({ type: 'done' }));
    });
    return request;
  });
  const send = async command => {
    const response = await fetch(origin + app + '/api/sessions/pi-session/commands/run', {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ cwd: runtime.cwd, text: `/validator ${command}` }),
    });
    await response.text();
    return response.status;
  };
  assert.equal(await send('pause'), 409);
  assert.equal(await send('resume'), 200);
  assert.equal(h.states.at(-1).state, 'enabled');
  assert.deepEqual(h.messages, []);
  assert.equal(await send('resume'), 409);
  assert.equal(await send('pause'), 200);
  assert.equal(await send('pause'), 409);
  await h.call({ action: 'update', id: 1, description: 'Check narrow widths' });
  assert.equal(h.states.at(-1).state, 'paused');
  assert.deepEqual(h.toggles.map(m => [m.content, m.display]), [['Validator resumed.', false], ['Validator paused.', false]]);
});

it('reports a private Chat deadline when the upstream command body stalls after headers', { timeout: 5000 }, async t => {
  const session = new Session('workspace-1');
  const { runtime, proxy, app } = attentionProxy(session);
  t.after(async () => { session.kill(); await proxy.close(); });
  runtime.markWebRequestUnconfirmed = () => {};
  const server = http.createServer((req, res) => { void proxy.handle(req, res); });
  const { origin, headers } = await listenOnLoopback(t, server);
  const deadline = new AbortController();
  const nativeTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', ms => ms === 25_000 ? deadline.signal : nativeTimeout(ms));
  const nativeRequest = http.request;
  t.mock.method(http, 'request', (options, receive) => {
    if (options.port !== PI_WEB_PORT) return nativeRequest(options, receive);
    const request = new PassThrough();
    request.once('finish', () => {
      const response = Object.assign(new PassThrough(), { statusCode: 200, headers: {} });
      options.signal.addEventListener('abort', () => {
        response.destroy(Object.assign(new Error('incomplete fixture response'), { code: 'ECONNRESET' }));
      }, { once: true });
      receive(response);
      response.write('{');
      setImmediate(() => deadline.abort(new DOMException('fixture deadline', 'TimeoutError')));
    });
    return request;
  });
  const response = await fetch(origin + app + '/api/sessions/pi-session/commands/run', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd: runtime.cwd, text: '/session' }),
  });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('x-codeflare-pi-web-failure'), 'timeout');
  assert.deepEqual(await response.json(), { error: 'Chat service unavailable' });
});

// ── REQ-TERM-002 AC3: login shell + full-color login shell ───────────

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

it('REQ-TERM-054: restore the latest Classic theme choice on attachment', async t => {
  const session = new Session('1', 'Pi');
  session.start();
  t.after(() => session.kill());
  for (const choice of ['1', '0']) {
    const signal = `\x1b]6973;${choice}\x07`;
    await new Promise(resolve => session.headlessTerminal.write(signal + 'prompt', resolve));
    const ws = createWs();
    session.attach(ws);
    const restored = ws.sent.map(frame => JSON.parse(frame)).find(message => message.type === 'restore');
    assert.ok(restored.state.includes(signal));
    assert.ok(!restored.state.includes(`\x1b]6973;${choice === '1' ? '0' : '1'}\x07`));
  }
});
