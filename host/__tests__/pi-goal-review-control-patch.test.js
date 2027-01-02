import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CONTROL_CHANNEL, patchPiGoalDirectory } from '../../scripts/patch-pi-goal-review-control.mjs';
import { patchPiPlanModeDirectory } from '../../scripts/patch-pi-plan-mode-tool-policy.mjs';
import { controlledValidators } from '../__fixtures__/pi-todo-validator.mjs';

// Exercise exact registry captures, without reconstructing sources or installing dependencies.
const GOAL_FIXTURES = {
  '0.55.1': 'sha512-Bx+J9yk0gfb4+nis2FRvwYcMGBH10KN4HK9ebY/QhcU137LPGjrfqmy2lDse6Zm1qycTzZ4T+Jde/mzvPfH8EQ==',
  '0.55.5': 'sha512-rM3PzGFehFAF/6FD/JrN694G254uZqTaZIZwU8gtyPvBzoyTSGHwcBUKXfHbPGnoyBZ7BHdgD4LFlBJmzkd8nA==',
  '0.55.11': 'sha512-4AiswhBPxnEvozJypbanFBSlWORmemSXs9LVRiVBsEjZaCeUh/chDIdYbO1C3hmf2fpj00eXxQB7+TGLoxWibA==',
  '0.55.13': 'sha512-kJYjfI8mw+tOICtf8SoyXc9WCAUUDXRkoytgkMeLvep6nnUJ6HBKORzkHHNegXZXNs9XR0HgzN0NvvB4qwL6OQ==',
  '0.56.0': 'sha512-B3XriiKbiPYtMNzBnwECmvATf4VM5BN5eFdvJL6zBarMUej5RlGyYbMp7z2Qe39BUCWsfNr6cfqR6IuuPzt4eg==',
  '0.58.3': 'sha512-tKGqdNAVY8XoHQzdbvpzM5o4wpU+PD+9G9AHWYxEkAKfINX2/q9vF4G1IhaecJoZKAN1AG7hbHbqs4kprnPxUA==',
  '0.58.4': 'sha512-haDf/DPFR/XQBnWq5bhyijttOWIMkMUCSr6KIqkY8XUIiUNwf/TvuurOmSNqGXxrt6nuvXWCQ74hpjrsQrIN5w==',
};
const LATEST = '0.58.4';

function unpack(t, fixture, integrity) {
  const archive = fileURLToPath(new URL(`../__fixtures__/${fixture}`, import.meta.url));
  assert.equal(`sha512-${createHash('sha512').update(readFileSync(archive)).digest('base64')}`, integrity);
  const root = mkdtempSync(join(tmpdir(), 'pi-goal-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('tar', ['-xzf', archive, '-C', root, '--strip-components=1']);
  return root;
}

function unpackGoal(t, version) {
  return unpack(t, `narumitw-pi-goal-${version}.tgz`, GOAL_FIXTURES[version]);
}

function prepareGoal(t, version) {
  const root = unpackGoal(t, version);
  patchPiGoalDirectory(version, root);
  return root;
}

function snapshot(root) {
  return Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => {
      const file = join(entry.parentPath, entry.name);
      return [file.slice(root.length + 1), readFileSync(file)];
    }));
}

// Node loads the actual TypeScript fixture files. Only Pi/TUI boundary APIs
// are substituted; workflow scheduling and tool handlers run from the capture.
const PI_STUBS = `
export const DEFAULT_MAX_BYTES = 50_000;
export const DEFAULT_MAX_LINES = 2_000;
export const defineMenu = (definition) => definition;
export const defineTool = (definition) => definition;
export const getMarkdownTheme = () => ({});
export const isContextOverflow = (message) => message.errorMessage === 'input exceeds the context window';
export const isRetryableAssistantError = (message) => message.errorMessage === '503 Service Unavailable';
export const runMenu = async () => ({ kind: "cancel" });
export const stripTerminalSequences = (value) => value;
// Fixture inputs contain no terminal controls; UI sanitation is an
// external boundary, not the workflow ownership behavior under test.
export const sanitizeTerminalText = (value) => value;
export const truncateHead = (content) => ({ content, truncated: false });
export const truncateToWidth = (value) => value;
export const visibleWidth = (value) => value.length;
// The separate SDK tests exercise both real RPIV renderers. Only the pre-existing
// queue ownership scenario substitutes the UI decision here.
export async function askCommandQuestion(_pi, ctx, question) {
  const answer = await ctx.ui.select(question.question, question.options.map(option => option.label));
  return { details: { cancelled: !answer, answers: [{ questionIndex: 0, question: question.question, kind: 'option', answer }] } };
}
export const sanitizeTerminalDocument = (value) => value;
export const hardWrapTerminalDocument = (value) => value.split('\\n');
export const getKeybindings = () => ({ getResolvedBindings: () => ({}) });
export const matchesKey = () => false;
export const isKeyRelease = () => false;
export const isKeyRepeat = () => false;
export const withFileMutationQueue = async (_path, operation) => operation();
export class Markdown {}
export class EditorStatusWidget {}
`;

async function loadFixture(t, root, entry) {
  const prefix = pathToFileURL(`${root}/`).href;
  const stubs = `${PI_STUBS}\nexport const getAgentDir = () => ${JSON.stringify(root)};`;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!context.parentURL?.startsWith(prefix)) return nextResolve(specifier, context);
      if (specifier === '@juicesharp/rpiv-ask-user-question' || /^@(?:earendil-works\/pi-(?:ai|coding-agent|tui)|narumitw\/pi-tui-kit(?:\/[^/]+)?)$/.test(specifier)) {
        return { url: `data:text/javascript,${encodeURIComponent(stubs)}`, shortCircuit: true };
      }
      if (specifier === 'typebox') {
        const require = createRequire(import.meta.url);
        const candidates = require.resolve.paths('typebox');
        const path = require.resolve('typebox', { paths: [...candidates, '/opt/codeflare/npm-tools'] });
        return nextResolve(pathToFileURL(path).href, context);
      }
      return nextResolve(specifier.startsWith('.') && specifier.endsWith('.js')
        ? specifier.replace(/\.js$/, '.ts') : specifier, context);
    },
  });
  // Some commands import their UI modules only when invoked.
  t.after(() => hooks.deregister());
  return import(new URL(entry, prefix));
}

function createExtensionHarness() {
  const commands = new Map();
  const lifecycle = new Map();
  const eventListeners = new Map();
  const notifications = [];
  const statuses = new Map();
  const entries = [];
  const messages = [];
  const aborts = [];
  const tools = [
    { name: 'read', description: 'Read files', sourceInfo: { source: 'builtin' } },
    { name: 'bash', description: 'Run bounded commands', sourceInfo: { source: 'builtin' } },
    { name: 'edit', description: 'Edit files', sourceInfo: { source: 'builtin' } },
  ];
  let activeTools = [];
  let thinkingLevel = 'medium';
  const sessionManager = {
    getBranch: () => entries,
    getEntries: () => entries,
  };
  const ui = new Proxy({
    notify: (message, level) => notifications.push({ message, level }),
    setStatus: (key, text) => { if (text === undefined) statuses.delete(key); else statuses.set(key, text); },
  }, { get: (target, property) => target[property] ?? (() => undefined) });
  const api = new Proxy({
    events: {
      on(channel, listener) {
        const listeners = eventListeners.get(channel) ?? [];
        listeners.push(listener);
        eventListeners.set(channel, listeners);
        return () => eventListeners.set(channel, listeners.filter((candidate) => candidate !== listener));
      },
      emit(channel, payload) {
        return Promise.all((eventListeners.get(channel) ?? []).map((listener) => listener(payload)));
      },
    },
    registerCommand: (name, definition) => commands.set(name, definition),
    registerTool: (definition) => {
      tools.push({
        ...definition,
        sourceInfo: { source: 'extension', path: 'pinned-fixture' },
      });
      activeTools.push(definition.name);
    },
    registerFlag: () => undefined,
    getFlag: () => false,
    on(name, listener) {
      const listeners = lifecycle.get(name) ?? [];
      listeners.push(listener);
      lifecycle.set(name, listeners);
    },
    appendEntry(customType, data) {
      // Session persistence snapshots values; later runtime mutation must not
      // rewrite the previously persisted branch in this behavioral harness.
      entries.push({ type: 'custom', customType, data: structuredClone(data) });
    },
    sendUserMessage: async (content, options) => { messages.push({ content, options }); },
    sendMessage: (message, options) => {
      if (options?.triggerTurn) messages.push({ content: message.content, custom: { ...message, role: 'custom' }, options });
      else entries.push({ type: 'custom_message', ...message });
    },
    getAllTools: () => [...tools],
    getActiveTools: () => [...activeTools],
    setActiveTools: (tools) => { activeTools = [...tools]; },
    getThinkingLevel: () => thinkingLevel,
    setThinkingLevel: (level) => { thinkingLevel = level; },
  }, { get: (target, property) => target[property] ?? (() => undefined) });
  const ctx = {
    cwd: process.cwd(),
    hasUI: true,
    mode: 'interactive',
    sessionManager,
    ui,
    isIdle: () => true,
    abort: () => aborts.push(Date.now()),
    hasPendingMessages: () => false,
  };
  return {
    aborts,
    activeTools: () => activeTools,
    api,
    commands,
    ctx,
    emit: (channel, payload) => api.events.emit(channel, payload),
    entries,
    messages,
    notifications,
    statuses,
    tools,
    dispatch: async (name, event = {}) => {
      let result;
      for (const listener of lifecycle.get(name) ?? []) result = await listener(event, ctx) ?? result;
      return result;
    },
    startSession: async () => {
      for (const listener of lifecycle.get('session_start') ?? []) await listener({}, ctx);
    },
    runContext: async (messages = []) => {
      let event = { messages: structuredClone(messages) };
      for (const listener of lifecycle.get('context') ?? []) {
        event = await listener(event, ctx) ?? event;
      }
      return event;
    },
  };
}

// Behavioral driver uses only registered commands/tools, lifecycle events,
// persisted session state and delivered prompts, never runtime internals.
async function createStallScenario(t, version, limits = {}, preferences = {}, startImmediately = true, observe = () => {}) {
  const root = prepareGoal(t, version);
  const settingsPath = join(root, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify({ ...preferences, toolVisibility: 'after-first-goal', continuationLimits: {
    automaticTurns: null, noProgressTurns: null, minIntervalMs: 0, ...limits,
  } }));
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const { default: extension } = await loadFixture(t, root, manifest.pi.extensions[0]);
  const harness = createExtensionHarness();
  observe(harness);
  extension(harness.api, { settingsPath });
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
  t.after(async () => {
    await harness.dispatch('session_shutdown');
    t.mock.timers.reset();
  });
  await harness.startSession();
  const state = () => harness.entries.filter(entry => entry.customType === 'goal-state').at(-1)?.data.goal;
  const tool = name => {
    const definition = harness.tools.find(candidate => candidate.name === name);
    assert.ok(definition, `${name} is registered`);
    return definition;
  };
  const report = (stateValue, evidence = 'Completed objective fixture preparation; inspected the resulting artifact.', goalId = state()?.id) =>
    tool('goal_progress').execute('progress', { goal_id: goalId, state: stateValue, evidence }, undefined, undefined, harness.ctx);
  const begin = async (input = harness.messages.shift()) => {
    const message = typeof input === 'object' ? input.custom : undefined;
    const prompt = typeof input === 'string' ? input : input?.content;
    assert.equal(typeof prompt, 'string', 'a queued Goal prompt is delivered');
    const trigger = message ? { messageType: 'custom', message } : { messageType: 'user', prompt };
    const aborts = harness.aborts.length;
    await harness.dispatch('before_agent_start', { ...trigger, systemPrompt: '' });
    // The prepared Pi SDK cancels a rejected reminder before agent_start.
    if (message?.customType === 'codeflare-goal-reminder' && message.details && harness.aborts.length !== aborts) return;
    await harness.dispatch('agent_start');
    if (message) await harness.dispatch('message_start', { message });
    // Native continuation admission occurs at Pi’s pre-provider context boundary.
    if (message?.customType === 'codeflare-goal-reminder' && message.details) await harness.runContext([message]);
  };
  const finish = async (text = 'External result is not available yet.', turns = 1, errorMessage, settle = true) => {
    const message = { role: 'assistant', content: [{ type: 'text', text }],
      stopReason: errorMessage ? 'error' : 'stop', ...(errorMessage ? { errorMessage } : {}) };
    for (let index = 0; index < turns; index++) await harness.dispatch('turn_end', { message, toolResults: [] });
    await harness.dispatch('agent_end', { messages: [message] });
    if (settle) await harness.dispatch('agent_settled');
  };
  const next = async () => {
    assert.equal(harness.messages.length, 0, 'no continuation arrives early');
    t.mock.timers.tick(179_999);
    assert.equal(harness.messages.length, 0, 'automatic attempts are at least three minutes apart');
    t.mock.timers.tick(1);
    await begin();
  };
  const start = () => harness.commands.get('goal').handler('Finish the complete approved objective', harness.ctx);
  if (startImmediately) await start();
  return { harness, state, tool, report, begin, finish, next, start };
}

