import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fixtureEsbuild } from '../__fixtures__/pi-esbuild.mjs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { patchPiSubagentsNotifications } from '../../scripts/patch-pi-subagents-notifications.mjs';

const { esbuild: { transformSync } } = fixtureEsbuild();
const capture = JSON.parse(readFileSync(new URL('../__fixtures__/pi-subagents-27.0.0-source.json', import.meta.url)));
const lock = JSON.parse(readFileSync(new URL('../../preseed/agents/pi/package-lock.json', import.meta.url)));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
let instance = 0;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'pi-subagents-notifications-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, source] of Object.entries(capture.sources)) {
    assert.equal(sha256(source), capture.sourceSha256[path], 'authentic captured npm file digest contract');
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), source);
  }
  return root;
}

// Only unrelated composition-root dependencies are inert. The entrypoint,
// notification manager, formatting, usage and turn-budget code are authentic.
// The observer boundary exposes the same NotificationSystem the real lifecycle
// observer receives; no private manager fields or consumption methods are used.
const inertDependencies = `
export const boundary = {};
class Passive {
  maxConcurrent = 1;
  load() {}
  isValidType() { return false; }
  add() {}
  handleTurnStart() {}
  handleSessionStart() {}
  handleSessionShutdown() {}
  toToolDefinition() { return { name: "unrelated-tool" }; }
}
export {
  Passive as AgentTypeRegistry, Passive as DefaultResourceLoader,
  Passive as InterruptHandler, Passive as WidgetEventsHandler,
  Passive as SubagentManager,
  Passive as CompositeSubagentObserver, Passive as SubagentsServiceAdapter,
  Passive as SettingsManager, Passive as ModelRegistry, Passive as ModelRuntime,
  Passive as SessionManager, Passive as AgentTool, Passive as GetResultTool,
  Passive as SteerTool, Passive as AgentWidget, Passive as SessionNavigatorHandler,
  Passive as SubagentsSettingsHandler,
};
export class SubagentEventsObserver {
  constructor({ notifications }) { boundary.notifications = notifications; }
}
export class SessionLifecycleHandler {
  constructor(_runtime, _manager, dispose) { this.dispose = dispose; }
  handleSessionStart() {}
  handleSessionShutdown() { this.dispose(); }
}
const noop = () => {};
export {
  noop as createAgentSession, noop as getAgentDir, noop as loadProjectContextFiles, noop as parseFrontmatter,
  noop as loadCustomAgents, noop as createChildLifecyclePublisher,
  noop as createSubagentSession, noop as createSubagentRuntime,
  noop as publishSubagentsService, noop as unpublishSubagentsService,
  noop as detectEnv, noop as resolveModel, noop as createExcludedPackagesStorage,
  noop as createProjectContextLoader, noop as buildAgentPrompt,
  noop as inheritRegisteredProviders, noop as deriveSubagentSessionDir,
  noop as createNotificationRenderer, noop as createUpdateRenderer,
  noop as createWorkspaceNoticeRenderer,
};
`;

