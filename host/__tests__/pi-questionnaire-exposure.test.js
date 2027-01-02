import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { patchPiGoalDirectory } from '../../scripts/patch-pi-goal-review-control.mjs';
import { precompilePiGoal } from '../../image/scripts/precompile-pi-goal.mjs';
import { patchQuestionnaireTimeout } from '../../scripts/patch-rpiv-question-timeout.mjs';

const preseed = fileURLToPath(new URL('../../preseed/agents/pi/', import.meta.url));
const modules = existsSync(join(preseed, 'node_modules')) ? join(preseed, 'node_modules') : '/opt/codeflare/pi-agent/npm/node_modules';
const archive = fileURLToPath(new URL('../__fixtures__/rpiv-ask-user-question-2.16.0.tgz', import.meta.url));
const bootstrap = ['bash', 'capability', 'edit', 'read', 'write'];

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'pi-question-exposure-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, 'work');
  const agentDir = join(home, '.pi/agent');
  const pkg = join(agentDir, 'npm/node_modules/@juicesharp/rpiv-ask-user-question');
  mkdirSync(cwd);
  mkdirSync(pkg, { recursive: true });
  assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'),
    '4105b14ae16008ab1698e15e0e784419af61058488ea90fef4831ad5454023f3');
  execFileSync('tar', ['-xzf', archive, '-C', pkg, '--strip-components=1', '--no-same-owner']);
  return { home, cwd, agentDir, pkg };
}

test('REQ-AGENT-220 AC1: reject questionnaire activation drift before writing any prepared artifact', t => {
  const { pkg } = fixture(t);
  writeFileSync(join(pkg, 'reconcile.ts'), '// changed activation policy');
  const snapshot = () => ['ask-user-question.ts', 'rpc-fallback.ts', 'state/questionnaire-session.ts', 'reconcile.ts']
    .map(file => readFileSync(join(pkg, file), 'utf8'));
  const before = snapshot();
  assert.throws(() => patchQuestionnaireTimeout(pkg), /reconcile/);
  assert.deepEqual(snapshot(), before);
  assert.equal(existsSync(join(pkg, 'codeflare-question-timeout.mjs')), false);
});