function pendingValidation(t, sessionManager, { actionable = false } = {}) {
  const gates = globalThis[Symbol.for('codeflare.pi.validatorGate')] ??= new WeakMap();
  let pending = true;
  let held;
  gates.set(sessionManager, {
    pending: () => pending,
    waiting: () => !!held,
    hold(id) {
      if (actionable) return false;
      held = id;
      return true;
    },
  });
  t.after(() => gates.delete(sessionManager));
  return { heldGoal: () => held, release() { pending = false; held = undefined; } };
}

async function standaloneCompletion(s, goalId = s.state().id, summary = 'Verified all acceptance criteria') {
  const { harness } = s;
  const call = { type: 'toolCall', id: `complete-${harness.entries.length}`, name: 'goal_complete', arguments: { goal_id: goalId, summary } };
  const message = { role: 'assistant', content: [call], stopReason: 'toolUse' };
  harness.entries.push({ type: 'message', message });
  const guard = await harness.dispatch('tool_call', { toolName: call.name, toolCallId: call.id, input: call.arguments });
  assert.notEqual(guard?.block, true, guard?.reason);
  const result = await s.tool(call.name).execute(call.id, call.arguments, undefined, undefined, harness.ctx);
  const receipt = { role: 'toolResult', toolCallId: call.id, toolName: call.name, ...result };
  harness.entries.push({ type: 'message', message: receipt });
  await harness.dispatch('turn_end', { message, toolResults: [receipt] });
  if (result.terminate) {
    await harness.dispatch('agent_end', { messages: [message, receipt] });
    await harness.dispatch('agent_settled');
  }
  return result;
}

it('REQ-AGENT-344 AC5: a final validation wait ends the turn without announcing or completing Goal', async t => {
  const s = await createStallScenario(t, LATEST);
  await s.begin();
  const id = s.state().id;
  const gate = pendingValidation(t, s.harness.ctx.sessionManager);
  const result = await standaloneCompletion(s);
  assert.equal(result.terminate, true, 'waiting must not request another model reply');
  assert.equal(s.state()?.status, 'active', 'a deferred completion must not clear Goal');
  assert.equal(gate.heldGoal(), id);
  assert.ok(!s.harness.notifications.some(({ message }) => message.startsWith('Goal complete:')));
  const { workflowResultRenderer } = await import('../../image/pi-web/codeflare-chrome/browser/status-bars.js');
  const renderer = workflowResultRenderer(String.raw).resolve('goal_complete');
  assert.doesNotMatch(renderer.render({ entry: { status: 'success', resultText: result.content[0].text } }), /Goal complete|Goal blocked/);
  t.mock.timers.tick(3_600_000);
  assert.deepEqual(s.harness.messages, [], 'no automatic reminder during validation');
  gate.release();
  t.mock.timers.tick(180_000);
  assert.deepEqual(s.harness.messages, [], 'only Validator delivers the final wake');
  assert.equal(s.state().id, id, 'acceptance alone cannot complete Goal');
  await s.begin('Check the final verdict');
  assert.match((await standaloneCompletion(s)).content[0].text, /^Goal complete:/);
});

