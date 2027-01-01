import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { parse as parseYaml } from '../__fixtures__/workflow-yaml.mjs';
import {
  activateExtensionWithVscode,
  createVscodeSmokeApi,
  verifyJsYamlRuntime,
  verifyShellQuoteRuntime,
  verifyNodeTarRuntimes,
  verifyPacoteRuntime,
  verifyPiClassicSessionStartup,
  verifySelectedAgentLaunchers,
  verifySelectedAgentPackages,
} from '../../scripts/ci/smoke-openvscode-sidebar-image.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const selectorPath = join(ROOT, 'scripts/ci/coding-agent-selection.mjs');
const deploy = parseYaml(readFileSync(join(ROOT, '.github/workflows/deploy.yml'), 'utf8'));
const containerWorkflow = parseYaml(readFileSync(join(ROOT, '.github/workflows/container-image.yml'), 'utf8'));

const ALL_AGENTS = 'claude-code,codex,copilot,antigravity,opencode,pi';

it('REQ-STOR-021 AC4: private transcript trees have no managed owner', async () => {
  const { managedPathOwner } = await import('../../scripts/ci/coding-agent-selection-core.mjs');
  for (const path of ['.claude/projects/repo/session.jsonl', '.pi/agent/sessions/session.jsonl', '.claude/projects', '.pi/agent/sessions']) {
    assert.equal(managedPathOwner(path), null);
  }
  assert.equal(managedPathOwner('.pi/agent/extensions/company.ts'), 'pi');
});

