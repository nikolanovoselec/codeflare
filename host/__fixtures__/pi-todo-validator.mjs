import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const preseed = fileURLToPath(new URL('../../preseed/agents/pi/', import.meta.url));
const modules = existsSync(join(preseed, 'node_modules')) ? join(preseed, 'node_modules') : '/opt/codeflare/pi-agent/npm/node_modules';
const sdk = name => import(pathToFileURL(join(modules, '@earendil-works', name)).href);
const serviceKey = Symbol.for('codeflare.pi.validatorService');
const gateKey = Symbol.for('codeflare.pi.validatorGate');
const request = 'Keep Send reachable on phones.';
const check = 'verify 360px';
const proof = 'Send fits with 12px to spare';
const criterion = { id: 'M1', requirement: request, edges: ['360px'], check };
const create = { action: 'create', subject: 'Phone layout', description: 'No desktop changes',
  metadata: { validation: { criteria: [criterion], files: ['result.md'] } } };
const done = { action: 'update', id: 1, status: 'completed' };

// Control only Pi's background service. Launches include queued agents; requests
// are assignments that actually started. A stopped agent can still have an event in flight.
function controlledValidators(t, events, manager, { queued = false, missing = false } = {}) {
  const services = globalThis[serviceKey] ??= new WeakMap();
  const records = new Map();
  const launches = [], requests = [], jobs = [];
  const service = {
    spawn(type, prompt, options = {}) {
      const id = randomUUID();
      const launch = { id, type, prompt, options: { ...options } };
      launches.push(launch);
      const controller = new AbortController();
      const record = { id, type, status: queued ? 'queued' : 'running', isBackground: !options.foreground };
      records.set(id, { record, controller });
      function finish(result, status = 'completed', error) {
        const event = { id, type, status, result };
        if (record.status === 'running') Object.assign(record, event, { error });
        events.emit(status === 'completed' ? 'subagents:completed' : 'subagents:failed', event);
      }
      function start() {
        if (controller.signal.aborted) return;
        record.status = 'running';
        // Existing edit/recovery tests observe cancellation on the started request, not the spawn options.
        requests.push({ ...launch, options: { ...launch.options, signal: controller.signal }, finish });
        events.emit('subagents:started', { id, type, status: record.status });
      }
      if (queued) jobs.push(start);
      else queueMicrotask(start);
      return id;
    },
    getRecord(id) {
      const entry = records.get(id);
      return entry && { ...entry.record };
    },
    abort(id) {
      const entry = records.get(id);
      if (!entry || !['queued', 'running'].includes(entry.record.status)) return false;
      entry.record.status = 'stopped';
      entry.controller.abort();
      queueMicrotask(() => events.emit('subagents:failed', { id, type: entry.record.type, status: 'stopped' }));
      return true;
    },
  };
  const register = () => {
    services.set(manager, service);
    events.emit('codeflare:validator-service-ready', manager);
  };
  if (!missing) register();
  t.after(() => services.delete(manager));
  function packet(i) {
    assert.ok(requests[i], `Expected a started Validator assignment at index ${i}`);
    return JSON.parse(requests[i].prompt);
  }
  const verdict = async (i, verdict, reason) => {
    requests[i].finish(JSON.stringify({ attempt: packet(i).attempt, verdict, reason }));
    await tick();
  };
  return { service, launches, requests, jobs, register, packet, verdict };
}

