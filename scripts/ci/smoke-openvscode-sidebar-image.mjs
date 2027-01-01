import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const ROOT = '/opt/codeflare/openvscode';
const CODE_SERVER_ROOT = '/opt/code-server';
const EXTENSION_NAME = 'codeflare-agent-sidebar';
const WELCOME_EXTENSION_NAME = 'codeflare-welcome';
const NPM_TOOLS_NODE_MODULES = '/opt/codeflare/npm-tools/node_modules';
const PI_NPM_NODE_MODULES = '/opt/codeflare/pi-agent/npm/node_modules';
const AGENT_PACKAGE_FAMILIES = Object.freeze([
  Object.freeze({ agent: 'claude-code', directory: '@anthropic-ai', prefix: 'claude-code', keep: Object.freeze(['claude-code', 'claude-code-linux-x64']) }),
  Object.freeze({ agent: 'codex', directory: '@openai', prefix: 'codex', keep: Object.freeze(['codex', 'codex-linux-x64']) }),
  Object.freeze({ agent: 'copilot', directory: '@github', prefix: 'copilot', keep: Object.freeze(['copilot', 'copilot-linux-x64']) }),
  Object.freeze({ agent: 'opencode', directory: '', prefix: 'opencode-', keep: Object.freeze(['opencode-ai', 'opencode-linux-x64']) }),
]);

export class VscodeEventEmitter {
  #listeners = new Set();

  event = (listener) => {
    this.#listeners.add(listener);
    return { dispose: () => this.#listeners.delete(listener) };
  };

  fire(value) {
    for (const listener of this.#listeners) listener(value);
  }

  dispose() {
    this.#listeners.clear();
  }
}

export function createVscodeSmokeApi(api) {
  return new Proxy({ EventEmitter: VscodeEventEmitter, ...api }, {
    get(target, property, receiver) {
      assert.notEqual(property, 'authentication');
      return Reflect.get(target, property, receiver);
    },
  });
}

export async function loadExtensionWithVscode(extensionMain, vscode, moduleOverrides = {}) {
  const require = createRequire(import.meta.url);
  const Module = require('node:module');
  const originalLoad = Module._load;
  try {
    Module._load = function load(request, parent, isMain) {
      if (request === 'vscode') return vscode;
      if (Object.hasOwn(moduleOverrides, request)) return moduleOverrides[request];
      return originalLoad.call(this, request, parent, isMain);
    };
    const resolved = require.resolve(extensionMain);
    delete require.cache[resolved];
    return require(resolved);
  } finally {
    Module._load = originalLoad;
  }
}

export async function activateExtensionWithVscode(extensionMain, vscode, context, moduleOverrides = {}) {
  const extension = await loadExtensionWithVscode(extensionMain, vscode, moduleOverrides);
  await extension.activate(context);
  return extension;
}

export async function verifySelectedAgentLaunchers(
  selection,
  { commands, hasCodingAgent, inspectPath = lstat, run = execFileSync },
) {
  const versions = {};
  for (const [agent, command] of Object.entries(commands)) {
    if (hasCodingAgent(selection, agent)) {
      await inspectPath(command.path);
      versions[agent] = run(command.path, command.args, { encoding: 'utf8', timeout: 10_000 }).trim();
    } else {
      await assert.rejects(inspectPath(command.path), (error) => error?.code === 'ENOENT');
      versions[agent] = null;
    }
  }
  return versions;
}

export async function verifyRpivExtensionStartup(nodeModulesRoot, sdkNodeModulesRoot = nodeModulesRoot, verifyPicker = false) {
  const home = await mkdtemp(join(tmpdir(), 'pi-rpiv-startup-'));
  const isolatedEnv = { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), CODEFLARE_PI_WEB_DAEMON: '1' };
  const previousEnv = Object.entries(isolatedEnv).map(([key]) => [key, process.env[key]]);
  if (verifyPicker) Object.assign(process.env, isolatedEnv);
  try {
    const agentDir = join(home, '.pi', 'agent');
    await mkdir(agentDir, { recursive: true });
    const packages = ['rpiv-advisor', 'rpiv-ask-user-question', 'rpiv-todo']
      .map(name => join(nodeModulesRoot, '@juicesharp', name));
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ packages }));
    const sdk = await import(pathToFileURL(join(
      sdkNodeModulesRoot, '@earendil-works/pi-coding-agent/dist/index.js',
    )).href);
    const loader = new sdk.DefaultResourceLoader({ cwd: home, agentDir,
      noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
    await loader.reload();
    const result = loader.getExtensions();
    assert.deepEqual(result.errors, [], 'RPIV extensions must load through the actual Pi SDK');
    assert.deepEqual(result.warnings ?? [], [], 'RPIV startup must not warn about duplicate host modules');
    const tools = new Set(result.extensions.flatMap(extension => [...extension.tools.keys()]));
    for (const name of ['advisor', 'ask_user_question', 'todo']) {
      assert.ok(tools.has(name), `actual Pi loader must register RPIV tool ${name}`);
    }
    if (verifyPicker) await verifyRpivAdvisorPicker(sdk, loader, home, agentDir);
    return 'RPIV_HOST_PEERS_OK';
  } finally {
    if (verifyPicker) for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(home, { recursive: true, force: true });
  }
}

async function verifyRpivAdvisorPicker(sdk, loader, home, agentDir) {
  const provider = 'advisor-qualification';
  const models = Array.from({ length: 30 }, (_, i) => ({ id: `picker-${i}`, name: 'Duplicate display name', reasoning: true }));
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { [provider]: {
    api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'offline-fixture', models,
  } } }));
  const config = join(home, '.config/rpiv-advisor/advisor.json');
  const { session } = await sdk.createAgentSession({ cwd: home, agentDir, resourceLoader: loader,
    sessionManager: sdk.SessionManager.inMemory(home) });
  const notices = [];
  let pick;
  const errors = [];
  try {
    await session.bindExtensions({ mode: 'rpc', onError: e => errors.push(e.error), uiContext: {
      notify: (message, level) => notices.push({ message, level }),
      select: async (title, options) => {
        assert.ok(options.length <= 24 && new Set(options).size === options.length, 'invalid Pi Web Advisor dialog options');
        return pick(title, options);
      },
      custom: async () => assert.fail('Vibe Advisor must not require the terminal picker'),
    } });
    const model = (options, id) => options.find(option => option.includes(`${provider}/${id} —`));
    const choose = (id, effort) => (title, options) => {
      if (title.startsWith('Reasoning Level')) {
        if (effort === undefined) return undefined;
        const choice = options.find(option => option.includes(`. ${effort}`));
        assert.ok(choice, `Advisor reasoning level ${effort} must be selectable`);
        return choice;
      }
      assert.match(title, /^Advisor Tool/);
      const choice = model(options, id) ?? options.find(item => item.includes('Next page'));
      assert.ok(choice, `Advisor model ${id} must be selectable`);
      return choice;
    };
    const invoke = async () => {
      await session.prompt('/advisor', { expandPromptTemplates: true });
      assert.deepEqual(errors, [], 'Advisor command failed in the candidate SDK');
    };
    let paged = false;
    pick = (title, options) => {
      if (options.some(option => option.includes('Previous page'))) paged = true;
      return choose('picker-29', 'high')(title, options);
    };
    await invoke();
    assert.ok(paged, 'expected Advisor selection to traverse multiple pages');
    const previous = await readFile(config, 'utf8');
    const { modelKey, effort } = JSON.parse(previous);
    assert.equal(modelKey, `${provider}/picker-29`);
    assert.equal(effort, 'high');
    assert.ok(session.getActiveToolNames().includes('advisor'));
    const notified = notices.length;
    assert.equal(notified, 1, 'successful choice should give one explicit confirmation');
    pick = choose('picker-0', undefined);
    await invoke();
    assert.equal(await readFile(config, 'utf8'), previous, 'dismissing effort must preserve the existing selection');
    assert.equal(notices.length, notified, 'dismissing must not notify');
  } finally {
    session.dispose();
  }
}