// Run the actual Validator gate, cancellation and notification handlers alongside
// the prepared native Goal. Only RPIV commit and the background verdict are controlled.
async function validationScenario(t) {
  const file = new URL('../../preseed/agents/pi/extensions/todo-validator/index.ts', import.meta.url);
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL === file.href && specifier.endsWith('/rpiv-todo/completion.ts')) {
        const source = 'export function registerTodoCompletionGuard(manager, guard) { manager.admit = guard; return () => delete manager.admit; }';
        return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  const { default: validator } = await import(file.href);
  const cwd = mkdtempSync(join(tmpdir(), 'pi-goal-proof-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  let agents;
  const s = await createStallScenario(t, LATEST, {}, {}, true, harness => {
    const manager = harness.ctx.sessionManager;
    manager.getHeader = () => ({});
    manager.getEntry = id => harness.entries.find(entry => entry.id === id);
    Object.assign(harness.ctx, { cwd, model: { provider: 'offline', id: 'current-model' }, thinkingLevel: 'medium' });
    agents = controlledValidators(t, harness.api.events, manager);
    validator(harness.api);
  });
  const { harness } = s;
  const control = command => harness.commands.get('validator').handler(command, harness.ctx);
  await control('resume');
  assert.equal(harness.messages.pop()?.custom.customType, 'codeflare:validator-state');
  await s.begin();
  const criterion = { id: 'A1', requirement: 'Show the outcome', edges: ['Events hidden'], check: 'check history' };
  await harness.dispatch('input', { source: 'interactive', text: criterion.requirement });
  const message = { role: 'user', content: criterion.requirement };
  harness.entries.push({ type: 'message', id: 'request', message });
  await harness.dispatch('message_end', { message });
  const before = { id: 1, status: 'in_progress', subject: criterion.requirement,
    metadata: { validation: { files: ['history.txt'], criteria: [criterion] } } };
  const after = { ...before, status: 'completed' };
  const publish = task => harness.entries.push({ type: 'custom', id: task.status, customType: 'rpiv-todo-state',
    data: { tasks: [task], nextId: 2, action: 'update' } });
  publish(before);
  await harness.dispatch('tool_result', { toolName: 'todo' });
  writeFileSync(join(cwd, 'history.txt'), 'Goal complete');
  await harness.dispatch('tool_result', { toolName: 'bash', toolCallId: 'proof', input: { command: criterion.check },
    content: [{ type: 'text', text: 'Outcome visible' }] });
  const admission = harness.ctx.sessionManager.admit({ toolCallId: 'commit', before, after });
  assert.equal(admission.allow, true, admission.reason);
  publish(after);
  admission.onCommitted(() => { publish({ ...before, status: 'pending' }); return true; });
  assert.equal((await standaloneCompletion(s)).terminate, true);
  assert.equal(s.state()?.status, 'active');
  return { ...s, control, async settle(outcome) {
    if (outcome === 'reject') await agents.verdict(0, 'DRIFT', 'Outcome is missing.');
    else if (outcome === 'unverified') agents.requests[0].finish('invalid response');
    else await agents.verdict(0, 'ALIGNED');
    await harness.dispatch('agent_settled');
    t.mock.timers.tick(3_600_000);
  } };
}

for (const outcome of ['accept', 'reject', 'unverified', 'pause', 'clear', 'disable', 'abort']) {
  it(`REQ-AGENT-341 AC7: Validator releases only a live final Goal wait (${outcome})`, async t => {
    const s = await validationScenario(t);
    const { harness } = s;
    if (outcome === 'abort') await harness.dispatch('agent_settled', { aborted: true });
    if (outcome === 'disable') {
      await s.control('pause');
      assert.equal(harness.messages.pop()?.custom.customType, 'codeflare:validator-state');
    }
    if (outcome === 'pause' || outcome === 'clear') await harness.commands.get('goal').handler(outcome, harness.ctx);
    await s.settle(outcome);
    if (!['accept', 'reject', 'unverified'].includes(outcome)) {
      assert.deepEqual(harness.messages, []);
      return;
    }
    assert.equal(s.state().status, 'active');
    assert.equal(harness.messages.length, 1);
    const [wake] = harness.messages;
    assert.equal(wake.custom.display, false);
    assert.equal(wake.custom.customType, 'codeflare:validation-result');
    assert.match(wake.content, outcome === 'accept' ? /passed/ : outcome === 'reject' ? /#1 reopened/ : /#1 unverified/);
    await s.begin();
    const result = await standaloneCompletion(s);
    if (outcome === 'accept') assert.match(result.content[0].text, /^Goal complete:/);
    else {
      assert.notEqual(result.terminate, true);
      assert.equal(s.state().status, 'active');
    }
  });
}

it('REQ-AGENT-294/341: waiting for validation preserves four stalls without a timed retry', async t => {
  const s = await createStallScenario(t, LATEST);
  await s.begin();
  await s.finish();
  for (let i = 0; i < 4; i++) { await s.next(); await s.finish(); }
  await s.next();
  const gate = pendingValidation(t, s.harness.ctx.sessionManager);
  await standaloneCompletion(s);
  assert.equal(s.state()?.status, 'active');
  assert.equal(s.state().stalledRuns, 4);
  t.mock.timers.tick(3_600_000);
  assert.deepEqual(s.harness.messages, []);
  gate.release();
  await s.begin('Check the verdict');
  await s.finish();
  await s.next();
  await s.finish();
  assert.equal(s.state().status, 'blocked', 'the next real stall still counts');
});

it('REQ-AGENT-344 AC5: pending validation prevents success but leaves actionable work and reminders live', async t => {
  const s = await createStallScenario(t, LATEST);
  await s.begin();
  const gate = pendingValidation(t, s.harness.ctx.sessionManager, { actionable: true });
  const result = await standaloneCompletion(s);
  assert.notEqual(result.terminate, true);
  assert.match(result.content[0].text, /validation/i);
  assert.equal(gate.heldGoal(), undefined);
  assert.equal(s.state().status, 'active');
  await s.finish();
  await s.next();
  gate.release();
  assert.match((await standaloneCompletion(s)).content[0].text, /^Goal complete:/);
});

it('REQ-AGENT-293 AC6: stale IDs, invalid summaries and lost workflow ownership never claim a validation wait', async t => {
  const s = await createStallScenario(t, LATEST);
  await s.begin();
  const manager = s.harness.ctx.sessionManager;
  const gate = pendingValidation(t, manager);
  const id = s.state().id;
  for (const [goalId, summary] of [['stale', 'Verified'], [id, ' ']]) {
    assert.match((await standaloneCompletion(s, goalId, summary)).content[0].text, /rejected/);
    assert.equal(gate.heldGoal(), undefined);
  }
  await s.harness.commands.get('goal').handler('pause', s.harness.ctx);
  const result = await s.tool('goal_complete').execute('late', { goal_id: id, summary: 'Done' }, undefined, undefined, s.harness.ctx);
  assert.match(result.content[0].text, /rejected/);
  assert.equal(gate.heldGoal(), undefined);
});

it('REQ-AGENT-293 AC6: an ordinary turn cannot hold or complete a Goal activated mid-turn', async t => {
  const s = await createStallScenario(t, LATEST, {}, {}, false);
  await s.begin('Ordinary turn already in progress');
  s.harness.ctx.isIdle = () => false;
  await s.start();
  const gate = pendingValidation(t, s.harness.ctx.sessionManager);
  const result = await standaloneCompletion(s);
  assert.notEqual(result.terminate, true);
  assert.equal(gate.heldGoal(), undefined);
  assert.equal(s.state().status, 'active');
  s.harness.ctx.isIdle = () => true;
  await s.finish();
  await s.begin();
  assert.equal((await standaloneCompletion(s)).terminate, true);
  assert.equal(gate.heldGoal(), s.state().id);
});

it('REQ-AGENT-341 AC7: completion during a budget wrap-up cannot spend another turn waiting for validation', async t => {
  const root = prepareGoal(t, LATEST);
  const { GoalRuntime } = await loadFixture(t, root, './src/runtime.ts');
  const { registerGoalTools } = await loadFixture(t, root, './src/tools.ts');
  const harness = createExtensionHarness();
  const runtime = new GoalRuntime(harness.api);
  runtime.bindWorkflowSession(harness.ctx.sessionManager);
  runtime.activeGoal = { id: 'budget', text: 'Complete approved objective', status: 'budget_limited',
    iteration: 1, tokensUsed: 10, tokenBudget: 10, startedAt: Date.now(), updatedAt: Date.now(),
    timeUsedSeconds: 0, baselineTokens: 0, automaticModelTurns: 1, toolFreeRepeatCount: 0 };
  runtime.budgetWrapUp = { goalId: 'budget', delivered: true };
  registerGoalTools(harness.api, runtime);
  const gate = pendingValidation(t, harness.ctx.sessionManager);
  const complete = harness.tools.find(tool => tool.name === 'goal_complete');
  const result = await complete.execute('wrap', { goal_id: 'budget', summary: 'Verified' }, undefined, undefined, harness.ctx);
  assert.match(result.content[0].text, /rejected.*validation/i);
  assert.equal(result.terminate, true);
  assert.equal(runtime.activeGoal.status, 'budget_limited');
  assert.equal(gate.heldGoal(), undefined);
});

it('REQ-AGENT-344 AC6: a verdict arriving before agent_end cannot turn a validation wait into a fifth stall', async t => {
  const s = await createStallScenario(t, LATEST);
  await s.begin();
  await s.finish();
  for (let i = 0; i < 4; i++) { await s.next(); await s.finish(); }
  await s.next();
  const gate = pendingValidation(t, s.harness.ctx.sessionManager);
  s.harness.api.on('turn_end', () => gate.release());
  assert.equal((await standaloneCompletion(s)).terminate, true);
  t.mock.timers.tick(3_600_000);
  assert.equal(s.state().status, 'active');
  assert.equal(s.state().stalledRuns, 4);
  assert.deepEqual(s.harness.messages, []);
});

it('REQ-AGENT-299/341: pausing during a final wait survives validation release and settlement', async t => {
  const s = await createStallScenario(t, LATEST);
  await s.begin();
  const gate = pendingValidation(t, s.harness.ctx.sessionManager);
  await standaloneCompletion(s);
  await s.harness.commands.get('goal').handler('pause', s.harness.ctx);
  gate.release();
  await s.harness.dispatch('agent_settled');
  t.mock.timers.tick(3_600_000);
  assert.equal(s.state()?.status, 'paused');
  assert.deepEqual(s.harness.messages, []);
});

it('REQ-AGENT-343: only confirmed terminal Goal results show the outcome without a disclosure', async t => {
  const { workflowResultRenderer } = await import('../../image/pi-web/codeflare-chrome/browser/status-bars.js');
  const contribution = workflowResultRenderer(String.raw);
  const fallback = { placement: 'activity' };
  assert.equal(contribution.resolve('goal_progress', () => fallback), fallback);
  const s = await createStallScenario(t, LATEST);
  await s.begin();
  const summary = 'All three reviewers used the intended checkout.\nVerified with a nested repository.';
  const complete = goal_id => s.tool('goal_complete').execute('finish', { goal_id, summary }, undefined, undefined, s.harness.ctx);
  const rejected = await complete('stale');
  const accepted = await complete(s.state().id);
  assert.equal(accepted.terminate, true);
  const renderer = contribution.resolve('goal_complete', () => fallback);
  assert.equal(renderer.placement, 'standalone');
  const render = (result, status = 'success') => renderer.render({ entry: {
    status, args: { summary: 'Unconfirmed' }, resultText: result.content[0].text,
  } });
  const silent = render(rejected);
  assert.doesNotMatch(silent, /Events|<summary|<slot/);
  assert.doesNotMatch(silent, /Unconfirmed|Goal complete|Goal blocked/);
  for (const status of ['pending', 'running', 'error']) assert.equal(render(accepted, status), silent);
  assert.ok(render(accepted).includes(summary));
  assert.doesNotMatch(render(accepted), /Unconfirmed/);
  assert.equal(renderer.render({ entry: { status: 'success', resultText: 'Goal blocked: not a completion' } }), silent);
});

it('REQ-AGENT-293/294: reports only canonical Goal workflow state', async t => {
  const reports = [];
  const s = await createStallScenario(t, LATEST, {}, {}, false, harness =>
    harness.api.events.on('codeflare:workflow:goal', report => reports.push(report)));
  const { harness } = s;
  const expectState = state => assert.deepEqual(reports.at(-1), { session: harness.ctx.sessionManager, state });
  expectState('none');
  await s.start();
  expectState('active');
  const activeBranch = structuredClone(harness.entries);
  await harness.commands.get('goal').handler('pause', harness.ctx);
  expectState('resumable');
  await harness.dispatch('session_shutdown', { reason: 'reload' });
  reports.length = 0;
  await harness.dispatch('session_start', { reason: 'reload' });
  expectState('resumable');
  await harness.commands.get('goal').handler('resume', harness.ctx);
  expectState('active');
  // Run the first manual turn plus five automatic stalls.
  harness.messages.splice(0, harness.messages.length - 1);
  await s.begin();
  await s.report('advanced');
  await s.finish();
  for (let index = 0; index < 5; index++) {
    await s.next();
    await s.finish(`Stalled task item ${index}`);
  }
  assert.equal(s.state().status, 'blocked');
  expectState('resumable');
  await harness.commands.get('goal').handler('resume', harness.ctx);
  await s.begin();
  const result = await s.tool('goal_complete').execute('complete', {
    goal_id: s.state().id, summary: 'Verified all requirements',
  }, undefined, undefined, harness.ctx);
  assert.equal(result.terminate, true);
  expectState('none');
  harness.ctx.sessionManager.getBranch = () => activeBranch;
  await harness.dispatch('session_tree', { newLeafId: 'earlier-branch' });
  expectState('active');
});

it('REQ-AGENT-317 AC2: saved queues stay inactive until a new explicit Goal objective', async t => {
  const states = [];
  const s = await createStallScenario(t, LATEST, {}, { experimental: { goals: true } }, true, harness =>
    harness.api.events.on('codeflare:workflow:goal', report => states.push(report.state)));
  const { harness } = s;
  await s.begin();
  await s.finish();
  await harness.dispatch('session_shutdown', { reason: 'reload' });
  const saved = structuredClone(s.state());
  harness.entries.push({ type: 'custom', customType: 'goal-state', data: { goal: saved, queue: [saved] } });
  await harness.dispatch('session_start', { reason: 'reload' });
  t.mock.timers.tick(600_000);
  assert.equal(states.at(-1), 'none');
  assert.deepEqual(harness.messages, []);
  assert.equal(harness.statuses.has('goal'), false);
  await harness.commands.get('goal').handler('add docs', harness.ctx);
  assert.equal(states.at(-1), 'active');
  assert.equal(s.state().text, 'add docs');
  assert.notEqual(s.state().id, saved.id);
  assert.equal(harness.messages.length, 1);
  assert.equal(harness.messages[0].custom.display, false);
  assert.match(harness.messages[0].content, /add docs/);
  assert.ok(!harness.messages[0].content.includes(saved.text));
});

it('REQ-OPS-025 AC6: Goal 0.56.0 rejects a prepared 0.55 runtime before writing', t => {
  const root = unpackGoal(t, '0.56.0');
  const previous = prepareGoal(t, '0.55.13');
  writeFileSync(join(root, 'src/runtime.ts'), readFileSync(join(previous, 'src/runtime.ts')));
  const before = snapshot(root);
  assert.throws(() => patchPiGoalDirectory('0.56.0', root), /source digest changed: src\/runtime\.ts/);
  assert.deepEqual(snapshot(root), before);
});

it('REQ-OPS-025 AC6: the locked Goal matches the reviewed behavior fixture', () => {
  const lock = JSON.parse(readFileSync(new URL('../../preseed/agents/pi/package-lock.json', import.meta.url)));
  const candidate = lock.packages['node_modules/@narumitw/pi-goal'];
  assert.equal(candidate.version, LATEST);
  if (process.env.GOAL_CANDIDATE !== undefined) assert.equal(candidate.version, process.env.GOAL_CANDIDATE);
  assert.equal(candidate.integrity, GOAL_FIXTURES[candidate.version]);
});

it('REQ-AGENT-293/299: a failed hidden edit restores its Goal but cannot undo a review pause', async t => {
  const s = await createStallScenario(t, LATEST);
  await s.begin();
  await s.finish();
  const { harness } = s;
  const original = s.state();
  const edit = () => harness.commands.get('goal').handler('edit Revised objective', harness.ctx);
  const send = harness.api.sendMessage;
  let delivery;
  harness.api.sendMessage = (message, options) => {
    if (!options?.triggerTurn) return send(message, options);
    delivery = message;
    throw new Error('edit refused');
  };
  await edit();
  assert.equal(delivery.customType, 'codeflare-goal-prompt');
  assert.equal(delivery.display, false);
  assert.match(delivery.content, /Revised objective/);
  assert.equal(s.state().id, original.id);
  assert.equal(s.state().text, original.text);
  assert.equal(s.state().status, 'active');
  assert.ok(harness.notifications.some(({ message }) => message.includes('edit refused')));

  const pending = Promise.withResolvers();
  harness.api.sendMessage = (message, options) => options?.triggerTurn ? pending.promise : send(message, options);
  const editing = edit();
  const editedId = s.state().id;
  assert.notEqual(editedId, original.id);
  let response;
  await harness.emit(CONTROL_CHANNEL, { action: 'pause', goalId: editedId, respond: value => { response = value; } });
  assert.equal(response.ok, true);
  pending.reject(new Error('late refusal'));
  await editing;
  assert.equal(s.state().id, editedId);
  assert.equal(s.state().text, 'Revised objective');
  assert.equal(s.state().status, 'paused');
  assert.equal(harness.aborts.length, 0);
  assert.ok(!harness.notifications.some(({ message }) => message.includes('late refusal')));
  assert.deepEqual(harness.messages, []);
});

it('REQ-AGENT-293: explicit completion report consent preserves the native tool-free report', async t => {
  const s = await createStallScenario(t, LATEST, {}, { completionSummary: { enabled: true } });
  await s.begin();
  assert.equal((await standaloneCompletion(s)).terminate, true);
  assert.equal(s.harness.messages.length, 1);
  assert.equal(s.harness.messages[0].custom.customType, 'goal-summary');
  await s.begin();
  const result = await s.harness.dispatch('tool_call', { toolCallId: 'denied', toolName: 'bash' });
  assert.equal(result.block, true);
  assert.equal(result.terminate, true);
});

it('REQ-AGENT-293: completion does not start a separate paid report by default', async t => {
  const s = await createStallScenario(t, LATEST);
  await s.begin();
  const result = await standaloneCompletion(s);
  assert.match(result.content[0].text, /^Goal complete:/);
  assert.equal(result.terminate, true);
  t.mock.timers.tick(180_000);
  assert.deepEqual(s.harness.messages, []);
});

it('REQ-AGENT-299: matching text with a forged continuation ticket cannot start or enter context', async t => {
  const s = await createStallScenario(t, LATEST);
  await s.begin();
  await s.finish();
  t.mock.timers.tick(180_000);
  const reminder = s.harness.messages.shift();
  assert.equal(reminder.custom.customType, 'codeflare-goal-reminder');
  reminder.custom.details.iteration++;
  await s.begin(reminder);
  assert.equal(s.harness.aborts.length, 1);
  const context = await s.harness.runContext([reminder.custom]);
  assert.ok(!context.messages.some(message => message.content === reminder.content));
});

it('REQ-AGENT-299: an invalid queued ticket aborts before the provider, even without a new prompt boundary', async t => {
  const s = await createStallScenario(t, LATEST);
  await s.begin();
  await s.finish();
  t.mock.timers.tick(180_000);
  const { custom } = s.harness.messages.shift();
  custom.details.marker = 'invalid';
  await s.harness.dispatch('message_start', { message: custom });
  const context = await s.harness.runContext([custom]);
  assert.equal(s.harness.aborts.length, 1);
  assert.ok(!context.messages.some(message => message.content === custom.content));
});

it('REQ-AGENT-293: native mixed wait batches reject every sibling before execution', async t => {
  const s = await createStallScenario(t, LATEST);
  await s.begin();
  const calls = ['bash', 'goal_wait'].map(name => ({ type: 'toolCall', id: name, name }));
  s.harness.ctx.sessionManager.getLeafEntry = () => ({ type: 'message', message: { role: 'assistant', content: calls } });
  for (const call of calls) {
    const result = await s.harness.dispatch('tool_call', { toolCallId: call.id, toolName: call.name });
    assert.equal(result?.block, true);
    assert.match(result.reason, /entire batch was rejected/);
  }
});

for (const version of Object.keys(GOAL_FIXTURES)) {
  describe(`Goal ${version}`, () => {
    it('REQ-AGENT-111 / REQ-OPS-020: prepares the exact release and repeats byte-identically', t => {
      const root = prepareGoal(t, version);
      const prepared = snapshot(root);
      assert.deepEqual(JSON.parse(prepared['package.json']).pi.extensions, ['./src/index.ts']);
      patchPiGoalDirectory(version, root);
      assert.deepEqual(snapshot(root), prepared);
    });

    for (const prepared of [false, true]) {
      const phase = prepared ? 'prepared' : 'pristine';
      for (const [path, drift, diagnostic] of [
        ['package.json', manifest => ({ ...manifest, name: 'unreviewed' }), /identity mismatch/],
        ['package.json', manifest => ({ ...manifest, version: '0.0.0' }), /!= expected/],
        ['package.json', manifest => ({ ...manifest, pi: { extensions: ['./unknown.ts'] } }), /unsupported Pi extension entrypoint/],
        ...(version.startsWith('0.58.') ? [
          ['package.json', manifest => ({ ...manifest, imports: { '#summary-template': './README.md' } }), /summary template/],
          ['templates/summary.md', null, /source digest changed/],
        ] : []),
        ...['index', 'commands', 'goal', 'lifecycle', 'persistence', 'prompts', 'runtime', 'safety',
          'settings', 'tool-policy', 'tools', 'usage-limit-recovery', 'usage-reset',
          ...(version.startsWith('0.58.') ? ['completion-summary', 'continuation', 'markers', 'settings-ui', 'menu'] : []),
          ...(version !== '0.55.1' ? ['wait-renderer'] : []), 'command-registration', 'command'].map(name => [`src/${name}.ts`, null, /source digest changed/]),
      ]) {
        it(`rejects ${phase} ${path} drift (${diagnostic.source}) before any package write`, t => {
          const root = prepared ? prepareGoal(t, version) : unpackGoal(t, version);
          const pathOnDisk = join(root, path);
          const source = readFileSync(pathOnDisk, 'utf8');
          writeFileSync(pathOnDisk, drift ? JSON.stringify(drift(JSON.parse(source))) : `${source}\n// Unreviewed drift\n`);
          const before = snapshot(root);
          assert.throws(() => patchPiGoalDirectory(version, root), diagnostic);
          assert.deepEqual(snapshot(root), before);
        });
      }
    }

    // The Vibe-only artifact shipped with the 0.55 runtime, never the 0.56 layout.
    if (version.startsWith('0.55.')) it('REQ-AGENT-299: upgrades the exact Vibe-only runtime to the fresh prepared artifact', t => {
      const root = prepareGoal(t, version);
      const current = snapshot(root);
      const notice = '      try { ctx.ui.notify("Goal reminder fired", "info"); } catch { /* UI delivery must not retry the Goal. */ }';
      const previous = current['src/runtime.ts'].toString('utf8')
        .replace(/  \/\/ Observe native transitions after their persistence \/ settings commit\.\n  reportCodeflareWorkflowState\([\s\S]+?\n  }\n\n/, '')
        .replace(/  \/\/ Only Validator can wake[\s\S]*?(?=  canRecordGoalUsage\()/, '')
        .replace('    this.validationWaitGoalId = undefined;\n', '')
        .replace('      this.reportCodeflareWorkflowState(snapshot.status);\n', '')
        .replace(notice, `      if (ctx.mode === "rpc" && process.env.CODEFLARE_PI_WEB_DAEMON === "1") {\n  ${notice}\n      }`);
      // Verify the exact previously shipped artifact, not an approximation.
      assert.equal(createHash('sha256').update(previous).digest('hex'),
        '7743b727e007f3bfc7ad05bc55789062661058c5fe7536dceba4c5265ce5d26a');
      writeFileSync(join(root, 'src/runtime.ts'), previous);
      patchPiGoalDirectory(version, root);
      assert.deepEqual(snapshot(root), current);
    });

    it('REQ-AGENT-299: starting and resuming Goal deliver the full contract without echoing it in chat', async t => {
      const s = await createStallScenario(t, version);
      const initialId = s.state().id;
      for (const goalId of [initialId, undefined]) {
        if (goalId === undefined) {
          await s.harness.commands.get('goal').handler('pause', s.harness.ctx);
          await s.harness.commands.get('goal').handler('resume', s.harness.ctx);
          assert.notEqual(s.state().id, initialId, 'explicit resume rotates Goal identity');
        }
        const delivery = s.harness.messages.shift();
        assert.ok(delivery?.custom, 'the Goal contract is not submitted as user text');
        assert.equal(delivery.custom.display, false);
        assert.deepEqual(delivery.options, { triggerTurn: true, deliverAs: 'followUp' });
        assert.equal(s.harness.messages.length, 0, 'dispatches exactly one turn');
        assert.match(s.harness.statuses.get('goal'), /^goal - active/);
        await s.begin(delivery);
        const context = await s.harness.runContext([delivery.custom]);
        const prompt = context.messages.find(message => message.content === delivery.content)?.content;
        assert.ok(prompt, 'the generated contract reaches model context');
        assert.match(prompt, /Finish the complete approved objective/);
        assert.ok(prompt.includes(s.state().id));
        assert.match(prompt, /goal_complete/);
        assert.match(prompt, /goal_progress/);
        assert.doesNotMatch((await s.report('advanced')).content[0].text, /rejected/i);
        await s.finish();
      }
    });

    it('REQ-AGENT-299: altered and stale hidden Goal prompts do not start work or replace ordinary input', async t => {
      const s = await createStallScenario(t, version);
      const delivery = s.harness.messages.shift();
      assert.ok(delivery?.custom);
      const altered = { ...delivery.custom, content: `Altered ${delivery.content}` };
      let previousAborts = s.harness.aborts.length;
      await s.begin({ custom: altered, content: altered.content });
      assert.equal(s.harness.aborts.length, previousAborts + 1);
      await s.begin(delivery);
      assert.doesNotMatch((await s.report('advanced')).content[0].text, /rejected/i);
      await s.finish();
      await s.harness.commands.get('goal').handler('pause', s.harness.ctx);
      previousAborts = s.harness.aborts.length;
      await s.begin(delivery);
      assert.equal(s.harness.aborts.length, previousAborts + 1);
      assert.equal(s.state().status, 'paused');
      const user = { role: 'user', content: [{ type: 'text', text: 'Please show the pending work.' }] };
      await s.begin(user.content[0].text);
      const context = await s.harness.runContext([altered, delivery.custom, user]);
      assert.deepEqual(context.messages.filter(message => message.role === 'user'), [user]);
      assert.ok(!context.messages.some(message => [delivery.content, altered.content].includes(message.content)));
      assert.equal(s.harness.aborts.length, previousAborts + 1, 'ordinary input is not cancelled');
    });

    it('REQ-AGENT-294: an automatic reminder wakes Goal without a visible user message', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.report('advanced');
      await s.finish('Prepared the objective fixture.');
      t.mock.timers.tick(180_000);
      const reminder = s.harness.messages.shift();
      assert.ok(reminder?.custom, 'dispatch an extension message, not visible user input');
      assert.equal(reminder.custom.display, false);
      assert.equal(reminder.options.triggerTurn, true);
      await s.begin(reminder);
      const context = await s.harness.runContext([reminder.custom]);
      assert.ok(context.messages.some(message => message.content === reminder.content), 'Pi sends the hidden reminder to the model');
      const result = await s.report('advanced', 'Verified the completed objective artifact.');
      assert.doesNotMatch(result.content[0].text, /rejected/i);
    });

    for (const [mode, daemon, surface] of [['rpc', true, 'Vibe'], ['rpc', false, 'ordinary RPC'], ['tui', false, 'Code terminal']]) {
      it(`REQ-AGENT-299: ${surface} gets one fixed notice per dispatched automatic reminder`, async t => {
        const previous = process.env.CODEFLARE_PI_WEB_DAEMON;
        if (daemon) process.env.CODEFLARE_PI_WEB_DAEMON = '1';
        else delete process.env.CODEFLARE_PI_WEB_DAEMON;
        t.after(() => {
          if (previous === undefined) delete process.env.CODEFLARE_PI_WEB_DAEMON;
          else process.env.CODEFLARE_PI_WEB_DAEMON = previous;
        });
        const s = await createStallScenario(t, version);
        s.harness.ctx.mode = mode;
        const reminders = () => s.harness.notifications.filter(n => n.message.startsWith('Goal reminder'));
        await s.begin();
        await s.report('advanced');
        await s.finish();
        assert.deepEqual(reminders(), []);
        t.mock.timers.tick(179_999);
        assert.deepEqual(reminders(), []);
        t.mock.timers.tick(1);
        const notice = { message: 'Goal reminder fired', level: 'info' };
        assert.deepEqual(reminders(), [notice]);
        const first = s.harness.messages.shift();
        assert.equal(first?.custom?.display, false);
        await s.begin(first);
        await s.report('advanced');
        await s.finish();
        t.mock.timers.tick(180_000);
        assert.deepEqual(reminders(), [notice, notice]);
        await s.begin();
        await s.report('advanced');
        await s.finish();
        await s.harness.commands.get('goal').handler('pause', s.harness.ctx);
        t.mock.timers.tick(180_000);
        assert.deepEqual(reminders(), [notice, notice]);
      });
    }

    it('REQ-AGENT-294: a dispatched reminder cannot restart Goal after pause', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.report('advanced');
      await s.finish();
      t.mock.timers.tick(180_000);
      const reminder = s.harness.messages.shift();
      assert.ok(reminder?.custom);
      await s.harness.commands.get('goal').handler('pause', s.harness.ctx);
      const previousAborts = s.harness.aborts.length;
      await s.begin(reminder);
      assert.equal(s.harness.aborts.length, previousAborts + 1);
      assert.equal(s.state().status, 'paused');
      const unrelated = { role: 'custom', customType: 'external-notification', display: false, content: 'External task finished' };
      await s.begin({ custom: unrelated, content: unrelated.content });
      const context = await s.harness.runContext([unrelated, reminder.custom]);
      assert.ok(context.messages.some(message => message.content === unrelated.content));
      assert.ok(!context.messages.some(message => message.content === reminder.content), 'cancelled reminders cannot reach another run');
      assert.equal(s.harness.aborts.length, previousAborts + 1, 'an unrelated custom run is not cancelled');
    });

    it('REQ-AGENT-111/129/178: fifth paraphrased stalled automatic run blocks, cancels queued work and releases workflow', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.report('advanced');
      await s.finish('Prepared the objective fixture.');
      const blockedSignals = [];
      s.harness.api.events.on('codeflare:goal:stalled-blocked', signal => blockedSignals.push(signal));
      const paraphrases = ['Still awaiting upstream.', 'The external result has not arrived.',
        'No change at the service.', 'Waiting for the requested event.', 'The prerequisite remains unavailable.'];
      for (let index = 0; index < paraphrases.length; index++) {
        await s.next();
        // Several model/tool turns still make exactly one completed automatic run.
        await s.finish(paraphrases[index], 3);
        assert.equal(s.state().status, index === 4 ? 'blocked' : 'active');
        assert.equal(s.state().toolFreeRepeatCount, index + 1, 'upstream public progress counter projects verified stalled runs');
        assert.equal(blockedSignals.length, index === 4 ? 1 : 0);
        // Duplicate delivery of the same completion boundary is not another run.
        await s.harness.dispatch('agent_end', { messages: [{ role: 'assistant',
          content: [{ type: 'text', text: paraphrases[index] }], stopReason: 'stop' }] });
        assert.equal(s.state().status, index === 4 ? 'blocked' : 'active');
      }
      const message = { role: 'assistant', content: [{ type: 'text', text: 'Late duplicate end' }], stopReason: 'stop' };
      await s.harness.dispatch('agent_end', { messages: [message] });
      t.mock.timers.tick(3_600_000);
      await s.harness.dispatch('agent_settled');
      assert.equal(s.harness.messages.length, 0, 'blocked Goal never queues another automatic prompt');
      assert.deepEqual(blockedSignals, [undefined], 'duplicate boundaries do not resend the content-free signal');
      assert.equal((await s.harness.dispatch('tool_call', { toolName: 'read', input: {} }))?.block, true);
      // Intentional shared workflow protocol: another workflow can acquire after
      // terminal Goal cleanup, not merely after a compensating resume/clear.
      const attempt = { session: s.harness.ctx.sessionManager, group: 'agent-workflow', busy: false };
      await s.harness.emit('workflow:mutex:v1', attempt);
      assert.equal(attempt.busy, false);
      await s.harness.commands.get('goal').handler('resume', s.harness.ctx);
      assert.equal(s.state().status, 'active', 'terminal transition released workflow ownership for explicit resume');
    });

    it('REQ-AGENT-111/129: polling, failed tools, extraction and arbitrary notifications cannot reset the stall streak', async t => {
      const s = await createStallScenario(t, version, { noProgressTurns: 999, minIntervalMs: 1 });
      await s.begin();
      await s.report('advanced');
      await s.finish();
      for (let index = 0; index < 5; index++) {
        await s.next();
        for (const [toolName, isError] of [['bash', false], ['read', true], ['memory_capture', false]]) {
          await s.harness.dispatch('tool_call', { toolName, input: { command: 'poll external status' } });
          await s.harness.dispatch('tool_execution_end', { toolName, isError,
            result: { content: [{ type: 'text', text: isError ? 'Request failed' : 'No new result' }] } });
        }
        await s.harness.dispatch('input', { source: 'extension', text: `Status notification ${index}` });
        await s.harness.dispatch('context', { messages: [] });
        await s.finish(`Rephrased pending external status ${index}`);
        assert.equal(s.state().status, index === 4 ? 'blocked' : 'active');
      }
    });

    it('REQ-AGENT-111/129: evidenced advanced reports reset stalls and permit productive execution beyond old automatic defaults', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.report('advanced');
      await s.finish();
      for (let index = 0; index < 32; index++) {
        await s.next();
        if (index % 4 === 3) {
          const result = await s.report('advanced', `Completed objective item ${index}; artifact ${index} verified against its requirement.`);
          assert.doesNotMatch(result.content[0].text, /rejected/i);
          assert.equal(s.state().toolFreeRepeatCount, 0, 'evidenced advancement resets the public stall projection');
        }
        await s.finish(`Objective item ${index}`);
        assert.equal(s.state().status, 'active');
      }
      for (let index = 0; index < 5; index++) {
        await s.next();
        await s.finish(`Subsequent stall ${index}`);
        assert.equal(s.state().status, index === 4 ? 'blocked' : 'active');
      }
    });

    for (const errorMessage of ['503 service unavailable', 'input exceeds the context window']) {
    it(`REQ-AGENT-111/129: automatic recovery is paced and each completed error run counts once (${errorMessage})`, async t => {
      const s = await createStallScenario(t, version);
      let aborted = false;
      s.harness.ctx.abort = () => { aborted = true; };
      await s.begin();
      await s.report('advanced');
      await s.finish();
      for (let count = 1; count <= 5; count++) {
        await s.next();
        await s.finish('Retryable provider failure', 1, errorMessage, false);
        assert.equal(s.state().toolFreeRepeatCount, count);
        assert.equal(s.state().status, count === 5 ? 'blocked' : 'active');
        if (count === 5) break;
        aborted = false;
        if (errorMessage.includes('context window')) {
          await s.harness.dispatch('session_before_compact', { willRetry: true });
        }
        await s.harness.dispatch('agent_start'); // Pi retries without before_agent_start.
        assert.equal(aborted, true, 'early Pi-owned automatic recovery is aborted before provider work');
        const report = await s.report('advanced');
        assert.match(report.content[0].text, /rejected/, 'deferred recovery does not own a Goal run');
        await s.harness.dispatch('agent_end', { messages: [{ role: 'assistant', stopReason: 'aborted' }] });
        await s.harness.dispatch('agent_end', { messages: [{ role: 'assistant', stopReason: 'error', errorMessage }] });
        await s.harness.dispatch('agent_settled');
        assert.equal(s.state().status, 'active');
        assert.equal(s.state().toolFreeRepeatCount, count, 'aborted recovery and duplicate end do not count again');
        assert.equal(s.harness.messages.length, 0);
      }
      t.mock.timers.tick(3_600_000);
      await s.harness.dispatch('agent_settled');
      assert.equal(s.harness.messages.length, 0, 'terminal blocking cancels recovery delivery');
    });
    }

    it('REQ-AGENT-130 AC2: full preparation respects a configured interval above three minutes and blocks on the fifth attempt', async t => {
      const s = await createStallScenario(t, version, { minIntervalMs: 600_000 });
      await s.begin();
      await s.report('stalled', 'Required external artifact remains unavailable.');
      await s.finish();
      for (let count = 1; count <= 5; count++) {
        t.mock.timers.tick(599_999);
        assert.equal(s.harness.messages.length, 0, 'no delivery before the complete configured ten-minute interval');
        t.mock.timers.tick(1);
        await s.begin();
        await s.finish(`External artifact still unavailable at attempt ${count}.`);
        assert.equal(s.state().toolFreeRepeatCount, count);
        assert.equal(s.state().status, count === 5 ? 'blocked' : 'active');
      }
      t.mock.timers.tick(3_600_000);
      assert.equal(s.harness.messages.length, 0, 'blocking does not allow a sixth attempt');
    });

    it('REQ-AGENT-294 AC4: the idle interval starts at settlement, not agent end', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      s.harness.ctx.isIdle = () => false;
      await s.finish('Waiting for Pi post-turn work.', 1, undefined, false);
      t.mock.timers.tick(30 * 60_000);
      assert.equal(s.state().status, 'active');
      assert.equal(s.state().toolFreeRepeatCount, 0);
      assert.equal(s.harness.messages.length, 0);
      s.harness.ctx.isIdle = () => true;
      await s.harness.dispatch('agent_settled');
      await s.next();
    });

    it('REQ-AGENT-294 AC4: an ordinary turn restarts the full idle interval on settlement', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.finish();
      t.mock.timers.tick(179_999);
      s.harness.ctx.isIdle = () => false;
      await s.begin('Ordinary user follow-up');
      t.mock.timers.tick(30 * 60_000);
      assert.equal(s.state().status, 'active');
      assert.equal(s.state().toolFreeRepeatCount, 0);
      assert.equal(s.harness.messages.length, 0);
      assert.deepEqual(s.harness.aborts, []);
      await s.finish('Manual follow-up completed.', 1, undefined, false);
      s.harness.ctx.isIdle = () => true;
      await s.harness.dispatch('agent_settled');
      await s.next();
      await s.finish();
      assert.equal(s.state().toolFreeRepeatCount, 1);
    });

    for (const source of ['interactive', 'rpc']) {
      it(`REQ-AGENT-294 AC6: ${source} input clears a stalled streak even without progress`, async t => {
        const s = await createStallScenario(t, version);
        await s.begin();
        await s.finish();
        for (let index = 0; index < 3; index++) {
          await s.next();
          await s.finish();
        }
        assert.equal(s.state().toolFreeRepeatCount, 3);
        await s.harness.dispatch('input', { source, text: 'User follow-up' });
        assert.equal(s.state().toolFreeRepeatCount, 0);
        await s.begin('User follow-up');
        await s.finish();
        for (let count = 1; count <= 5; count++) {
          await s.next();
          await s.finish();
          assert.equal(s.state().toolFreeRepeatCount, count);
          assert.equal(s.state().status, count < 5 ? 'active' : 'blocked');
        }
      });
    }

    it('REQ-AGENT-294 AC2: elapsed time never aborts an automatic attempt in flight', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.finish();
      await s.next();
      s.harness.ctx.isIdle = () => false;
      t.mock.timers.tick(30 * 60_000);
      assert.equal(s.state().status, 'active');
      assert.equal(s.state().toolFreeRepeatCount, 0);
      assert.deepEqual(s.harness.aborts, []);
      s.harness.ctx.isIdle = () => true;
      await s.finish();
      assert.equal(s.state().toolFreeRepeatCount, 1);
    });

    it('REQ-AGENT-294 AC2: a queued Goal prompt takes over a custom-triggered run', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.finish();
      const message = { role: 'custom', customType: 'external-notification', content: 'External notification', display: true };
      s.harness.ctx.isIdle = () => false;
      await s.harness.dispatch('before_agent_start', { messageType: 'custom', message, systemPrompt: '' });
      await s.harness.dispatch('agent_start');
      await s.harness.dispatch('message_start', { message });
      if (version === LATEST) {
        s.harness.ctx.mode = 'rpc';
        s.harness.ctx.ui.select = async (_question, options) => options[0];
      } else s.harness.ctx.ui.confirm = async () => true;
      await s.harness.commands.get('goal').handler('Finish the replacement objective', s.harness.ctx);
      const queued = s.harness.messages.shift();
      assert.equal(queued?.options.deliverAs, 'followUp');
      assert.equal(queued.custom?.display, false, 'the queued Goal prompt stays hidden');
      await s.harness.dispatch('message_start', { message: queued.custom });
      const context = await s.harness.runContext([queued.custom]);
      assert.ok(context.messages.some(message => message.content === queued.content));
      const progress = await s.report('stalled');
      assert.doesNotMatch(progress.content[0].text, /rejected/i);
      assert.equal(s.state().toolFreeRepeatCount, 0, 'a queued manual Goal start is not automatic');
    });

    it('REQ-AGENT-111/129: restart and compaction retain stalls, while explicit resume starts a fresh epoch', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.report('advanced');
      await s.finish();
      for (let index = 0; index < 3; index++) {
        await s.next();
        await s.finish(`Stall before restoration ${index}`);
      }
      assert.equal(s.state().toolFreeRepeatCount, 3);
      const stalledSince = s.state().stalledSince;
      await s.harness.dispatch('session_before_compact', {});
      await s.harness.dispatch('session_compact', {});
      assert.equal(s.state().toolFreeRepeatCount, 3);
      assert.equal(s.state().stalledSince, stalledSince);
      await s.harness.dispatch('session_shutdown');
      await s.harness.startSession();
      assert.equal(s.state().toolFreeRepeatCount, 3);
      assert.equal(s.state().stalledSince, stalledSince);
      // Normal restoration preserves the existing count. Compaction may rearm
      // delivery but cannot introduce an unpaced or extra automatic attempt.
      await s.harness.dispatch('agent_settled');
      for (let index = 0; index < 2; index++) {
        await s.next();
        await s.finish(`Stall after restoration ${index}`);
        assert.equal(s.state().status, index === 1 ? 'blocked' : 'active');
      }
      const stoppedId = s.state().id;
      await s.harness.commands.get('goal').handler('resume', s.harness.ctx);
      assert.notEqual(s.state().id, stoppedId);
      await s.begin();
      assert.equal(s.state().status, 'active', 'owned resume resets the old epoch before enforcing its limits');
      assert.equal(s.state().toolFreeRepeatCount, 0);
      assert.equal(s.state().stalledSince, undefined);
      const resumed = await s.report('stalled', 'Explicitly retrying the unresolved external prerequisite.');
      assert.doesNotMatch(resumed.content[0].text, /rejected/);
      await s.report('advanced', 'Completed the first resumed objective item and verified its artifact.');
      await s.finish();
      for (let index = 0; index < 5; index++) {
        await s.next();
        await s.finish(`Fresh retry ${index}`);
        assert.equal(s.state().status, index === 4 ? 'blocked' : 'active');
      }
    });

    for (const stoppedStatus of ['paused', 'blocked']) {
      it(`REQ-AGENT-236 AC4: ${stoppedStatus} resume clears stalled history before pending delivery and lifecycle enforcement`, async t => {
        const s = await createStallScenario(t, version, { automaticTurns: 12 });
        await s.begin();
        await s.report('advanced');
        await s.finish();
        await s.next();
        await s.finish();
        if (stoppedStatus === 'paused') await s.harness.commands.get('goal').handler('pause', s.harness.ctx);
        else while (s.state().status === 'active') {
          await s.next();
          await s.finish();
        }
        const stopped = structuredClone(s.state());
        assert.equal(stopped.status, stoppedStatus);
        assert.equal(stopped.stalledRuns, stoppedStatus === 'paused' ? 1 : 5);
        // Observe the persisted state before the idle Pi dispatch can start a run.
        const sendMessage = s.harness.api.sendMessage;
        let atDispatch;
        s.harness.api.sendMessage = (message, options) => {
          if (options?.triggerTurn) atDispatch = structuredClone(s.state());
          sendMessage(message, options);
        };
        await s.harness.commands.get('goal').handler('resume', s.harness.ctx);
        s.harness.api.sendMessage = sendMessage;
        assert.ok(atDispatch, 'resume queues the hidden prompt');
        assert.equal(atDispatch.status, 'active');
        assert.notEqual(atDispatch.id, stopped.id);
        assert.equal(atDispatch.stalledSince, undefined, 'legacy stall timestamp is cleared before prompt delivery');
        assert.equal(atDispatch.stalledRuns, undefined);
        assert.equal(atDispatch.toolFreeRepeatCount, 0);
        assert.equal(atDispatch.automaticModelTurns, stopped.automaticModelTurns, 'finite epoch stays deferred');
        assert.equal(atDispatch.safetyResetPending, true);
        for (const field of ['text', 'tokensUsed', 'timeUsedSeconds', 'tokenBudget', 'iteration']) {
          assert.equal(s.state()[field], stopped[field], `${field} survives resume`);
        }
        await s.harness.dispatch('input', { text: 'Review the resumed objective', source: 'user' });
        await s.harness.runContext();
        t.mock.timers.tick(1);
        assert.equal(s.state().status, 'active', 'pre-prompt lifecycle and old timers cannot restore old stalled history');
        await s.begin();
        assert.equal(s.state().automaticModelTurns, 0, 'owned prompt commits the deferred finite epoch');
        await s.report('stalled', 'Fresh retry still awaits the external prerequisite.');
        const freshSince = s.state().stalledSince;
        assert.ok(freshSince > stopped.stalledSince);
        await s.finish();
        t.mock.timers.setTime(freshSince + 25 * 60_000 - 1);
        await s.harness.runContext();
        assert.equal(s.state().status, 'active');
        t.mock.timers.setTime(freshSince + 30 * 60_000);
        await s.harness.runContext();
        assert.equal(s.state().status, 'active', 'elapsed time alone does not block');
        assert.equal(s.state().toolFreeRepeatCount, 0);
        assert.equal(s.harness.messages.length, 0);
      });
    }

    it('REQ-AGENT-236 AC4: prompt-suppressed control resume clears stalled history before any new owned prompt', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.report('stalled', 'External prerequisite is not ready.');
      await s.finish();
      let response;
      await s.harness.emit(CONTROL_CHANNEL, { action: 'pause', goalId: s.state().id, respond: value => { response = value; } });
      assert.equal(response.ok, true);
      const stopped = structuredClone(s.state());
      t.mock.timers.setTime(Date.now() + 26 * 60_000);
      await s.harness.emit(CONTROL_CHANNEL, { action: 'resume', goalId: stopped.id, respond: value => { response = value; } });
      assert.equal(response.ok, true);
      assert.notEqual(response.goalId, stopped.id);
      assert.equal(s.state().stalledSince, undefined);
      assert.equal(s.state().stalledRuns, undefined);
      assert.equal(s.state().toolFreeRepeatCount, 0);
      assert.equal(s.harness.messages.length, 0, 'control resume does not send its own prompt');
      await s.harness.dispatch('input', { text: 'Continue after review', source: 'user' });
      await s.harness.runContext();
      t.mock.timers.tick(1);
      assert.equal(s.state().status, 'active');
      await s.harness.dispatch('session_shutdown');
      await s.harness.startSession();
      await s.harness.runContext();
      assert.equal(s.state().status, 'active', 'restoring a resumed goal cannot resurrect old stalled history');
      assert.equal(s.state().stalledSince, undefined);
    });

    for (const stoppedStatus of ['paused', 'blocked']) {
      it(`REQ-AGENT-236 AC4: synchronous ${stoppedStatus} resume dispatch refusal preserves stopped history`, async t => {
        const s = await createStallScenario(t, version);
        await s.begin();
        await s.finish();
        if (stoppedStatus === 'paused') await s.harness.commands.get('goal').handler('pause', s.harness.ctx);
        else while (s.state().status === 'active') {
          await s.next();
          await s.finish();
        }
        const stopped = structuredClone(s.state());
        const sendMessage = s.harness.api.sendMessage;
        s.harness.api.sendMessage = (message, options) => {
          if (options?.triggerTurn) throw new Error('resume delivery unavailable');
          sendMessage(message, options);
        };
        await s.harness.commands.get('goal').handler('resume', s.harness.ctx);
        assert.deepEqual(s.state(), stopped, 'synchronous dispatch refusal preserves the stopped instance and stall history');
        await s.harness.dispatch('session_shutdown');
        await s.harness.startSession();
        await s.harness.runContext();
        assert.equal(s.state().status, stoppedStatus);
        assert.equal(s.state().id, stopped.id);
        assert.equal(s.state().stalledSince, stopped.stalledSince);
        assert.equal(s.state().toolFreeRepeatCount, stopped.toolFreeRepeatCount);
        assert.equal(s.harness.messages.length, 0);
        assert.ok(s.harness.notifications.some(({ message }) => message.includes('resume delivery unavailable')));
      });
    }

    it('REQ-AGENT-236 AC4: waking an active waiting goal does not invent automatic stalls', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.report('stalled', 'External prerequisite is not ready.');
      await s.tool('goal_wait').execute('wait', { goal_id: s.state().id, reason: 'External event is arranged.' },
        undefined, undefined, s.harness.ctx);
      await s.finish();
      const waiting = structuredClone(s.state());
      t.mock.timers.tick(60_000);
      await s.harness.commands.get('goal').handler('resume', s.harness.ctx);
      await s.begin();
      assert.equal(s.state().id, waiting.id);
      assert.equal(s.state().waiting, undefined);
      assert.equal(s.state().stalledSince, waiting.stalledSince);
      t.mock.timers.setTime(waiting.stalledSince + 25 * 60_000);
      await s.harness.runContext();
      assert.equal(s.state().status, 'active');
      assert.equal(s.state().toolFreeRepeatCount, 0);
    });

    it('REQ-AGENT-111/129: legacy output-repeat counters are not fabricated stalled-attempt history', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.report('advanced');
      await s.finish();
      await s.harness.dispatch('session_shutdown');
      // Intentional persisted-state migration contract: old fingerprint counters
      // are not evidence that any goal_progress automatic attempt was completed.
      const legacy = { ...s.state(), toolFreeRepeatCount: 999,
        lastToolFreeOutputFingerprint: 'a'.repeat(64) };
      s.harness.entries.push({ type: 'custom', customType: 'goal-state', data: { goal: legacy } });
      await s.harness.startSession();
      assert.equal(s.state().status, 'active');
      assert.equal(s.state().toolFreeRepeatCount, 0, 'old repeat history is not displayed as verified stalled attempts');
      await s.harness.dispatch('agent_settled');
      for (let index = 0; index < 5; index++) {
        await s.next();
        await s.finish(`Actual observed stall ${index}`);
        assert.equal(s.state().status, index === 4 ? 'blocked' : 'active');
      }
    });

    it('REQ-AGENT-111/129: explicit automatic-work preference and manual pause still stop productive dispatch', async t => {
      const s = await createStallScenario(t, version, { automaticTurns: 2 });
      await s.begin();
      await s.report('advanced');
      await s.finish();
      for (let index = 0; index < 2; index++) {
        await s.next();
        await s.report('advanced', `Completed verified objective item ${index}.`);
        await s.finish('Productive objective work.');
      }
      assert.equal(s.state().status, 'paused', 'valid explicit automatic limit remains enforced');
      t.mock.timers.tick(180_000);
      assert.equal(s.harness.messages.length, 0);
      await s.harness.commands.get('goal').handler('resume', s.harness.ctx);
      await s.begin();
      await s.report('advanced');
      await s.finish();
      await s.harness.commands.get('goal').handler('pause', s.harness.ctx);
      t.mock.timers.tick(180_000);
      await s.harness.dispatch('agent_settled');
      assert.equal(s.state().status, 'paused');
      assert.equal(s.harness.messages.length, 0);
    });

    it('REQ-AGENT-294 AC2: a restored Goal starts a fresh idle interval without aging into a stall', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.report('stalled');
      await s.finish();
      await s.harness.dispatch('session_shutdown');
      t.mock.timers.setTime(Date.now() + 30 * 60_000);
      await s.harness.startSession();
      await s.harness.dispatch('agent_settled');
      assert.equal(s.state().status, 'active');
      assert.equal(s.state().toolFreeRepeatCount, 0);
      await s.next();
    });

    for (const resumeAfter of [undefined, 3_600_000]) {
      it(`REQ-AGENT-294 AC2: external wait (${resumeAfter ?? 'no safety wake'}) does not age into a stall`, async t => {
        const s = await createStallScenario(t, version, {}, { defaultWaitDelayMs: null });
        await s.begin();
        await s.report('stalled');
        const result = await s.tool('goal_wait').execute('wait', { goal_id: s.state().id,
          reason: 'External completion event is arranged.', ...(resumeAfter === undefined ? {} : { resume_after_ms: resumeAfter }) },
        undefined, undefined, s.harness.ctx);
        assert.equal(result.terminate, true);
        await s.finish();
        t.mock.timers.tick(30 * 60_000);
        assert.equal(s.state().status, 'active');
        assert.ok(s.state().waiting);
        assert.equal(s.state().toolFreeRepeatCount, 0);
        assert.equal(s.harness.messages.length, 0);
      });
    }

    it('REQ-AGENT-111/129: terminal blocker tool rejects retired and unearned attempt counts', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      const blocked = s.tool('goal_blocked');
      // Intentional public tool protocol: five is the minimum documented claim.
      assert.equal(blocked.parameters.properties.repeated_turns.minimum, 5);
      assert.doesNotMatch(blocked.description, /three consecutive/i);
      for (const repeated_turns of [3, 4, 5, 50]) {
        const before = structuredClone(s.state());
        const result = await blocked.execute('blocked', { goal_id: before.id, repeated_turns,
          reason: 'External prerequisite must be completed.', evidence: 'Service still reports pending.' },
        undefined, undefined, s.harness.ctx);
        assert.match(result.content[0].text, /rejected/i);
        assert.notEqual(result.terminate, true);
        assert.deepEqual(s.state(), before);
      }
    });

    for (const origin of ['manual', 'automatic']) {
      it(`REQ-AGENT-293 AC3/AC4: blocker requires four completed stalls and an evidenced automatic fifth (${origin})`, async t => {
        const s = await createStallScenario(t, version);
        const signals = [];
        s.harness.api.events.on('codeflare:goal:stalled-blocked', signal => signals.push(signal));
        const block = repeated_turns => s.tool('goal_blocked').execute('blocked', { goal_id: s.state().id, repeated_turns,
          reason: 'External prerequisite must be completed.', evidence: 'Service still reports pending.' },
        undefined, undefined, s.harness.ctx);
        const rejected = async (count = 5) => {
          const before = structuredClone(s.state());
          const result = await block(count);
          assert.match(result.content[0].text, /rejected/i);
          assert.notEqual(result.terminate, true);
          assert.deepEqual(s.state(), before);
        };
        await s.begin();
        await s.report('advanced');
        await s.finish();
        for (let index = 0; index < 4; index++) {
          await s.next();
          await s.finish();
        }
        assert.equal(s.state().stalledRuns, 4);
        if (origin === 'automatic') await s.next();
        else await s.begin('Manually check objective');
        await rejected();
        await s.report('stalled');
        if (origin === 'manual') {
          await rejected();
        } else {
          await rejected(50);
          const result = await block(5);
          assert.equal(result.terminate, true);
          if (version === LATEST) {
            const { workflowResultRenderer } = await import('../../image/pi-web/codeflare-chrome/browser/status-bars.js');
            const renderer = workflowResultRenderer(String.raw).resolve('goal_blocked', () => undefined);
            assert.equal(renderer.placement, 'standalone');
            const render = resultText => renderer.render({ entry: { status: 'success', resultText } });
            assert.doesNotMatch(render('goal_blocked rejected: stale'), /Goal blocked|stale/);
            assert.match(render(result.content[0].text), /External prerequisite must be completed\./);
          }
          assert.equal(result.details.repeated_turns, 5);
          assert.equal(s.state().status, 'blocked');
        }
        assert.deepEqual(signals, origin === 'automatic' ? [undefined] : []);
      });
    }

    it('REQ-AGENT-111/178: progress rejects an owned run whose workflow session has been replaced', async t => {
      const root = prepareGoal(t, version);
      const { GoalRuntime } = await loadFixture(t, root, './src/runtime.ts');
      const { registerGoalTools } = await loadFixture(t, root, './src/tools.ts');
      const harness = createExtensionHarness();
      const runtime = new GoalRuntime(harness.api);
      runtime.bindWorkflowSession(harness.ctx.sessionManager);
      runtime.acquireWorkflow();
      runtime.activeGoal = { id: 'owner-goal', text: 'Complete approved objective', status: 'active',
        iteration: 0, tokensUsed: 0, startedAt: Date.now(), updatedAt: Date.now(),
        timeUsedSeconds: 0, baselineTokens: 0, automaticModelTurns: 0, toolFreeRepeatCount: 0 };
      runtime.beginAgentRun(runtime.activeGoal.id, 'manual');
      registerGoalTools(harness.api, runtime);
      runtime.bindWorkflowSession({});
      const before = structuredClone(runtime.activeGoal);
      const progress = harness.tools.find(tool => tool.name === 'goal_progress');
      assert.ok(progress);
      const result = await progress.execute('wrong-workflow', { goal_id: before.id, state: 'advanced',
        evidence: 'Completed verified objective artifact.' }, undefined, undefined, harness.ctx);
      assert.match(result.content[0].text, /rejected/i);
      assert.deepEqual(runtime.activeGoal, before);
      assert.equal(harness.entries.length, 0, 'rejection publishes no changed Goal state');
    });

    it('REQ-AGENT-111/178: progress rejects empty, oversized, invalid, stale, inactive and non-owned reports without mutation', async t => {
      const s = await createStallScenario(t, version);
      assert.ok(s.harness.activeTools().includes('goal_progress'));
      const beforeRun = structuredClone(s.state());
      const unowned = await s.report('advanced');
      assert.match(unowned.content[0].text, /rejected/i);
      assert.deepEqual(s.state(), beforeRun);
      await s.begin();
      for (const [stateValue, evidence, id] of [['advanced', ' ', s.state().id],
        ['advanced', 'x'.repeat(4001), s.state().id], ['unknown', 'Result verified', s.state().id],
        ['advanced', 'Result verified', 'stale-id']]) {
        const before = structuredClone(s.state());
        const result = await s.report(stateValue, evidence, id);
        assert.match(result.content[0].text, /rejected/i);
        assert.deepEqual(s.state(), before);
      }
      const accepted = await s.report('advanced');
      assert.doesNotMatch(accepted.content[0].text, /rejected/i);
      assert.notEqual(accepted.terminate, true, 'progress reports do not terminate productive work');
      await s.harness.commands.get('goal').handler('pause', s.harness.ctx);
      const paused = structuredClone(s.state());
      assert.match((await s.report('advanced')).content[0].text, /rejected/i);
      assert.deepEqual(s.state(), paused);
      await s.harness.dispatch('session_shutdown');
      const afterShutdown = structuredClone(s.state());
      assert.match((await s.report('advanced')).content[0].text, /rejected/i);
      assert.deepEqual(s.state(), afterShutdown);
    });

    it('REQ-AGENT-294 AC7: explains mid-turn Goal activation without recording progress', async t => {
      const s = await createStallScenario(t, version, {}, {}, false);
      await s.begin('Ordinary turn already in progress');
      s.harness.ctx.isIdle = () => false;
      await s.start();
      const goal = structuredClone(s.state());
      const writes = s.harness.entries.length;
      assert.match((await s.report('advanced', 'Valid evidence', 'stale-id')).content[0].text, /rejected.*goal_id/);
      assert.equal((await s.report('advanced')).content[0].text,
        'The Goal is active. Nothing failed. The next Goal turn will run under it.');
      assert.equal(s.harness.entries.length, writes);
      assert.deepEqual(s.state(), goal);
      s.harness.ctx.isIdle = () => true;
      await s.finish();
      assert.match((await s.report('advanced')).content[0].text, /rejected.*does not own/);
      await s.begin();
      assert.equal((await s.report('advanced')).content[0].text, 'Goal progress recorded: advanced.');
    });

    it('REQ-AGENT-294 AC7: a native retry retains mid-turn Goal guidance without recording progress', async t => {
      const s = await createStallScenario(t, version, {}, {}, false);
      await s.begin('Ordinary turn before provider retry');
      s.harness.ctx.isIdle = () => false;
      await s.start();
      const goal = structuredClone(s.state());
      const writes = s.harness.entries.length;
      await s.finish('Provider failed', 1, '503 service unavailable', false);
      await s.harness.dispatch('agent_start'); // Pi retries without before_agent_start.
      assert.equal((await s.report('advanced')).content[0].text,
        'The Goal is active. Nothing failed. The next Goal turn will run under it.');
      assert.equal(s.harness.entries.length, writes);
      assert.deepEqual(s.state(), goal);
      s.harness.ctx.isIdle = () => true;
      await s.finish();
      assert.match((await s.report('advanced')).content[0].text, /rejected.*does not own/);
      await s.begin();
      assert.equal((await s.report('advanced')).content[0].text, 'Goal progress recorded: advanced.');
    });

    it('REQ-AGENT-294 AC7: an unrelated notification run does not get mid-turn Goal guidance', async t => {
      const s = await createStallScenario(t, version, {}, {}, false);
      s.harness.ctx.isIdle = () => false;
      await s.begin({ content: 'Notification', custom: { role: 'custom', customType: 'external-notification', content: 'Notification' } });
      await s.start();
      const before = structuredClone(s.state());
      assert.match((await s.report('advanced')).content[0].text, /rejected.*does not own/);
      assert.deepEqual(s.state(), before);
    });

    it('REQ-AGENT-294 AC7: rejects mid-turn progress after the Goal is paused', async t => {
      const s = await createStallScenario(t, version, {}, {}, false);
      await s.begin('Ordinary turn before pause');
      s.harness.ctx.isIdle = () => false;
      await s.start();
      const id = s.state().id;
      await s.harness.commands.get('goal').handler('pause', s.harness.ctx);
      const paused = structuredClone(s.state());
      assert.equal(paused.status, 'paused');
      const writes = s.harness.entries.length;
      const result = await s.report('advanced', 'Valid evidence', id);
      assert.match(result.content[0].text, /^goal_progress rejected: no active goal\./);
      assert.doesNotMatch(result.content[0].text, /next Goal turn/);
      assert.equal(s.harness.entries.length, writes);
      assert.deepEqual(s.state(), paused);
    });

    it('REQ-AGENT-294 AC7: rejects mid-turn progress reported by a different session', async t => {
      const s = await createStallScenario(t, version, {}, {}, false);
      await s.begin('Ordinary turn in the owning session');
      s.harness.ctx.isIdle = () => false;
      await s.start();
      const goal = structuredClone(s.state());
      const writes = s.harness.entries.length;
      const foreign = createExtensionHarness();
      const notices = s.harness.notifications.length;
      const report = () => s.tool('goal_progress').execute('foreign-session',
        { goal_id: goal.id, state: 'advanced', evidence: 'Valid evidence' }, undefined, undefined, foreign.ctx);
      const result = await report();
      assert.match(result.content[0].text, /^goal_progress rejected: current run does not own/);
      assert.doesNotMatch(result.content[0].text, /next Goal turn/);
      assert.deepEqual(foreign.notifications, [{ message: result.content[0].text, level: 'warning' }]);
      foreign.ctx.ui.notify = () => { throw new Error('disconnected'); };
      assert.deepEqual(await report(), result);
      const own = await s.report('advanced');
      assert.match(own.content[0].text, /The next Goal turn will run under it\./);
      assert.match((await s.report('advanced', 'Valid evidence', 'wrong-id')).content[0].text, /goal_id does not match/);
      assert.equal(s.harness.notifications.length, notices);
      assert.equal(s.harness.entries.length, writes);
      assert.deepEqual(s.state(), goal);
    });

    for (const errorMessage of ['503 service unavailable', 'usage limit exceeded', 'input exceeds the context window']) {
      it(`Goal retains settled recovery classification (${errorMessage})`, async t => {
        const s = await createStallScenario(t, version);
        await s.begin();
        await s.report('advanced');
        await s.finish('Provider failed', 1, errorMessage);
        const expected = errorMessage.includes('usage limit') ? 'usage_limited'
          : errorMessage.includes('context window') ? 'blocked' : 'active';
        assert.equal(s.state().status, expected);
        if (expected === 'active') assert.ok(s.state().waiting, 'settled provider error waits for external input');
        assert.equal(s.harness.messages.length, 0, 'settlement does not invent a native retry');
      });
    }

    it('Goal retains confirmed length recovery across progress publication', async t => {
      const s = await createStallScenario(t, version);
      await s.begin();
      await s.report('advanced');
      const message = { role: 'assistant', content: [{ type: 'text', text: 'Partial output' }], stopReason: 'length' };
      await s.harness.dispatch('turn_end', { message });
      await s.harness.dispatch('agent_end', { messages: [message] });
      await s.harness.dispatch('session_before_compact', { willRetry: true });
      await s.harness.dispatch('agent_settled');
      assert.equal(s.state().status, 'blocked', 'confirmed but exhausted compaction recovery remains terminal');
      assert.equal(s.harness.messages.length, 0);
    });

    it('Goal preserves opt-in usage-limit retry scope and cancels queued work on model change', async t => {
      const s = await createStallScenario(t, version, {}, { retryUsageLimits: true });
      s.harness.ctx.model = { provider: 'fixture', id: 'original', api: 'fixture-api' };
      await s.begin();
      await s.report('advanced');
      await s.finish('', 1, 'usage limit exceeded');
      assert.equal(s.state().status, 'active');
      assert.deepEqual(s.state().waiting.usageLimit, { provider: 'fixture', model: 'original', api: 'fixture-api' });
      t.mock.timers.tick(15 * 60_000 - 1);
      assert.equal(s.harness.messages.length, 0);
      t.mock.timers.tick(1);
      // Allow the continuation scheduler to process the upstream wake.
      t.mock.timers.tick(180_000);
      assert.equal(s.harness.messages.length, 1);
      s.harness.ctx.model = { provider: 'fixture', id: 'replacement', api: 'fixture-api' };
      await s.harness.dispatch('model_select');
      assert.equal(s.state().status, 'usage_limited');
      const reminder = s.harness.messages.shift();
      if (reminder.custom) {
        await s.begin(reminder);
        assert.deepEqual(s.harness.aborts, [Date.now()], 'a cancelled reminder cannot start a turn on another model');
      } else {
        const consumed = await s.harness.dispatch('input', { source: 'extension', text: reminder.content });
        assert.equal(consumed?.action, 'handled', 'queued retry is cancelled rather than transferred to another model');
      }
      t.mock.timers.tick(60 * 60_000);
      assert.equal(s.harness.messages.length, 0);
    });

    it('REQ-AGENT-111 AC7: publishes concise Goal status without changing accounting or continuation details', async (t) => {
      const root = prepareGoal(t, version);
      const { GoalRuntime, goalSummary } = await loadFixture(t, root, './src/runtime.ts');
      const { formatDuration } = await loadFixture(t, root, './src/accounting.ts');
      const harness = createExtensionHarness();
      const runtime = new GoalRuntime(harness.api);
      const goal = { id: 'goal-status', text: 'status presentation', status: 'active', iteration: 4,
        tokensUsed: 250, startedAt: 0, updatedAt: 0, timeUsedSeconds: 63180, baselineTokens: 0, automaticModelTurns: 10 };
      for (const automaticTurns of [null, 10, 25]) {
        runtime.settings = { ...runtime.settings, continuationLimits: { ...runtime.settings.continuationLimits, automaticTurns } };
        for (const tokenBudget of [undefined, 1000]) {
          runtime.updateStatus(harness.ctx, { ...goal, tokenBudget });
          assert.equal(harness.statuses.get('goal'), 'goal - active 17h 33m');
        }
        for (const [status, expected] of [['blocked', 'blocked'], ['paused', 'paused'], ['usage_limited', 'usage limited'],
          ['budget_limited', 'budget limited'], ['complete', 'complete']]) {
          runtime.updateStatus(harness.ctx, { ...goal, status, tokenBudget: 1000 });
          assert.equal(harness.statuses.get('goal'), `goal - ${expected}`);
        }
        for (const safetyPauseCause of ['continuation_limit', 'no_progress']) {
          runtime.updateStatus(harness.ctx, { ...goal, status: 'paused', safetyPauseCause });
          assert.equal(harness.statuses.get('goal'), 'goal - paused');
        }
        runtime.updateStatus(harness.ctx, { ...goal, waiting: { reason: 'external event', resumeAt: 1000 } });
        assert.equal(harness.statuses.get('goal'), 'goal - waiting');
        const summary = goalSummary({ ...goal, tokenBudget: 1000 }, automaticTurns);
        assert.match(summary, /automatic/i);
        assert.match(summary, /250/);
        assert.match(summary, /1k|1,000|1000/i);
      }
      runtime.updateStatus(harness.ctx, { ...goal, timeUsedSeconds: 59 });
      assert.equal(harness.statuses.get('goal'), 'goal - active 59s');
      assert.equal(formatDuration(63180), '17h33m');
    });

  });
}

