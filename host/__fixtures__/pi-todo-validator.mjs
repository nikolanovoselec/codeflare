import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const preseed = fileURLToPath(new URL('../../preseed/agents/pi/', import.meta.url));
const modules = existsSync(join(preseed, 'node_modules')) ? join(preseed, 'node_modules') : '/opt/codeflare/pi-agent/npm/node_modules';
const sdk = name => import(pathToFileURL(join(modules, '@earendil-works', name)).href);
const queueKey = Symbol.for('codeflare.pi.validatorQueue');
const gateKey = Symbol.for('codeflare.pi.validatorGate');
const request = 'Keep Send reachable on phones.';
const check = 'verify 360px';
const proof = 'Send fits with 12px to spare';
const criterion = { id: 'M1', requirement: request, edges: ['360px'], check };
const create = { action: 'create', subject: 'Phone layout', description: 'No desktop changes',
  metadata: { validation: { criteria: [criterion], files: ['result.md'] } } };
const done = { action: 'update', id: 1, status: 'completed' };

// Exercise Pi's actual loader, event bus, manager, native Todo tool and child Agent.
// The host supplies lifecycle boundaries; the model transport and queue admission are controlled here.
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
  cpSync(join(preseed, 'extensions/questionnaire-timeout-authorization.ts'), join(target, '../questionnaire-timeout-authorization.ts'));
  cpSync(join(modules, '@juicesharp/rpiv-todo'), pkg, { recursive: true });
  for (const dep of ['@juicesharp/rpiv-config', 'typebox', '@earendil-works']) symlinkSync(join(modules, dep), join(npm, dep), 'dir');
  if (missing !== 'hook') {
    const { patchRpivTodoCompletion } = await import('../../scripts/patch-rpiv-todo-completion.mjs');
    patchRpivTodoCompletion(pkg);
  }
  const { SessionManager } = await sdk('pi-coding-agent/dist/index.js');
  const { loadExtensions } = await sdk('pi-coding-agent/dist/core/extensions/loader.js');
  const { createEventBus } = await sdk('pi-coding-agent/dist/core/event-bus.js');
  const { createAssistantMessageEventStream } = await sdk('pi-ai/dist/index.js');
  const bus = createEventBus();
  const manager = persisted || child ? SessionManager.create(cwd, join(home, 'sessions')) : SessionManager.inMemory(cwd);
  const tools = [{ name: 'todo' }];
  if (child) {
    manager.newSession({ parentSession: SessionManager.inMemory(cwd).getSessionId() });
    const { createJiti } = createRequire(join(modules, '@earendil-works/pi-coding-agent/package.json'))('jiti');
    const { AskParentTool } = await createJiti(import.meta.url).import(join(modules, '@gotgenes/pi-subagents/src/session/ask-parent-tool.ts'));
    tools.push(new AskParentTool(() => {}).toToolDefinition());
  }
  const states = [], notices = [], requests = [], jobs = [], messages = [];
  const model = { api: 'fixture', id: 'current-model', provider: 'offline', reasoning: true, contextWindow: 128000, maxTokens: 4096 };
  function streamSimple(selected, context, options) {
    const stream = createAssistantMessageEventStream();
    const finish = (text, stopReason = 'stop') => {
      const message = { role: 'assistant', content: [{ type: 'text', text }], api: model.api, model: model.id,
        provider: model.provider, timestamp: Date.now(), stopReason, usage: { input: 1, output: 1, totalTokens: 2 } };
      if (stopReason === 'error' || stopReason === 'aborted') stream.push({ type: 'error', reason: stopReason, error: message });
      else stream.push({ type: 'done', reason: stopReason, message });
      stream.end(message);
    };
    options.signal.addEventListener('abort', () => finish('', 'aborted'), { once: true });
    requests.push({ selected, context, options, finish });
    return stream;
  }
  bus.on('codeflare:workflow:validator', event => { if (event.session === manager) states.push(structuredClone({ ...event, session: undefined })); });
  const loaded = await loadExtensions([join(pkg, 'index.ts'), join(target, 'index.ts')], cwd, bus);
  assert.deepEqual(loaded.errors, []);
  const [todo, validator] = loaded.extensions;
  const tool = todo.tools.get('todo').definition;
  const command = validator.commands.get('validator');
  const ctx = { cwd, model, thinkingLevel: 'high', modelRegistry: { streamSimple }, sessionManager: manager, hasUI: false,
    ui: { notify: text => notices.push(text) }, isIdle: () => true, hasPendingMessages: () => false,
    getSystemPrompt: () => 'PARENT_SYSTEM_SENTINEL' };
  Object.assign(loaded.runtime, {
    appendEntry: (type, data) => manager.appendCustomEntry(type, data),
    getAllTools: () => tools, sendMessage: (message, options) => messages.push({ ...message, ...options }),
  });
  const queues = globalThis[queueKey] ??= new WeakMap();
  if (missing !== 'queue') queues.set(manager, run => {
    if (!queued) return run();
    return new Promise((resolve, reject) => jobs.push(() => run().then(resolve, reject)));
  });
  async function emit(type, payload = {}) {
    const replies = [];
    for (const extension of loaded.extensions) for (const handler of extension.handlers.get(type) ?? []) {
      const result = await handler({ ...payload, type }, ctx);
      if (result) replies.push(result);
    }
    return replies;
  }
  await emit('session_start', { reason: 'startup' });
  t.after(async () => { await emit('session_shutdown', { reason: 'quit' }); queues.delete(manager); bus.clear(); });
  let sequence = 0;
  async function input(text, source = 'interactive', images = [], stored = { text, images }) {
    await emit('input', { source, text, images });
    await emit('before_agent_start', { messageType: 'user', prompt: text, images, systemPrompt: ctx.getSystemPrompt() });
    const message = { role: 'user', content: [{ type: 'text', text: stored.text }, ...stored.images], timestamp: Date.now() };
    manager.appendMessage(message);
    await emit('message_end', { message });
  }
  async function call(args, { nested = false, output = proof, error = false, readText = false, allowBlock = false } = {}) {
    const toolName = args.command ? 'bash' : 'todo';
    const event = { toolName, toolCallId: nested ? `outer/${++sequence}` : `call-${++sequence}`,
      ...(nested && { parentToolCallId: 'outer' }) };
    const preflight = await emit('tool_call', { ...event, input: args });
    if (allowBlock && preflight.some(r => r.block)) return preflight.find(r => r.block).reason;
    assert.equal(preflight.some(r => r.block), false, JSON.stringify(preflight));
    await emit('tool_execution_start', { ...event, args });
    const result = toolName === 'bash' ? { content: [{ type: 'text', text: output }] }
      : await tool.execute(event.toolCallId, structuredClone(args), undefined, undefined, ctx);
    const overrides = await emit('tool_result', { ...event, input: args, ...result, isError: error });
    for (const override of overrides) Object.assign(result, override);
    await emit('tool_execution_end', { ...event, isError: error, result });
    if (!nested) manager.appendMessage({ ...event, role: 'toolResult', timestamp: Date.now(), ...result, isError: error });
    return readText ? result.content.map(c => c.text).join('\n') : result.details;
  }
  const control = args => command.handler(args, ctx);
  const workflow = (key, state) => bus.emit(`codeflare:workflow:${key}`, { session: manager, state });
  const prepare = async () => {
    await control('resume');
    await input(request);
    await call(create, { nested: true });
    await call({ action: 'update', id: 1, status: 'in_progress' });
    writeFileSync(join(cwd, 'result.md'), 'Phone layout after correction');
    await call({ command: check }, { nested: true });
  };
  const packet = i => JSON.parse(requests[i].context.messages.find(m => m.role === 'user').content[0].text);
  const settle = async (i, pass, reason = 'Send clips at 360px', id = 'M1') => {
    const data = packet(i);
    requests[i].finish(JSON.stringify({ attempt: data.attempt, findings: [{ id, reason,
      verdict: pass ? 'SATISFIED' : 'UNSATISFIED', evidence: data.evidence.map(e => e.id) }] }));
    await tick();
  };
  return { manager, ctx, states, requests, messages, jobs, notices, cwd, control, emit, input, call, prepare, packet, settle,
    workflow, gate: () => globalThis[gateKey]?.get(manager), list: async () => (await call({ action: 'list' })).tasks };
}

export { check, create, criterion, done, fixture, proof, queueKey, request };
