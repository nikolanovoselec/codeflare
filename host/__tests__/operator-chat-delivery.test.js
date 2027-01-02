import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerOperatorLifecycle } from '../../preseed/agents/pi/extensions/operator-lifecycle.ts';

const seed = fileURLToPath(new URL('../../preseed/agents/pi/', import.meta.url));
const modules = existsSync(join(seed, 'node_modules')) ? join(seed, 'node_modules') : '/opt/codeflare/pi-agent/npm/node_modules';
const load = name => import(pathToFileURL(join(modules, '@earendil-works', name, 'dist/index.js')).href);

for (const mode of ['rpc', 'tui']) test(`REQ-OPERATOR-238: Pi ${mode} saves the exact request before acknowledgement and replies in that same chat`, { timeout: 15000 }, async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'operator-chat-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const sdk = await load('pi-coding-agent');
  const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await load('pi-ai');
  const faux = fauxProvider({ provider: 'offline-operator', models: [{ id: 'scripted' }] });
  const modelRuntime = await sdk.ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: join(cwd, 'models.json'),
    modelsStorePath: join(cwd, 'models-store.json'), allowModelNetwork: false, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = sdk.SettingsManager.inMemory({ retry: { enabled: false }, cacheWarming: 'off' });
  const manager = sdk.SessionManager.create(cwd, join(cwd, 'sessions'));
  const text = 'Create a private Dispatcher to summarize releases for example/project. Activate only.';
  const id = randomUUID(), submission = `3.${Date.now() * 1000}.${randomUUID()}`;
  const args = `${createHash('sha256').update(text).digest('hex')} ${submission}`;
  const read = () => readFileSync(manager.getSessionFile(), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const actions = [], receipts = [];
  const parent = async (url, init) => {
    const action = url.split('/').at(-1);
    actions.push(action);
    if (action === 'prompt') return Response.json({ id: init.headers['x-codeflare-submission'] === submission ? id : randomUUID(), text });
    if (action === 'delivered') {
      receipts.push(read().find(row => row.id === init.headers.get('x-codeflare-entry'))?.message);
      return Response.json({ saved: true });
    }
    return Response.json({ id, revision: 0 });
  };
  // Reproduce a command accepted by Pi whose nested user input is consumed before persistence.
  const refused = Promise.withResolvers();
  let intercept = true;
  const resourceLoader = new sdk.DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager, noExtensions: true,
    noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
    extensionFactories: [pi => {
      registerOperatorLifecycle(pi, parent);
      pi.on('input', event => {
        if (intercept && event.source === 'extension') {
          refused.resolve();
          return { action: 'handled' };
        }
      });
    }] });
  await resourceLoader.reload();
  const { session } = await sdk.createAgentSession({ cwd, agentDir: cwd, settingsManager, modelRuntime,
    resourceLoader, sessionManager: manager, model: faux.getModel() });
  t.after(() => session.dispose());
  let input;
  const uiContext = { ...session.extensionRunner.createContext().ui, getEditorText: () => '',
    onTerminalInput(listener) { input = listener; return () => {}; } };
  const errors = [];
  await session.bindExtensions({ mode, uiContext, onError: error => errors.push(error.event) });
  faux.setResponses([fauxAssistantMessage(fauxToolCall('operator_lifecycle', { action: 'status' })), fauxAssistantMessage('Scope received')]);
  const settled = Promise.withResolvers();
  session.subscribe(event => { if (event.type === 'agent_end') settled.resolve(); });
  const deliver = async token => {
    if (mode === 'rpc') await session.prompt(`/operator-request ${token}`, { source: 'rpc' });
    else assert.deepEqual(input(`\u001bPcodeflare;operator-request;${token}\u001b\\`), { consume: true });
  };
  const earlier = `3.${Number(submission.split('.')[1]) - 1}.${randomUUID()}`;
  await deliver(args.replace(submission, earlier));
  await refused.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(actions, ['prompt']);
  assert.equal(manager.getBranch().some(row => row.message?.role === 'user'), false);
  assert.deepEqual(receipts, []);
  intercept = false;
  await deliver(args);
  await settled.promise;
  await session.waitForIdle();
  assert.deepEqual(errors, []);
  const branch = sdk.SessionManager.open(manager.getSessionFile()).getBranch();
  const messages = branch.filter(row => row.type === 'message').map(row => row.message);
  const users = messages.filter(message => message.role === 'user');
  assert.deepEqual(users.map(message => message.content[0].text), [text]);
  assert.deepEqual(receipts, users);
  assert.deepEqual(actions, ['prompt', 'prompt', 'cancel', 'delivered', 'status']);
  assert.equal(messages.at(-1).content[0].text, 'Scope received');
});