it('REQ-AGENT-236 AC4: the last release upgrades exact previous prepared safety', t => {
  const root = prepareGoal(t, '0.55.1');
  const current = snapshot(root);
  const previous = readFileSync(new URL('../__fixtures__/pi-goal-progress-safety.ts', import.meta.url));
  assert.equal(createHash('sha256').update(previous).digest('hex'),
    'd08d3a99ac0b4e4e0c87c5c81eb30ea5df832632078a6ab6283aeb01a3a6ff5d');
  writeFileSync(join(root, 'src/safety.ts'), previous);
  patchPiGoalDirectory('0.55.1', root);
  assert.deepEqual(snapshot(root), current);
});

it('REQ-AGENT-111: emits compact Goal prompts without blocked or wait tool coaching', async (t) => {
  const root = prepareGoal(t, LATEST);
  const prompts = await loadFixture(t, root, './src/prompts.ts');
  const goal = {
    id: 'goal-id',
    text: 'complete every open task',
    status: 'active',
    iteration: 4,
    tokensUsed: 0,
    startedAt: 0,
    updatedAt: 0,
    timeUsedSeconds: 0,
    baselineTokens: 0,
  };

  const continuation = prompts.buildContinuePrompt(goal, 'marker');
  assert.ok(continuation.length < 1_600, `continuation prompt grew to ${continuation.length} characters`);
  assert.match(continuation, /complete every open task/);
  assert.match(continuation, /goal_complete/);
  assert.doesNotMatch(continuation, /goal_blocked|goal_wait/);
  const waitingResume = prompts.buildWaitingResumePrompt(goal, 'waiting for user confirmation');
  assert.ok(waitingResume.length < 1_600, `waiting prompt grew to ${waitingResume.length} characters`);
  assert.doesNotMatch(waitingResume, /goal_blocked|goal_wait/);
  assert.match(waitingResume, /external_wait_reason/);

  // Goal prompt copy contract: every entry/resume/system/continuation output
  // carries the authoritative objective and exact completion stale-turn guard.
  for (const prompt of [prompts.buildGoalPrompt(goal), prompts.buildResumePrompt(goal, 'paused'),
    prompts.buildGoalSystemPrompt(goal), continuation, waitingResume]) {
    assert.match(prompt, /complete every open task/);
    assert.match(prompt, /<goal_id>\n?goal-id\n?<\/goal_id>/);
    assert.match(prompt, /goal_complete/);
    // Model-facing progress protocol: attempts/polling are not proof of work.
    assert.match(prompt, /goal_progress/);
    assert.match(prompt, /concrete evidence/i);
    assert.match(prompt, /five|fifth|5/i);
    assert.match(prompt, /blocked/i);
    assert.doesNotMatch(prompt, /goal_blocked|goal_wait|(?:^|\s)\/goal\b/);
    assert.ok(prompt.length < 1_600);
  }
});