async function host(t) {
  const root = fixture(t);
  patchPiSubagentsNotifications(root);
  const preseed = new URL('../../preseed/agents/pi/node_modules/', import.meta.url);
  const limiter = new URL('@gotgenes/pi-subagents/src/lifecycle/concurrency-limiter.ts',
    existsSync(preseed) ? preseed : 'file:///opt/codeflare/pi-agent/npm/node_modules/');
  const nativeLimiter = transformSync(readFileSync(limiter, 'utf8'), { loader: 'ts', format: 'esm', target: 'es2022' }).code;
  const inertUrl = `${moduleUrl(inertDependencies + nativeLimiter)}#${instance++}`;
  const real = new Set([
    'src/index.ts', 'src/observation/notification.ts', 'src/observation/outcome-delivery.ts',
    'src/lifecycle/usage.ts', 'src/lifecycle/turn-limits.ts', 'src/debug.ts',
  ]);
  const modules = new Map();
  function url(path) {
    if (modules.has(path)) return modules.get(path);
    let source = transformSync(readFileSync(join(root, path), 'utf8'), {
      loader: 'ts', format: 'esm', target: 'es2022',
    }).code;
    source = source.replace(/from "(#src\/[^"]+|@earendil-works\/pi-coding-agent)"/g, (_match, specifier) => {
      const dependency = specifier.replace('#src/', 'src/') + '.ts';
      return `from "${real.has(dependency) ? url(dependency) : inertUrl}"`;
    });
    const result = moduleUrl(source);
    modules.set(path, result);
    return result;
  }
  const { default: register } = await import(url('src/index.ts'));
  const { boundary } = await import(inertUrl);
  const handlers = new Map();
  const sent = [];
  const model = [];
  const steer = [];
  const followUps = [];
  let active = false;
  // A host double of the documented public delivery contract, not a Pi SDK
  // integration test: steer precedes the next request, followUp waits for idle.
  register({
    on(event, handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    registerMessageRenderer() {}, registerTool() {}, registerCommand() {},
    events: { emit() {} },
    sendMessage(message, options) {
      sent.push({ message, options });
      if (!active) model.push(message);
      else if (options.deliverAs === 'steer') steer.push(message);
      else followUps.push(message);
    },
  });
  const sessionManager = {};
  async function emit(event, payload = {}) {
    if (event === 'agent_start') active = true;
    if (event === 'agent_settled') active = false;
    for (const handler of handlers.get(event) ?? []) await handler(payload, { sessionManager });
  }
  return {
    notifications: boundary.notifications, sent, followUps, emit, sessionManager,
    finish(record, run = record) { boundary.notifications.sendCompletion(record, run); },
    update(record, message, run = record) { boundary.notifications.sendUpdate(record, run, message); },
    queueUserFollowUp(content) { followUps.push({ role: 'user', content }); },
    async toolBatch(...results) {
      model.push(...results.map(content => ({ role: 'toolResult', content })));
      await emit('turn_end', { outcome: 'completed', toolResults: results });
    },
    nextModelMessages() { model.push(...steer.splice(0)); return [...model]; },
  };
}

function record(id, overrides = {}) {
  return {
    id, description: `Task ${id}`, status: 'completed', result: `Result ${id}`,
    startedAt: 100, completedAt: 150, toolUses: 2,
    lifetimeUsage: { input: 10, output: 5, cacheWrite: 1 },
    claimed: false, consumed: false, runUpdates: [],
    getContextPercent() { return null; },
    isActive() { return this.status === 'running'; },
    markUpdateAnnounced(message) { this.runUpdates = this.runUpdates.filter(update => update !== message); },
    ...overrides,
  };
}
const announcements = messages => messages.filter(message => message.customType).map(message => ({
  type: message.customType, id: message.details.id, result: message.details.resultPreview,
}));
const completion = (id, result = `Result ${id}`) => ({ type: 'subagent-notification', id, result });

test('REQ-AGENT-352 AC6: suppress duplicate parent messages without hiding sibling outcomes', async t => {
  const h = await host(t);
  await h.emit('agent_start');
  h.finish(record('check', { type: 'todo-validator', result: 'Private validation evidence' }));
  h.finish(record('sibling'));
  await h.toolBatch('done');
  assert.deepEqual(announcements(h.nextModelMessages()), [completion('sibling')]);
});

test('REQ-AGENT-053: queued parent follow-ups cannot starve completion past the next safe turn', async t => {
  const h = await host(t);
  await h.emit('agent_start');
  h.queueUserFollowUp('Already queued parent request');
  h.finish(record('native-result', { result: 'Finished <verified> & ready' }));
  assert.deepEqual(h.sent, [], 'no notification is handed off while tools are in flight');
  assert.deepEqual(h.nextModelMessages(), []);
  await h.toolBatch('first tool finished', 'last tool finished');
  const messages = h.nextModelMessages();
  assert.deepEqual(messages.slice(0, 2), [
    { role: 'toolResult', content: 'first tool finished' },
    { role: 'toolResult', content: 'last tool finished' },
  ]);
  assert.deepEqual(announcements(messages), [completion('native-result', 'Finished <verified> & ready')]);
  assert.match(messages.at(-1).content, /<task-id>native-result<\/task-id>/);
  assert.match(messages.at(-1).content, /<result>Finished &lt;verified&gt; &amp; ready<\/result>/,
    'native task-notification wire contract carries the escaped result into model context');
  assert.equal(messages.at(-1).display, false, '#57: the model still receives the hidden completion');
  assert.deepEqual(h.followUps, [{ role: 'user', content: 'Already queued parent request' }]);
  assert.deepEqual(h.sent.map(entry => entry.options), [{ deliverAs: 'steer', triggerTurn: true }],
    'public Pi delivery-mode contract: completion reaches the next request, not the idle queue');
});

