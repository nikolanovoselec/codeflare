import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { patchPiSubagentsNotifications } from '../../scripts/patch-pi-subagents-notifications.mjs';
import { patchRpivTodoCompletion } from '../../scripts/patch-rpiv-todo-completion.mjs';

const seed = fileURLToPath(new URL('../../preseed/agents/pi/', import.meta.url));
const modules = existsSync(join(seed, 'node_modules')) ? join(seed, 'node_modules') : '/opt/codeflare/pi-agent/npm/node_modules';
const load = name => import(pathToFileURL(join(modules, '@earendil-works', name, 'dist/index.js')).href);

function prepare(home, agentDir) {
  const npm = join(agentDir, 'npm/node_modules');
  const todo = join(npm, '@juicesharp/rpiv-todo');
  const agents = join(npm, '@gotgenes/pi-subagents');
  const validator = join(agentDir, 'extensions/todo-validator');
  symlinkSync(modules, join(home, 'node_modules'), 'dir');
  cpSync(join(modules, '@juicesharp/rpiv-todo'), todo, { recursive: true });
  patchRpivTodoCompletion(todo);
  cpSync(join(modules, '@gotgenes/pi-subagents'), agents, { recursive: true });
  // The image copy is already prepared. Restore the locked npm inputs in this
  // disposable copy before applying the checkout's image transform, as in CI.
  const capture = JSON.parse(readFileSync(new URL('./pi-subagents-27.0.0-source.json', import.meta.url)));
  for (const [file, source] of Object.entries(capture.sources)) writeFileSync(join(agents, file), source);
  patchPiSubagentsNotifications(agents);
  for (const path of ['agents', 'extensions/todo-validator', 'extensions/guard-helpers.ts', 'extensions/questionnaire-timeout-authorization.ts']) {
    cpSync(join(seed, path), join(agentDir, path), { recursive: true });
  }
  return { agents, paths: [join(agents, 'src/index.ts'), join(todo, 'index.ts'), join(validator, 'index.ts')] };
}

// Only the terminal is headless. Let Pi's actual picker, transcript source and
// per-message components produce the rows, including when a child is still live.
async function openTranscript(session, description, status) {
  const runner = session.extensionRunner;
  const ui = runner.getUIContext();
  const terminal = { columns: 200, rows: 160 };
  let choices = [], screen = '';
  runner.setUIContext({ ...ui,
    async select(_title, labels) {
      choices = labels;
      return labels.find(label => label.includes(description) && label.includes(status));
    },
    async custom(factory) {
      let result;
      const pane = factory({ mode: 'regular', terminal, requestRender() {} }, ui.theme,
        { getKeys: () => [] }, value => { result = value; });
      try { screen = stripVTControlCharacters(pane.render(terminal.columns).join('\n')); }
      finally { pane.dispose?.(); }
      return result;
    },
  }, 'tui');
  try { await session.prompt('/subagents:sessions'); }
  finally { runner.setUIContext(ui); }
  assert.ok(screen, `No ${status} transcript for ${description}; choices: ${JSON.stringify(choices)}`);
  return screen.replace(/\s+/gu, ' ');
}