export async function verifyPiClassicSessionStartup({
  piPath = '/usr/local/bin/pi',
  temporaryRoot = tmpdir(),
  stateScript = '/opt/codeflare/pi-web/classic-session-state.mjs',
  run = spawnSync,
} = {}) {
  const home = await mkdtemp(join(temporaryRoot, 'pi-classic-session-'));
  const cwd = join(home, 'workspace');
  const sessionId = 'classic211';
  try {
    await mkdir(cwd, { recursive: true });
    execFileSync(process.execPath, [stateScript, 'prepare', home, sessionId], { timeout: 10_000 });
    const sessionFile = execFileSync(process.execPath, [stateScript, 'resume', home, sessionId], {
      encoding: 'utf8', timeout: 10_000,
    });
    const { id } = JSON.parse(await readFile(sessionFile, 'utf8'));
    const agentDir = join(home, '.pi', 'agent');
    const provider = 'classic-smoke';
    const model = 'offline-fixture';
    // RPC startup needs a model, but get_state does not call it.
    await writeFile(join(agentDir, 'settings.json'), JSON.stringify({ defaultProvider: provider, defaultModel: model }));
    await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: {
      [provider]: { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1',
        apiKey: 'local-fixture-not-a-secret', models: [{ id: model }] },
    } }));

    const result = run(piPath, ['--session', sessionFile, '--mode', 'rpc'], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        PI_CODING_AGENT_DIR: agentDir,
        PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1',
      },
      input: '{"type":"get_state"}\n',
      timeout: 10_000,
    });
    assert.equal(result.error, undefined, `Pi Classic session smoke must start: ${result.error?.message ?? ''}`);
    assert.equal(result.signal, null, 'Pi Classic session smoke must terminate without a signal');
    assert.equal(result.status, 0, 'Pi Classic session smoke must exit successfully');
    const response = (result.stdout ?? '').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      .find(event => event.type === 'response' && event.command === 'get_state' && event.success === true);
    assert.ok(response?.data?.sessionId === id && response.data.sessionFile === sessionFile,
      'Pi must open the seeded Classic transcript with the expected ID and path');
    return id;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function verifyOptionalChecksAbsent(runtimeRoot, nodeModulesPath) {
  // Pi can hoist YAML and TypeBox into shared tools. Only the standalone
  // installations, build tools and their launchers are forbidden here.
  const commands = ['vitest', 'vite', 'esbuild', 'oxlint', 'biome', 'prettier', 'shellcheck', 'actionlint'];
  for (const path of [
    join(runtimeRoot, '/opt/codeflare/mcp-qualification/node_modules'),
    join(runtimeRoot, '/opt/codeflare/safe-checks/node_modules'),
    join(runtimeRoot, '/opt/codeflare/oxlint/node_modules'),
    join(runtimeRoot, '/opt/codeflare/oxlint/bin/shellcheck'),
    join(runtimeRoot, '/opt/codeflare/oxlint/bin/actionlint'),
    ...commands.map(name => join(runtimeRoot, '/usr/local/bin', name)),
    ...commands.map(name => join(nodeModulesPath, '.bin', name)),
    ...['vitest', '@vitest', 'vite', 'esbuild', '@esbuild', 'oxlint', '@oxlint', '@biomejs', 'prettier']
      .map(name => join(nodeModulesPath, name)),
  ]) {
    // lstat also catches dangling links; inspection failures are not absence.
    await assert.rejects(lstat(path), { code: 'ENOENT' }, `unexpected optional check payload: ${path}`);
  }
}

export async function verifySelectedAgentPackages(
  selection,
  {
    hasCodingAgent,
    runtimeRoot = '',
    nodeModulesPath = join(runtimeRoot, NPM_TOOLS_NODE_MODULES),
    piNodeModulesPath = join(runtimeRoot, PI_NPM_NODE_MODULES),
    readDirectory = readdir,
  },
) {
  await verifyOptionalChecksAbsent(runtimeRoot, nodeModulesPath);
  const inventories = {};
  for (const family of AGENT_PACKAGE_FAMILIES) {
    let entries;
    try {
      entries = await readDirectory(join(nodeModulesPath, family.directory));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      entries = [];
    }
    const actual = entries.filter((name) => name.startsWith(family.prefix)).sort();
    const expected = hasCodingAgent(selection, family.agent) ? [...family.keep].sort() : [];
    assert.deepEqual(actual, expected, `${family.agent} package inventory must contain only canonical Linux x64 payloads`);
    inventories[family.agent] = actual;
  }
  if (hasCodingAgent(selection, 'pi')) {
    // Preserve platform checks for any agent-owned transitive copies.
    for (const [label, root] of [
      ['shared nested', join(nodeModulesPath, '@earendil-works', 'pi-coding-agent', 'node_modules')],
      ['Pi prewarm', piNodeModulesPath],
      ['Pi prewarm nested', join(piNodeModulesPath, '@earendil-works', 'pi-coding-agent', 'node_modules')],
    ]) {
      let actual;
      try {
        actual = (await readDirectory(join(root, '@esbuild'))).sort();
      } catch (error) {
        if (error?.code === 'ENOENT') continue;
        throw error;
      }
      assert.deepEqual(actual, ['linux-x64'], `${label} esbuild package inventory must contain only Linux x64`);
    }
  }
  return inventories;
}

export async function verifyContainerRuntime({
  nodeVersion = process.versions.node,
  osReleasePath = '/etc/os-release',
} = {}) {
  assert.match(nodeVersion, /^26\.\d+\.\d+$/, 'packaged runtime must use stable Node 26');
  const release = await readFile(osReleasePath, 'utf8');
  assert.match(release, /^ID=(?:debian|"debian")$/m, 'packaged runtime must use Debian');
  assert.match(release, /^VERSION_CODENAME=(?:bookworm|"bookworm")$/m, 'packaged runtime must use bookworm');
  return { nodeVersion, distribution: 'debian', codename: 'bookworm' };
}

export function verifyDeveloperTools({ exec = execFileSync } = {}) {
  const commands = [
    ['git', ['--version']],
    ['rg', ['--version']],
    ['nvim', ['--version']],
    ['tmux', ['-V']],
    ['fzf', ['--version']],
    ['jq', ['--version']],
    ['python3', ['--version']],
    ['python', ['--version']],
    ['fd', ['--version']],
  ];
  return Object.fromEntries(commands.map(([command, args]) => {
    const output = exec(command, args, { encoding: 'utf8', timeout: 10_000 }).trim();
    assert.ok(output, `${command} must execute in the packaged runtime`);
    return [command, output.split('\n')[0]];
  }));
}

export async function verifyJsYamlRuntime({
  runtimePath = '/opt/code-server/node_modules/js-yaml',
  expectedVersion = '5.5.0',
} = {}) {
  const manifest = JSON.parse(await readFile(join(runtimePath, 'package.json'), 'utf8'));
  assert.equal(manifest.version, expectedVersion, `${runtimePath} must contain js-yaml ${expectedVersion}`);
  const require = createRequire(import.meta.url);
  const jsYaml = require(runtimePath);
  assert.equal(typeof jsYaml.load, 'function', `${runtimePath} must load js-yaml load()`);
  return runtimePath;
}

export async function verifyShellQuoteRuntime({
  runtimePath = '/opt/code-server/lib/vscode/node_modules/shell-quote',
  expectedVersion = '1.12.0',
} = {}) {
  const manifest = JSON.parse(await readFile(join(runtimePath, 'package.json'), 'utf8'));
  assert.equal(manifest.version, expectedVersion, `${runtimePath} must contain shell-quote ${expectedVersion}`);
  const require = createRequire(import.meta.url);
  const shellQuote = require(runtimePath);
  assert.equal(typeof shellQuote.quote, 'function', `${runtimePath} must load shell-quote quote()`);
  assert.equal(typeof shellQuote.parse, 'function', `${runtimePath} must load shell-quote parse()`);
  const args = ['', 'two words', "single'quote", '"double"', '$HOME', '$(printf unsafe); & | < >', '\\backslash'];
  assert.deepEqual(shellQuote.parse(shellQuote.quote(args)), args, `${runtimePath}: shell-quote argument round trip`);
  return runtimePath;
}

export async function verifyCrossSpawnRuntimes({ runtimeRoot = '' } = {}) {
  const require = createRequire(import.meta.url);
  for (const directory of [
    join(CODE_SERVER_ROOT, 'node_modules'), '/opt/codeflare/browser-run-mcp/node_modules',
    NPM_TOOLS_NODE_MODULES, PI_NPM_NODE_MODULES,
  ]) {
    const path = join(runtimeRoot, directory, 'cross-spawn');
    const { version } = JSON.parse(await readFile(join(path, 'package.json'), 'utf8'));
    assert.match(version, /^7\.[1-9]\d*\.\d+$/, `${path} must contain cross-spawn >=7.1.0 within 7.x`);
    const argv = ['two words', 'a;b', ''];
    const result = require(path).sync(process.execPath,
      ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...argv],
      { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, `${path}: child process failed`);
    assert.deepEqual(JSON.parse(result.stdout), argv, `${path}: argv round trip`);
  }
}

