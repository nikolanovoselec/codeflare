import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