it('REQ-AGENT-129 AC5: rejects invalid minIntervalMs values', async (t) => {
  const root = prepareGoal(t, LATEST);
  const { normalizeGoalSettings, saveGoalSettings } = await loadFixture(t, root, './src/settings.ts');
  const path = join(root, 'settings.json');
  writeFileSync(path, '{}');
  for (const minIntervalMs of [null, -1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(
      normalizeGoalSettings({ continuationLimits: { minIntervalMs } }),
      undefined,
      `expected ${String(minIntervalMs)} to be rejected`,
    );
    assert.throws(() => saveGoalSettings({ continuationLimits: { minIntervalMs } }, path), /invalid/);
    assert.equal(readFileSync(path, 'utf8'), '{}', 'invalid settings must not replace saved settings');
  }
});

it('REQ-AGENT-129 AC6: defaults missing limits to bounded stalls and three-minute spacing', async (t) => {
  const root = prepareGoal(t, LATEST);
  const { normalizeGoalSettings } = await loadFixture(t, root, './src/settings.ts');
  const normalized = normalizeGoalSettings({ continuationLimits: {} });
  assert.deepEqual(normalized, {
    retryUsageLimits: false,
    defaultWaitDelayMs: 300_000,
    completionSummary: { enabled: false },
    rpc: { enabled: false },
    continuationLimits: { automaticTurns: null, noProgressTurns: 5, minIntervalMs: 180_000 },
  });
});

it('REQ-AGENT-129 AC7: saves the delay without dropping unknown fields', async (t) => {
  const root = prepareGoal(t, LATEST);
  const { normalizeGoalSettings, saveGoalSettings, readGoalSettings } = await loadFixture(t, root, './src/settings.ts');
  const path = join(root, 'settings.json');
  writeFileSync(path, JSON.stringify({ unknownRoot: 'keep', defaultWaitDelayMs: null, rpc: { unknownRpc: 'keep' }, continuationLimits: { unknownLimit: 'keep' } }));
  saveGoalSettings({ defaultWaitDelayMs: null, continuationLimits: { automaticTurns: 10, noProgressTurns: null, minIntervalMs: 60_000 } }, path);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
    unknownRoot: 'keep',
    retryUsageLimits: false,
    defaultWaitDelayMs: null,
    completionSummary: { enabled: false },
    rpc: { enabled: false, unknownRpc: 'keep' },
    continuationLimits: {
      unknownLimit: 'keep',
      automaticTurns: 10,
      noProgressTurns: 5,
      minIntervalMs: 180_000,
    },
  });
  assert.equal(readGoalSettings(path).settings.continuationLimits.minIntervalMs, 180_000);
  assert.equal(
    normalizeGoalSettings({ continuationLimits: { minIntervalMs: Number.MAX_SAFE_INTEGER } })
      .continuationLimits.minIntervalMs,
    Number.MAX_SAFE_INTEGER,
  );
});