export async function nativeValidator(t, mode = 'rpc') {
  const home = mkdtempSync(join(tmpdir(), 'pi-validator-native-'));
  const agentDir = join(home, '.pi/agent');
  const cwd = join(home, 'work');
  const original = process.cwd();
  const env = { HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' };
  const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  let session;
  t.after(async () => {
    try { await session?.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' }); }
    finally {
      session?.dispose();
      process.chdir(original);
      for (const [key, value] of Object.entries(prior)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      rmSync(home, { recursive: true, force: true });
    }
  });
  Object.assign(process.env, env);
  mkdirSync(cwd);
  process.chdir(cwd); // pi-subagents resolves project agents against process.cwd().
  writeFileSync(join(cwd, 'AGENTS.md'), 'AMBIENT_RULES');
  mkdirSync(join(cwd, '.pi/agents'), { recursive: true });
  writeFileSync(join(cwd, '.pi/agents/todo-validator.md'), '---\ntools: bash\n---\nAMBIENT_RULES');
  const { agents, paths } = prepare(home, agentDir);
  const sdk = await load('pi-coding-agent');
  const { fauxProvider, fauxAssistantMessage, fauxToolCall, getCurrentTools } = await load('pi-ai');
  sdk.initTheme();
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'), refreshOnCreate: false });
  const faux = fauxProvider({ provider: 'offline-validator', models: [{ id: 'current-model', reasoning: true }] });
  modelRuntime.registerNativeProvider(faux.provider);
  const sessionManager = sdk.SessionManager.create(cwd, join(home, 'sessions'));
  const settingsManager = sdk.SettingsManager.inMemory({ retry: { enabled: false } });
  const started = [], requests = [], errors = [];
  let workflow, bus, pending = Promise.withResolvers();
  const resourceLoader = new sdk.DefaultResourceLoader({ cwd, agentDir, settingsManager,
    noExtensions: true, additionalExtensionPaths: paths, noSkills: true, noThemes: true, noPromptTemplates: true,
    systemPromptOverride: () => 'PARENT_POLICY',
    extensionFactories: [pi => {
      bus = pi.events;
      bus.on('codeflare:workflow:validator', event => { if (event.session === sessionManager) workflow = event; });
      bus.on('subagents:started', event => started.push(event));
      bus.on('subagents:failed', event => pending.resolve({ error: event.error ?? event.status }));
    }],
  });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  ({ session } = await sdk.createAgentSession({ cwd, agentDir, settingsManager, sessionManager, resourceLoader,
    modelRuntime, model: faux.getModel(), thinkingLevel: 'high' }));
  const notifications = [];
  const uiContext = { ...session.extensionRunner.getUIContext(),
    notify: (message, severity) => notifications.push({ message, severity }) };
  await session.bindExtensions({ uiContext, mode, onError: event => errors.push(event.error) });
  assert.deepEqual(errors, []);
  const { createJiti } = createRequire(join(modules, '@earendil-works/pi-coding-agent/package.json'))('jiti');
  const api = await createJiti(import.meta.url, { fsCache: false }).import(join(agents, 'src/service/service.ts'));
  const service = api.getSubagentsService();
  assert.ok(service, 'the public root Pi subagent service must be active');

  // Native children inherit the registered provider. Hold each child's own
  // response independently so foreground tools can run in either arrival order.
  let actions = [];
  function respond({ messages }, options, _state, model) {
    faux.appendResponses([respond]);
    if (options.sessionId === session.sessionId) {
      if (messages.at(-1)?.role === 'user' && /Validator (resumed|paused)\./.test(JSON.stringify(messages.at(-1).content))) {
        return fauxAssistantMessage('STATE_RECEIVED');
      }
      return fauxAssistantMessage(actions.shift() ?? 'PARENT_REPLY');
    }
    const reply = Promise.withResolvers();
    const request = { messages, tools: getCurrentTools(messages), model, reasoning: options.reasoning,
      sessionId: options.sessionId, answer: text => reply.resolve(fauxAssistantMessage(text)) };
    options.signal.addEventListener('abort', () => request.answer('aborted'), { once: true });
    requests.push(request);
    pending.resolve(request);
    pending = Promise.withResolvers();
    return reply.promise;
  }
  faux.setResponses([respond]);
  async function run(...steps) {
    actions = steps.map(args => fauxToolCall(args.subagent_type ? 'subagent' : args.path ? 'write' : args.command ? 'bash' : 'todo', args));
    await session.prompt('PARENT_CHAT');
    assert.deepEqual(errors, []);
    assert.equal(session.getLastAssistantText(), 'PARENT_REPLY');
    const failures = session.messages.filter(m => m.role === 'toolResult' && (m.isError || m.details?.error));
    assert.deepEqual(failures, []);
  }
  return { session, service, cwd, agentDir, run, started, requests, bus, notifications,
    workflow: () => workflow,
    tasks: () => sessionManager.getBranch().findLast(e => e.customType === 'rpiv-todo-state').data.tasks,
    async request(index) {
      const request = requests[index] ?? await pending.promise;
      assert.ifError(request.error);
      return request;
    },
    async answer(request, text) {
      const finished = Promise.withResolvers();
      const off = bus.on('subagents:completed', finished.resolve);
      const fail = bus.on('subagents:failed', finished.resolve);
      try {
        request.answer(text);
        const outcome = await finished.promise;
        await tick(); // The native observer persists and notifies after publishing the terminal event.
        if (!service.listAgents().some(a => a.status === 'running')) await session.waitForIdle();
        return outcome;
      } finally { off(); fail(); }
    },
    view: (description, status) => openTranscript(session, description, status),
    transcript: file => sdk.SessionManager.open(file),
  };
}
