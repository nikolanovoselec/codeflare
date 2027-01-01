import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const ciModules = join(repo, 'preseed/agents/pi/node_modules');
const modules = existsSync(ciModules) ? ciModules : '/opt/codeflare/pi-agent/npm/node_modules';
const name = '@dumbmice/pi-todo-loop';
const patch = join(repo, 'scripts/patch-pi-todo-loop-default-pause.mjs');

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'pi-todoloop-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const imageModules = join(home, 'image', 'node_modules');
  const pkg = join(imageModules, name);
  const archive = fileURLToPath(new URL('../__fixtures__/dumbmice-pi-todo-loop-0.4.4.tgz', import.meta.url));
  assert.equal(`sha512-${createHash('sha512').update(readFileSync(archive)).digest('base64')}`,
    'sha512-nd1xXr7HwqDPqO0hMbzx+KwRCy0poZeE7m5EzhDqT2ay3+lvCRC7l7xhbzd8g1jv/SK7X8c6qc3pmIqW4VYZiw==');
  mkdirSync(pkg, { recursive: true });
  execFileSync('tar', ['-xzf', archive, '-C', pkg, '--strip-components=1', '--no-same-owner']);
  return { home, imageModules, pkg };
}

function transform(pkg) {
  const result = spawnSync(process.execPath, [patch, pkg], { encoding: 'utf8', timeout: 10_000 });
  if (result.error) throw result.error;
  return result;
}