it('Goal review pause never aborts the caller and settings rollback does not publish or abort a blocked goal', async t => {
  const root = prepareGoal(t, LATEST);
  const { GoalRuntime } = await loadFixture(t, root, './src/runtime.ts');
  const { applyGoalSettings } = await loadFixture(t, root, './src/settings-ui.ts');
  const { default: extension } = await loadFixture(t, root, './src/index.ts');
  const harness = createExtensionHarness();
  extension(harness.api, { settingsPath: join(root, 'settings.json') });
  await harness.startSession();
  t.after(() => harness.dispatch('session_shutdown'));
  await harness.commands.get('goal').handler('Preserve review authority', harness.ctx);
  const state = () => harness.entries.filter(entry => entry.customType === 'goal-state').at(-1).data.goal;
  let aborted = false;
  harness.ctx.abort = () => { aborted = true; };
  let response;
  await harness.emit(CONTROL_CHANNEL, { action: 'pause', goalId: state().id, respond: value => { response = value; } });
  assert.equal(response.ok, true);
  assert.equal(state().status, 'paused');
  assert.equal(aborted, false, 'review control preserves its caller turn');
  await harness.commands.get('goal').handler('clear', harness.ctx);

  const runtime = new GoalRuntime(harness.api);
  runtime.bindWorkflowSession(harness.ctx.sessionManager);
  assert.equal(runtime.acquireWorkflow(), true);
  const active = { id: 'settings-goal', text: 'Preserve transactional settings', status: 'active', iteration: 0,
    tokensUsed: 0, startedAt: Date.now(), updatedAt: Date.now(), timeUsedSeconds: 0, baselineTokens: 0,
    automaticModelTurns: 0, stalledRuns: 5, stalledSince: Date.now() };
  runtime.activeGoal = structuredClone(active);
  runtime.beginAgentRun(active.id, 'automatic');
  const publications = [];
  const attention = [];
  harness.api.events.on('codeflare:goal:stalled-blocked', signal => attention.push(signal));
  runtime.setGoalStateSink(snapshot => publications.push(snapshot));
  const previousSettings = structuredClone(runtime.settings);
  const previousMessages = structuredClone(harness.messages);
  let stored = previousSettings;
  const save = settings => { stored = structuredClone(settings); };
  let failStatus = true;
  const originalStatus = harness.ctx.ui.setStatus;
  harness.ctx.ui.setStatus = (...args) => {
    if (failStatus) { failStatus = false; throw new Error('status unavailable'); }
    originalStatus(...args);
  };
  assert.throws(() => applyGoalSettings(runtime, { ...previousSettings, retryUsageLimits: true }, harness.ctx, { save }), /status unavailable/);
  assert.deepEqual(runtime.activeGoal, active);
  assert.deepEqual(stored, previousSettings);
  assert.equal(aborted, false, 'failed settings must discard deferred abort');
  assert.deepEqual(publications, [], 'failed settings must discard terminal publication');
  assert.deepEqual(attention, [], 'failed settings must discard blocked attention');
  assert.equal(runtime.ownsWorkflow(), true, 'rollback retains workflow authority');
  assert.deepEqual(harness.messages, previousMessages, 'failed settings send no additional Goal prompt');
  applyGoalSettings(runtime, { ...previousSettings, retryUsageLimits: true }, harness.ctx, { save });
  assert.equal(runtime.activeGoal.status, 'blocked');
  assert.equal(aborted, true);
  assert.equal(stored.retryUsageLimits, true);
  assert.equal(publications.at(-1).status, 'blocked');
  assert.deepEqual(attention, [undefined], 'the committed block emits one attention signal');
  assert.equal(runtime.acquireWorkflow(), true, 'committed terminal transition releases authority');
  runtime.releaseWorkflow();
});