export async function verifyNodeTarRuntimes({
  runtimePaths = [
    '/usr/local/lib/node_modules/npm/node_modules/tar',
    '/opt/code-server/lib/vscode/node_modules/tar',
  ],
  expectedVersion = '7.5.24',
  expectedVersions = runtimePaths.map(path => path === '/opt/code-server/lib/vscode/node_modules/tar' ? '8.2.3' : expectedVersion),
  temporaryRoot = tmpdir(),
} = {}) {
  const require = createRequire(import.meta.url);
  assert.equal(expectedVersions.length, runtimePaths.length, 'Every node-tar runtime requires an exact expected version');
  for (const [index, runtimePath] of runtimePaths.entries()) {
    const manifest = JSON.parse(await readFile(join(runtimePath, 'package.json'), 'utf8'));
    const version = expectedVersions[index];
    assert.equal(manifest.version, version, `${runtimePath} must contain node-tar ${version}`);
    const nodeTar = require(runtimePath);
    assert.equal(typeof nodeTar.create, 'function', `${runtimePath} must load node-tar create()`);
    assert.equal(typeof nodeTar.extract, 'function', `${runtimePath} must load node-tar extract()`);

    const root = await mkdtemp(join(temporaryRoot, 'node-tar-smoke-'));
    try {
      const source = join(root, 'source');
      const extracted = join(root, 'extracted');
      const archive = join(root, 'probe.tar');
      await mkdir(source);
      await mkdir(extracted);
      await writeFile(join(source, 'probe.txt'), 'node-tar runtime smoke\n');
      await nodeTar.create({ cwd: source, file: archive }, ['probe.txt']);
      await nodeTar.extract({ cwd: extracted, file: archive });
      assert.equal(await readFile(join(extracted, 'probe.txt'), 'utf8'), 'node-tar runtime smoke\n');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  return runtimePaths;
}

export async function verifyBundledSecurityRuntimes({ bracePaths, runtimeRoot = '', undiciPaths = [
  '/usr/local/lib/node_modules/npm/node_modules/undici',
  '/opt/code-server/lib/vscode/node_modules/undici',
] } = {}) {
  if (!bracePaths) {
    bracePaths = [join(runtimeRoot, '/usr/local/lib/node_modules/npm/node_modules/brace-expansion')];
    for (const base of [NPM_TOOLS_NODE_MODULES, PI_NPM_NODE_MODULES]) {
      const agent = join(runtimeRoot, base, '@earendil-works/pi-coding-agent');
      try { await stat(join(agent, 'package.json')); } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      bracePaths.push(dirname(
        createRequire(join(agent, 'package.json')).resolve('brace-expansion/package.json'),
      ));
    }
  }
  const require = createRequire(import.meta.url);
  for (const path of bracePaths) {
    await stat(join(path, 'package.json'));
    const brace = require(path);
    assert.deepEqual(brace.expand('{alpha,beta}/{1,2}'),
      ['alpha/1', 'alpha/2', 'beta/1', 'beta/2'], `${path}: brace expansion runtime`);
  }
  const server = createServer((_request, response) => {
    response.writeHead(200, { Connection: 'close' });
    response.end('bundled runtime smoke');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    for (const path of undiciPaths) {
      const undici = require(path);
      const response = await undici.fetch(url, { signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200, `${path}: undici HTTP runtime status`);
      assert.equal(await response.text(), 'bundled runtime smoke', `${path}: undici HTTP runtime body`);
    }
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  return { bracePaths, undiciPaths };
}

export async function verifyPacoteRuntime({
  runtimePath = '/usr/local/lib/node_modules/npm/node_modules/pacote',
  expectedVersion = '21.5.3',
} = {}) {
  const manifest = JSON.parse(await readFile(join(runtimePath, 'package.json'), 'utf8'));
  assert.equal(manifest.version, expectedVersion, `${runtimePath} must contain pacote ${expectedVersion}`);
  const require = createRequire(import.meta.url);
  const pacote = require(runtimePath);
  assert.equal(typeof pacote.manifest, 'function', `${runtimePath} must load pacote manifest()`);
  return runtimePath;
}

export async function verifyUnsupportedInventory(inventory) {
  const entries = await readdir(inventory, { withFileTypes: true });
  assert.deepEqual(
    entries
      .filter((entry) => entry.name !== 'extensions.json' || !entry.isFile())
      .map((entry) => entry.name),
    [],
  );
  if (entries.some((entry) => entry.name === 'extensions.json')) {
    assert.deepEqual(JSON.parse(await readFile(join(inventory, 'extensions.json'), 'utf8')), []);
  }
}

async function waitForUnsupportedInventoryInitialization(inventory) {
  let lastError;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await readdir(inventory)).includes('extensions.json')) {
        await verifyUnsupportedInventory(inventory);
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw lastError ?? new Error('code-server did not initialize the unsupported inventory');
}

async function main() {
  const containerRuntime = await verifyContainerRuntime();
  const developerTools = verifyDeveloperTools();
  const codeServerRuntime = await verifyCodeServerRuntime();
  const jsYamlRuntime = await verifyJsYamlRuntime();
  await verifyShellQuoteRuntime();
  await verifyCrossSpawnRuntimes();
  const nodeTarRuntimes = await verifyNodeTarRuntimes();
  const pacoteRuntime = await verifyPacoteRuntime();
  await verifyBundledSecurityRuntimes();
  const welcomeRoot = join(CODE_SERVER_ROOT, 'lib', 'vscode', 'extensions', WELCOME_EXTENSION_NAME);
  const welcomeManifest = JSON.parse(await readFile(join(welcomeRoot, 'package.json'), 'utf8'));
  assert.equal(welcomeManifest.name, WELCOME_EXTENSION_NAME);
  assert.equal(welcomeManifest.publisher, 'codeflare');
  assert.equal(welcomeManifest.main, './dist/welcome-extension.cjs');
  assert.deepEqual(welcomeManifest.activationEvents, [
    'onStartupFinished',
    'onCommand:codeflare.welcome.open',
  ]);
  assert.equal(welcomeManifest.contributes.chatParticipants, undefined);
  assert.equal(welcomeManifest.contributes.languageModelChatProviders, undefined);
  await assertImmutable(welcomeRoot);
  const inventoriesRoot = join(ROOT, 'extensions');
  const unsupportedInventory = join(inventoriesRoot, 'none');
  assert.deepEqual((await readdir(inventoriesRoot)).sort(), ['claude', 'none', 'pi']);
  assert.deepEqual(await readdir(unsupportedInventory), []);

  await verifyCodeServerWorkspaceProjection();
  // code-server may initialize its extensions-dir with registry metadata. The
  // unsupported inventory must still contain no extension or unknown entry.
  await verifyUnsupportedInventory(unsupportedInventory);

  const { CODING_AGENT_COMMANDS, hasCodingAgent } = await import('file:///opt/codeflare/scripts/coding-agent-selection.mjs');
  const selection = process.env.CODEFLARE_CODING_AGENTS;
  const claudeSelected = hasCodingAgent(selection, 'claude-code');
  const piInventory = join(inventoriesRoot, 'pi');
  const claudeInventory = join(inventoriesRoot, 'claude');
  assert.deepEqual(await readdir(piInventory), [EXTENSION_NAME]);
  assert.deepEqual(await readdir(claudeInventory), claudeSelected ? ['anthropic.claude-code'] : []);
  const piRoot = join(piInventory, EXTENSION_NAME);
  const piManifest = JSON.parse(await readFile(join(piRoot, 'package.json'), 'utf8'));
  assert.equal(piManifest.name, EXTENSION_NAME);
  assert.equal(piManifest.publisher, 'codeflare');
  assert.equal(piManifest.version, '0.0.0');
  assert.equal(piManifest.main, './dist/extension.cjs');
  assert.equal(piManifest.engines.vscode, '^1.109.0');
  assertExtensionApiFloor(piManifest, codeServerRuntime.codeVersion);
  assert.deepEqual(piManifest.extensionKind, ['workspace']);
  assert.equal(piManifest.capabilities.untrustedWorkspaces.supported, false);
  await assertImmutable(piRoot);

  const piMain = join(piRoot, 'dist', 'extension.cjs');
  const extensionHash = createHash('sha256').update(await readFile(piMain)).digest('hex');
  assert.equal((await collect(ROOT)).some((path) => path.toLowerCase().endsWith('.vsix')), false);
  const nativeChat = await verifyPackagedNativeChat(piRoot);
  // Qualify the compiled artifact on the actual IDE interpreter, not merely
  // the ordinary container Node that runs this orchestration script.
  const sidebarRuntime = JSON.parse(execFileSync(join(CODE_SERVER_ROOT, 'lib', 'node'), [
    process.argv[1], '--verify-sidebar-runtime',
  ], { encoding: 'utf8', timeout: 30_000 }));
  assert.equal(sidebarRuntime.result, 'SIDEBAR_RUNTIME_SMOKE_OK');
  assert.equal(sidebarRuntime.nativeChat, 'DEFAULT_NATIVE_PI_OK');
  let officialClaude = null;
  if (claudeSelected) {
    const officialPinPath = join(ROOT, 'official-claude.json');
    const officialPin = JSON.parse(await readFile(officialPinPath, 'utf8'));
    assert.equal((await stat(officialPinPath)).uid, 0);
    assert.equal((await stat(officialPinPath)).mode & 0o222, 0);
    const claudeRoot = join(claudeInventory, 'anthropic.claude-code');
    await assertImmutable(claudeRoot);
    officialClaude = verifyOfficialClaudeExtension(claudeRoot, officialPin);
  }

  const managedModule = await import(pathToFileURL(join(ROOT, 'claude', 'managed-settings.mjs')).href);
  const managedSettings = managedModule.buildManagedSettings();
  const optSettings = JSON.parse(await readFile(join(ROOT, 'claude', 'sidebar-settings.json'), 'utf8'));
  const etcSettings = JSON.parse(await readFile('/etc/codeflare/claude-sidebar/settings.json', 'utf8'));
  assert.deepEqual(optSettings, managedSettings);
  assert.deepEqual(etcSettings, managedSettings);
  assert.equal(managedSettings.permissions.defaultMode, 'bypassPermissions');
  assert.equal(managedSettings.disableRemoteControl, true);

  await verifyConfigProjection();
  await verifyOpenVscodeSettings();
  await verifyUiStateHelper();
  const userExtensionPersistence = await verifyUserExtensionPersistence(welcomeRoot, piRoot);
  const agentPackages = await verifySelectedAgentPackages(selection, { hasCodingAgent });
  const agentVersions = await verifySelectedAgentLaunchers(selection, {
    commands: CODING_AGENT_COMMANDS,
    hasCodingAgent,
  });
  const claudeVersion = agentVersions['claude-code'];
  const piVersion = agentVersions.pi;
  let piClassicSessionId = null;
  const rpivExtensionStartup = piVersion ? [] : null;
  if (piVersion) {
    await test('packaged Pi opens the exact seeded Classic transcript', async () => {
      piClassicSessionId = await verifyPiClassicSessionStartup({ piPath: CODING_AGENT_COMMANDS.pi.path });
    });
    // node:test reports failures without rejecting the awaited test promise.
    assert.ok(piClassicSessionId, 'Packaged Classic Pi startup check failed');
    for (const root of [NPM_TOOLS_NODE_MODULES, PI_NPM_NODE_MODULES]) {
      rpivExtensionStartup.push(await verifyRpivExtensionStartup(PI_NPM_NODE_MODULES, root));
    }
  }

  process.stdout.write(`${JSON.stringify({
    result: 'SIDEBAR_IMAGE_SMOKE_OK',
    containerRuntime,
    developerTools,
    extensionHash,
    nativeChat,
    sidebarRuntime,
    officialClaude,
    welcomeExtension: WELCOME_EXTENSION_NAME,
    userExtensionPersistence,
    codeServerRuntime,
    jsYamlRuntime,
    nodeTarRuntimes,
    pacoteRuntime,
    agentPackages,
    agentVersions,
    claudeVersion,
    piVersion,
    piClassicSessionId,
    rpivExtensionStartup,
  })}\n`);
}

function assertExtensionApiFloor(manifest, codeVersion) {
  const comparableMinor = (version) => {
    const match = String(version).match(/^[^\d]*(\d+)\.(\d+)/);
    assert.ok(match, `invalid VS Code API version: ${version}`);
    return Number(match[1]) * 10_000 + Number(match[2]);
  };
  const hostMinor = comparableMinor(codeVersion);
  assert.ok(
    hostMinor >= comparableMinor(manifest.engines.vscode),
    'embedded Code must satisfy the extension engines.vscode floor',
  );
  assert.ok(
    hostMinor >= comparableMinor(manifest.devDependencies['@types/vscode']),
    'embedded Code must provide every API exposed by @types/vscode',
  );
}

async function verifyCodeServerRuntime() {
  const expected = JSON.parse(await readFile(join(CODE_SERVER_ROOT, 'codeflare-provenance.json'), 'utf8'));
  const runtimePackage = JSON.parse(await readFile(join(CODE_SERVER_ROOT, 'package.json'), 'utf8'));
  const codePackage = JSON.parse(await readFile(join(CODE_SERVER_ROOT, 'lib', 'vscode', 'package.json'), 'utf8'));
  const product = JSON.parse(await readFile(join(CODE_SERVER_ROOT, 'lib', 'vscode', 'product.json'), 'utf8'));
  assert.match(expected.codeServerVersion, /^\d+\.\d+\.\d+$/);
  assert.match(expected.codeVersion, /^\d+\.\d+\.\d+$/);
  assert.match(expected.codeServerCommit, /^[0-9a-f]{40}$/);
  assert.match(expected.vscodeCommit, /^[0-9a-f]{40}$/);
  assert.equal(runtimePackage.version, expected.codeServerVersion);
  assert.equal(runtimePackage.commit, expected.codeServerCommit);
  assert.equal(codePackage.version, expected.codeVersion);
  assert.equal(product.codeServerVersion, expected.codeServerVersion);
  assert.equal(product.commit, expected.codeServerCommit);
  assert.equal(await readlink('/usr/local/bin/code-server'), '/opt/code-server/bin/code-server');

  const requireFromCodeServer = createRequire(join(CODE_SERVER_ROOT, 'package.json'));
  const requireFromIde = createRequire(join(CODE_SERVER_ROOT, 'lib', 'vscode', 'package.json'));
  assert.equal(requireFromIde('ws/package.json').version, '8.23.4');
  assert.equal(requireFromCodeServer('ws/package.json').version, requireFromIde('ws/package.json').version);
  assert.equal(typeof requireFromCodeServer('ws').WebSocketServer, 'function');
  assert.equal(typeof requireFromIde('ws').WebSocketServer, 'function');

  // Exercise the patched FTP module through its installed get-uri consumer.
  const requireFromGetUri = createRequire(requireFromCodeServer.resolve('get-uri'));
  const basicFtp = requireFromGetUri('basic-ftp');
  assert.equal(requireFromGetUri('basic-ftp/package.json').version, '6.2.6');
  assert.deepEqual(
    basicFtp.parseList('-rw-r--r-- 1 ftp ftp 5 Jan 01 2026 smoke.txt\r\n')
      .map(({ name, size }) => ({ name, size })),
    [{ name: 'smoke.txt', size: 5 }],
  );
  const ftpClient = new basicFtp.Client();
  ftpClient.close();
  assert.equal(ftpClient.closed, true);

  // Dependency pin contract: exercise the installed redirect overlay, not a runner copy.
  assert.equal(requireFromCodeServer('follow-redirects/package.json').version, '1.16.3');
  const redirectServer = createServer((request, response) => {
    if (request.url === '/redirect') response.writeHead(302, { Location: '/complete' }).end();
    else response.end('follow-redirects-smoke');
  });
  await new Promise((resolve, reject) => {
    redirectServer.once('error', reject);
    redirectServer.listen(0, '127.0.0.1', resolve);
  });
  try {
    const body = await new Promise((resolve, reject) => {
      const request = requireFromCodeServer('follow-redirects').http.get(
        `http://127.0.0.1:${redirectServer.address().port}/redirect`, { timeout: 5_000 }, response => {
          let result = '';
          response.setEncoding('utf8');
          response.on('data', chunk => { result += chunk; });
          response.once('error', reject);
          response.once('end', () => resolve(result));
        });
      request.once('error', reject);
      request.once('timeout', () => request.destroy(new Error('redirect overlay smoke timed out')));
    });
    assert.equal(body, 'follow-redirects-smoke');
  } finally {
    redirectServer.closeAllConnections();
    await new Promise(resolve => redirectServer.close(resolve));
  }
  for (const [packageName, minimumVersion] of [
    ['bubblewrap', '0.12.0-1~deb12u1'],
    ['login', '1:4.13.1+dfsg1-0+deb12u1'],
    ['passwd', '1:4.13.1+dfsg1-0+deb12u1'],
    ['libexpat1', '2.5.0-1+deb12u5'],
    ['libde265-0', '1.0.11-1+deb12u3'],
    ['libtiff6', '4.5.0-6+deb12u5'],
    ['libevent-core-2.1-7', '2.1.12-stable-8+deb12u1'],
  ]) {
    const version = execFileSync('dpkg-query', ['-W', '-f=${Version}', packageName], {
      encoding: 'utf8',
      timeout: 10_000,
    }).trim();
    assert.equal(
      spawnSync('dpkg', ['--compare-versions', version, 'ge', minimumVersion]).status,
      0,
      `${packageName} must be patched; found ${version}`,
    );
  }
  await assert.rejects(lstat('/usr/local/bin/openvscode-server'), { code: 'ENOENT' });
  await assert.rejects(lstat('/opt/openvscode-server'), { code: 'ENOENT' });
  await assert.rejects(
    lstat(join(CODE_SERVER_ROOT, 'lib', 'vscode', 'extensions', 'copilot')),
    { code: 'ENOENT' },
    'the Browser IDE image must not retain code-server\'s bundled GitHub Copilot extension',
  );

  const versionOutput = execFileSync('/usr/local/bin/code-server', ['--version'], {
    encoding: 'utf8',
    timeout: 10_000,
  }).trim();
  assert.match(versionOutput, new RegExp(expected.codeServerVersion.replaceAll('.', '\\.')));
  assert.match(versionOutput, new RegExp(expected.codeVersion.replaceAll('.', '\\.')));
  assert.match(versionOutput, new RegExp(expected.codeServerCommit));
  return { ...expected, versionOutput };
}

async function verifyCodeServerWorkspaceProjection() {
  const root = await mkdtemp(join(tmpdir(), 'code-server-workspace-smoke-'));
  await mkdir('/home/user/workspace', { recursive: true });
  const port = 18_000 + (process.pid % 1_000);
  const child = spawn('/usr/local/bin/code-server', [
    '--bind-addr', `127.0.0.1:${port}`,
    '--auth', 'none',
    '--disable-telemetry',
    '--disable-update-check',
    '--disable-proxy',
    '--disable-getting-started-override',
    '--disable-workspace-trust',
    '--app-name', 'Codeflare',
    '--user-data-dir', join(root, 'data'),
    '--extensions-dir', join(ROOT, 'extensions', 'none'),
    '/home/user/workspace',
  ], { detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    if (stderr.length < 8_192) stderr += String(chunk).slice(0, 8_192 - stderr.length);
  });
  try {
    let response;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        response = await fetch(`http://127.0.0.1:${port}/?folder=%2Fhome%2Fuser%2Fworkspace`, {
          redirect: 'manual',
        });
        if (response.status === 200) break;
        await response.body?.cancel();
      } catch {
        // The pinned server is still starting.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(response?.status, 200, `packaged code-server root unavailable: ${stderr}`);
    const html = await response.text();
    const { projectVscodeWorkbenchWorkspace } = await import(
      pathToFileURL('/app/host/dist/vscode-proxy.js').href
    );
    const browserAuthority = 'codeflare-smoke.invalid';
    const projected = projectVscodeWorkbenchWorkspace(html, browserAuthority);
    assert.ok(projected, 'packaged Code OSS workbench configuration shape is incompatible');
    const matches = [...projected.matchAll(/id="vscode-workbench-web-configuration" data-settings="([^"]+)"/g)];
    assert.equal(matches.length, 1);
    const config = JSON.parse(matches[0][1].replaceAll('&quot;', '"'));
    // REQ-IDE-039 AC1: packaged code-server exposes the Codeflare product name
    assert.equal(config.productConfiguration?.nameShort, 'Codeflare');
    assert.equal(config.productConfiguration?.nameLong, 'Codeflare');
    assert.deepEqual(config.folderUri, {
      scheme: 'vscode-remote',
      authority: browserAuthority,
      path: '/home/user/workspace',
    });
    await waitForUnsupportedInventoryInitialization(join(ROOT, 'extensions', 'none'));
  } finally {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ }
    await Promise.race([
      new Promise((resolve) => child.once('exit', resolve)),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]);
    if (child.exitCode === null && child.signalCode === null) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
      await Promise.race([
        new Promise((resolve) => child.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 2_000)),
      ]);
    }
    await rm(root, { recursive: true, force: true });
  }
}

function createInlineEditRpcChild() {
  const child = new EventEmitter();
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const stdin = new EventEmitter();
  let closed = false;
  stdin.destroyed = false;
  stdin.write = (line, _encoding, callback) => {
    const envelope = JSON.parse(line);
    assert.equal(envelope.type, 'prompt');
    callback?.();
    queueMicrotask(() => {
      const events = [{ id: envelope.id, type: 'response', command: 'prompt', success: true }];
      if (String(envelope.message).startsWith('/codeflare-inline-edit ')) {
        events.push({
          type: 'tool_execution_start',
          toolName: 'codeflare_submit_inline_result',
          args: {
            outcome: 'edit',
            summary: 'Replaced the packaged value because the previous value was stale.',
            edits: [{
              startLine: 0,
              startCharacter: 0,
              endLine: 0,
              endCharacter: 19,
              newText: 'const packaged = 42;',
            }],
          },
        });
      } else {
        events.push({
          type: 'message_update',
          assistantMessageEvent: { type: 'text_delta', delta: 'packaged panel response' },
        });
      }
      events.push({ type: 'agent_settled' });
      stdout.emit('data', Buffer.from(`${events.map((event) => JSON.stringify(event)).join('\n')}\n`));
    });
    return true;
  };
  child.stdout = stdout;
  child.stderr = stderr;
  child.stdin = stdin;
  child.kill = () => {
    if (!closed) {
      closed = true;
      stdin.destroyed = true;
      queueMicrotask(() => child.emit('close', 0, null));
    }
    return true;
  };
  queueMicrotask(() => child.emit('spawn'));
  return child;
}

async function verifyPackagedNativeChat(extensionRoot) {
  const manifest = JSON.parse(await readFile(join(extensionRoot, 'package.json'), 'utf8'));
  assert.deepEqual(manifest.enabledApiProposals, [
    'chatParticipantAdditions',
    'chatParticipantPrivate',
    'chatProvider',
    'defaultChatParticipant',
  ]);
  assert.equal(manifest.displayName, 'Codeflare');
  assert.deepEqual(manifest.activationEvents, [
    '*',
    'onChatParticipant:codeflare.pi',
    'onCommand:codeflare.pi.reviewFile',
  ]);
  assert.deepEqual(manifest.contributes?.languageModelChatProviders, [
    {
      vendor: 'copilot',
      displayName: 'Codeflare',
    },
    {
      vendor: 'codeflare',
      displayName: 'Codeflare',
    },
  ]);
  const [participant] = manifest.contributes?.chatParticipants ?? [];
  assert.equal(participant?.id, 'codeflare.pi');
  assert.equal(participant?.name, 'codeflare');
  assert.equal(participant?.fullName, 'Codeflare');
  assert.equal(participant?.isDefault, true);
  assert.equal(participant?.isSticky, true);
  assert.deepEqual(participant?.locations, ['panel', 'editor']);
  assert.deepEqual(participant?.modes, ['ask', 'edit', 'agent']);
  assert.deepEqual(manifest.contributes?.menus?.['editor/context'], [{
    command: 'codeflare.pi.reviewFile',
    group: '1_chat@6',
    when: "resourceScheme == 'file'",
  }]);
  assert.equal(manifest.contributes?.views, undefined);

  let activeEditorUri;
  let activeEditorDocument;
  let executedCommand;
  const contextValues = new Map();
  const diagnosticLines = [];
  let diagnosticChannel;
  let handler;
  const hostModelProviders = new Map();
  let reviewFile;
  const disposable = () => ({ dispose() {} });
  const uri = (path) => ({ scheme: 'file', path, fsPath: path, toString: () => `file://${path}` });
  const vscode = createVscodeSmokeApi({
    Uri: {
      file: (path) => uri(path),
      joinPath: (base, ...parts) => uri(join(base.fsPath ?? base.path, ...parts)),
    },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    chat: {
      createChatParticipant: (id, candidate) => {
        assert.equal(id, 'codeflare.pi');
        handler = candidate;
        return disposable();
      },
    },
    commands: {
      executeCommand: async (id, ...args) => {
        if (id === 'setContext') {
          contextValues.set(String(args[0]), args[1]);
          return;
        }
        executedCommand = { id, options: args[0] };
      },
      registerCommand: (id, candidate) => {
        assert.equal(id, 'codeflare.pi.reviewFile');
        reviewFile = candidate;
        return disposable();
      },
    },
    languages: { getDiagnostics: () => [] },
    lm: {
      registerLanguageModelChatProvider: (vendor, provider) => {
        assert.ok(vendor === 'copilot' || vendor === 'codeflare');
        assert.equal(hostModelProviders.has(vendor), false);
        hostModelProviders.set(vendor, provider);
        return disposable();
      },
    },
    MarkdownString: class MarkdownString {
      constructor() {
        this.value = '';
      }
      appendText(value) {
        this.value += value;
        return this;
      }
    },
    Range: class Range {
      constructor(startLine, startCharacter, endLine, endCharacter) {
        this.start = { line: startLine, character: startCharacter };
        this.end = { line: endLine, character: endCharacter };
      }
    },
    TextEdit: {
      replace: (range, newText) => ({ range, newText }),
    },
    window: {
      createOutputChannel: (name) => {
        diagnosticChannel = name;
        return { appendLine: (line) => diagnosticLines.push(line), dispose() {} };
      },
      tabGroups: {
        all: [{ isActive: true, tabs: [] }],
        onDidChangeTabs: () => disposable(),
      },
      get activeTextEditor() {
        return activeEditorDocument ?? (activeEditorUri ? { document: { uri: activeEditorUri } } : undefined);
      },
      showWarningMessage: async () => undefined,
      showInformationMessage: async () => undefined,
      showTextDocument: async () => undefined,
    },
    workspace: {
      getConfiguration: () => ({
        get: (key) => key === 'accessibility.openChatEditedFiles'
          ? false
          : key === 'chat.disableAIFeatures' ? true : undefined,
      }),
      getWorkspaceFolder: (resource) => resource.fsPath.startsWith('/home/user/workspace/') ? {} : undefined,
      textDocuments: [],
      openTextDocument: async () => ({}),
    },
  });
  let extension;
  const reviewPath = '/home/user/workspace/codeflare-review-smoke.ts';
  await mkdir('/home/user/workspace', { recursive: true });
  await writeFile(reviewPath, 'export const reviewSmoke = true;\n');

  try {
    const subscriptions = [];
    const actualChildProcess = createRequire(import.meta.url)('node:child_process');
    const spawnedRpcChildren = [];
    extension = await activateExtensionWithVscode(
      join(extensionRoot, String(manifest.main).replace(/^\.\//, '')),
      vscode,
      { extensionUri: uri(extensionRoot), subscriptions },
      {
        'node:child_process': {
          ...actualChildProcess,
          spawn: (executable, args, options) => {
            assert.equal(executable, '/usr/local/bin/pi');
            assert.deepEqual(args, ['--mode', 'rpc', '--no-session', '--no-themes']);
            assert.equal(options?.cwd, '/home/user/workspace');
            const child = createInlineEditRpcChild();
            spawnedRpcChildren.push(child);
            return child;
          },
        },
      },
    );
    assert.equal(typeof handler, 'function', 'packaged extension did not register native Pi Chat');
    assert.equal(diagnosticChannel, 'Codeflare Inline Chat');
    assert.match(diagnosticLines[0] ?? '', /revision=uri-authority-probe-v2/);
    assert.match(diagnosticLines[0] ?? '', /openChatEditedFiles=false/);
    assert.equal(contextValues.get('chatSetupHidden'), true, 'packaged Pi inventory did not suppress Code OSS Copilot setup chrome');
    assert.equal(contextValues.get('chatSetupCompleted'), true, 'packaged Pi inventory did not suppress Code OSS account setup actions');
    assert.deepEqual([...hostModelProviders.keys()], ['copilot', 'codeflare'], 'packaged extension did not register both host adapters');
    const fallbackProvider = hostModelProviders.get('copilot');
    const visibleProvider = hostModelProviders.get('codeflare');
    const fallbackModels = await fallbackProvider.provideLanguageModelChatInformation({}, {});
    assert.equal(fallbackModels.length, 1);
    assert.equal(fallbackModels[0].id, 'host-compatibility');
    assert.equal(fallbackModels[0].name, 'Codeflare');
    assert.deepEqual(fallbackModels[0].isDefault, { 1: true });
    assert.equal(fallbackModels[0].isUserSelectable, false);
    assert.deepEqual(fallbackModels[0].capabilities, {});
    assert.equal(fallbackModels[0].requiresAuthorization, undefined);
    const visibleModels = await visibleProvider.provideLanguageModelChatInformation({}, {});
    assert.equal(visibleModels.length, 1);
    assert.equal(visibleModels[0].id, 'host-visible');
    assert.equal(visibleModels[0].name, 'Codeflare');
    assert.deepEqual(visibleModels[0].isDefault, { 1: true, 4: true });
    assert.equal(visibleModels[0].isUserSelectable, true);
    assert.deepEqual(visibleModels[0].capabilities, { toolCalling: true });
    assert.equal(visibleModels[0].requiresAuthorization, undefined);
    for (const provider of [fallbackProvider, visibleProvider]) {
      await assert.rejects(
        provider.provideLanguageModelChatResponse(),
        /compatibility.*cannot generate|cannot generate.*compatibility/i,
      );
      assert.equal(await provider.provideTokenCount(), 0);
    }
    assert.equal(typeof reviewFile, 'function', 'packaged extension did not register file review');
    const reviewResource = uri(reviewPath);
    activeEditorUri = reviewResource;
    await reviewFile();
    assert.equal(executedCommand?.id, 'workbench.action.chat.open');
    assert.deepEqual(executedCommand?.options.attachFiles.map((file) => file.fsPath), [reviewResource.fsPath]);
    assert.match(executedCommand?.options.query, /^@codeflare\b/);
    assert.equal(executedCommand?.options.mode, 'ask');
    const source = 'const packaged = 0;\n';
    const inlineDocument = {
      uri: reviewResource,
      isClosed: false,
      isDirty: false,
      version: 1,
      languageId: 'typescript',
      lineCount: 2,
      getText: () => source,
      lineAt: (line) => ({ text: line === 0 ? source.trimEnd() : '' }),
    };
    const inlineSelection = {
      isEmpty: true,
      start: { line: 0, character: 0 },
      end: { line: 0, character: 0 },
    };
    activeEditorDocument = {
      document: {
        ...inlineDocument,
        uri: uri('/home/user/workspace/focused-elsewhere.ts'),
        getText: () => 'const focusedElsewhere = true;\n',
      },
      selection: inlineSelection,
    };
    executedCommand = undefined;
    const rendered = [];
    await handler(
      {
        location: 4,
        location2: {
          document: inlineDocument,
          selection: inlineSelection,
          wholeRange: inlineSelection,
        },
        prompt: 'replace packaged value',
        references: [],
      },
      { history: [] },
      {
        markdown: () => assert.fail('inline request emitted hidden markdown'),
        progress: () => undefined,
        textEdit: (target, edits) => rendered.push({ target, edits }),
        confirmation: () => assert.fail('packaged inline request emitted review confirmation'),
      },
      { isCancellationRequested: false, onCancellationRequested: () => disposable() },
    );
    assert.equal(spawnedRpcChildren.length, 1, 'packaged inline request did not use one IDE Pi process');
    assert.equal(rendered.length, 3);
    assert.deepEqual(rendered[0], { target: reviewResource, edits: [] });
    assert.equal(rendered[1]?.target, reviewResource);
    assert.deepEqual(rendered[1]?.edits.map((edit) => ({
      start: edit.range.start,
      end: edit.range.end,
      newText: edit.newText,
    })), [{
      start: { line: 0, character: 0 },
      end: { line: 0, character: 19 },
      newText: 'const packaged = 42;',
    }]);
    assert.deepEqual(rendered[2], { target: reviewResource, edits: true });
    assert.match(diagnosticLines.find((line) => line.includes('request=')) ?? '', /codeflare-review-smoke\.ts/);
    assert.match(diagnosticLines.find((line) => line.includes('snapshot=immediate')) ?? '', /groups=1/);
    assert.equal(executedCommand, undefined, 'packaged inline request invoked extension-owned review command');
    const panelMarkdown = [];
    await handler(
      { location: 1, prompt: 'continue in panel', references: [] },
      { history: [] },
      { markdown: (value) => panelMarkdown.push(value), progress: () => undefined },
      { isCancellationRequested: false, onCancellationRequested: () => disposable() },
    );
    assert.equal(spawnedRpcChildren.length, 1, 'packaged panel request did not reuse the IDE Pi process');
    assert.deepEqual(panelMarkdown, ['packaged panel response']);
    assert.ok((await stat('/opt/codeflare/pi-agent/extensions/inline-edit.ts')).size > 0, 'image omitted the inline proposal extension');
    await handler(
      { prompt: 'cancelled smoke', references: [] },
      { history: [] },
      { markdown: () => assert.fail('cancelled request emitted markdown'), progress: () => assert.fail('cancelled request emitted progress') },
      { isCancellationRequested: true, onCancellationRequested: () => disposable() },
    );
    return 'DEFAULT_NATIVE_PI_OK';
  } finally {
    await extension?.deactivate?.();
    await rm(reviewPath, { force: true });
  }
}

function verifyOfficialClaudeExtension(extensionRoot, pin) {
  const manifest = JSON.parse(execFileSync('/usr/local/bin/node', [
    '-e',
    'const p=require(process.argv[1]); process.stdout.write(JSON.stringify(p))',
    join(extensionRoot, 'package.json'),
  ], { encoding: 'utf8', timeout: 10_000 }));
  assert.equal(pin.targetPlatform, 'linux-x64');
  assert.match(pin.sha256, /^[0-9a-f]{64}$/);
  assert.equal(manifest.name, pin.name);
  assert.equal(manifest.publisher, pin.namespace);
  assert.equal(manifest.version, pin.version);
  assert.equal(manifest.main, pin.main);
  assert.equal(manifest.engines.vscode, pin.vscodeEngine);
  assert.match(manifest.license, /Anthropic PBC.*All rights reserved/i);
  const bundledVersion = execFileSync(join(extensionRoot, 'resources', 'native-binary', 'claude'), ['--version'], {
    encoding: 'utf8',
    timeout: 10_000,
    env: {
      ...process.env,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1',
    },
  }).trim();
  assert.match(bundledVersion, new RegExp(pin.version.replaceAll('.', '\\.')));
  return { result: 'OFFICIAL_CLAUDE_OK', version: manifest.version, bundledVersion, archiveSha256: pin.sha256 };
}

async function verifyConfigProjection() {
  const root = await mkdtemp(join(tmpdir(), 'sidebar-image-smoke-'));
  try {
    const sourceRoot = join(root, 'source');
    const targetRoot = join(root, 'target');
    await mkdir(sourceRoot);
    await writeFile(join(sourceRoot, '.credentials.json'), 'image-smoke-secret-canary\n', { mode: 0o600 });
    await writeFile(join(sourceRoot, 'history.jsonl'), 'terminal-history-must-not-project\n');
    const module = await import(pathToFileURL(join(ROOT, 'claude', 'prepare-sidebar-config.mjs')).href);
    await module.prepareSidebarConfig({ sourceRoot, targetRoot });
    assert.equal((await lstat(join(targetRoot, '.credentials.json'))).isSymbolicLink(), true);
    assert.equal(await readlink(join(targetRoot, '.credentials.json')), join(sourceRoot, '.credentials.json'));
    await assert.rejects(lstat(join(targetRoot, 'history.jsonl')), { code: 'ENOENT' });
    assert.equal(JSON.parse(await readFile(join(targetRoot, '.codeflare-projection.json'), 'utf8')).version, 1);
    assert.equal((await stat(targetRoot)).mode & 0o777, 0o700);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function verifyOpenVscodeSettings() {
  const root = await mkdtemp(join(tmpdir(), 'claude-vscode-settings-smoke-'));
  try {
    const serverDataRoot = join(root, 'openvscode-data');
    const claudeConfigRoot = join(root, 'claude-config');
    const preparation = await import(pathToFileURL(join(ROOT, 'claude', 'prepare-sidebar-config.mjs')).href);
    const managed = await import(pathToFileURL(join(ROOT, 'claude', 'managed-settings.mjs')).href);
    await preparation.prepareOpenVscodeSettings({ serverDataRoot, claudeConfigRoot });
    const settings = JSON.parse(await readFile(join(serverDataRoot, 'data', 'User', 'settings.json'), 'utf8'));
    assert.deepEqual(settings, managed.buildOpenVscodeSettings(claudeConfigRoot));
    assert.equal(settings['chat.disableAIFeatures'], true);

    const piDataRoot = join(root, 'pi-data');
    await preparation.prepareBaseOpenVscodeSettings(piDataRoot);
    const piSettings = JSON.parse(await readFile(join(piDataRoot, 'data', 'User', 'settings.json'), 'utf8'));
    assert.deepEqual(piSettings, managed.buildPiOpenVscodeSettings());
    assert.equal(piSettings['chat.disableAIFeatures'], true);
    assert.equal(piSettings['accessibility.openChatEditedFiles'], false);
    assert.deepEqual(piSettings['chat.agentFilesLocations'], { '~/.claude/agents': false });

    const unsupportedDataRoot = join(root, 'unsupported-data');
    await preparation.prepareUnsupportedOpenVscodeSettings(unsupportedDataRoot);
    const unsupportedSettings = JSON.parse(await readFile(join(unsupportedDataRoot, 'data', 'User', 'settings.json'), 'utf8'));
    assert.deepEqual(unsupportedSettings, managed.buildUnsupportedOpenVscodeSettings());

    for (const dataRoot of [serverDataRoot, piDataRoot, unsupportedDataRoot]) {
      const profileState = JSON.parse(await readFile(join(dataRoot, 'data', 'User', 'State', 'storage.json'), 'utf8'));
      assert.equal(profileState['workbench.statusbar.hidden'], undefined);
      assert.equal(profileState['workbench.activity.showAccounts'], 'false');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function verifyUserExtensionPersistence(welcomeRoot, piRoot) {
  const helper = join(ROOT, 'browser-ide-extensions.py');
  const policy = join(ROOT, 'extension-persistence-policy.json');
  const helperInfo = await stat(helper);
  const policyInfo = await stat(policy);
  assert.equal(helperInfo.uid, 0);
  assert.equal(helperInfo.mode & 0o222, 0);
  assert.equal(helperInfo.mode & 0o111, 0o111);
  assert.equal(policyInfo.uid, 0);
  assert.equal(policyInfo.mode & 0o222, 0);

  const root = await mkdtemp(join(tmpdir(), 'user-extension-image-smoke-'));
  try {
    const extensionsDir = join(root, 'extensions');
    const manifestPath = join(root, 'persistent', 'ide-extensions.json');
    const syncPidFile = join(root, 'sync-daemon.pid');
    const fixtureRoot = join(root, 'fixture');
    const fixturePackage = join(fixtureRoot, 'extension', 'package.json');
    const vsixPath = join(root, 'fixture.user-extension-1.0.0.vsix');
    await mkdir(extensionsDir, { recursive: true });
    await mkdir(join(fixturePackage, '..'), { recursive: true });
    await symlink(piRoot, join(extensionsDir, 'codeflare-agent-sidebar'));
    await writeFile(fixturePackage, JSON.stringify({
      name: 'user-extension',
      publisher: 'fixture',
      version: '1.0.0',
      engines: { vscode: '^1.100.0' },
      main: './extension.js',
      activationEvents: ['*'],
    }));
    await writeFile(join(fixtureRoot, 'extension', 'extension.js'), 'exports.activate = () => {};\n');
    await writeFile(join(fixtureRoot, '[Content_Types].xml'), '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="json" ContentType="application/json"/><Default Extension="js" ContentType="application/javascript"/><Default Extension="vsixmanifest" ContentType="text/xml"/></Types>\n');
    await writeFile(join(fixtureRoot, 'extension.vsixmanifest'), '<?xml version="1.0"?><PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011"><Metadata><Identity Language="en-US" Id="user-extension" Version="1.0.0" Publisher="fixture"/><DisplayName>Fixture User Extension</DisplayName><Description>Image-smoke fixture</Description><Properties><Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.100.0"/></Properties></Metadata><Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Assets><Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/></Assets></PackageManifest>\n');
    execFileSync('python3', ['-c', [
      'import pathlib, sys, zipfile',
      'root, target = map(pathlib.Path, sys.argv[1:])',
      'with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:',
      '  for path in root.rglob("*"):',
      '    if path.is_file(): archive.write(path, path.relative_to(root))',
    ].join('\n'), fixtureRoot, vsixPath]);

    const listExtensions = () => execFileSync('/usr/local/bin/code-server', [
      '--extensions-dir', extensionsDir,
      '--list-extensions',
      '--show-versions',
    ], { encoding: 'utf8', timeout: 20_000 }).trim().split('\n').filter(Boolean).sort();
    assert.deepEqual(listExtensions(), ['codeflare.codeflare-agent-sidebar@0.0.0']);
    const fixedHashBefore = createHash('sha256').update(await readFile(join(piRoot, 'dist', 'extension.cjs'))).digest('hex');
    execFileSync('/usr/local/bin/code-server', [
      '--extensions-dir', extensionsDir,
      '--install-extension', vsixPath,
      '--force',
    ], { encoding: 'utf8', timeout: 30_000 });
    assert.deepEqual(listExtensions(), [
      'codeflare.codeflare-agent-sidebar@0.0.0',
      'fixture.user-extension@1.0.0',
    ]);
    await mkdir(join(manifestPath, '..'), { recursive: true });
    await writeFile(manifestPath, `${JSON.stringify({
      version: 1,
      securityWarningShown: true,
      extensions: {},
      settings: {},
    })}\n`, { mode: 0o600 });

    const runBackstop = () => execFileSync('python3', [
      helper,
      'capture',
      '--extensions-dir', extensionsDir,
      '--manifest', manifestPath,
      '--policy', policy,
    ], { encoding: 'utf8', timeout: 10_000 });
    runBackstop();
    let captured = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.deepEqual(Object.keys(captured.extensions), ['fixture.user-extension']);
    assert.deepEqual(captured.settings, {});

    captured = {
      ...captured,
      securityWarningShown: true,
      extensions: {
        ...captured.extensions,
        'missing.fixture': { version: '2.0.0', targetPlatform: 'universal' },
      },
      settings: { 'fixture.enabled': true },
    };
    await writeFile(manifestPath, `${JSON.stringify(captured)}\n`, { mode: 0o600 });
    const commandSelectors = [];
    const settingsUpdates = [];
    const vscode = createVscodeSmokeApi({
      ConfigurationTarget: { Global: 1 },
      ProgressLocation: { Notification: 15 },
      commands: {
        executeCommand: async (command, selector, options) => {
          assert.equal(command, 'workbench.extensions.installExtension');
          assert.deepEqual(options, { donotSync: true });
          commandSelectors.push(selector);
          if (selector === 'missing.fixture@2.0.0') {
            const registryPath = join(extensionsDir, 'extensions.json');
            const missingDirectory = join(extensionsDir, 'missing.fixture-2.0.0');
            const registry = JSON.parse(await readFile(registryPath, 'utf8'));
            await mkdir(missingDirectory, { recursive: true });
            await writeFile(join(missingDirectory, 'package.json'), JSON.stringify({
              name: 'fixture',
              publisher: 'missing',
              version: '2.0.0',
              engines: { vscode: '^1.100.0' },
            }));
            await writeFile(registryPath, JSON.stringify([
              ...registry,
              {
                identifier: { id: 'missing.fixture' },
                version: '2.0.0',
                location: { scheme: 'file', path: missingDirectory },
                relativeLocation: 'missing.fixture-2.0.0',
                metadata: { targetPlatform: 'universal' },
              },
            ]));
            return undefined;
          }
          throw new Error(`unexpected selector: ${selector}`);
        },
      },
      extensions: {
        all: [],
        onDidChange: () => ({ dispose() {} }),
      },
      window: {
        showWarningMessage: async (_message, ...actions) => actions.includes('I understand') ? 'I understand' : undefined,
        withProgress: async (_options, task) => task({ report() {} }),
      },
      workspace: {
        getConfiguration: () => ({
          inspect: () => ({ globalValue: undefined }),
          update: async (key, value, target) => settingsUpdates.push({ key, value, target }),
        }),
        onDidChangeConfiguration: () => ({ dispose() {} }),
      },
    });
    const welcome = await loadExtensionWithVscode(join(welcomeRoot, 'dist', 'welcome-extension.cjs'), vscode);
    assert.equal(typeof welcome.activateExtensionPersistence, 'function');
    const subscriptions = [];
    await welcome.activateExtensionPersistence({ subscriptions }, {
      extensionsDir,
      manifestPath,
      syncPidFile,
      debounceMs: 2_000,
    });
    assert.deepEqual(commandSelectors, ['missing.fixture@2.0.0']);
    assert.deepEqual(settingsUpdates, [{ key: 'fixture.enabled', value: true, target: 1 }]);
    for (const subscription of subscriptions) subscription.dispose();

    runBackstop();
    captured = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.deepEqual(Object.keys(captured.extensions).sort(), ['fixture.user-extension', 'missing.fixture']);
    assert.deepEqual(captured.settings, { 'fixture.enabled': true });
    execFileSync('/usr/local/bin/code-server', [
      '--extensions-dir', extensionsDir,
      '--uninstall-extension', 'fixture.user-extension',
    ], { encoding: 'utf8', timeout: 20_000 });
    runBackstop();
    captured = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.deepEqual(Object.keys(captured.extensions).sort(), ['fixture.user-extension', 'missing.fixture']);
    await writeFile(join(extensionsDir, '.obsolete'), JSON.stringify({
      'fixture.user-extension-1.0.0': true,
    }));
    runBackstop();
    captured = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.deepEqual(Object.keys(captured.extensions), ['missing.fixture']);
    assert.equal(createHash('sha256').update(await readFile(join(piRoot, 'dist', 'extension.cjs'))).digest('hex'), fixedHashBefore);
    assert.equal((await lstat(join(extensionsDir, 'codeflare-agent-sidebar'))).isSymbolicLink(), true);
    return 'USER_EXTENSION_PERSISTENCE_OK';
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function verifyUiStateHelper() {
  const helper = join(ROOT, 'browser-ide-ui-state.py');
  const helperInfo = await stat(helper);
  assert.equal(helperInfo.uid, 0);
  assert.equal(helperInfo.mode & 0o222, 0);
  assert.equal(helperInfo.mode & 0o111, 0o111);

  const root = await mkdtemp(join(tmpdir(), 'ide-ui-state-image-smoke-'));
  try {
    const workspace = join(root, 'workspace');
    const live = join(root, 'live');
    const restored = join(root, 'restored');
    const snapshot = join(root, 'persistent', 'ide-ui-state.json');
    await mkdir(join(live, 'data', 'User'), { recursive: true });
    await mkdir(workspace);
    await writeFile(join(live, 'data', 'User', 'settings.json'), JSON.stringify({
      'workbench.colorTheme': 'Default Dark Modern',
      'keyboard.layout': 'de',
      'editor.fontSize': 18,
      'github.copilot.token': 'must-not-persist',
    }));
    execFileSync('python3', [helper, 'capture', '--data-root', live, '--snapshot', snapshot, '--workspace', workspace]);
    execFileSync('python3', [helper, 'restore', '--data-root', restored, '--snapshot', snapshot, '--workspace', workspace]);
    const restoredSettings = JSON.parse(await readFile(join(restored, 'data', 'User', 'settings.json'), 'utf8'));
    assert.deepEqual(restoredSettings, {
      'keyboard.layout': 'de',
      'workbench.colorTheme': 'Default Dark Modern',
    });
    assert.doesNotMatch(await readFile(snapshot, 'utf8'), /fontSize|copilot|must-not-persist/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function assertImmutable(root) {
  for (const path of await collect(root)) {
    const info = await lstat(path);
    assert.equal(info.uid, 0, `${path} is not root-owned`);
    assert.equal(info.mode & 0o222, 0, `${path} is writable`);
  }
}

async function collect(root, output = []) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    output.push(path);
    if (entry.isDirectory()) await collect(path, output);
  }
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = process.argv[2] === '--verify-sidebar-runtime'
    ? async () => {
      const nativeChat = await verifyPackagedNativeChat(join(ROOT, 'extensions', 'pi', EXTENSION_NAME));
      process.stdout.write(`${JSON.stringify({
        result: 'SIDEBAR_RUNTIME_SMOKE_OK', nodeVersion: process.versions.node, nativeChat,
      })}\n`);
    }
    : main;
  run().catch((error) => {
    process.stderr.write(`SIDEBAR_IMAGE_SMOKE_FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