test('REQ-AGENT-111: Pi registers Todo Loop paused for startup, new and resumed sessions', async (t) => {
  const { home, imageModules, pkg } = fixture(t);
  for (let i = 0; i < 2; i++) {
    const result = transform(pkg);
    assert.equal(result.status, 0, result.stderr);
  }
  const agentDir = join(home, '.pi', 'agent');
  const npmDir = join(agentDir, 'npm');
  const extensionDir = join(agentDir, 'extensions');
  const alias = join(repo, 'preseed/agents/pi/extensions/loop-command.ts');
  const reports = [];
  const workflow = Symbol.for('fixture.workflow-state');
  globalThis[workflow] = reports;
  t.after(() => { delete globalThis[workflow]; });
  mkdirSync(extensionDir, { recursive: true });
  writeFileSync(join(extensionDir, 'observe.ts'), `export default function(pi) {
    // Codeflare exposes capability, but leaves todo registered and inactive until requested.
    for (const name of ['capability', 'todo']) pi.registerTool({
      name, label: name, description: name, defaultActive: name !== 'todo', parameters: { type: 'object', properties: {} },
      execute: async () => { throw new Error('Loop must not invoke tools'); },
    });
    pi.events.on('codeflare:workflow:loop', ({ session, state }) => {
      globalThis[Symbol.for('fixture.workflow-state')].push({ session, state });
    });
  }`);
  function expectState(session, state) {
    assert.equal(reports.at(-1)?.state, state);
    assert.ok(reports.at(-1)?.session === session.sessionManager, 'the report belongs to the exact SDK manager');
  }
  const cwd = join(home, 'workspace');
  const sessions = join(home, 'sessions');
  mkdirSync(npmDir, { recursive: true });
  mkdirSync(cwd);
  if (existsSync(alias)) cpSync(alias, join(extensionDir, 'loop-command.ts'));
  // Same resolver path as a restored profile: settings are synced, npm modules are image-owned.
  symlinkSync(imageModules, join(npmDir, 'node_modules'), 'dir');
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({
    packages: [`npm:${name}@0.4.4`], retry: { enabled: false }, compaction: { enabled: false },
  }));
  writeFileSync(join(agentDir, 'todo-loop.json'), '{"maxRounds":1}');
  for (const [key, value] of Object.entries({ HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1', TMPDIR: home })) {
    const original = process.env[key];
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
    process.env[key] = value;
  }
  const load = (name) => import(pathToFileURL(join(modules, '@earendil-works', name, 'dist/index.js')).href);
  const { createAssistantMessageEventStream } = await load('pi-ai');
  const { createAgentSessionRuntime, createAgentSessionServices, createAgentSessionFromServices, ModelRuntime, SessionManager } = await load('pi-coding-agent');
  const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, 'auth.json'), refreshOnCreate: false });
  await modelRuntime.setRuntimeApiKey('anthropic', 'offline-test-key');
  const model = modelRuntime.getModels('anthropic')[0];
  assert.ok(model);
  const createRuntime = (sessionManager) => createAgentSessionRuntime(async ({ sessionManager, sessionStartEvent }) => {
    const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime });
    return { ...await createAgentSessionFromServices({ services, sessionManager, sessionStartEvent, model }), services,
      diagnostics: services.diagnostics };
  }, { cwd, agentDir, sessionManager });

  let replies = 0;
  const batches = [];
  const wait = (id, reason) => ({ type: 'toolCall', id, name: 'todo_loop_block', arguments: { reason } });
  const deliveredContinuations = new Set();
  const notifications = [];
  async function bind(session, mode) {
    session.agent.streamFunction = (_model, context) => {
      for (const message of context.messages) {
        if (!Array.isArray(message.content)) continue;
        for (const part of message.content) {
          if (part.type === 'text' && part.text.includes('Continue with the open todo tasks')) deliveredContinuations.add(part.text);
        }
      }
      replies++;
      const stream = createAssistantMessageEventStream();
      const batch = batches.shift();
      const message = {
        role: 'assistant', content: batch ?? [{ type: 'text', text: 'Synthetic reply' }], api: model.api,
        provider: model.provider, model: model.id, stopReason: batch ? 'toolUse' : 'stop', timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      };
      stream.push({ type: 'done', reason: message.stopReason, message });
      stream.end(message);
      return stream;
    };
    await session.bindExtensions({ mode, uiContext: { notify: (message) => notifications.push(message) } });
  }
  async function status(session, mode, command = '/todoloop status') {
    notifications.length = 0;
    const before = replies;
    await session.prompt(command);
    assert.equal(replies, before, 'control commands do not send a model prompt');
    assert.equal(notifications.length, 1, 'one registered command must report status once');
    assert.match(notifications[0], new RegExp(`^todo-loop ${mode}(?:[ (]|\\n)`));
    assert.match(notifications[0], /asked to continue: \d+ of 1/);
    assert.ok(session.getAllTools().some(({ name }) => name === 'todo_loop_block'));
  }
  async function prompt(session, count) {
    replies = 0;
    await session.prompt('A synthetic user request');
    assert.equal(replies, count);
  }
  const taskList = { tasks: [{ id: 1, subject: 'Open test task', status: 'pending' }] };
  const runtime = await createRuntime(SessionManager.create(cwd, sessions));
  let originalSessionFile;
  try {
    await bind(runtime.session, 'interactive');
    runtime.session.sessionManager.appendCustomEntry('rpiv-todo-state', taskList);
    await status(runtime.session, 'PAUSED', '/loop status');
    await prompt(runtime.session, 1);
    await runtime.session.prompt('/todoloop reset');
    await status(runtime.session, 'PAUSED');
    await runtime.session.prompt('/loop resume');
    await status(runtime.session, 'active');
    await prompt(runtime.session, 2);
    assert.ok(!runtime.session.getActiveToolNames().includes('todo'), 'Loop must not widen the active tool set');
    assert.ok(deliveredContinuations.size > 0);
    for (const body of deliveredContinuations) {
      assert.match(body, /If the human's latest instruction says to stop or limits what to do, do that instead/);
      assert.match(body, /During review or CI, implement and test in isolation.*Keep the reviewed checkout clean through triage and acknowledgement/);
      assert.match(body, /Do not poll or relaunch/);
      assert.ok(body.includes('Continue ready, authorized work. If nothing can proceed without human input, approval, or an external event, call todo_loop_block once and end the turn. Never repeat a request, reminder, or unchanged status. Resume only on a reply or completion notification.'));
      assert.equal(body.match(/todo_loop_block/g)?.length, 1, 'give one unambiguous wait instruction');
    }
    await runtime.session.prompt('/loop pause');
    await status(runtime.session, 'PAUSED');
    await runtime.session.prompt('/todoloop resume');
    originalSessionFile = runtime.session.sessionFile;
    assert.ok(originalSessionFile);
    await runtime.session.reload();
    await bind(runtime.session, 'interactive');
    await status(runtime.session, 'PAUSED');
    await runtime.session.prompt('/todoloop resume');
    await runtime.newSession();
    await bind(runtime.session, 'interactive');
    await status(runtime.session, 'PAUSED');
    await runtime.session.prompt('/todoloop resume');
    await runtime.switchSession(originalSessionFile);
    await bind(runtime.session, 'interactive');
    await status(runtime.session, 'PAUSED');
    assert.match(notifications[0], /tasks open: 1 of 1/);
    await prompt(runtime.session, 1);
  } finally {
    await runtime.dispose();
  }

  // Pi Web uses a fresh SDK session from the same agent directory in RPC mode.
  const embedded = await createRuntime(SessionManager.open(originalSessionFile, sessions));
  try {
    await bind(embedded.session, 'rpc');
    expectState(embedded.session, 'paused');
    await status(embedded.session, 'PAUSED', '/loop status');
    assert.match(notifications[0], /tasks open: 1 of 1/);
    await prompt(embedded.session, 1);
    await embedded.session.prompt('/loop resume');
    expectState(embedded.session, 'enabled');
    await status(embedded.session, 'active');
    embedded.session.setActiveToolsByName([...new Set([...embedded.session.getActiveToolNames(), 'todo_loop_block'])]);
    batches.push([wait('loop-wait-fixture', 'Waiting for your approval to build')]);
    notifications.length = 0;
    await prompt(embedded.session, 1);
    assert.deepEqual(notifications.filter(text => text.startsWith('loop: waiting:')), ['loop: waiting: Waiting for your approval to build']);
    expectState(embedded.session, 'enabled');
    await status(embedded.session, 'waiting');
    await prompt(embedded.session, 2);
    await t.test('REQ-AGENT-302: only a standalone block announces a wait and sibling work survives', async () => {
      writeFileSync(join(cwd, 'progress.txt'), 'Checks finished');
      const read = { type: 'toolCall', name: 'read', arguments: { path: 'progress.txt' } };
      const session = embedded.session;
      session.setActiveToolsByName([...new Set([...session.getActiveToolNames(), 'read'])]);
      for (const order of ['first', 'last', 'two-blocks']) {
        const mixed = [wait(`premature-${order}`, 'Unconfirmed wait'), { ...read, id: `read-${order}` }];
        if (order === 'last') mixed.reverse();
        if (order === 'two-blocks') mixed[1] = wait('second-premature', 'Also unconfirmed');
        notifications.length = 0;
        batches.push(mixed, [wait(`final-${order}`, 'Please confirm the result.')]);
        await prompt(session, 2);
        assert.deepEqual(notifications.filter(text => text.startsWith('loop: waiting:')), ['loop: waiting: Please confirm the result.']);
        const results = session.sessionManager.getBranch().filter(entry => entry.type === 'message'
          && entry.message.role === 'toolResult').map(entry => entry.message);
        const result = id => results.find(message => message.toolCallId === id);
        if (order !== 'two-blocks') assert.match(result(`read-${order}`).content[0].text, /Checks finished/);
        assert.match(result(`premature-${order}`).content[0].text, /alone/);
        await status(session, 'waiting');
      }
      // The on-demand tool description is the handoff contract presented to the model.
      const description = session.getAllTools().find(tool => tool.name === 'todo_loop_block').description;
      assert.match(description, /alone.*final.*do not repeat.*chat/i);
    });
    await embedded.session.prompt('/todoloop pause');
    expectState(embedded.session, 'paused');
    await status(embedded.session, 'PAUSED', '/loop status');
    writeFileSync(join(agentDir, 'todo-loop-off'), '');
    await prompt(embedded.session, 1);
    expectState(embedded.session, 'unavailable');
    await status(embedded.session, 'DISABLED', '/loop status');
  } finally {
    await embedded.dispose();
  }

  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ packages: [] }));
  const standalone = await createRuntime(SessionManager.inMemory(cwd));
  try {
    await bind(standalone.session, 'interactive');
    notifications.length = 0;
    const before = replies;
    await standalone.session.prompt('/loop resume');
    assert.equal(replies, before, 'an unavailable loop never sends a model prompt');
    assert.match(notifications[0], /Todo Loop is not available/);
  } finally {
    await standalone.dispose();
  }
});