test('REQ-AGENT-059 AC1: native retrieval delivers findings beyond the completion preview', {
  skip: process.env.GITHUB_ACTIONS !== 'true', // Host CI provisions the locked preseed packages.
}, async t => {
  const h = await host(t);
  const result = `${'First verified finding.\n'.repeat(40)}Final finding: retain the original receipt.`;
  const { createJiti } = createRequire(import.meta.url)('jiti');
  const jiti = createJiti(import.meta.url, { fsCache: false });
  const root = new URL('../../preseed/agents/pi/node_modules/@gotgenes/pi-subagents/src/', import.meta.url);
  const load = (path) => jiti.import(fileURLToPath(new URL(path, root)));
  const source = fileURLToPath(new URL('tools/get-result-tool.ts', root));
  assert.equal(readFileSync(source, 'utf8'), capture.sources['src/tools/get-result-tool.ts'],
    'the source anchor must match the locked native result tool used by CI');
  const { GetResultTool } = await load('tools/get-result-tool.ts');
  const { SubagentManager } = await load('lifecycle/subagent-manager.ts');
  const { ConcurrencyLimiter } = await load('lifecycle/concurrency-limiter.ts');
  const registry = {
    resolveType: (name) => name,
    isValidType: (name) => name === 'doc-updater',
    resolveAgentConfig: (name) => ({ name }),
  };
  let released = false;
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1_800_000_000_000 });
  const manager = new SubagentManager({
    baseCwd: tmpdir(), registry, limiter: new ConcurrencyLimiter(() => 1),
    getRetentionPolicy: () => ({ consumedSessionRetentionMinutes: 1, unconsumedSessionRetentionMinutes: 1 }),
    // Only child inference and session I/O are synthetic. The real manager owns the record and release.
    createSubagentSession: async () => ({
      subscribe: () => () => {},
      runTurnLoop: async () => ({ responseText: result, turnBudget: { phase: 'within', used: 1 } }),
      getContextPercent: () => null,
      dispose: async () => { released = true; },
    }),
    observer: {
      onSubagentCreated() {}, onSubagentRunStarted() {},
      onSubagentRunFinished: (reviewer, run) => h.finish(reviewer, run),
    },
  });
  try {
    const id = manager.spawn({ cwd: tmpdir(), systemPrompt: '', model: undefined }, 'doc-updater', 'Review the fixture', {
      description: 'Review fixture', background: { kind: 'explicit', isBackground: true },
    });
    await manager.waitForAll();
    const [preview] = h.nextModelMessages();
    assert.equal(preview.details.id, id);
    assert.match(preview.content, /truncated, use get_subagent_result/);
    assert.doesNotMatch(preview.content, /Final finding/);
    assert.equal(released, false);
    t.mock.timers.tick(60_001);
    assert.equal(released, true, 'the child session is released before collection');

    const tool = new GetResultTool(manager, registry).toToolDefinition();
    const report = await tool.execute('retrieve-review', { agent_id: preview.details.id }, new AbortController().signal);
    assert.equal(report.details.agentId, id);
    assert.equal(report.details.status, 'completed');
    assert.ok(report.content[0].text.includes(result), 'the parent receives the intact findings, not just the preview');
  } finally {
    await manager.dispose();
    t.mock.timers.reset();
  }
});

test('Task118: result consumed by a tool in the same batch is not announced', async t => {
  const h = await host(t), result = record('pulled');
  await h.emit('agent_start');
  h.finish(result);
  result.consumed = true;
  await h.toolBatch('Tool returned the full pulled result');
  await h.emit('turn_end');
  await h.emit('agent_settled');
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.nextModelMessages(), [{ role: 'toolResult', content: 'Tool returned the full pulled result' }]);
});