test('REQ-AGENT-158 AC1–4: a UI does not expose the questionnaire until explicit activation', async t => {
  const { home, cwd, agentDir, pkg } = fixture(t);
  patchQuestionnaireTimeout(pkg);
  patchQuestionnaireTimeout(pkg);
  symlinkSync(modules, join(home, 'node_modules'), 'dir');
  mkdirSync(join(agentDir, 'extensions'));
  for (const file of ['capability.ts', 'capability-helpers.ts', 'guard-helpers.ts', 'zz-tool-exposure-finalizer.ts']) {
    copyFileSync(join(preseed, 'extensions', file), join(agentDir, 'extensions', file));
  }
  for (const [key, value] of Object.entries({ HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' })) {
    const prior = process.env[key];
    process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  const load = name => import(pathToFileURL(join(modules, '@earendil-works', name, 'dist/index.js')).href);
  const sdk = await load('pi-coding-agent');
  const { fauxProvider, fauxAssistantMessage, fauxToolCall, getCurrentTools } = await load('pi-ai');
  const faux = fauxProvider({ provider: 'offline-exposure', models: [{ id: 'scripted' }] });
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'), refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = sdk.SettingsManager.inMemory({ packages: ['npm:@juicesharp/rpiv-ask-user-question@2.16.0'], retry: { enabled: false } });
  const resourceLoader = new sdk.DefaultResourceLoader({ cwd, agentDir, settingsManager,
    noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
    onPackageProgress: () => assert.fail('The locked fixture must load without installation') });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const { session } = await sdk.createAgentSession({ cwd, agentDir, settingsManager, modelRuntime, model: faux.getModel(),
    resourceLoader, sessionManager: sdk.SessionManager.inMemory(cwd) });
  try {
    const uiContext = session.extensionRunner.createContext().ui;
    const errors = [];
    await session.bindExtensions({ mode: 'rpc', uiContext, onError: e => errors.push(e.event) });
    for (const mode of ['rpc', 'tui']) {
      if (mode === 'tui') await session.reload();
      session.extensionRunner.setUIContext(uiContext, mode);
      assert.ok(session.getAllTools().some(tool => tool.name === 'ask_user_question'));
      const requests = [];
      const step = output => context => {
        requests.push(getCurrentTools(context.messages).map(tool => tool.name).sort());
        return fauxAssistantMessage(output);
      };
      faux.setResponses([step('ok'), step(fauxToolCall('capability', { name: 'ask_user_question' })), step('ok'), step('ok')]);
      await session.prompt('First turn');
      await session.prompt('Enable the questionnaire');
      await session.prompt('New turn');
      assert.deepEqual(errors, []);
      assert.deepEqual(requests, [bootstrap, bootstrap, ['ask_user_question', ...bootstrap], bootstrap], mode);
    }
  } finally {
    await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
    session.dispose();
  }
});

async function goalFixture(t) {
  const { home, cwd, agentDir, pkg } = fixture(t);
  patchQuestionnaireTimeout(pkg);
  symlinkSync(modules, join(home, 'node_modules'), 'dir');
  const goal = join(agentDir, 'npm/node_modules/@narumitw/pi-goal');
  mkdirSync(goal, { recursive: true });
  const source = fileURLToPath(new URL('../__fixtures__/narumitw-pi-goal-0.58.4.tgz', import.meta.url));
  assert.equal(createHash('sha512').update(readFileSync(source)).digest('base64'),
    'haDf/DPFR/XQBnWq5bhyijttOWIMkMUCSr6KIqkY8XUIiUNwf/TvuurOmSNqGXxrt6nuvXWCQ74hpjrsQrIN5w==');
  execFileSync('tar', ['-xzf', source, '-C', goal, '--strip-components=1', '--no-same-owner']);
  patchPiGoalDirectory('0.58.4', goal);
  precompilePiGoal(goal);
  const before = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => { if (before === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = before; });
  const load = path => import(pathToFileURL(join(modules, '@earendil-works', path)).href);
  const { createEventBus, initTheme } = await load('pi-coding-agent/dist/index.js');
  const { theme } = await load('pi-coding-agent/dist/modes/interactive/theme/theme.js');
  const { loadExtensionsCached } = await load('pi-coding-agent/dist/core/extensions/loader.js');
  const { TuiMainScreen, getKeybindings } = await load('pi-tui/dist/index.js');
  initTheme('dark', false);
  const tui = new TuiMainScreen({ columns: 100, rows: 40, kittyProtocolActive: false,
    write() {}, moveBy() {}, hideCursor() {}, showCursor() {}, clearLine() {}, clearFromCursor() {}, clearScreen() {} });
  const { extensions, errors, runtime } = await loadExtensionsCached([join(goal, 'src/index.ts'), join(pkg, 'index.ts')], cwd, createEventBus());
  assert.deepEqual(errors, []);
  const entries = [], notices = [], messages = [];
  let tools = ['read'];
  Object.assign(runtime, { getActiveTools: () => tools, setActiveTools: names => { tools = names; },
    appendEntry: (customType, data) => entries.push({ type: 'custom', customType, data: structuredClone(data) }), sendMessage(message) { messages.push(message.content); } });
  const mounted = Promise.withResolvers();
  const ctx = { cwd, mode: 'tui', hasUI: true, isIdle: () => true, hasPendingMessages: () => false,
    sessionManager: { getBranch: () => entries, getEntries: () => entries },
    ui: { theme, setStatus() {}, notify: text => notices.push(text), onTerminalInput: () => () => {},
      custom: factory => new Promise(resolve => mounted.resolve(factory(tui, theme, getKeybindings(), resolve))) } };
  const extension = extensions.find(item => item.commands.has('goal'));
  const dispatch = async type => { for (const handler of extension.handlers.get(type)) await handler({ type }, ctx); };
  await dispatch('session_start');
  t.after(() => dispatch('session_shutdown'));
  const start = text => extension.commands.get('goal').handler(text, ctx);
  const current = () => entries.findLast(entry => entry.customType === 'goal-state')?.data.goal?.text;
  await start('First objective');
  assert.equal(current(), 'First objective');
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  return { ctx, start, current, mounted, entries, notices, messages, activeTools: () => tools };
}

test('REQ-AGENT-355: Code opens the standard command questionnaire and accepts the proposed goal after five minutes', async t => {
  const { start, current, mounted, notices, activeTools } = await goalFixture(t);
  const pending = start('Second objective');
  const component = await Promise.race([mounted.promise, pending.then(() => null)]);
  assert.ok(component, notices.at(-1));
  t.after(() => component.dispose?.());
  const rows = component.render(100).join('\n').replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(rows, /Current goal:[\s\S]*First objective[\s\S]*New goal:[\s\S]*Second objective/);
  assert.match(rows, /Replace goal[\s\S]*Keep current goal/);
  t.mock.timers.tick(299_999);
  assert.equal(current(), 'First objective');
  t.mock.timers.tick(1);
  await pending;
  assert.equal(current(), 'Second objective');
  assert.ok(notices.some(text => /automatic/i.test(text)));
  assert.ok(!activeTools().includes('ask_user_question'));
});

test('REQ-AGENT-355: Replace goal uses the managed questionnaire in Vibe and rejects stale answers', async t => {
  const { ctx, start, current, entries, notices, messages, activeTools } = await goalFixture(t);
  const prior = process.env.CODEFLARE_PI_WEB_DAEMON;
  process.env.CODEFLARE_PI_WEB_DAEMON = '1';
  t.after(() => { if (prior === undefined) delete process.env.CODEFLARE_PI_WEB_DAEMON; else process.env.CODEFLARE_PI_WEB_DAEMON = prior; });
  ctx.mode = 'rpc';
  ctx.ui.input = async () => 'Replace goal';
  for (const choice of ['keep', 'cancel', 'custom', 'error', 'session changed', 'replace', 'timeout', 'long', 'paused']) {
    const previous = current(), delivered = messages.length, tools = [...activeTools()];
    const proposed = choice === 'long' ? '🌍'.repeat(2000) : 'New objective ' + choice;
    const pending = Promise.withResolvers();
    const opened = Promise.withResolvers();
    ctx.ui.select = (title, options, config) => {
      opened.resolve({ title, options, config });
      config.signal.addEventListener('abort', () => pending.resolve(undefined), { once: true });
      return pending.promise;
    };
    const command = start(proposed);
    const dialog = await Promise.race([opened.promise, command.then(() => null)]);
    assert.ok(dialog, `Expected a choice of goals: ${notices.at(-1)}`);
    const { title, options, config } = dialog;
    assert.match(title, /^\[cf-question:[a-f0-9-]{36};[0-9,]+\]/);
    assert.ok(title.length <= 1_000, 'Pi Web must be able to open the full dialog');
    if (choice === 'long' || previous.length > 1000) assert.match(title, /🌍…/);
    else assert.ok(title.includes(`Current goal:\n${previous}\n\nNew goal:\n${proposed}`));
    assert.match(options[0], /Replace goal/);
    assert.match(options[1], /Keep current goal/);
    assert.equal(config.timeout, 300_000);
    const manager = ctx.sessionManager;
    if (choice === 'paused') await start('pause');
    if (choice === 'session changed') ctx.sessionManager = { ...manager };
    if (choice === 'timeout') {
      t.mock.timers.tick(299_999);
      assert.equal(current(), previous);
      t.mock.timers.tick(1);
    } else if (choice === 'error') pending.reject(new Error('unavailable'));
    else pending.resolve(choice === 'keep' ? options[1] : choice === 'custom' ? options[2] : choice === 'cancel' ? undefined : options[0]);
    await command;
    ctx.sessionManager = manager;
    const replaced = ['replace', 'timeout', 'long'].includes(choice);
    assert.equal(current(), replaced ? proposed : previous, choice);
    assert.equal(messages.length - delivered, replaced ? 1 : 0, choice);
    if (choice !== 'paused') assert.deepEqual(activeTools(), tools);
    if (replaced || choice === 'keep') {
      const history = entries.findLast(row => row.customType === 'codeflare-questionnaire-result');
      const [answer] = history.data.answers;
      assert.equal(answer.answer, replaced ? 'Replace goal' : 'Keep current goal');
      assert.equal(!!answer.automatic, choice === 'timeout');
      assert.ok(!JSON.stringify(history).includes(proposed), 'do not duplicate private objectives in display history');
    }
  }
});

test('REQ-AGENT-220 AC2: a descriptive header preserves the whole interview and option validation', async t => {
  const { home, pkg } = fixture(t);
  patchQuestionnaireTimeout(pkg);
  patchQuestionnaireTimeout(pkg);
  symlinkSync(modules, join(home, 'node_modules'), 'dir');
  const sdk = join(modules, '@earendil-works');
  const jiti = createRequire(join(sdk, 'pi-coding-agent/package.json'))('jiti').createJiti(import.meta.url, { fsCache: false });
  const { validateToolArguments } = await import(pathToFileURL(join(sdk, 'pi-ai/dist/utils/validation.js')).href);
  const { QuestionParamsSchema } = await jiti.import(join(pkg, 'tool/types.ts'));
  const { runRpcQuestionnaire } = await jiti.import(join(pkg, 'rpc-fallback.ts'));
  const validate = questions => validateToolArguments({ name: 'ask_user_question', parameters: QuestionParamsSchema },
    { name: 'ask_user_question', arguments: { questions } });
  const questions = ['Zero trust example', 'Site identity', 'First release'].map((header, i) => ({
    header, question: `Which approach for ${header}?`,
    options: ['A', 'B'].map(label => ({ label: `${label}${i}`, description: `Approach ${label}` })),
  }));
  const titles = [];
  const result = await runRpcQuestionnaire({ select: async (title, options) => {
    titles.push(title);
    return options[1];
  } }, validate(questions));
  assert.deepEqual(titles, questions.map(q => `[${q.header}] ${q.question}`));
  assert.deepEqual(result.answers.map(a => [a.question, a.answer]), questions.map(q => [q.question, q.options[1].label]));
  assert.throws(() => validate([{ ...questions[0], options: questions[0].options.slice(1) }]));
  assert.throws(() => validate([{ ...questions[0], header: { invalid: true } }]));
});