async function preparedLoop(t, entries, toolAccess = {}) {
  const { home, pkg } = fixture(t);
  const result = transform(pkg);
  assert.equal(result.status, 0, result.stderr);
  const { createJiti } = createRequire(join(modules, '@earendil-works/pi-coding-agent/package.json'))('jiti');
  const load = createJiti(import.meta.url, { fsCache: false });
  const register = await load.import(join(pkg, 'src/index.ts'), { default: true });
  const tools = new Map();
  const commands = new Map();
  const handlers = new Map();
  register({ ...toolAccess, on: (name, handler) => handlers.set(name, handler), registerTool: tool => tools.set(tool.name, tool),
    registerCommand: (name, command) => commands.set(name, command) }, {
    configPath: join(home, 'config.json'), killSwitchGlobal: join(home, 'loop-off'),
  });
  const notices = [];
  const ctx = { cwd: home, sessionManager: { getBranch: () => entries }, ui: { notify: (text, level) => notices.push([text, level]) } };
  const resume = () => commands.get('todoloop').handler('resume', ctx);
  const settle = (toolResults = []) => handlers.get('turn_end')({ outcome: 'completed', entries, toolResults }, ctx);
  const block = reason => {
    const call = { type: 'toolCall', id: `block-${entries.length}`, name: 'todo_loop_block', arguments: { reason } };
    entries.push({ type: 'message', id: `turn-${entries.length}`, message: { role: 'assistant', content: [call] } });
    return tools.get(call.name).execute(call.id, call.arguments, undefined, undefined, ctx);
  };
  const status = () => commands.get('todoloop').handler('status', ctx);
  return { resume, settle, status, block, notices };
}