test('Task118: repeated turn and settled boundaries announce each queued fact once and keep the run active', async t => {
  const h = await host(t);
  await h.emit('agent_start');
  h.finish(record('first'));
  await h.toolBatch('batch one');
  await h.emit('turn_end');
  // No new agent_start: a turn boundary must not release the mid-tool latch.
  h.finish(record('second'));
  assert.deepEqual(announcements(h.nextModelMessages()), [completion('first')]);
  await h.toolBatch('batch two');
  await h.emit('turn_end');
  await h.emit('agent_settled');
  await h.emit('agent_settled');
  assert.deepEqual(announcements(h.nextModelMessages()), [completion('first'), completion('second')]);
  assert.deepEqual(h.sent.map(entry => entry.options.deliverAs), ['steer', 'steer']);
});

test('Task118: multiple completions retain arrival order and same-agent coalescing', async t => {
  const h = await host(t);
  await h.emit('agent_start');
  h.finish(record('a', { result: 'superseded' }));
  h.finish(record('b'));
  h.finish(record('a', { result: 'latest' }));
  h.finish(record('c'));
  await h.toolBatch('tools done');
  await h.emit('agent_settled');
  assert.deepEqual(announcements(h.nextModelMessages()), [completion('a', 'latest'), completion('b'), completion('c')]);
});

test('Task118: claimed and consumed outcomes are suppressed both at enqueue and at flush', async t => {
  const h = await host(t);
  await h.emit('agent_start');
  const claimedAtEnqueue = record('claimed-enqueue', { claimed: true });
  const consumedAtEnqueue = record('consumed-enqueue', { consumed: true });
  h.finish(claimedAtEnqueue);
  h.finish(consumedAtEnqueue);
  claimedAtEnqueue.claimed = false;
  consumedAtEnqueue.consumed = false;
  const claimedAtFlush = record('claimed-flush'), consumedAtFlush = record('consumed-flush');
  h.finish(claimedAtFlush);
  h.finish(consumedAtFlush);
  claimedAtFlush.claimed = true;
  consumedAtFlush.consumed = true;
  await h.toolBatch('carrier returned owned outcomes');
  await h.emit('agent_settled');
  assert.deepEqual(h.sent, []);
});

test('Task118: settled fallback and already-idle completion retain followUp delivery', async t => {
  const h = await host(t);
  await h.emit('agent_start');
  h.finish(record('aborted-run'));
  await h.emit('agent_settled', { aborted: true });
  h.finish(record('idle'));
  await h.emit('turn_end');
  const messages = h.nextModelMessages();
  assert.deepEqual(announcements(messages), [completion('aborted-run'), completion('idle')]);
  assert.deepEqual(messages.map(message => message.display), [false, false], '#57: followUp completions are hidden too');
  assert.deepEqual(h.sent.map(entry => entry.options), [
    { deliverAs: 'followUp', triggerTurn: true }, { deliverAs: 'followUp', triggerTurn: true },
  ]);
});

test('#57: actionable completion nudges retain visibility and their payloads', async t => {
  const h = await host(t);
  const cases = [
    ['question', { pendingQuestion: 'Which receipt should I keep?' }, /Which receipt should I keep\?/],
    ['refused', { resumeRefusal: 'session-released' }, /<status>Done<\/status>/],
    ['workspace', { workspaceNotice: '\nKept the workspace for inspection.' }, /Kept the workspace for inspection/],
    ['updates', { runUpdates: ['Remember the original receipt.'] }, /Remember the original receipt/],
    ['error', { status: 'error', error: 'Access denied' }, /<status>Error: Access denied<\/status>/],
    ['aborted', { status: 'aborted' }, /<status>Aborted/],
    ['stopped', { status: 'stopped', stoppedWhileQueued: true }, /Stopped before starting/],
  ];
  await h.emit('agent_start');
  for (const [id, overrides] of cases) h.finish(record(id, overrides));
  await h.toolBatch('tools done');
  const messages = h.nextModelMessages().slice(1);
  assert.deepEqual(messages.map(message => [message.details.id, message.display]), cases.map(([id]) => [id, true]));
  for (const [index, [, , content]] of cases.entries()) assert.match(messages[index].content, content);
});