it('REQ-AGENT-293: the prepared entrypoint lazily exposes Goal tools and shares session ownership with Plan', async t => {
  const goalRoot = prepareGoal(t, LATEST);
  const planRoot = unpack(t, 'narumitw-pi-plan-mode-0.60.1.tgz',
    'sha512-TRG8ncSkkS9qgDSxIgRr5S5hohvB9pC/GaNb1OrIDnkXTDVL9SlU27B45MoZILQdTLzo8qklaniyhBx+7xZ4RA==');
  patchPiPlanModeDirectory('0.60.1', planRoot);
  const { default: goalExtension } = await loadFixture(t, goalRoot,
    JSON.parse(readFileSync(join(goalRoot, 'package.json'), 'utf8')).pi.extensions[0]);
  const { default: planExtension } = await loadFixture(t, planRoot, './dist/index.ts');
  const harness = createExtensionHarness();
  const state = () => harness.entries.filter(entry => entry.customType === 'goal-state').at(-1)?.data.goal;
  const planState = () => harness.entries.filter(entry => entry.customType === 'plan-mode-state').at(-1)?.data;
  const goalSettings = join(goalRoot, 'settings.json');
  writeFileSync(goalSettings, JSON.stringify({ toolVisibility: 'after-first-goal' }));
  goalExtension(harness.api, { settingsPath: goalSettings });
  planExtension(harness.api, { settingsPath: join(planRoot, 'settings.json') });
  t.after(() => harness.dispatch('session_shutdown'));
  await harness.startSession();
  harness.api.setActiveTools(['read']);
  assert.ok(!harness.activeTools().includes('goal_complete'));

  const goal = args => harness.commands.get('goal').handler(args, harness.ctx);
  const plan = args => harness.commands.get('plan').handler(args, harness.ctx);
  await goal('First integration objective');
  assert.equal(state().status, 'active');
  for (const name of ['goal_complete', 'goal_blocked', 'goal_progress']) assert.ok(harness.activeTools().includes(name));
  await plan('start');
  assert.ok(!planState()?.enabled);
  assert.match(harness.notifications.at(-1).message, /Another workflow is active/);

  await goal('clear');
  assert.equal(harness.statuses.has('goal'), false);
  harness.api.setActiveTools(['read']);
  await plan('start');
  await harness.runContext();
  assert.equal(planState()?.enabled, true);
  await goal('Must not replace active Plan');
  assert.match(harness.notifications.at(-1).message, /Another workflow is active/);
  assert.notEqual(state()?.status, 'active');
  assert.equal(planState()?.enabled, true);
  assert.ok(!harness.activeTools().includes('goal_complete'));

  await plan('exit');
  await goal('Second integration objective');
  assert.equal(state().status, 'active');
  const originalId = state().id;
  let response;
  const control = async (action, goalId) => {
    response = undefined;
    await harness.emit(CONTROL_CHANNEL, { action, goalId, respond: value => { response = value; } });
    return response;
  };
  assert.equal((await control('pause', originalId)).status, 'paused');
  assert.equal((await control('resume', state().id)).status, 'active');
  assert.notEqual(state().id, originalId);
  await harness.dispatch('before_agent_start', { prompt: 'Continue the resumed objective', systemPrompt: '' });
  await harness.dispatch('agent_start');
  const complete = harness.tools.find(tool => tool.name === 'goal_complete');
  const finish = goal_id => complete.execute('completion', { goal_id, summary: 'Verified all requirements' },
    undefined, undefined, harness.ctx);
  const rejected = await finish(originalId);
  assert.match(rejected.content[0].text, /goal_id does not match the active goal/);
  assert.notEqual(rejected.terminate, true);
  assert.equal(state().status, 'active');
  const accepted = await finish(state().id);
  assert.equal(accepted.terminate, true);
  assert.match(accepted.content[0].text, /Goal complete/);
  assert.equal(state(), null, 'successful completion clears the active Goal');
});