const nativeTodo = status => ({ type: 'custom', customType: 'rpiv-todo-state', data: {
  tasks: [{ id: 1, subject: 'Check layout', status }], nextId: 2,
} });

test('REQ-AGENT-111 AC5: inactive Todo needs foreground capability access; restricted sessions stay inert', async t => {
  const entries = [nativeTodo('pending'), { type: 'message', id: 'request', message: { role: 'user', content: 'Continue.' } }];
  let active = ['read'];
  let registered = ['todo'];
  const loop = await preparedLoop(t, entries, {
    getActiveTools: () => active,
    getAllTools: () => registered.map(name => ({ name })),
  });
  await loop.status();
  assert.match(loop.notices.at(-1)[0], /^todo-loop PAUSED/);
  await loop.resume();
  for (const [tools, available] of [
    [['read'], ['todo']],
    [['capability'], ['read']],
    [['capability'], ['todo', 'ask_parent']],
  ]) {
    active = tools;
    registered = available;
    assert.equal((await loop.settle())?.continue, undefined);
    await loop.status();
    assert.match(loop.notices.at(-1)[0], /^todo-loop inert .*\nasked to continue: 0/);
  }
  active = ['todo'];
  assert.equal((await loop.settle())?.continue, true, 'restoring the native tool allows a continuation');
});

const legacyTodo = status => ({ type: 'message', message: {
  role: 'toolResult', toolName: 'todo', details: nativeTodo(status).data,
} });
for (const [title, history, open, total = 1] of [
  ['a reopened native task wins over a delayed completion result',
    [nativeTodo('completed'), nativeTodo('pending'), legacyTodo('completed')], 1],
  ['a completed native task stops despite a later pending result',
    [nativeTodo('pending'), nativeTodo('completed'), legacyTodo('pending')], 0],
  ['a native clear wins over a lagging open result',
    [{ type: 'custom', customType: 'rpiv-todo-state', data: { tasks: [], nextId: 1 } }, legacyTodo('pending')], 0, 0],
  ['without native snapshots the latest legacy result still drives continuation',
    [legacyTodo('completed'), legacyTodo('pending')], 1],
]) {
  test(`REQ-AGENT-111 AC4–5: ${title}`, async t => {
    const entries = [...history, { type: 'message', id: 'next', message: { role: 'user', content: 'Continue.' } }];
    const before = structuredClone(entries);
    const loop = await preparedLoop(t, entries);
    await loop.resume();
    const decision = await loop.settle();
    await loop.status();
    assert.deepEqual(entries, before, 'Loop must not rewrite branch history');
    assert.equal(decision?.continue === true, open > 0);
    assert.match(loop.notices.at(-1)[0], new RegExp(`tasks open: ${open} of ${total}`));
  });
}

