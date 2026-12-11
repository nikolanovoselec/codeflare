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
  const archive = fileURLToPath(new URL('../__fixtures__/dumbmice-pi-todo-loop-0.4.1.tgz', import.meta.url));
  assert.equal(`sha512-${createHash('sha512').update(readFileSync(archive)).digest('base64')}`,
    'sha512-bxQ0P3C1MHQSZuydOzQK6lQlWkw7RmobT/tSfXUj5TGDpW0OWbjpOy5X2faZG4896XNSiJD4T+3Wgv1R2YauiA==');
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
    packages: [`npm:${name}@0.4.1`], retry: { enabled: false }, compaction: { enabled: false },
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
  let blockNextTurn = false;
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
      const blocking = blockNextTurn;
      blockNextTurn = false;
      const message = {
        role: 'assistant', content: blocking ? [{ type: 'toolCall', id: 'loop-wait-fixture', name: 'todo_loop_block',
          arguments: { reason: 'Waiting for an external check' } }] : [{ type: 'text', text: 'Synthetic reply' }], api: model.api,
        provider: model.provider, model: model.id, stopReason: blocking ? 'toolUse' : 'stop', timestamp: Date.now(),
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
    assert.ok(deliveredContinuations.size > 0);
    for (const body of deliveredContinuations) {
      assert.match(body, /waiting on PR reviewers or exact-head CI.*call todo_loop_block once.*Wait for the next completion notification or human reply.*Do not poll, relaunch, or post an unchanged status/);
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
    blockNextTurn = true;
    notifications.length = 0;
    await prompt(embedded.session, 1);
    assert.ok(notifications.includes('loop: waiting: Waiting for an external check'));
    expectState(embedded.session, 'enabled');
    await status(embedded.session, 'waiting');
    await prompt(embedded.session, 2);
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

test('REQ-AGENT-302: blocking displays a short Loop notice with the reason', async (t) => {
  const { home, pkg } = fixture(t);
  const result = transform(pkg);
  assert.equal(result.status, 0, result.stderr);
  const { createJiti } = createRequire(join(modules, '@earendil-works/pi-coding-agent/package.json'))('jiti');
  const load = createJiti(import.meta.url, { fsCache: false });
  const register = await load.import(join(pkg, 'src/index.ts'), { default: true });
  const tools = new Map();
  const commands = new Map();
  const handlers = new Map();
  register({ on: (name, handler) => handlers.set(name, handler), registerTool: tool => tools.set(tool.name, tool),
    registerCommand: (name, command) => commands.set(name, command) }, {
    configPath: join(home, 'config.json'), killSwitchGlobal: join(home, 'loop-off'),
  });
  const notices = [];
  const entries = [
    { type: 'message', id: 'request', message: { role: 'user', content: 'Finish the open task.' } },
    { type: 'custom', customType: 'rpiv-todo-state', data: { tasks: [{ id: 1, subject: 'Open task', status: 'pending' }] } },
  ];
  const ctx = { cwd: home, sessionManager: { getBranch: () => entries }, ui: { notify: (text, level) => notices.push([text, level]) } };
  const resume = () => commands.get('todoloop').handler('resume', ctx);
  const settle = (toolResults = []) => handlers.get('turn_end')({ outcome: 'completed', entries, toolResults }, ctx);
  const waitNotice = [['loop: waiting: Waiting for exact-head CI.', 'info']];
  const block = reason => tools.get('todo_loop_block').execute('fixture', { reason }, undefined, undefined, ctx);
  assert.notEqual((await block('Waiting for exact-head CI.')).terminate, true, 'a paused loop must not end the turn');
  await resume();
  notices.length = 0;
  assert.notEqual((await block('')).terminate, true, 'an invalid reason must not end the turn');
  await block('Waiting for exact-head CI.');
  assert.deepEqual(notices, waitNotice);
  assert.equal((await settle([{ toolName: 'todo_loop_block' }]))?.continue, undefined, 'blocking must not wake the loop');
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
});
