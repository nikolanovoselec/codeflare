import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const seed = fileURLToPath(new URL('../../preseed/agents/pi/', import.meta.url));
const modules = existsSync(join(seed, 'node_modules')) ? join(seed, 'node_modules') : '/opt/codeflare/pi-agent/npm/node_modules';
const load = path => import(pathToFileURL(join(modules, '@earendil-works/pi-coding-agent/dist', path)).href);

// Exercise Pi's actual interactive command list, provider stack, keyboard and rendered rows.
// Only the terminal device is absent. No commands are sent to a model or live session.
test('REQ-AGENT-111 / REQ-AGENT-341: Terminal offers workflow options before a space', async t => {
  const home = mkdtempSync(join(tmpdir(), 'workflow-editor-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const { CustomEditor, InteractiveMode, SessionManager, SettingsManager, DefaultResourceLoader, ModelRuntime, createAgentSession, initTheme } = await load('index.js');
  const { KeybindingsManager } = await load('core/keybindings.js');
  const { getEditorTheme } = await load('modes/interactive/theme/theme.js');
  initTheme('dark', false);
  const settingsManager = SettingsManager.inMemory();
  const resourceLoader = new DefaultResourceLoader({ cwd: home, agentDir: home, settingsManager,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
    additionalExtensionPaths: ['loop-command.ts', 'todo-validator/index.ts'].map(name => join(seed, 'extensions', name)) });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({ authPath: join(home, 'auth.json'), modelsPath: join(home, 'models.json'),
    modelsStorePath: join(home, 'models-store.json'), allowModelNetwork: false, refreshOnCreate: false });
  const { session } = await createAgentSession({ cwd: home, agentDir: home, modelRuntime, settingsManager, resourceLoader,
    sessionManager: SessionManager.inMemory(home), tools: [], model: modelRuntime.getModels('anthropic')[0] });
  t.after(() => session.dispose());
  const keybindings = new KeybindingsManager();
  const editor = new CustomEditor({ terminal: { rows: 24 }, requestRender() {} }, getEditorTheme(), keybindings);
  const mode = Object.assign(Object.create(InteractiveMode.prototype), { runtimeHost: { session }, editor,
    defaultEditor: editor, keybindings, autocompleteProviderWrappers: [], skillCommands: new Map(),
    showLoadedResources() {}, showStartupNoticesIfNeeded() {}, showExtensionError(_path, error) { assert.fail(error); } });
  await mode.bindCurrentSessionExtensions();
  const submitted = [];
  editor.onSubmit = text => submitted.push(text);
  const type = async text => {
    for (const key of text) editor.handleInput(key);
    await tick();
    return editor.render(80).slice(3).join('\n').replace(/\x1b\[[0-9;]*m/g, '');
  };
  for (const [command, actions] of [['/loop', ['status', 'pause', 'resume', 'reset']], ['/validator', ['pause', 'resume']]]) {
    const menu = await type(command);
    for (const action of actions) assert.match(menu, new RegExp(`^\\s*${action}\\s*$`, 'm'));
    await type('\x1b');
    assert.equal(editor.isShowingAutocomplete(), false);
    assert.equal(editor.getText(), command);
    editor.handleInput('\r');
    await type(command);
    editor.handleInput('\r');
    assert.deepEqual(submitted.splice(0), [command, command], 'bare Enter still requests status');
    await type(command);
    for (let n = 0; n <= actions.indexOf('resume'); n++) editor.handleInput('\x1b[B');
    editor.handleInput('\t');
    assert.equal(editor.getText().trimEnd(), `${command} resume`);
    assert.deepEqual(submitted, []);
    editor.handleInput('\r');
    assert.deepEqual(submitted.splice(0), [`${command} resume`]);
    await type(command);
    for (let n = 0; n <= actions.indexOf('pause'); n++) editor.handleInput('\x1b[B');
    editor.handleInput('\r');
    assert.deepEqual(submitted.splice(0), [`${command} pause`]);
    const filtered = await type(`${command} pa`);
    assert.match(filtered, /pause/);
    assert.doesNotMatch(filtered, /resume|reset|status/);
    editor.handleInput('\r');
    assert.equal(editor.getText(), `${command} pause`);
    assert.deepEqual(submitted, []);
    editor.handleInput('\r');
    assert.deepEqual(submitted.splice(0), [`${command} pause`]);
    await type(`${command} resume`);
    editor.handleInput('\r');
    assert.deepEqual(submitted.splice(0), [`${command} resume`], 'manual commands still submit in one Enter');
  }
  assert.match(await type('/rel'), /reload/);
});