test('REQ-AGENT-302: Loop admits 2048 cleaned code points without cutting the reason', async t => {
  const { block, resume } = await preparedLoop(t, [nativeTodo('pending')]);
  await resume();
  const reason = '🌍'.repeat(2048);
  const result = await block(`\n${reason}\t`);
  assert.equal(result.terminate, true);
  const { workflowResultRenderer } = await import('../../image/pi-web/codeflare-chrome/browser/status-bars.js');
  const renderer = workflowResultRenderer(String.raw).resolve('todo_loop_block');
  assert.ok(renderer.render({ entry: { status: 'success', resultText: result.content[0].text } }).includes(reason));
});

test('REQ-AGENT-343: confirmed long Loop waits preserve both deployment links without linking clipped history', async t => {
  const { block, resume, notices } = await preparedLoop(t, [nativeTodo('pending')]);
  const { workflowResultRenderer } = await import('../../image/pi-web/codeflare-chrome/browser/status-bars.js');
  const renderer = workflowResultRenderer(String.raw).resolve('todo_loop_block');
  const render = resultText => renderer.render({ entry: { status: 'success', resultText } });
  const base = 'https://github.com/nikolanovoselec/codeflare/actions/runs/';
  const reason = `Waiting for inspection: [Integration](${base}52426894218) and [Enterprise Integration](${base}52426894177).`;
  await resume();
  notices.length = 0;
  const oversized = await block('🌍'.repeat(2049));
  assert.notEqual(oversized.terminate, true);
  assert.match(oversized.content[0].text, /2048/);
  assert.equal(notices.length, 0);
  const confirmation = await block(reason);
  assert.equal(confirmation.terminate, true);
  assert.deepEqual(notices, [[`loop: waiting: ${reason}`, 'info']]);
  const text = confirmation.content[0].text;
  assert.ok(render(text).includes(reason));
  const legacy = render(text.replace(reason, reason.slice(0, 200)));
  assert.ok(legacy.includes(`[Integration](${base}52426894218)`));
  assert.ok(legacy.includes('Enterprise Integration'));
  assert.equal(legacy.split(base).length, 2, 'no partial URL for Chat to auto-link');
  const deployment = `[Enterprise](${base}52426894177)`;
  for (const prefix of ['[Integration](<https://example.org/build_(release>)', '`](`', '``literal ` ](``']) {
    const complete = `${prefix} and ${deployment}`.padStart(200, 'x');
    assert.ok(render(text.replace(reason, complete)).includes(complete), prefix);
    const partial = `${prefix} and [Enterprise](<https://example.org/build_)test>`.padStart(200, 'x');
    const guarded = render(text.replace(reason, partial));
    assert.ok(guarded.includes(prefix));
    assert.ok(!guarded.includes('build_)test'));
  }
  for (const path of ['build_(release)/artif', 'build\\)/artif', 'build\\(test\\)/artif']) {
    const pair = `[Integration](${base}52426894218) and [Enterprise](https://example.org/${path}`;
    const clipped = render(text.replace(reason, pair.padStart(200, 'x')));
    assert.ok(clipped.includes(`[Integration](${base}52426894218)`));
    assert.ok(clipped.includes('Enterprise'));
    assert.ok(!clipped.includes('https://example.org/'));
    const complete = `${pair})`.padStart(200, 'x');
    assert.ok(render(text.replace(reason, complete)).includes(complete));
  }
});