test('#57: standalone updates and workspace notices retain visibility', async t => {
  const h = await host(t);
  const running = record('running', { status: 'running', runUpdates: ['still relevant'] });
  h.update(running, 'still relevant');
  h.notifications.sendWorkspaceNotice(record('workspace'), 'Workspace preserved for inspection');
  assert.deepEqual(h.sent.map(({ message, options }) => [message.customType, message.display, options]), [
    ['subagent-update', true, { deliverAs: 'followUp', triggerTurn: true }],
    ['subagent-workspace-notice', true, { triggerTurn: false }],
  ]);
});

for (const outcome of ['aborted', 'error']) {
  test(`REQ-AGENT-053: ${outcome} turn retains completion and update for settled fallback`, async t => {
    const h = await host(t);
    const running = record('running', { status: 'running', runUpdates: ['still relevant'] });
    await h.emit('agent_start');
    h.finish(record('finished'));
    h.update(running, 'still relevant');
    await h.emit('turn_end', { outcome, toolResults: [] });
    assert.deepEqual(h.sent, [], 'an interrupted turn must not strand outcomes in steering');
    assert.deepEqual(running.runUpdates, ['still relevant']);
    await h.emit('agent_settled', { aborted: outcome === 'aborted' });
    const messages = h.nextModelMessages();
    assert.deepEqual(announcements(messages).map(({ type, id }) => ({ type, id })), [
      { type: 'subagent-notification', id: 'finished' },
      { type: 'subagent-update', id: 'running' },
    ]);
    assert.deepEqual(h.sent.map(({ options }) => options), [
      { deliverAs: 'followUp', triggerTurn: true },
      { deliverAs: 'followUp', triggerTurn: true },
    ]);
    assert.deepEqual(running.runUpdates, []);
    await h.emit('agent_settled');
    await h.emit('turn_end', { outcome: 'completed', toolResults: [] });
    assert.deepEqual(h.nextModelMessages(), messages, 'fallback delivers once without a new user prompt');
  });
}

test('Task118: live updates stay ordered and distinct while stale/claimed updates are suppressed', async t => {
  const h = await host(t);
  const running = record('running', { status: 'running', runUpdates: ['one', 'two'] });
  const terminated = record('terminated', { status: 'running' });
  const claimed = record('claimed', { status: 'running' });
  await h.emit('agent_start');
  h.update(running, 'one');
  h.finish(record('done'));
  h.update(running, 'two');
  h.update(terminated, 'stale');
  h.update(claimed, 'owned');
  terminated.status = 'completed';
  claimed.claimed = true;
  assert.deepEqual(h.sent, []);
  await h.toolBatch('tools finished');
  await h.emit('agent_settled');
  assert.deepEqual(h.sent.map(({ message }) => ({ type: message.customType, id: message.details.id, update: message.details.message })), [
    { type: 'subagent-update', id: 'running', update: 'one' },
    { type: 'subagent-notification', id: 'done', update: undefined },
    { type: 'subagent-update', id: 'running', update: 'two' },
  ]);
  assert.deepEqual(h.sent.map(entry => entry.options.deliverAs), ['steer', 'steer', 'steer']);
  assert.deepEqual(running.runUpdates, []);
});

test('REQ-AGENT-053: a resume does not announce a superseded run as live progress', async t => {
  const h = await host(t);
  const agent = record('resumed');
  const earlier = record('earlier', { status: 'running', runUpdates: ['superseded update'] });
  await h.emit('agent_start');
  h.update(agent, 'superseded update', earlier);
  earlier.status = 'completed';
  h.finish(agent, earlier);
  earlier.replaced = true;
  await h.toolBatch('resume returned while the new run is active');
  assert.deepEqual(h.sent, [], 'no superseded announcement reaches the parent');
  h.finish(agent, record('latest', { result: 'Current run completed' }));
  await h.toolBatch('current run completed');
  assert.deepEqual(announcements(h.nextModelMessages()), [completion('resumed', 'Current run completed')]);
  assert.equal(h.sent[0].message.display, false);
});