it('REQ-AGENT-293: review pause cancels timed work without aborting, and manual pause aborts', async t => {
  const s = await createStallScenario(t, LATEST);
  let aborts = 0;
  s.harness.ctx.abort = () => { aborts += 1; };
  await s.begin();
  await s.report('advanced');
  await s.finish();
  let response;
  const control = async (action, goalId) => {
    response = undefined;
    await s.harness.emit(CONTROL_CHANNEL, { action, goalId, respond: value => { response = value; } });
    return response;
  };
  assert.equal((await control('pause', 'stale-goal')).ok, false);
  assert.equal(s.state().status, 'active');
  assert.equal((await control('pause', s.state().id)).ok, true);
  assert.equal(s.state().status, 'paused');
  assert.equal(aborts, 0);
  t.mock.timers.tick(600_000);
  assert.equal(s.harness.messages.length, 0);
  assert.equal((await control('resume', s.state().id)).ok, true);
  assert.equal(s.harness.messages.length, 0);
  await s.harness.commands.get('goal').handler('pause', s.harness.ctx);
  assert.equal(s.state().status, 'paused');
  assert.equal(aborts, 1);
  await s.harness.dispatch('session_shutdown');
  assert.deepEqual(await control('resume', s.state().id), { ok: false, goalId: s.state().id, status: 'missing' });
  assert.equal(s.state().status, 'paused');
});

it('REQ-AGENT-293: a productive continuation waits beyond the Node timer maximum', async t => {
  const interval = 2_147_483_647 + 5_000;
  const s = await createStallScenario(t, LATEST, { minIntervalMs: interval });
  await s.begin();
  await s.report('advanced');
  await s.finish();
  t.mock.timers.tick(2_147_483_647);
  assert.equal(s.harness.messages.length, 0);
  t.mock.timers.tick(4_999);
  assert.equal(s.harness.messages.length, 0);
  t.mock.timers.tick(1);
  assert.equal(s.harness.messages.length, 1);
});