test('REQ-AGENT-302: blocking displays a short Loop notice with the reason', async (t) => {
  const entries = [
    { type: 'message', id: 'request', message: { role: 'user', content: 'Finish the open task.' } },
    { type: 'custom', customType: 'rpiv-todo-state', data: { tasks: [{ id: 1, subject: 'Open task', status: 'pending' }] } },
  ];
  const { block, resume, settle, notices } = await preparedLoop(t, entries);
  const waitNotice = [['loop: waiting: Waiting for exact-head CI.', 'info']];
  assert.notEqual((await block('Waiting for exact-head CI.')).terminate, true, 'a paused loop must not end the turn');
  await resume();
  notices.length = 0;
  assert.notEqual((await block('')).terminate, true, 'an invalid reason must not end the turn');
  const result = await block('Waiting for exact-head CI.');
  assert.equal(result.terminate, true);
  const { workflowResultRenderer } = await import('../../image/pi-web/codeflare-chrome/browser/status-bars.js');
  const renderer = workflowResultRenderer(String.raw).resolve('todo_loop_block');
  assert.equal(renderer.placement, 'standalone');
  const render = (status, resultText = result.content[0].text) => renderer.render({ entry: {
    status, resultText, args: { reason: 'Unconfirmed' },
  } });
  assert.match(render('success'), /Waiting for exact-head CI\./);
  assert.doesNotMatch(render('success'), /Waiting<|Waiting ·/);
  assert.doesNotMatch(render('success'), /Unconfirmed/);
  const silent = render('success', 'The todo loop is not running in this session, so there is nothing to block.');
  assert.doesNotMatch(silent, /Events|<summary|<slot/);
  assert.doesNotMatch(silent, /Unconfirmed|Waiting for exact-head CI|nothing to block/);
  for (const status of ['pending', 'running', 'error']) assert.equal(render(status), silent);
  assert.equal(render('success', 'Not waiting. Call alone.'), silent);
  assert.deepEqual(notices, waitNotice);
  assert.equal((await settle([{ toolName: 'todo_loop_block' }]))?.continue, undefined, 'blocking must not wake the loop');
  entries.push(nativeTodo('completed'), nativeTodo('pending'), legacyTodo('completed'));
  assert.equal((await settle())?.continue, undefined, 'a reopen cannot release an independent CI wait');
  assert.deepEqual(notices, waitNotice, 'a reopened task must not repeat the wait notice');
  await resume();
  notices.length = 0;
  assert.equal((await settle())?.continue, undefined, 'resume alone must not clear the pending wait');
  assert.deepEqual(notices, waitNotice, 'the reissued notice must use the same short wording');
  entries.push({ type: 'message', id: 'reply', message: { role: 'user', content: 'CI finished.' } });
  assert.equal((await settle())?.continue, true, 'a human reply allows continuation with the task still open');
});

test('REQ-AGENT-111: Todo Loop transform fails closed on version, entrypoint or source drift', (t) => {
  const { pkg } = fixture(t);
  const manifest = join(pkg, 'package.json');
  const original = readFileSync(manifest, 'utf8');
  const entrypoint = join(pkg, 'src/index.ts');
  const source = readFileSync(entrypoint, 'utf8');
  const state = join(pkg, 'src/state.ts');
  const pristineState = readFileSync(state, 'utf8');
  const reject = (expected) => {
    const result = transform(pkg);
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
  };
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), version: '0.0.0' }));
  reject(/unsupported Todo Loop package/i);
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(original), pi: { extensions: ['./somewhere.ts'] } }));
  reject(/extension entrypoint/i);
  writeFileSync(manifest, original);
  writeFileSync(entrypoint, `${source}\n// unrelated source drift\n`);
  reject(/source digest/i);
  assert.equal(readFileSync(entrypoint, 'utf8'), `${source}\n// unrelated source drift\n`, 'rejection must not write the candidate');
  assert.equal(readFileSync(state, 'utf8'), pristineState);
  writeFileSync(entrypoint, source);
  writeFileSync(state, `${pristineState}\n// unrelated source drift\n`);
  reject(/source digest/i);
  assert.equal(readFileSync(entrypoint, 'utf8'), source, 'reject reader drift before writing the entrypoint');
});