test('Task118: shutdown discards queued announcements and remains silent afterwards', async t => {
  const h = await host(t), running = record('running', { status: 'running' });
  await h.emit('agent_start');
  h.finish(record('pending'));
  h.update(running, 'pending update');
  await h.emit('session_shutdown');
  h.finish(record('shutdown-abort'));
  h.update(running, 'late update');
  h.notifications.sendWorkspaceNotice(running, 'late workspace notice');
  await h.emit('turn_end');
  await h.emit('agent_settled');
  await h.emit('agent_start');
  h.finish(record('after-shutdown'));
  await h.emit('turn_end');
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.nextModelMessages(), []);
});

test('Task118: authentic capture matches the committed npm identity and archive-integrity contract', () => {
  const installed = lock.packages['node_modules/@gotgenes/pi-subagents'];
  assert.deepEqual(capture.origin, {
    name: '@gotgenes/pi-subagents', version: installed.version,
    resolved: installed.resolved, integrity: installed.integrity,
  });
  const manifest = JSON.parse(capture.sources['package.json']);
  assert.equal(manifest.name, capture.origin.name);
  assert.equal(manifest.version, capture.origin.version);
});

test('Task118: image PREPARE is byte-idempotent and does not rewrite pristine package metadata or support files', t => {
  const root = fixture(t);
  patchPiSubagentsNotifications(root);
  const prepared = Object.fromEntries(Object.keys(capture.sources).map(path => [path, readFileSync(join(root, path))]));
  patchPiSubagentsNotifications(root);
  for (const [path, bytes] of Object.entries(prepared)) {
    assert.deepEqual(readFileSync(join(root, path)), bytes, 'exact prepared artifact contract on repeat');
    if (!['src/index.ts', 'src/observation/notification.ts', 'src/lifecycle/subagent.ts', 'src/ui/agent-widget.ts'].includes(path)) {
      assert.equal(bytes.toString(), capture.sources[path], 'untouched upstream artifact contract');
    }
  }
});

for (const [drift, path, diagnostic] of [
  ['name', 'package.json', /identity\/version/],
  ['version', 'package.json', /identity\/version/],
  ['manifest', 'package.json', /manifest digest changed/],
  ['malformed manifest', 'package.json', SyntaxError],
  ['index', 'src/index.ts', /source digest changed/],
  ['notification', 'src/observation/notification.ts', /source digest changed/],
  ['run', 'src/lifecycle/subagent.ts', /source digest changed/],
  ['widget', 'src/ui/agent-widget.ts', /source digest changed/],
  ['parent', 'src/lifecycle/parent-snapshot.ts', /source digest changed/],
  ['session', 'src/lifecycle/create-subagent-session.ts', /source digest changed/],
  ['prepared', 'src/observation/notification.ts', /source digest changed/],
  ['symlink', 'src/observation/notification.ts', /Unsafe subagents file/],
]) {
  test(`Task118: PREPARE rejects ${drift} drift without partially modifying the package`, t => {
    const root = fixture(t);
    if (drift === 'name' || drift === 'version') {
      const manifest = JSON.parse(capture.sources[path]);
      manifest[drift] = drift === 'name' ? 'unrelated-package' : '26.0.2';
      writeFileSync(join(root, path), JSON.stringify(manifest));
    } else if (drift === 'manifest') {
      writeFileSync(join(root, path), capture.sources[path] + '\n');
    } else if (drift === 'symlink') {
      const outside = join(root, 'untouched-notification.ts');
      writeFileSync(outside, capture.sources[path]);
      rmSync(join(root, path));
      symlinkSync(outside, join(root, path));
    } else {
      if (drift === 'prepared') patchPiSubagentsNotifications(root);
      writeFileSync(join(root, path), readFileSync(join(root, path), 'utf8') + '\n// unreviewed drift\n');
    }
    const before = Object.fromEntries(Object.keys(capture.sources).map(file => [file, readFileSync(join(root, file))]));
    assert.throws(() => patchPiSubagentsNotifications(root), diagnostic);
    for (const [file, bytes] of Object.entries(before)) {
      assert.deepEqual(readFileSync(join(root, file)), bytes, 'fail-closed no-partial-write artifact contract');
    }
  });
}