// Exercise Pi's actual loader, event bus, manager and native Todo tool.
async function fixture(t, { queued = false, missing = '', child = false, persisted = false, mode } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'validator-runtime-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, 'workspace');
  const agentDir = join(home, '.pi', 'agent');
  const target = join(agentDir, 'extensions', 'todo-validator');
  const npm = join(agentDir, 'npm', 'node_modules');
  const pkg = join(npm, '@juicesharp/rpiv-todo');
  mkdirSync(join(cwd, '.pi', 'agents'), { recursive: true });
  writeFileSync(join(cwd, '.pi', 'agents', 'todo-validator.md'), '---\nname: todo-validator\ntools: bash\n---\nPROJECT_OVERRIDE');
  writeFileSync(join(cwd, 'AGENTS.md'), 'PROJECT_RULE_SENTINEL');
  writeFileSync(join(cwd, 'result.md'), 'Original phone layout');
  if (mode) {
    const { compileAgentSeed } = await import('../../scripts/agent-seed-core.mjs');
    const seed = await compileAgentSeed();
    const prefix = '.pi/agent/extensions/todo-validator/';
    mkdirSync(target, { recursive: true });
    for (const { key, content, modes } of seed.documents) {
      if (key.startsWith(prefix) && modes.includes(mode)) writeFileSync(join(target, key.slice(prefix.length)), content);
    }
  } else cpSync(join(preseed, 'extensions', 'todo-validator'), target, { recursive: true });
  cpSync(join(preseed, 'extensions/guard-helpers.ts'), join(target, '../guard-helpers.ts'));
  cpSync(join(preseed, 'extensions/questionnaire-timeout-authorization.ts'), join(target, '../questionnaire-timeout-authorization.ts'));
  cpSync(join(modules, '@juicesharp/rpiv-todo'), pkg, { recursive: true });
  for (const dep of ['@juicesharp/rpiv-config', 'typebox', '@earendil-works']) symlinkSync(join(modules, dep), join(npm, dep), 'dir');
  if (missing === 'hook') {
    // Installed images already contain the bridge, whereas CI uses pristine npm.
    const hook = join(pkg, 'completion.ts');
    if (existsSync(hook)) writeFileSync(hook, readFileSync(hook, 'utf8').replace('export function registerTodoCompletionGuard', 'function registerTodoCompletionGuard'));
  } else {
    const { patchRpivTodoCompletion } = await import('../../scripts/patch-rpiv-todo-completion.mjs');
    patchRpivTodoCompletion(pkg);
  }
  const { SessionManager } = await sdk('pi-coding-agent/dist/index.js');
  const { loadExtensions } = await sdk('pi-coding-agent/dist/core/extensions/loader.js');
  const { createEventBus } = await sdk('pi-coding-agent/dist/core/event-bus.js');
  const bus = createEventBus();
  const manager = persisted || child ? SessionManager.create(cwd, join(home, 'sessions')) : SessionManager.inMemory(cwd);
  const tools = [{ name: 'todo' }];
  if (child) {
    manager.newSession({ parentSession: SessionManager.inMemory(cwd).getSessionId() });
    const { createJiti } = createRequire(join(modules, '@earendil-works/pi-coding-agent/package.json'))('jiti');
    const { AskParentTool } = await createJiti(import.meta.url).import(join(modules, '@gotgenes/pi-subagents/src/session/ask-parent-tool.ts'));
    tools.push(new AskParentTool(() => {}).toToolDefinition());
  }
  const states = [], notices = [], messages = [], toggles = [];
  const model = { api: 'fixture', id: 'current-model', provider: 'offline', reasoning: true, contextWindow: 128000, maxTokens: 4096 };
  bus.on('codeflare:workflow:validator', event => { if (event.session === manager) states.push(structuredClone({ ...event, session: undefined })); });
  const loaded = await loadExtensions([join(pkg, 'index.ts'), join(target, 'index.ts')], cwd, bus);
  assert.deepEqual(loaded.errors, []);
  const [todo, validator] = loaded.extensions;
  const tool = todo.tools.get('todo').definition;
  const command = validator.commands.get('validator');
  const ctx = { cwd, model, thinkingLevel: 'high', sessionManager: manager, hasUI: false,
    ui: { notify: text => notices.push(text) }, isIdle: () => true, hasPendingMessages: () => false,
    getSystemPrompt: () => 'PARENT_SYSTEM_SENTINEL' };
  Object.assign(loaded.runtime, {
    appendEntry: (type, data) => manager.appendCustomEntry(type, data),
    getAllTools: () => tools, sendMessage: (message, options) => {
      const channel = message.customType === 'codeflare:validator-state' ? toggles : messages;
      channel.push({ ...message, ...options });
    },
  });
  const agents = controlledValidators(t, bus, manager, { queued, missing: missing === 'service' });
  async function emit(type, payload = {}) {
    const replies = [];
    for (const extension of loaded.extensions) for (const handler of extension.handlers.get(type) ?? []) {
      const result = await handler({ ...payload, type }, ctx);
      if (result) replies.push(result);
    }
    return replies;
  }
  await emit('session_start', { reason: 'startup' });
  t.after(async () => { await emit('session_shutdown', { reason: 'quit' }); bus.clear(); });
  let sequence = 0;
  async function input(text, source = 'interactive', images = [], stored = { text, images }) {
    await emit('input', { source, text, images });
    await emit('before_agent_start', { messageType: 'user', prompt: text, images, systemPrompt: ctx.getSystemPrompt() });
    const message = { role: 'user', content: [{ type: 'text', text: stored.text }, ...stored.images], timestamp: Date.now() };
    manager.appendMessage(message);
    await emit('message_end', { message });
  }
  async function call(args, { nested = false, output = proof, error = false, readText = false, allowBlock = false, beforeResult } = {}) {
    const toolName = args.command ? 'bash' : 'todo';
    const event = { toolName, toolCallId: nested ? `outer/${++sequence}` : `call-${++sequence}`,
      ...(nested && { parentToolCallId: 'outer' }) };
    const preflight = await emit('tool_call', { ...event, input: args });
    if (allowBlock && preflight.some(r => r.block)) return preflight.find(r => r.block).reason;
    assert.equal(preflight.some(r => r.block), false, JSON.stringify(preflight));
    await emit('tool_execution_start', { ...event, args });
    const result = toolName === 'bash' ? { content: [{ type: 'text', text: output }] }
      : await tool.execute(event.toolCallId, structuredClone(args), undefined, undefined, ctx);
    // Controlled tests drive the child after commit. Keep its caller's result
    // separate so tests can also assert when the parent actually resumes.
    if (beforeResult) await beforeResult();
    const response = emit('tool_result', { ...event, input: args, ...result, isError: error });
    if (!readText && args.status === 'completed' && states.at(-1)?.tasks.some(r => r.id === args.id && r.validation === 'checking')) {
      return { ...result.details, response };
    }
    const overrides = await response;
    for (const override of overrides) Object.assign(result, override);
    await emit('tool_execution_end', { ...event, isError: error, result });
    if (!nested) manager.appendMessage({ ...event, role: 'toolResult', timestamp: Date.now(), ...result, isError: error });
    return readText ? result.content.map(c => c.text).join('\n') : result.details;
  }
  const control = args => command.handler(args, ctx);
  async function revise(args, options) {
    await control('pause');
    const result = await call(args, options);
    await control('resume');
    return result;
  }
  const workflow = (key, state) => bus.emit(`codeflare:workflow:${key}`, { session: manager, state });
  const prepare = async () => {
    await control('resume');
    await input(request);
    await call(create, { nested: true });
    await call({ action: 'update', id: 1, status: 'in_progress' });
    writeFileSync(join(cwd, 'result.md'), 'Phone layout after correction');
    await call({ command: check }, { nested: true });
  };
  const settle = (i, pass, reason = 'Send clips at 360px') => agents.verdict(i, pass ? 'ALIGNED' : 'DRIFT', reason);
  async function activity({ toolName, toolCallId = `work-${++sequence}`, parentToolCallId, input, ...result }, execute) {
    const event = { toolName, toolCallId, parentToolCallId, input };
    assert.deepEqual(await emit('tool_call', event), []);
    execute?.();
    await emit('tool_result', { ...event, ...result });
    await emit('tool_execution_end', { ...event, isError: result.isError, result });
  }
  async function file(path, text, toolName = 'write', line = 1, isError = false) {
    await activity({ toolName, input: { path, offset: line }, details: { firstChangedLine: line }, content: [], isError }, () => {
      if (!isError && text !== undefined) writeFileSync(join(cwd, path), text);
    });
  }
  return { ...agents, activity, file, manager, ctx, bus, states, messages, toggles, notices, cwd, control, emit, input, call, revise, prepare, settle,
    workflow, gate: () => globalThis[gateKey]?.get(manager), list: async () => (await call({ action: 'list' })).tasks };
}

export { check, controlledValidators, create, criterion, done, fixture, proof, request };