it('REQ-OPS-046 AC3: bundled brace runtimes must expand patterns correctly at every path', async () => {
  const smoke = await import('../../scripts/ci/smoke-openvscode-sidebar-image.mjs');
  const root = mkdtempSync(join(tmpdir(), 'bundled-brace-smoke-'));
  try {
    const good = join(root, 'good');
    const bad = join(root, 'bad');
    for (const path of [good, bad]) {
      mkdirSync(path);
      writeFileSync(join(path, 'package.json'), JSON.stringify({ main: 'index.cjs' }));
    }
    writeFileSync(join(good, 'index.cjs'), "exports.expand = () => ['alpha/1', 'alpha/2', 'beta/1', 'beta/2'];\n");
    writeFileSync(join(bad, 'index.cjs'), "exports.expand = () => ['unexpanded'];\n");
    await smoke.verifyBundledSecurityRuntimes({ bracePaths: [good], undiciPaths: [] });
    await assert.rejects(
      smoke.verifyBundledSecurityRuntimes({ bracePaths: [good, bad], undiciPaths: [] }),
      /brace expansion runtime/,
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it('REQ-OPS-046 AC3: bundled undici runtimes must complete an HTTP body round trip at every path', async () => {
  const smoke = await import('../../scripts/ci/smoke-openvscode-sidebar-image.mjs');
  const root = mkdtempSync(join(tmpdir(), 'bundled-undici-smoke-'));
  try {
    const good = join(root, 'good');
    const bad = join(root, 'bad');
    for (const path of [good, bad]) {
      mkdirSync(path);
      writeFileSync(join(path, 'package.json'), JSON.stringify({ main: 'index.cjs' }));
    }
    writeFileSync(join(good, 'index.cjs'), 'exports.fetch = globalThis.fetch;\n');
    writeFileSync(join(bad, 'index.cjs'), "exports.fetch = async () => ({ status: 200, text: async () => 'wrong body' });\n");
    await smoke.verifyBundledSecurityRuntimes({ bracePaths: [], undiciPaths: [good] });
    await assert.rejects(
      smoke.verifyBundledSecurityRuntimes({ bracePaths: [], undiciPaths: [good, bad] }),
      /undici HTTP runtime/,
    );
  } finally { rmSync(root, { recursive: true, force: true }); }
});

async function selector() {
  return import(`file://${selectorPath}?test=${Date.now()}-${Math.random()}`);
}

describe('REQ-OPS-038: deployment coding-agent selection', () => {
  it('defaults to every coding agent and canonicalizes a configured subset', async () => {
    const { CODING_AGENTS, CODING_AGENT_COMMANDS, resolveCodingAgents } = await selector();
    assert.deepEqual(Object.keys(CODING_AGENT_COMMANDS), CODING_AGENTS);
    assert.equal(resolveCodingAgents(undefined), ALL_AGENTS);
    assert.equal(resolveCodingAgents(' pi,claude-code,codex '), 'claude-code,codex,pi');
    assert.equal(resolveCodingAgents('codex,codex'), 'codex');
  });

  it('rejects empty explicit sets and unknown agent names', async () => {
    const { resolveCodingAgents } = await selector();
    assert.throws(() => resolveCodingAgents(' , '), /at least one coding agent/i);
    assert.throws(() => resolveCodingAgents('claude-code,gemini'), /unknown coding agent.*gemini/i);
  });

  it('REQ-STOR-024: exposes one side-effect-free Worker resolver with the canonical selection contract', async () => {
    const shared = await import(`${pathToFileURL(join(ROOT, 'scripts/ci/coding-agent-selection-core.mjs')).href}?test=${Date.now()}`);

    assert.equal(shared.resolveCodingAgents(undefined), ALL_AGENTS);
    assert.equal(shared.resolveCodingAgents(' pi,claude-code,pi '), 'claude-code,pi');
    assert.throws(() => shared.resolveCodingAgents(' , '), /at least one coding agent/i);
    assert.throws(() => shared.resolveCodingAgents('claude-code,unknown'), /unknown coding agent.*unknown/i);
  });

  it('REQ-STOR-021: classifies every managed home by one owner and rejects unknown roots', async () => {
    const shared = await import(`${pathToFileURL(join(ROOT, 'scripts/ci/coding-agent-selection-core.mjs')).href}?test=${Date.now()}`);
    const paths = {
      '.claude/skills/company/SKILL.md': 'claude-code',
      '.codex/rules/company.md': 'codex',
      '.copilot/prompts/company.md': 'copilot',
      '.gemini/commands/company.md': 'antigravity',
      '.config/opencode/agents/company.md': 'opencode',
      '.pi/agent/extensions/company.ts': 'pi',
    };

    for (const [path, owner] of Object.entries(paths)) {
      assert.equal(shared.managedPathOwner(path), owner);
    }
    assert.equal(shared.managedPathOwner('.unknown/skills/company.md'), null);
    assert.equal(shared.managedPathOwner('Vault/personal.md'), null);
  });

  it('derives an npm manifest containing only selected coding agents plus shared tools', async () => {
    const { selectedNpmManifest } = await selector();
    const manifest = JSON.parse(readFileSync(join(ROOT, 'preseed/npm-tools/package.json'), 'utf8'));
    const originalCopilotVersion = manifest.dependencies['@github/copilot'];
    const selected = selectedNpmManifest(manifest, 'claude-code,codex,pi');

    assert.equal(selected.dependencies['@anthropic-ai/claude-code'], manifest.dependencies['@anthropic-ai/claude-code']);
    assert.equal(selected.dependencies['@openai/codex'], manifest.dependencies['@openai/codex']);
    assert.equal(selected.dependencies['@earendil-works/pi-coding-agent'], manifest.dependencies['@earendil-works/pi-coding-agent']);
    assert.equal(selected.dependencies.bun, manifest.dependencies.bun);
    assert.equal(selected.dependencies['context-mode'], manifest.dependencies['context-mode']);
    assert.equal(selected.dependencies.esbuild, undefined);
    assert.equal(selected.dependencies.vitest, undefined);
    assert.equal(selected.dependencies['chrome-devtools-mcp'], manifest.dependencies['chrome-devtools-mcp']);
    assert.equal(selected.dependencies['@github/copilot'], undefined);
    assert.equal(selected.dependencies['opencode-ai'], undefined);
    assert.equal(manifest.dependencies['@github/copilot'], originalCopilotVersion, 'the source manifest must not be mutated');
  });

  it('REQ-OPS-002 AC7: packaged-image smoke activates an extension through its VS Code EventEmitter shim', async () => {
    const fixture = mkdtempSync(join(tmpdir(), 'sidebar-smoke-activation-'));
    try {
      const extensionMain = join(fixture, 'extension.cjs');
      writeFileSync(extensionMain, [
        "const vscode = require('vscode');",
        'exports.activate = (context) => {',
        '  const emitter = new vscode.EventEmitter();',
        '  emitter.event((value) => context.observed.push(value));',
        "  emitter.fire('ready');",
        '  context.subscriptions.push(emitter);',
        '};',
        '',
      ].join('\n'));
      const context = { observed: [], subscriptions: [] };

      await activateExtensionWithVscode(extensionMain, createVscodeSmokeApi({}), context);

      assert.deepEqual(context.observed, ['ready']);
      assert.equal(context.subscriptions.length, 1);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('REQ-OPS-046 AC2-AC3: packaged-image smoke rejects a broken code-server js-yaml overlay', async () => {
    const fixture = mkdtempSync(join(tmpdir(), 'js-yaml-runtime-smoke-'));
    // Image version-pin contract: exercise production defaults against pinned package metadata.
    const pinnedVersion = readFileSync(join(ROOT, 'Dockerfile'), 'utf8').match(/CODE_SERVER_JS_YAML_VERSION="([^"]+)"/)[1];
    try {
      const runtimePath = join(fixture, 'js-yaml');
      const brokenRuntime = join(fixture, 'broken-js-yaml');
      for (const path of [runtimePath, brokenRuntime]) {
        mkdirSync(path);
        writeFileSync(
          join(path, 'package.json'),
          JSON.stringify({ name: 'js-yaml', version: pinnedVersion, main: 'index.cjs' }),
        );
      }
      writeFileSync(join(runtimePath, 'index.cjs'), 'exports.load = () => ({});\n');
      writeFileSync(join(brokenRuntime, 'index.cjs'), 'exports.dump = () => "";\n');
      const wrongVersionRuntime = join(fixture, 'wrong-version-js-yaml');
      mkdirSync(wrongVersionRuntime);
      writeFileSync(
        join(wrongVersionRuntime, 'package.json'),
        JSON.stringify({ name: 'js-yaml', version: '4.3.1', main: 'index.cjs' }),
      );
      writeFileSync(join(wrongVersionRuntime, 'index.cjs'), 'exports.load = () => ({});\n');

      const staleRuntime = join(fixture, 'stale-js-yaml');
      mkdirSync(staleRuntime);
      writeFileSync(join(staleRuntime, 'package.json'), JSON.stringify({ name: 'js-yaml', version: '5.4.1', main: 'index.cjs' }));
      writeFileSync(join(staleRuntime, 'index.cjs'), 'exports.load = () => ({});\n');
      await assert.rejects(verifyJsYamlRuntime({ runtimePath: staleRuntime }), /must contain js-yaml 5\.5\.0/);
      assert.equal(await verifyJsYamlRuntime({ runtimePath }), runtimePath);
      await assert.rejects(verifyJsYamlRuntime({ runtimePath: brokenRuntime }), /must load js-yaml load/);
      await assert.rejects(verifyJsYamlRuntime({ runtimePath: wrongVersionRuntime }), /must contain js-yaml 5\.5\.0/);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('REQ-OPS-046 AC2-AC3: packaged-image smoke accepts fixed shell-quote and rejects broken overlays', async () => {
    const fixture = mkdtempSync(join(tmpdir(), 'shell-quote-runtime-smoke-'));
    try {
      // These modules exercise the smoke gate, not the vendor implementation;
      // the packaged image loads and exercises the actual integrity-pinned copy.
      const working = 'exports.quote = JSON.stringify; exports.parse = JSON.parse;\n';
      const cases = [
        ['working', '1.12.0', working, null],
        ['wrong-version', '1.11.0', working, /must contain shell-quote 1\.12\.0/],
        ['missing-api', '1.12.0', 'exports.quote = JSON.stringify;\n', /must load shell-quote parse/],
        ['broken-quote', '1.12.0', 'exports.quote = () => "[]"; exports.parse = JSON.parse;\n', /shell-quote argument round trip/],
        ['broken-parse', '1.12.0', 'exports.quote = JSON.stringify; exports.parse = () => [];\n', /shell-quote argument round trip/],
        ['unloadable', '1.12.0', 'throw new Error("fixture shell-quote unloadable");\n', /fixture shell-quote unloadable/],
      ];
      for (const [name, version, source, failure] of cases) {
        const runtimePath = join(fixture, name);
        mkdirSync(runtimePath);
        writeFileSync(join(runtimePath, 'package.json'), JSON.stringify({ name: 'shell-quote', version, main: 'index.cjs' }));
        writeFileSync(join(runtimePath, 'index.cjs'), source);
        if (failure) await assert.rejects(verifyShellQuoteRuntime({ runtimePath }), failure);
        else assert.equal(await verifyShellQuoteRuntime({ runtimePath }), runtimePath);
      }
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('REQ-OPS-046 AC2-AC4: packaged-image smoke rejects broken node-tar runtimes', async () => {
    const fixture = mkdtempSync(join(tmpdir(), 'node-tar-runtime-smoke-'));
    try {
      const runtimePaths = ['npm-tar', 'code-server-tar'].map((name) => join(fixture, name));
      const moduleSource = [
        "const { copyFile } = require('node:fs/promises');",
        "const { join } = require('node:path');",
        'exports.create = async ({ cwd, file }, entries) => copyFile(join(cwd, entries[0]), file);',
        "exports.extract = async ({ cwd, file }) => copyFile(file, join(cwd, 'probe.txt'));",
        '',
      ].join('\n');
      // The host overlay uses the default; the independently pinned IDE copy
      // needs its own expected version when represented by a temporary path.
      const docker = readFileSync(join(ROOT, 'Dockerfile'), 'utf8');
      const expectedVersions = ['NODE_TAR_VERSION', 'IDE_TAR_OVERLAY_VERSION']
        .map(name => docker.match(new RegExp(`${name}="([^"]+)"`))[1]);
      for (const [index, runtimePath] of runtimePaths.entries()) {
        const packagePath = join(runtimePath, 'package.json');
        mkdirSync(runtimePath, { recursive: true });
        writeFileSync(packagePath, JSON.stringify({ name: 'tar', version: expectedVersions[index], main: 'index.cjs' }));
        writeFileSync(join(runtimePath, 'index.cjs'), moduleSource);
      }

      assert.deepEqual(await verifyNodeTarRuntimes({ runtimePaths: [runtimePaths[0]], temporaryRoot: fixture }),
        [runtimePaths[0]]);
      const verifyBoth = () => verifyNodeTarRuntimes({ runtimePaths, expectedVersions, temporaryRoot: fixture });
      assert.deepEqual(await verifyBoth(), runtimePaths);
      for (const [index, runtimePath] of runtimePaths.entries()) {
        writeFileSync(join(runtimePath, 'package.json'), JSON.stringify({ name: 'tar', version: '7.5.21', main: 'index.cjs' }));
        await assert.rejects(verifyBoth(), {
          code: 'ERR_ASSERTION', actual: '7.5.21', expected: expectedVersions[index],
        });
        writeFileSync(join(runtimePath, 'package.json'), JSON.stringify({ name: 'tar', version: expectedVersions[index], main: 'index.cjs' }));
      }

      const brokenRuntime = join(fixture, 'broken-tar');
      mkdirSync(brokenRuntime, { recursive: true });
      writeFileSync(
        join(brokenRuntime, 'package.json'),
        JSON.stringify({ name: 'tar', version: expectedVersions[0], main: 'index.cjs' }),
      );
      writeFileSync(join(brokenRuntime, 'index.cjs'), 'exports.create = async () => {};\n');

      await assert.rejects(
        verifyNodeTarRuntimes({ runtimePaths: [brokenRuntime], temporaryRoot: fixture }),
        /must load node-tar extract/,
      );
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('REQ-OPS-046 AC2-AC3: packaged-image smoke rejects a broken npm pacote overlay', async () => {
    // Intentional image-owned version-pin contract: exercise the smoke default
    // against the Dockerfile pin, so a package bump cannot leave a stale gate.
    const imageVersion = readFileSync(join(ROOT, 'Dockerfile'), 'utf8')
      .match(/^\s*PACOTE_VERSION="([0-9]+\.[0-9]+\.[0-9]+)"/m)?.[1];
    assert.ok(imageVersion, 'Dockerfile must declare the qualified Pacote pin');
    const fixture = mkdtempSync(join(tmpdir(), 'pacote-runtime-smoke-'));
    try {
      const runtimePath = join(fixture, 'pacote');
      const brokenRuntime = join(fixture, 'broken-pacote');
      for (const path of [runtimePath, brokenRuntime]) {
        mkdirSync(path);
        writeFileSync(
          join(path, 'package.json'),
          JSON.stringify({ name: 'pacote', version: imageVersion, main: 'index.cjs' }),
        );
      }
      writeFileSync(join(runtimePath, 'index.cjs'), 'exports.manifest = async () => ({});\n');
      writeFileSync(join(brokenRuntime, 'index.cjs'), 'exports.tarball = async () => {};\n');
      const wrongVersionRuntime = join(fixture, 'wrong-version-pacote');
      mkdirSync(wrongVersionRuntime);
      writeFileSync(join(wrongVersionRuntime, 'index.cjs'), 'exports.manifest = async () => ({});\n');

      assert.equal(await verifyPacoteRuntime({ runtimePath }), runtimePath);
      await assert.rejects(verifyPacoteRuntime({ runtimePath: brokenRuntime }), /must load pacote manifest/);
      for (const version of ['21.5.0', '21.5.1']) {
        writeFileSync(join(wrongVersionRuntime, 'package.json'),
          JSON.stringify({ name: 'pacote', version, main: 'index.cjs' }));
        await assert.rejects(verifyPacoteRuntime({ runtimePath: wrongVersionRuntime }),
          new RegExp(`must contain pacote ${imageVersion.replaceAll('.', '\\.')}`));
      }
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });

  it('REQ-OPS-051 AC3: packaged-image smoke rejects optional check payloads even without Pi', async t => {
    const runtimeRoot = mkdtempSync(join(tmpdir(), 'optional-check-inventory-'));
    t.after(() => rmSync(runtimeRoot, { recursive: true, force: true }));
    const { hasCodingAgent } = await selector();
    const codeflare = join(runtimeRoot, 'opt/codeflare');
    const nodeModulesPath = join(codeflare, 'npm-tools/node_modules');
    const verify = () => verifySelectedAgentPackages('antigravity', { hasCodingAgent, runtimeRoot, nodeModulesPath });
    // Agent dependencies may be hoisted; neither these nor the bridge are standalone check installs.
    for (const path of ['npm-tools/node_modules/yaml', 'npm-tools/node_modules/typebox', 'oxlint/scripts/ci', 'safe-checks']) {
      mkdirSync(join(codeflare, path), { recursive: true });
    }
    await verify();
    for (const [base, packages] of [
      [nodeModulesPath, ['vitest', '@vitest/runner', 'vite', 'esbuild', '@esbuild/linux-x64', 'oxlint', '@biomejs/biome', 'prettier']],
      [join(codeflare, 'oxlint'), ['node_modules/yaml', 'node_modules/oxlint', 'node_modules/@biomejs/biome', 'node_modules/prettier']],
      [join(codeflare, 'safe-checks'), ['node_modules/vitest']],
      [join(codeflare, 'mcp-qualification'), ['node_modules/esbuild', 'node_modules/@esbuild/linux-x64']],
    ]) {
      for (const name of packages) {
        const path = join(base, name);
        mkdirSync(path, { recursive: true });
        await assert.rejects(verify(), { code: 'ERR_ASSERTION' }, path);
        rmSync(join(base, name.split('/')[0]), { recursive: true });
      }
    }
    for (const path of [
      ...['oxlint', 'biome', 'prettier'].map(name => join(runtimeRoot, 'usr/local/bin', name)),
      ...['shellcheck', 'actionlint'].map(name => join(codeflare, 'oxlint/bin', name)),
      ...['esbuild', 'vite', 'vitest'].map(name => join(nodeModulesPath, '.bin', name)),
    ]) {
      mkdirSync(dirname(path), { recursive: true });
      symlinkSync('missing-target', path);
      await assert.rejects(verify(), { code: 'ERR_ASSERTION' }, `dangling launcher: ${path}`);
      rmSync(path);
    }
    await verify();
  });

  it('the packaged-image smoke starts selected launchers and requires omitted launchers to be absent', async () => {
    const commands = {
      'claude-code': { path: '/agents/claude', args: ['--version'] },
      codex: { path: '/agents/codex', args: ['--version'] },
      copilot: { path: '/agents/copilot', args: ['--version'] },
      pi: { path: '/agents/pi', args: ['--version'] },
    };
    const present = new Set(['/agents/claude', '/agents/codex', '/agents/pi']);
    const inspected = [];
    const started = [];
    const versions = await verifySelectedAgentLaunchers('claude-code,codex,pi', {
      commands,
      hasCodingAgent: (selection, agent) => selection.split(',').includes(agent),
      inspectPath: async (path) => {
        inspected.push(path);
        if (!present.has(path)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      },
      run: (path) => {
        started.push(path);
        return `${path} 1.0.0\n`;
      },
    });

    assert.deepEqual(inspected, Object.values(commands).map(({ path }) => path));
    assert.deepEqual(started, ['/agents/claude', '/agents/codex', '/agents/pi']);
    assert.equal(versions.copilot, null);
  });

  it('REQ-OPS-011 AC2: selected launcher smoke rejects absence, nonzero exit, signal and timeout', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'missing-agent-launcher-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const hasCodingAgent = (selection, agent) => selection === agent;
    await assert.rejects(verifySelectedAgentLaunchers('pi', {
      commands: { pi: { path: join(root, 'missing'), args: ['--version'] } }, hasCodingAgent,
    }), { code: 'ENOENT' });

    for (const [script, error] of [
      ['process.exit(19)', { status: 19 }],
      ["process.kill(process.pid, 'SIGTERM')", { signal: 'SIGTERM' }],
      ['setInterval(() => {}, 1000)', { code: 'ETIMEDOUT' }],
    ]) {
      await assert.rejects(verifySelectedAgentLaunchers('pi', {
        commands: { pi: { path: process.execPath, args: ['-e', script] } },
        hasCodingAgent,
        run(path, args, options) {
          assert.equal(options.timeout, 10_000);
          return execFileSync(path, args, options);
        },
      }), error);
    }
  });

  it('REQ-AGENT-211 AC2: complete-image smoke requires Pi to open the exact seeded Classic transcript', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pi-classic-smoke-'));
    const stateScript = join(ROOT, 'image/pi-web/classic-session-state.mjs');
    let inspectedHeader;
    let inspectedHome;
    const run = (_path, args, options) => {
      inspectedHome = options.env.HOME;
      const sessionsRoot = join(inspectedHome, '.pi/agent/sessions');
      const sessionDir = join(sessionsRoot, readdirSync(sessionsRoot)[0]);
      const sessionFile = join(sessionDir, readdirSync(sessionDir)[0]);
      inspectedHeader = JSON.parse(readFileSync(sessionFile, 'utf8'));
      assert.equal(options.cwd, join(options.env.HOME, 'workspace'));
      assert.deepEqual(args, ['--session', sessionFile, '--mode', 'rpc']);
      assert.deepEqual(JSON.parse(options.input), { type: 'get_state' });
      assert.equal(readFileSync(join(inspectedHome, '.codeflare/classic/sessions/cf-classic211/agent-session-id'), 'utf8'),
        `${inspectedHeader.id}\n`);
      return { status: 0, signal: null, stdout: JSON.stringify({ type: 'response', command: 'get_state', success: true, data: { sessionId: inspectedHeader.id, sessionFile } }) + '\n' };
    };

    try {
      const id = await verifyPiClassicSessionStartup({ temporaryRoot: root, piPath: '/agents/pi', stateScript, run });
      assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.deepEqual(
        { ...inspectedHeader, timestamp: undefined },
        {
          type: 'session',
          version: 3,
          id,
          timestamp: undefined,
          cwd: join(inspectedHome, 'workspace'),
        },
      );
      await assert.rejects(verifyPiClassicSessionStartup({
        temporaryRoot: root, stateScript,
        run: () => ({ status: 1, signal: null, stderr: 'Error: could not open transcript' }),
      }), /must exit successfully/);
      for (const wrongField of ['sessionId', 'sessionFile']) {
        await assert.rejects(verifyPiClassicSessionStartup({
          temporaryRoot: root, stateScript,
          run: (_path, [, sessionFile]) => {
            const { id: sessionId } = JSON.parse(readFileSync(sessionFile, 'utf8'));
            const data = { sessionId, sessionFile, [wrongField]: 'wrong' };
            return { status: 0, signal: null, stdout: JSON.stringify({ type: 'response', command: 'get_state', success: true, data }) + '\n' };
          },
        }), /must open the seeded Classic transcript/, `must reject a mismatched ${wrongField} independently`);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('the complete-image smoke rejects alternate platform packages after pruning', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'packaged-agent-inventory-'));
    const nodeModulesPath = join(directory, 'opt/codeflare/npm-tools/node_modules');
    const piNodeModulesPath = join(directory, 'opt/codeflare/pi-agent/npm/node_modules');
    const selection = 'claude-code,codex,opencode,pi';
    const options = {
      hasCodingAgent: (selected, agent) => selected.split(',').includes(agent),
      runtimeRoot: directory,
      nodeModulesPath,
      piNodeModulesPath,
    };
    const expected = {
      'claude-code': ['claude-code', 'claude-code-linux-x64'],
      codex: ['codex', 'codex-linux-x64'],
      copilot: [],
      opencode: ['opencode-ai', 'opencode-linux-x64'],
    };
    const esbuildDirectories = [
      join(nodeModulesPath, '@earendil-works', 'pi-coding-agent', 'node_modules', '@esbuild'),
      join(piNodeModulesPath, '@esbuild'),
      join(piNodeModulesPath, '@earendil-works', 'pi-coding-agent', 'node_modules', '@esbuild'),
    ];

    try {
      for (const name of [
        '@anthropic-ai/claude-code',
        '@anthropic-ai/claude-code-linux-x64',
        '@openai/codex',
        '@openai/codex-linux-x64',
        'opencode-ai',
        'opencode-linux-x64',
        '@earendil-works/pi-coding-agent',
      ]) mkdirSync(join(nodeModulesPath, name), { recursive: true });
      mkdirSync(join(piNodeModulesPath, '@earendil-works', 'pi-coding-agent'), { recursive: true });

      // Chrome ships compiled; even the canonical builder binary must not leak into shared tools.
      assert.deepEqual(await verifySelectedAgentPackages(selection, options), expected);
      mkdirSync(join(nodeModulesPath, '@esbuild/linux-x64'), { recursive: true });
      await assert.rejects(verifySelectedAgentPackages(selection, options), { code: 'ERR_ASSERTION' });
      rmSync(join(nodeModulesPath, '@esbuild'), { recursive: true });

      const musl = join(nodeModulesPath, '@anthropic-ai', 'claude-code-linux-x64-musl');
      mkdirSync(musl);
      await assert.rejects(verifySelectedAgentPackages(selection, options), /claude-code package inventory/i);
      rmSync(musl, { recursive: true });

      // The canonical Linux-x64 payload allowlist applies to every present scope.
      for (const esbuildDirectory of esbuildDirectories) {
        mkdirSync(esbuildDirectory, { recursive: true });
        await assert.rejects(verifySelectedAgentPackages(selection, options), /esbuild package inventory/i);
        mkdirSync(join(esbuildDirectory, 'linux-x64'));
        assert.deepEqual(await verifySelectedAgentPackages(selection, options), expected);
        for (const alternate of ['darwin-arm64', 'linux-arm64']) {
          const payload = join(esbuildDirectory, alternate);
          mkdirSync(payload);
          await assert.rejects(verifySelectedAgentPackages(selection, options), /esbuild package inventory/i);
          rmSync(payload, { recursive: true });
        }
      }

      await assert.rejects(verifySelectedAgentPackages(selection, {
        ...options,
        readDirectory: async (path) => {
          if (path === join(piNodeModulesPath, '@esbuild')) {
            throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
          }
          return readdirSync(path);
        },
      }), { code: 'EACCES' });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('fails closed at the selector CLI boundary', () => {
    const result = spawnSync(process.execPath, [selectorPath, 'resolve', 'pi,unknown'], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /unknown coding agent.*unknown/i);
  });

  it('passes the environment-scoped selection through deployment and image identity', () => {
    assert.equal(deploy.jobs.prepare.outputs.coding_agents, "${{ vars.CODING_AGENTS || 'claude-code,codex,copilot,antigravity,opencode,pi' }}");
    assert.equal(deploy.jobs.container.with['coding-agents'], '${{ needs.prepare.outputs.coding_agents }}');

    assert.equal(containerWorkflow.on.workflow_call.inputs['coding-agents'].default, ALL_AGENTS);
  });
});
