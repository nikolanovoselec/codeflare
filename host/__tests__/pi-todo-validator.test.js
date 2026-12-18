import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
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
  async function call(args, { nested = false, output = proof, error = false, readText = false } = {}) {
    const toolName = args.command ? 'bash' : 'todo';
    const event = { toolName, toolCallId: nested ? `outer/${++sequence}` : `call-${++sequence}`,
      ...(nested && { parentToolCallId: 'outer' }) };
    const preflight = await emit('tool_call', { ...event, input: args });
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

test('REQ-AGENT-341 AC6/7: an unlabelled correction revokes delayed acceptance and its final wait', async t => {
  const h = await fixture(t);
  h.manager.appendCustomEntry('goal-state', { goal: { id: 'g', status: 'active' } });
  h.workflow('goal', 'active');
  await h.prepare();
  await h.call(done);
  await tick();
  assert.equal(h.gate().hold('g'), true);
  const correction = 'Correction: keep Send visible in landscape too.';
  await h.input(correction);
  await h.settle(0, true);
  await h.emit('agent_settled');
  assert.equal(h.gate().waiting(), false);
  assert.deepEqual(h.messages, []);
  assert.equal((await h.list())[0].status, 'pending');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(1).instructions, [request, correction]);
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-341 AC3/6: an unlabelled correction revokes stale checks without locking siblings', async t => {
  const h = await twoTasks(t);
  await h.call({ command: check });
  await h.call(done);
  await tick();
  const correction = 'Correction: it must also work in landscape.';
  await h.input(correction);
  await h.settle(0, true);
  assert.deepEqual((await h.list()).map(task => task.status), ['pending', 'pending']);
  for (const id of [1, 2]) {
    await h.call({ action: 'update', id, status: 'in_progress' });
    await h.call({ command: check });
    await h.call({ ...done, id });
    await tick();
    assert.deepEqual(h.packet(id).instructions, [request, correction]);
    assert.deepEqual(h.packet(id).contextual, [1]);
    await h.settle(id, true);
  }
  assert.deepEqual(h.states.at(-1).tasks.map(row => row.validation), ['accepted', 'accepted']);
});

test('REQ-AGENT-341 AC3: Daily Meow accepts contextual photo changes and verified timeout decisions', async t => {
  const h = await fixture(t);
  await h.control('resume');
  const initial = 'Build my gallery with my cat photos.';
  await h.input(initial);
  const { action, ...task } = create;
  await h.call({ action, tasks: ['Launch', 'Build gallery', 'Test', 'Publish', 'Deploy'].map(subject => ({ ...task, subject })) });
  const question = 'Which domain?';
  const answer = 'novoselec.ch';
  const input = { questions: [{ header: 'Domain', question, options: [answer, 'example.org'].map(label => ({ label, description: label })) }] };
  const details = { automatic: true, cancelled: false, answers: [{ questionIndex: 0, kind: 'option', question, automatic: true, answer }] };
  const event = { toolName: 'ask_user_question', input, details, isError: false, content: [] };
  await h.emit('tool_result', { ...event, toolCallId: 'failed', isError: true });
  await h.emit('tool_result', { ...event, toolCallId: 'cancelled', details: { ...details, cancelled: true } });
  await h.emit('tool_result', { ...event, toolCallId: 'domain' });
  const photo = 'Chooses random pgotos online';
  await h.input(photo);
  await h.input('Im back. Whats the problem?');
  await h.input('Modify the task then');
  const description = 'Use licensed online cat photos with visible credits.';
  await h.call({ action: 'update', id: 2, description, status: 'in_progress' });
  await h.emit('session_compact');
  await h.call({ command: check });
  await h.call({ ...done, id: 2 });
  await tick();
  assert.equal(h.requests.length, 1);
  const packet = h.packet(0);
  assert.equal(packet.original.subject, 'Build gallery');
  assert.equal(packet.candidate.after.description, description);
  assert.ok(packet.instructions.includes(photo));
  assert.deepEqual(packet.decisions, [{ question, answer, automatic: true, after: 1 }]);
  await h.settle(0, true);
  assert.deepEqual((await h.list()).map(row => row.status), ['pending', 'completed', 'pending', 'pending', 'pending']);
});

const attachment = [{ type: 'image', data: 'PRIVATE_IMAGE_SENTINEL', mimeType: 'image/png' }];

test('REQ-AGENT-341 AC3: an unsafe initial request can be restated after opt-in', async t => {
  const h = await fixture(t);
  await h.input('Use the phone layout with token=PRIVATE_SENTINEL');
  await h.call(create);
  await h.control('resume');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  const text = 'Todo #1: keep Send visible at 360px.';
  await h.input(text);
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.equal((await h.list())[0].status, 'completed');
  assert.deepEqual(h.packet(0).instructions, [text]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.doesNotMatch(JSON.stringify([h.requests[0].context, h.states, h.messages]), /PRIVATE_SENTINEL/);
});

test('REQ-AGENT-341 AC3/6: unsafe input revokes a live check without poisoning the corrected task', async t => {
  const h = await fixture(t);
  await h.prepare();
  const prior = 'Keep landscape support too.';
  await h.input(prior);
  await h.call({ command: check });
  await h.call(done);
  await tick();
  await h.input('Different boundary: Authorization: Bearer PRIVATE_SENTINEL');
  await h.settle(0, true);
  assert.equal((await h.list())[0].status, 'pending');
  await h.emit('session_compact');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.input('Todo #1: token=PRIVATE_SENTINEL');
  await h.call({ command: check }, { output: 'Before restatement' });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  const text = 'Todo #1: keep Send fully visible at 320px.';
  await h.input(text);
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: check }, { output: 'Both widths passed' });
  await h.call(done);
  await tick();
  assert.equal((await h.list())[0].status, 'completed');
  assert.deepEqual(h.packet(1).instructions, [request, prior, text]);
  assert.ok(h.packet(1).evidence.some(e => e.output === 'Both widths passed'));
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.doesNotMatch(JSON.stringify([h.requests[1].context, h.states, h.messages, h.notices]), /PRIVATE_SENTINEL|Before restatement/);
});

test('REQ-AGENT-341 AC3: an incidental ID and unrelated colon cannot resolve an image correction', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await h.call({ ...create, subject: 'Phone: Layout (#2)' });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.input('', 'interactive', attachment);
  for (const message of ['Status: is Todo #1 done?', 'Todo #1:   ', 'Phone: Layout (#2): ']) {
    await h.input(message);
    await h.call({ command: check });
    await h.call(done);
    assert.equal((await h.list())[0].status, 'in_progress', message);
    assert.match(h.states.at(-1).tasks[0].reason, /restate/i);
  }
  const text = 'Phone: Layout (#2): place Send above the keyboard.';
  await h.input(text);
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).instructions, [request, text]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3: captioned instructions require targeted text before approval', async t => {
  const h = await fixture(t);
  await h.input('Match the attached layout.', 'rpc', attachment);
  await h.call(create);
  await h.control('resume');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.emit('session_compact');
  await h.input('Still follow the screenshot.');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.equal(h.requests.length, 0);
  assert.match(h.states.at(-1).tasks[0].reason, /restate/i);
  const text = 'Todo #1: place Send on the right, fully visible at 360px.';
  await h.input(text);
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.ok(h.packet(0).instructions.includes(text));
  assert.doesNotMatch(JSON.stringify(h.requests[0].context), /PRIVATE_IMAGE_SENTINEL/);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3/6: an image-only correction revokes a live check until restated', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  await tick();
  await h.input('', 'interactive', attachment);
  await h.settle(0, true);
  assert.equal((await h.list())[0].status, 'pending');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  assert.equal(h.requests.length, 1);
  assert.match(h.states.at(-1).tasks[0].reason, /restate/i);
  const text = 'Todo #1: keep Send above the keyboard at 360px.';
  await h.input(text);
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(1).instructions, [request, text]);
  assert.doesNotMatch(JSON.stringify(h.requests[1].context), /PRIVATE_IMAGE_SENTINEL/);
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3/5: an SDK image hint cannot hide a correction or lend its task old proof', async t => {
  const h = await fixture(t);
  await h.prepare();
  const caption = 'Todo #1: use the screenshot.';
  await h.input(caption, 'rpc', attachment, { text: `${caption}\n\nImage could not be processed`, images: [] });
  await h.call(done);
  await tick();
  assert.equal(h.requests.length, 0);
  assert.match(h.states.at(-1).tasks[0].reason, /restate/i);
  const text = 'Todo #1: keep Send above the keyboard at 360px.';
  await h.input(text);
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).instructions, [request, text]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3/5: a check covers only the selected passages frozen at submission', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  const plan = (fit, other) => writeFileSync(join(h.cwd, 'plan.md'), `## Fit\n${fit}\n## Other\n${other}`);
  plan('Portrait', 'First');
  const sections = [{ path: 'plan.md', heading: 'Fit' }];
  await h.call({ ...create, metadata: { validation: { ...create.metadata.validation, sections } } });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check }, { output: 'Only portrait passed' });
  plan('Portrait and landscape', 'First');
  await h.call(done);
  await tick();
  if (h.requests.length) {
    assert.ok(!h.packet(0).evidence.some(e => e.kind === 'receipt'));
    await h.settle(0, true);
  }
  assert.notEqual((await h.list())[0].status, 'completed');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check }, { output: 'Both orientations passed' });
  plan('Portrait and landscape', 'Unrelated change');
  await h.call(done);
  await tick();
  const i = h.requests.length - 1;
  assert.ok(h.packet(i).evidence.some(e => e.text?.includes('Portrait and landscape')));
  assert.ok(h.packet(i).evidence.some(e => e.output === 'Both orientations passed'));
  assert.doesNotMatch(JSON.stringify(h.packet(i)), /Unrelated change|Only portrait passed/);
  await h.settle(i, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

for (const mode of ['default', 'advanced']) test(`REQ-AGENT-341 AC1: ${mode} seed loads its own opt-in validator`, async t => {
  const h = await fixture(t, { mode });
  await h.control('');
  assert.match(h.notices.at(-1), /Validator paused/);
  assert.equal(h.states.at(-1)?.state, 'paused');
  for (const reason of ['resume', 'new', 'fork', 'reload', 'startup']) {
    await h.control('resume');
    assert.match(h.notices.at(-1), /Validator enabled/);
    assert.equal(h.states.at(-1)?.state, 'enabled');
    await h.emit('session_shutdown', { reason: reason === 'startup' ? 'quit' : reason });
    // Reuse the same branch, including every previous opt-in. A new session
    // must not acquire permission to run checks by replaying that history.
    await h.emit('session_start', { reason });
    await h.control('');
    assert.match(h.notices.at(-1), /Validator paused/, reason);
    assert.equal(h.states.at(-1)?.state, 'paused', reason);
    await h.emit('session_compact');
    await h.emit('session_tree');
    assert.equal(h.states.at(-1)?.state, 'paused');
  }
  await h.control('resume');
  await h.control('pause');
  assert.equal(h.states.at(-1)?.state, 'paused');
  await h.input(request);
  await h.call(create);
  await h.call(done);
  assert.equal((await h.list())[0].status, 'completed');
  assert.deepEqual(h.requests, []);
});

test('REQ-AGENT-341 AC1: default off, incompatible images and child sessions never start checks', async t => {
  for (const options of [{}, { missing: 'queue' }, { missing: 'hook' }, { child: true }]) {
    const h = await fixture(t, options);
    if (options.missing || options.child) await h.control('resume');
    if (options.child) assert.deepEqual(h.states, []);
    else assert.equal(h.states.at(-1)?.state, options.missing ? 'unavailable' : 'paused');
    await h.input(request);
    await h.call(create);
    await h.call(done);
    await tick();
    assert.equal((await h.list())[0].status, 'completed');
    assert.deepEqual(h.requests, []);
    assert.deepEqual(h.messages, []);
  }
});

test('REQ-AGENT-341 AC2/3/4: delayed isolated rejection reopens A without losing B, then accepts fresh proof quietly', async t => {
  const h = await fixture(t);
  h.workflow('loop', 'enabled');
  await h.input('UNRELATED_HISTORY');
  await h.prepare();
  await h.input('Only hide next-turn submit, not Send.', 'rpc');
  await h.call({ command: check }, { nested: true });
  await h.input('SYNTHETIC_MAINTENANCE', 'extension');
  await h.call({ ...done, description: 'Updated layout' }, { nested: true });
  await h.call({ action: 'create', subject: 'B', blockedBy: [1] });
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await tick();
  assert.deepEqual((await h.list()).map(r => r.status), ['completed', 'in_progress']);
  assert.equal(h.states.at(-1).running, 1);
  assert.equal(h.states.at(-1).tasks[0].validation, 'checking');
  const [{ selected, context, options }] = h.requests;
  assert.equal(selected.id, h.ctx.model.id);
  assert.equal(options.reasoning, 'high');
  assert.deepEqual(context.messages.map(m => m.role), ['system', 'user']);
  assert.deepEqual(context.messages[0].tools ?? [], []);
  assert.doesNotMatch(JSON.stringify(context), /UNRELATED_HISTORY|PARENT_SYSTEM_SENTINEL|PROJECT_RULE_SENTINEL|PROJECT_OVERRIDE|SYNTHETIC_MAINTENANCE/);
  const packet = h.packet(0);
  assert.deepEqual(packet.instructions, [request, 'Only hide next-turn submit, not Send.']);
  assert.deepEqual(packet.criteria, [criterion]);
  assert.equal(packet.original.description, 'No desktop changes');
  assert.equal(packet.candidate.after.description, 'Updated layout');
  assert.match(packet.candidate.toolCallId, /^outer\//);
  assert.match(JSON.stringify(packet.evidence), /Phone layout after correction/);
  assert.ok(packet.evidence.some(e => e.output === proof));
  await h.settle(0, false);
  const rows = await h.list();
  assert.deepEqual(rows.map(r => [r.id, r.status]), [[1, 'pending'], [2, 'in_progress']]);
  assert.deepEqual(rows[1].blockedBy, [1]);
  assert.equal(h.states.at(-1).tasks[0].validation, 'reopened');
  assert.match(h.states.at(-1).tasks[0].reason, /M1.*Send clips/);
  assert.deepEqual(h.messages.map(m => [m.display, m.triggerTurn]), [[false, true]]);
  assert.match(h.messages[0].content, /#1.*M1.*Send clips/s);
  assert.equal(h.manager.getBranch().filter(e => e.type === 'custom' && e.customType !== 'rpiv-todo-state')
    .some(e => JSON.stringify(e.data).includes('Phone layout after correction')), false, 'no persisted packet');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  writeFileSync(join(h.cwd, 'result.md'), 'Correction tested');
  await h.call({ command: check }, { output: 'Now fits' });
  await h.call(done);
  await tick();
  assert.notEqual(h.packet(1).attempt, packet.attempt);
  assert.match(h.packet(1).previous, /Send clips/);
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.equal((await h.list())[0].status, 'completed');
  assert.equal(h.messages.length, 1, 'acceptance is quiet');
  await h.emit('session_compact');
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3: batch-created tasks carry their own evidence across compaction, not their siblings', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  const { action, ...a } = create;
  const plan = join(h.cwd, 'plan.md');
  writeFileSync(plan, '# Plan\n## Fit\nNo clipping.\n## Other\nSibling instructions only.');
  const description = `READ FIRST at task start/resume: ${plan}\nOwn section: Fit\nThen: Verify Send.`;
  const validation = { ...a.metadata.validation, sections: [{ path: 'plan.md', heading: 'Fit' }] };
  await h.call({ action, tasks: [{ ...a, description, metadata: { validation } }, { subject: 'Sibling task only' }] });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.input('Todo #1: Also check portrait mode.');
  await h.emit('session_compact');
  await h.call({ command: check });
  await h.call({ ...done, metadata: { validation: null, approved: true } });
  await tick();
  assert.deepEqual(h.packet(0).instructions, [request, 'Todo #1: Also check portrait mode.']);
  assert.match(JSON.stringify(h.packet(0).evidence), /No clipping/);
  assert.doesNotMatch(JSON.stringify(h.packet(0)), /Sibling/);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-344 AC1: after resume the agent can distinguish provisional work and reread the gap from Todo', async t => {
  const h = await fixture(t);
  await h.prepare();
  assert.match(await h.call(done, { readText: true }), /checking/i);
  await tick();
  await h.call({ action: 'create', subject: 'B' });
  assert.match(await h.call({ action: 'list' }, { readText: true }), /#1.*checking/i);
  assert.doesNotMatch(await h.call({ action: 'list', status: 'pending' }, { readText: true }), /#1/);
  await h.settle(0, false);
  await h.emit('session_compact');
  const read = id => h.call({ action: 'get', id }, { readText: true });
  assert.match(await read(1), /#1.*pending.*M1.*Send clips at 360px/is);
  assert.doesNotMatch(await read(2), /M1|Send clips|checking/i);
  assert.equal(h.messages.length, 1);
  await h.emit('session_shutdown', { reason: 'resume' });
  await h.emit('session_start', { reason: 'resume' });
  assert.equal(h.states.at(-1).state, 'paused');
  assert.doesNotMatch(await read(1), /M1|Send clips|checking/i);
  await h.control('resume');
  assert.match(await read(1), /M1.*Send clips at 360px/);
  assert.equal(h.requests.length, 1);
  assert.equal(h.messages.length, 1);
});

test('REQ-AGENT-341 AC5: an unchanged resubmission cannot spin after rejection or fabricate acceptance', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.call(done);
  await tick();
  await h.settle(0, false);
  await h.call({ ...done, metadata: { accepted: true } });
  await tick();
  assert.equal((await h.list())[0].status, 'pending');
  assert.equal(h.requests.length, 1);
  assert.equal(h.messages.length, 1);
});

test('REQ-AGENT-341 AC4: queued checks hold no foreground work and cannot run after cancellation', async t => {
  const h = await fixture(t, { queued: true });
  await h.prepare();
  await h.call(done);
  await h.call({ action: 'create', subject: 'Next' });
  await tick();
  assert.equal(h.states.at(-1).queued, 1);
  assert.equal(h.states.at(-1).running, 0);
  assert.deepEqual(h.requests, []);
  await h.control('pause');
  await h.control('resume');
  await h.jobs[0]();
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.messages, []);
  assert.notEqual(h.states.at(-1).tasks[0]?.validation, 'accepted');
});

for (const mode of ['edit', 'delete', 'reuse', 'switch', 'pause', 'abort', 'reload', 'compact']) {
  test(`REQ-AGENT-341 AC6: revoked ${mode} outcomes cannot resurrect or approve stale work`, async t => {
    const h = await fixture(t);
    await h.prepare();
    await h.call(done);
    await tick();
    assert.ok(h.requests[0]);
    if (mode === 'edit') await h.call({ action: 'update', id: 1, subject: 'Changed' });
    if (mode === 'delete') await h.call({ action: 'delete', id: 1 });
    if (mode === 'reuse') {
      await h.call({ action: 'clear' });
      await h.call({ action: 'create', subject: 'Replacement' });
    }
    if (mode === 'switch') { h.manager.resetLeaf(); await h.emit('session_tree'); }
    if (mode === 'compact') await h.emit('session_compact');
    if (mode === 'pause') { await h.control('pause'); await h.control('resume'); }
    if (mode === 'abort') await h.emit('agent_settled', { aborted: true });
    if (mode === 'reload') { await h.emit('session_shutdown', { reason: 'reload' }); await h.emit('session_start', { reason: 'reload' }); }
    const current = structuredClone(await h.list());
    await h.settle(0, false);
    assert.deepEqual(await h.list(), current);
    assert.deepEqual(h.messages, []);
    assert.notEqual(h.states.at(-1).tasks[0]?.validation, 'accepted');
    assert.equal(h.states.at(-1).running, 0);
    if (mode === 'switch') assert.equal(h.states.at(-1).state, 'paused');
    if (mode === 'compact' || mode === 'reload') {
      assert.equal(h.states.at(-1).state, mode === 'compact' ? 'enabled' : 'paused');
      assert.ok(current[0].status === 'pending' || h.states.at(-1).tasks[0].validation === 'unverified');
    }
  });
}

for (const failure of ['malformed', 'stale file', 'failed tool', 'invented criterion', 'provider error']) {
  test(`REQ-AGENT-341 AC5: ${failure} never counts as verified`, async t => {
    const h = await fixture(t);
    await h.prepare();
    if (failure === 'failed tool') await h.call({ command: check }, { output: 'Failed 1 test', error: true });
    await h.call(done);
    await tick();
    if (failure === 'malformed') h.requests[0].finish('PASSED');
    if (failure === 'provider error') h.requests[0].finish('provider-private-text', 'error');
    if (failure === 'invented criterion') await h.settle(0, true, 'Fine', 'X');
    if (failure === 'stale file') {
      writeFileSync(join(h.cwd, 'result.md'), 'Changed after evaluation started');
      await h.settle(0, true);
    }
    if (failure === 'failed tool' && h.requests[0]) await h.settle(0, true);
    await tick();
    assert.equal((await h.list())[0].status, 'pending');
    assert.notEqual(h.states.at(-1).tasks[0]?.validation, 'accepted');
    assert.doesNotMatch(JSON.stringify(h.messages), /provider-private-text/);
  });
}

test('REQ-AGENT-341 AC3: a missing contract requires evidence rather than a guessed pass or repeated checks', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await h.call({ action: 'create', subject: 'Unspecified' });
  for (let i = 0; i < 2; i++) {
    await h.call(done);
    await tick();
    assert.equal((await h.list())[0].status, 'pending');
  }
  assert.equal(h.requests.length, 0);
  assert.ok(h.messages.length <= 1);
  assert.match(h.states.at(-1).tasks[0].reason, /criteria|contract|evidence|proof/i);
});

test('REQ-AGENT-341 AC4: a timed-out provider releases the slot without approving or retrying', async t => {
  const h = await fixture(t);
  await h.prepare();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await h.call(done);
  await tick();
  t.mock.timers.tick(600_001);
  await tick();
  assert.equal(h.requests[0].options.signal.aborted, true);
  assert.equal((await h.list())[0].status, 'pending');
  assert.equal(h.states.at(-1).running, 0);
  assert.equal(h.requests.length, 1);
});

test('REQ-AGENT-341 AC7: only the last acceptance releases a live final wait, never an unsolicited wake', async t => {
  const h = await fixture(t);
  h.manager.appendCustomEntry('goal-state', { goal: { id: 'owned-goal', status: 'active' } });
  h.workflow('goal', 'active');
  await h.prepare();
  await h.call(done);
  await tick();
  await h.call({ ...create, subject: 'Another layout' });
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await h.call({ command: check });
  await h.call({ ...done, id: 2 });
  await tick();
  const gate = h.gate();
  assert.equal(gate.pending(), true);
  assert.equal(gate.hold('owned-goal'), true);
  assert.equal(gate.waiting(), true);
  await h.settle(1, true);
  assert.equal(gate.waiting(), true);
  assert.deepEqual(h.messages, []);
  await h.settle(0, true);
  await h.emit('agent_settled', { aborted: false });
  assert.equal(gate.pending(), false);
  assert.equal(gate.waiting(), false);
  assert.deepEqual(h.messages.map(m => [m.display, m.triggerTurn]), [[false, true]]);
});

for (const loop of ['enabled', 'paused']) for (const goal of ['active', 'none']) {
  test(`REQ-AGENT-344 AC4: ${loop} Loop and ${goal} Goal keep independent ownership`, async t => {
    const h = await fixture(t);
    h.workflow('loop', loop);
    h.workflow('goal', goal);
    await h.prepare();
    await h.call(done);
    await tick();
    await h.settle(0, false);
    assert.equal((await h.list())[0].status, 'pending');
    assert.deepEqual(h.messages.map(m => [m.display, m.triggerTurn]), [[false, loop === 'enabled' || goal === 'active']]);
  });
}

test('REQ-AGENT-341 AC7: pausing after a final wait cancels the wake, not the independent verdict', async t => {
  const h = await fixture(t);
  h.manager.appendCustomEntry('goal-state', { goal: { id: 'g', status: 'active' } });
  h.workflow('goal', 'active');
  await h.prepare();
  await h.call(done);
  await tick();
  assert.equal(h.gate().hold('g'), true);
  h.workflow('goal', 'resumable');
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.deepEqual(h.messages, []);
});

for (const delayed of [false, true]) test(`REQ-AGENT-341 AC7: replacing an active Goal revokes its ${delayed ? 'deferred' : 'live'} wake`, async t => {
  const h = await fixture(t);
  const activate = id => {
    h.manager.appendCustomEntry('goal-state', { goal: { id, status: 'active' } });
    h.workflow('goal', 'active');
  };
  activate('owner');
  await h.prepare();
  await h.call(done);
  await tick();
  assert.equal(h.gate().hold('owner'), true);
  if (delayed) {
    h.ctx.isIdle = () => false;
    await h.settle(0, true);
  }
  activate('replacement');
  assert.equal(h.gate().waiting(), false);
  if (!delayed) await h.settle(0, true);
  h.ctx.isIdle = () => true;
  await h.emit('agent_settled');
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-341 AC3: an opt-in after creation can bind the original request but not intervening chat', async t => {
  const h = await fixture(t);
  await h.input(request);
  await h.call(create);
  await h.input('UNRELATED_AFTER_CREATE');
  await h.control('resume');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).instructions, [request]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3: an unsafe correction cannot be silently omitted to let an older requirement pass', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.input('Different boundary: Authorization: Bearer SECRET_SENTINEL');
  await h.call(done);
  await tick();
  assert.equal(h.requests.length, 0);
  assert.notEqual((await h.list())[0].status, 'completed');
  assert.doesNotMatch(JSON.stringify(h.states), /SECRET_SENTINEL/);
});

test('REQ-AGENT-341 AC6: malformed persisted feedback cannot become an approval or a display reason', async t => {
  const h = await fixture(t);
  await h.prepare();
  h.manager.appendCustomEntry('codeflare:todo-validation', null);
  h.manager.appendCustomEntry('codeflare:todo-validation', { feedback: { id: 1, validation: 'reopened', reason: 'unsafe\nSECRET_SENTINEL' } });
  await h.emit('session_compact');
  assert.equal(h.states.at(-1).state, 'enabled');
  assert.doesNotMatch(JSON.stringify(h.states.at(-1)), /SECRET_SENTINEL|accepted/);
});

test('REQ-AGENT-341 AC3: a changed artifact cannot reuse the previous successful proof', async t => {
  const h = await fixture(t);
  await h.prepare();
  writeFileSync(join(h.cwd, 'result.md'), 'Different layout, not checked');
  await h.call(done);
  await tick();
  if (h.requests.length) await h.settle(0, true);
  assert.notEqual((await h.list())[0].status, 'completed');
  assert.match(h.states.at(-1).tasks[0].reason, /rerun|changed|proof/i);
});

test('REQ-AGENT-341 AC4: late queue registration enables only the owning manager', async t => {
  const h = await fixture(t, { missing: 'queue' });
  assert.equal(h.states.at(-1).state, 'unavailable');
  globalThis[queueKey].set(h.manager, run => run());
  await h.emit('before_agent_start', { messageType: 'user', systemPrompt: 'Use native tools' });
  assert.equal(h.states.at(-1).state, 'paused');
  await h.prepare();
  await h.call(done);
  await tick();
  await h.settle(0, true);
  await h.call({ action: 'update', id: 1, subject: 'Revised requirement' });
  assert.notEqual(h.states.at(-1).tasks[0]?.validation, 'accepted');
});

test('REQ-AGENT-344 AC3: a deferred correction reaches the next safe boundary once', async t => {
  const h = await fixture(t);
  h.workflow('loop', 'enabled');
  await h.prepare();
  await h.call(done);
  await tick();
  h.ctx.isIdle = () => false;
  await h.settle(0, false);
  assert.deepEqual(h.messages, []);
  h.ctx.isIdle = () => true;
  await h.emit('agent_settled', { aborted: false });
  await h.emit('agent_settled', { aborted: false });
  assert.deepEqual(h.messages.map(m => [m.display, m.triggerTurn]), [[false, true]]);
});

test('REQ-AGENT-344 AC3: a completion batch cannot skip validation or interrupt a running tool', async t => {
  const h = await fixture(t);
  h.workflow('loop', 'enabled');
  await h.prepare();
  const message = { role: 'assistant', timestamp: Date.now(), content: [
    { type: 'toolCall', id: 'a', name: 'todo', arguments: done },
    { type: 'toolCall', id: 'b', name: 'goal_complete', arguments: { goal_id: 'g', summary: 'Done' } },
  ] };
  h.manager.appendMessage(message);
  await h.emit('message_end', { message });
  const replies = await h.emit('tool_call', { toolCallId: 'b', toolName: 'goal_complete', input: message.content[1].arguments });
  assert.ok(replies.some(r => r.block));
  assert.equal(h.gate().waiting(), false);
  await h.call(done);
  await tick();
  h.ctx.isIdle = () => false;
  await h.settle(0, false);
  assert.ok(h.messages.every(m => !m.triggerTurn));
  assert.equal((await h.list())[0].status, 'pending');
});

test('REQ-AGENT-341 AC1: a persisted SDK fork restores feedback but not activation, even after resume or reload', async t => {
  const h = await fixture(t, { persisted: true });
  await h.prepare();
  await h.call(done);
  await tick();
  await h.settle(0, false);
  const parent = h.manager.getSessionFile();
  await h.emit('session_shutdown', { reason: 'fork' });
  const fork = h.manager.createBranchedSession(h.manager.getLeafId());
  assert.ok(existsSync(fork));
  assert.equal(h.manager.getHeader().parentSession, parent);
  for (const reason of ['fork', 'resume', 'reload']) {
    h.states.length = 0;
    await h.emit('session_start', { reason, previousSessionFile: parent });
    await h.control('');
    assert.equal(h.states.at(-1)?.state, 'paused', reason);
    assert.match(h.notices.at(-1), /Send clips/);
    await h.control('resume');
    assert.equal(h.states.at(-1).state, 'enabled');
    if (reason !== 'reload') await h.emit('session_shutdown', { reason: 'resume' });
  }
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(1).instructions, [request]);
  await h.settle(1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

async function twoTasks(t, sibling = 'Keyboard access', subject = create.subject) {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  const { action, ...a } = create;
  await h.call({ action, tasks: [{ ...a, subject }, { ...a, subject: sibling }] });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  return h;
}

for (const correction of [
  'Correction for Todo #2: keep Tab accessible.', 'Task 2 needs Tab access.', 'Correction (#2): keep 1 tab at 320 px.',
  'Keyboard access: preserve Tab.', 'Correction for task Keyboard access: preserve Tab.',
]) {
  test(`REQ-AGENT-341 AC3: only the pending sibling receives ${correction}`, async t => {
    const h = await twoTasks(t);
    await h.input(correction);
    await h.emit('session_compact');
    for (const id of [1, 2]) {
      if (id === 2) await h.call({ action: 'update', id, status: 'in_progress' });
      await h.call({ command: check });
      await h.call({ ...done, id });
      await tick();
      assert.equal(h.states.at(-1).tasks.find(row => row.id === id)?.validation, 'checking');
      assert.deepEqual(h.packet(id - 1).instructions, id === 1 ? [request] : [request, correction]);
      await h.settle(id - 1, true);
    }
  });
}

for (const text of [
  'Apply that correction too.', '#1 needs portrait. #2 needs Tab.', 'Phone layout: portrait.\nKeyboard access: Tab.',
  'Phone layout: keep portrait, Keyboard access: retain Tab', 'Phone layout: portrait and Keyboard access: Tab',
]) {
  test(`REQ-AGENT-341 AC3: shared input stays contextual across compaction: ${text}`, async t => {
    const h = await twoTasks(t);
    await h.input(text);
    await h.emit('session_compact');
    await h.call({ command: check });
    await h.call(done);
    await tick();
    assert.deepEqual(h.packet(0).instructions, [request, text]);
    assert.deepEqual(h.packet(0).contextual, [1]);
    await h.settle(0, true);
  });
}

for (const early of [false, true]) test(`REQ-AGENT-341 AC3: contract repair cannot replace the original task (${early ? 'before' : 'after'} opt-in)`, async t => {
  const h = await fixture(t);
  if (!early) await h.control('resume');
  await h.input(request);
  await h.call({ action: 'create', subject: 'Phone layout', description: 'Preserve Send and keyboard.' });
  await h.call({ action: 'update', id: 1, description: 'Preserve portrait too.' });
  if (early) await h.control('resume');
  await h.call({ action: 'update', id: 1, status: 'in_progress', subject: 'Layout', description: 'Check only desktop.', metadata: create.metadata });
  await h.emit('session_compact');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  assert.equal(packet.original.subject, 'Phone layout');
  assert.equal(packet.original.description, 'Preserve Send and keyboard.');
  assert.equal(packet.original.metadata?.validation, undefined);
  assert.ok(packet.amendments.some(row => row.description === 'Preserve portrait too.'));
  assert.equal(packet.candidate.after.description, 'Check only desktop.');
  assert.deepEqual(packet.criteria, [criterion]);
  assert.ok(packet.evidence.some(e => e.output === proof));
  await h.settle(0, false);
  assert.equal((await h.list())[0].status, 'pending');
});

test('REQ-AGENT-341 AC3: repairing metadata cannot bypass missing original plan evidence', async t => {
  const h = await fixture(t);
  await h.control('resume');
  await h.input(request);
  await h.call({ action: 'create', subject: 'Phone layout', description: 'READ FIRST: plan.md\nOwn section: Portrait' });
  await h.call({ action: 'update', id: 1, status: 'in_progress', description: 'No plan', metadata: create.metadata });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.equal(h.requests.length, 0);
  assert.equal((await h.list())[0].status, 'in_progress');
});

for (const mode of ['worktree', 'index']) test(`REQ-AGENT-341 AC5: a ${mode} executable-bit change invalidates proof`, async t => {
  const h = await fixture(t);
  const file = join(h.cwd, 'result.md');
  const git = (...args) => execFileSync('git', args, { cwd: h.cwd });
  chmodSync(file, 0o755);
  git('init', '-q');
  git('add', 'result.md');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture');
  await h.prepare();
  if (mode === 'index') {
    // --chmod also stages worktree contents. Keep the old staged blob byte-identical.
    const blob = git('rev-parse', ':result.md').toString().trim();
    git('update-index', '--cacheinfo', `100644,${blob},result.md`);
    assert.equal(git('rev-parse', ':result.md').toString().trim(), blob);
  } else chmodSync(file, 0o644);
  await h.call(done);
  await tick();
  if (h.requests.length) await h.settle(0, true);
  assert.notEqual((await h.list())[0].status, 'completed');
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  await h.settle(h.requests.length - 1, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

for (const change of ['amended', 'checking', 'accepted']) test(`REQ-AGENT-344 AC4: a deferred rejection cannot wake ${change} work`, async t => {
  const h = await fixture(t);
  h.workflow('loop', 'enabled');
  await h.prepare();
  await h.call(done);
  await tick();
  h.ctx.isIdle = () => false;
  await h.settle(0, false);
  await h.call({ action: 'update', id: 1, status: 'in_progress', description: 'Retested phone layout' });
  if (change !== 'amended') {
    await h.call({ command: check });
    await h.call(done);
    await tick();
    if (change === 'accepted') await h.settle(1, true);
  }
  h.ctx.isIdle = () => true;
  await h.emit('agent_settled', { aborted: false });
  assert.deepEqual(h.messages, []);
  if (change === 'checking') {
    await h.settle(1, false, 'New finding');
    assert.equal(h.messages.length, 1);
    assert.match(h.messages[0].content, /New finding/);
  }
});

test('REQ-AGENT-341 AC3: resume retains every paused amendment exactly once even after a revert', async t => {
  const h = await fixture(t);
  await h.prepare();
  await h.control('pause');
  const update = description => h.call({ action: 'update', id: 1, description });
  await update('Also preserve landscape.');
  await update(create.description);
  await h.control('resume');
  await h.control('pause');
  await h.control('resume');
  await h.emit('session_compact');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  const packet = h.packet(0);
  assert.equal(packet.original.description, create.description);
  assert.deepEqual(packet.amendments.map(a => a.description), ['Also preserve landscape.', create.description]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

for (const bound of [false, true]) test(`REQ-AGENT-341 AC3: paused correction targets only its pending sibling (bound=${bound})`, async t => {
  const h = await fixture(t);
  if (bound) await h.control('resume');
  await h.input(request);
  const { action, ...a } = create;
  await h.call({ action, tasks: [a, { ...a, subject: 'Keyboard access' }] });
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.control('pause');
  const correction = 'Todo #2: preserve Tab order.';
  await h.input(correction);
  await h.input('UNRELATED_CHAT');
  await h.input('Todo #1: SYNTHETIC_MAINTENANCE', 'extension');
  await h.emit('session_compact');
  assert.equal(h.states.at(-1).state, 'paused');
  assert.deepEqual(h.requests, []);
  await h.control('resume');
  await h.control('pause');
  await h.control('resume');
  for (const id of [1, 2]) {
    if (id === 2) await h.call({ action: 'update', id, status: 'in_progress' });
    await h.call({ command: check });
    await h.call({ ...done, id });
    await tick();
    assert.deepEqual(h.packet(id - 1).instructions, id === 1 ? [request] : [request, correction]);
    await h.settle(id - 1, true);
  }
});

test('REQ-AGENT-341 AC3: a paused mixed correction remains contextual after resume', async t => {
  const h = await twoTasks(t);
  await h.control('pause');
  await h.input('Phone layout: portrait, Keyboard access: Tab');
  await h.control('resume');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).contextual, [1]);
  await h.settle(0, true);
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await h.call({ command: check });
  await h.call({ ...done, id: 2 });
  await tick();
  assert.deepEqual(h.packet(1).instructions, [request, 'Phone layout: portrait, Keyboard access: Tab']);
  assert.deepEqual(h.packet(1).contextual, [1]);
  await h.settle(1, true);
});

for (const [subject, sibling, correction] of [
  ['Phone layout', 'Layout', 'Phone layout: preserve portrait.'],
  ['Fix redirect (#2)', 'Keyboard access', 'Fix redirect (#2): preserve the query string.'],
  ['Phone: Layout', 'Layout', 'Phone: Layout: preserve portrait.'],
  ['Phone: Layout', 'Phone', 'Phone: Layout: preserve portrait.'],
]) test(`REQ-AGENT-341 AC3/6: the complete label ${subject} leaves checking sibling ${sibling} alone`, async t => {
  const h = await twoTasks(t, sibling, subject);
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await h.call({ command: check });
  await h.call({ ...done, id: 2 });
  await tick();
  assert.equal(h.states.at(-1).tasks[0].validation, 'checking');
  await h.input(correction);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks.find(row => row.id === 2).validation, 'accepted');
  assert.equal((await h.list())[1].status, 'completed');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(1).instructions, [request, correction]);
  await h.settle(1, true);
  assert.deepEqual(h.messages, []);
});

for (const [sibling, correction, subject] of [
  ['Layout', 'Phone layout: portrait and Layout: landscape.'],
  ['Phone layout', 'Phone layout: preserve portrait.'],
  ['Keyboard access', 'Fix redirect (#2): keep the query string and #2: preserve Tab.', 'Fix redirect (#2)'],
  ['Layout', '#2: landscape and Phone: Layout: portrait.', 'Phone: Layout'],
  ['Layout', 'Phone: Layout: portrait and Layout: landscape.', 'Phone: Layout'],
  ['Layout: Portrait', 'Phone: Layout: Portrait: keep Send visible.', 'Phone: Layout'],
  ['Keyboard access', '(#2): preserve Tab.', '(#2)'],
  ['Keyboard access', '#1,#2: preserve Tab.', '#2'],
  ['Keyboard access', '#1 + #2: preserve Tab.', '#1 + #2'],
  ['Keyboard access', 'Todo #2: preserve Tab.', 'Todo #2'],
]) test(`REQ-AGENT-341 AC3: separately labeled or duplicate subjects retain context: ${correction}`, async t => {
  const h = await twoTasks(t, sibling, subject);
  await h.input(correction);
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await h.call({ command: check });
  for (const id of [1, 2]) {
    await h.call({ ...done, id });
    await tick();
    assert.deepEqual(h.packet(id - 1).instructions, [request, correction]);
    assert.deepEqual(h.packet(id - 1).contextual, [1]);
    await h.settle(id - 1, true);
  }
});

for (const paused of [false, true]) test(`REQ-AGENT-341 AC3: adjacent IDs limit context to the named tasks (paused=${paused})`, async t => {
  const h = await twoTasks(t);
  await h.call({ ...create, subject: 'Navigation' });
  if (paused) await h.control('pause');
  await h.input('#1,#2: retain keyboard access.');
  if (paused) await h.control('resume');
  await h.call({ action: 'update', id: 3, status: 'in_progress' });
  await h.call({ command: check });
  await h.call({ ...done, id: 3 });
  await tick();
  assert.deepEqual(h.packet(0).instructions, [request]);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks.find(row => row.id === 3).validation, 'accepted');
  for (const id of [1, 2]) {
    if (id === 2) await h.call({ action: 'update', id, status: 'in_progress' });
    await h.call({ command: check });
    await h.call({ ...done, id });
    await tick();
    assert.deepEqual(h.packet(id).instructions, [request, '#1,#2: retain keyboard access.']);
    assert.deepEqual(h.packet(id).contextual, [1]);
    await h.settle(id, true);
    assert.equal(h.states.at(-1).tasks.find(row => row.id === id).validation, 'accepted');
  }
});

for (const [mixed, correction, subject, sibling] of [
  [false, 'Todo #1: verify portrait at 320 px.'],
  [true, 'Todo #1: verify portrait at 320 px.'],
  [false, 'Phone: Layout: verify portrait at 320 px.', 'Phone: Layout', 'Layout'],
]) test(`REQ-AGENT-341 AC3/5: only the corrected task needs new proof (clarification=${mixed}): ${correction}`, async t => {
  const h = await twoTasks(t, sibling, subject);
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  if (mixed) await h.input('Phone layout: portrait, Keyboard access: Tab.');
  await h.call({ command: check }, { output: 'Before correction' });
  await h.input(correction);
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).instructions, mixed ? [request, 'Phone layout: portrait, Keyboard access: Tab.', correction] : [request, correction]);
  await h.settle(0, true);
  assert.equal((await h.list())[0].status, 'pending', 'old proof cannot support the new obligation');
  assert.match(h.states.at(-1).tasks.find(row => row.id === 1).reason, /rerun/i);
  if (!mixed) {
    await h.call({ ...done, id: 2 });
    await tick();
    assert.deepEqual(h.packet(1).instructions, [request]);
    assert.ok(h.packet(1).evidence.some(e => e.output === 'Before correction'));
    await h.settle(1, true);
    assert.equal(h.states.at(-1).tasks.find(row => row.id === 2).validation, 'accepted');
  }
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call({ command: check }, { output: 'After correction' });
  await h.call(done);
  await tick();
  const retry = h.requests.length - 1;
  assert.ok(h.packet(retry).evidence.some(e => e.output === 'After correction'));
  await h.settle(retry, true);
  assert.equal(h.states.at(-1).tasks.find(row => row.id === 1).validation, 'accepted');
});

test('REQ-AGENT-341 AC3/6: a checking correction revokes only that attempt and requires fresh proof', async t => {
  const h = await twoTasks(t);
  h.workflow('loop', 'enabled');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.equal(h.states.at(-1).tasks[0].validation, 'checking');
  const correction = 'Todo #1: preserve portrait mode.';
  await h.input(correction);
  await h.settle(0, true);
  await h.emit('agent_settled');
  assert.deepEqual((await h.list()).map(r => r.status), ['pending', 'pending']);
  assert.equal(h.states.at(-1).tasks[0].validation, 'reopened');
  assert.deepEqual(h.messages, [], 'the user correction already arrived, do not wake again');
  await h.call({ action: 'update', id: 2, status: 'in_progress' });
  await h.call({ command: check });
  await h.call({ ...done, id: 2 });
  await tick();
  assert.deepEqual(h.packet(1).instructions, [request]);
  await h.settle(1, true);
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(2).instructions, [request, correction]);
  assert.notEqual(h.packet(0).attempt, h.packet(2).attempt);
  await h.settle(2, true);
  assert.deepEqual(h.states.at(-1).tasks.map(r => r.validation), ['accepted', 'accepted']);
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-341 AC6/7: a correction to the last checking task cancels its final wait', async t => {
  const h = await fixture(t, { queued: true });
  h.manager.appendCustomEntry('goal-state', { goal: { id: 'g', status: 'active' } });
  h.workflow('goal', 'active');
  await h.prepare();
  await h.call(done);
  assert.equal(h.gate().hold('g'), true);
  await h.input('Phone layout: keep Send visible.');
  assert.equal(h.gate().waiting(), false);
  await h.jobs[0]();
  await h.emit('agent_settled');
  assert.equal((await h.list())[0].status, 'pending');
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.messages, []);
});

test('REQ-AGENT-341 AC3/5: original and intermediate commands remain provable after repair', async t => {
  const h = await fixture(t);
  const intermediate = { ...criterion, id: 'M2', requirement: 'Keep Tab reachable', check: 'verify keyboard' };
  const newest = { ...criterion, id: 'M3', requirement: 'Preserve drafts', check: 'verify drafts' };
  await h.control('resume');
  await h.input(request);
  await h.call({ ...create, metadata: { validation: { criteria: [criterion] } } });
  await h.call({ action: 'update', id: 1, metadata: { validation: { criteria: [intermediate] } } });
  await h.call({ action: 'update', id: 1, status: 'in_progress',
    metadata: { validation: { criteria: [newest], files: ['result.md'] } } });
  const submit = async (i, checks) => {
    for (const command of checks) await h.call({ command }, { output: `${command} passed` });
    await h.call(done);
    await tick();
    const packet = h.packet(i);
    assert.deepEqual(packet.criteria.map(c => c.id).sort(), ['M1', 'M2', 'M3']);
    const receipts = packet.evidence.filter(e => e.kind === 'receipt');
    assert.deepEqual(receipts.map(e => e.command).sort(), [...checks].sort());
    h.requests[i].finish(JSON.stringify({ attempt: packet.attempt, findings: packet.criteria.map(({ id }) => ({
      id, verdict: 'SATISFIED', reason: 'Verified against the result', evidence: packet.evidence.map(e => e.id),
    })) }));
    await tick();
  };
  await submit(0, [intermediate.check, newest.check]);
  assert.equal((await h.list())[0].status, 'pending');
  assert.match(h.states.at(-1).tasks[0].reason, /verify 360px/);
  await h.call({ action: 'update', id: 1, status: 'in_progress' });
  await submit(1, [check, intermediate.check, newest.check]);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});

test('REQ-AGENT-341 AC3: a narrowing repair cannot freeze an incomplete baseline', async t => {
  const h = await fixture(t);
  const files = ['result.md', 'keys.md'];
  writeFileSync(join(h.cwd, 'keys.md'), 'Tab verified');
  await h.control('resume');
  await h.input(request);
  await h.call({ ...create, metadata: { validation: { files, criteria: [] } } });
  await h.call({ action: 'update', id: 1, status: 'in_progress', metadata: create.metadata });
  await h.call({ command: check });
  await h.call(done);
  assert.equal((await h.list())[0].status, 'in_progress');
  assert.deepEqual(h.requests, []);
  await h.call({ action: 'update', id: 1, metadata: { validation: { files, criteria: [criterion] } } });
  await h.call({ command: check });
  await h.call(done);
  await tick();
  assert.deepEqual(h.packet(0).evidence.filter(e => e.kind === 'file').map(e => e.path), files);
  await h.settle(0, true);
  assert.equal(h.states.at(-1).tasks[0].validation, 'accepted');
});
