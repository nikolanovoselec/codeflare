import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash, getFips } from 'node:crypto';
import { describe, it } from 'node:test';

const script = fileURLToPath(new URL('../../scripts/verify-pi-lockstep.mjs', import.meta.url));

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function resolveCachePath(sourcePath, cacheDirectory) {
  const result = spawnSync(
    process.execPath,
    [script, '--jiti-cache-path', sourcePath, cacheDirectory],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function readArgs(path) {
  return readFileSync(path, 'utf8').trim().split('\n');
}

describe('REQ-AGENT-152: reviewed Plan Mode release-lock contract', () => {
  it('REQ-AGENT-152 AC2: reviewed Plan Mode archive matches the declared release and SHA-512 lock', () => {
    const root = fileURLToPath(new URL('../../', import.meta.url));
    const manifest = JSON.parse(readFileSync(join(root, 'preseed/agents/pi/package.json'), 'utf8'));
    const lock = JSON.parse(readFileSync(join(root, 'preseed/agents/pi/package-lock.json'), 'utf8'));
    const version = manifest.dependencies['@narumitw/pi-plan-mode'];
    const declared = lock.packages['node_modules/@narumitw/pi-plan-mode'];
    const bytes = readFileSync(join(root, `host/__fixtures__/narumitw-pi-plan-mode-${version}.tgz`));
    // The reviewed archive identity is the intentional release-lock contract,
    // not a proxy assertion for planning behavior.
    assert.equal(declared.version, version);
    assert.equal(declared.resolved,
      `https://registry.npmjs.org/@narumitw/pi-plan-mode/-/pi-plan-mode-${version}.tgz`);
    assert.equal(`sha512-${createHash('sha512').update(bytes).digest('base64')}`, declared.integrity);
  });
});

describe('REQ-AGENT-206: updated runtime dependencies and cache ownership', () => {
  it('rejects an installed Pi package whose required image dependency is missing', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-health-'));
    try {
      const manifest = join(directory, 'package.json');
      writeJson(manifest, { name: '@earendil-works/pi-coding-agent', version: '0.85.1', dependencies: { '@silvia-odwyer/photon-node': '0.3.4' } });
      const result = spawnSync(process.execPath, [script, '--verify-runtime', manifest], { encoding: 'utf8' });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /photon-node/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('accepts import-only dependency exports and rejects failed image processing', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-image-health-'));
    try {
      writeJson(join(directory, 'package.json'), { name: '@earendil-works/pi-coding-agent', type: 'module', dependencies: { 'image-fixture': '1.0.0' } });
      mkdirSync(join(directory, 'node_modules/image-fixture'), { recursive: true });
      writeJson(join(directory, 'node_modules/image-fixture/package.json'), { type: 'module', exports: { import: './index.js' } });
      writeFileSync(join(directory, 'node_modules/image-fixture/index.js'), 'export default true;');
      mkdirSync(join(directory, 'dist/utils'), { recursive: true });
      writeFileSync(join(directory, 'dist/utils/photon.js'), 'export async function loadPhoton() { return { PhotonImage: class { get_bytes() { return new Uint8Array([1]); } free() {} } }; }');
      const processor = join(directory, 'dist/utils/image-process.js');
      const check = () => spawnSync(process.execPath, [script, '--verify-runtime', join(directory, 'package.json')], { encoding: 'utf8' });
      writeFileSync(processor, 'export async function processImage() { return { ok: true }; }');
      const healthy = check(); assert.equal(healthy.status, 0, healthy.stderr);
      writeFileSync(processor, 'export async function processImage() { return { ok: false, message: "fixture decode failure" }; }');
      const failed = check(); assert.notEqual(failed.status, 0);
      assert.match(failed.stderr, /Pi image processing failed: fixture decode failure/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('replaces the runtime jiti link without clearing the image cache', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pi-cache-reset-'));
    try {
      const imageCache = join(directory, 'image-cache');
      const runtime = join(directory, 'runtime');
      mkdirSync(imageCache); mkdirSync(join(runtime, 'pi-tmp'), { recursive: true });
      writeFileSync(join(imageCache, 'baked.mjs'), 'baked');
      symlinkSync(imageCache, join(runtime, 'pi-tmp/jiti'));
      const reset = () => spawnSync(process.execPath, [script, '--reset-runtime-jiti', runtime], { encoding: 'utf8' });
      const first = reset(); assert.equal(first.status, 0, first.stderr);
      assert.equal(readFileSync(join(imageCache, 'baked.mjs'), 'utf8'), 'baked');
      assert.equal(realpathSync(join(runtime, 'pi-tmp/jiti')), join(runtime, 'pi-tmp/jiti'));
      writeFileSync(join(runtime, 'pi-tmp/jiti/stale.mjs'), 'stale');
      const second = reset(); assert.equal(second.status, 0, second.stderr);
      assert.throws(() => readFileSync(join(runtime, 'pi-tmp/jiti/stale.mjs')));
      assert.equal(readFileSync(join(imageCache, 'baked.mjs'), 'utf8'), 'baked');
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
});

describe('REQ-AGENT-111 AC3: Todo Loop jiti cache path and fail-closed artifact verification', () => {
  it('rejects a missing @dumbmice/pi-todo-loop entrypoint artifact and accepts the expected artifact', () => {
    const directory = mkdtempSync(join(tmpdir(), 'codeflare-todo-loop-cache-'));
    try {
      const installedRoot = join(directory, 'installed');
      const runtimeRoot = join(directory, 'runtime');
      const sourceDirectory = join(installedRoot, 'src');
      mkdirSync(sourceDirectory, { recursive: true });
      mkdirSync(runtimeRoot);
      const installedSource = join(sourceDirectory, 'index.ts');
      const runtimeSource = join(runtimeRoot, 'index.ts');
      writeFileSync(installedSource, 'export { default } from "./loop.js";\n');
      symlinkSync(installedSource, runtimeSource);

      const cacheDirectory = join(directory, 'cache');
      const pathResult = spawnSync(process.execPath, [script, '--jiti-cache-path', runtimeSource, cacheDirectory], {
        encoding: 'utf8',
      });
      assert.equal(pathResult.status, 0, pathResult.stderr);
      const realSource = realpathSync(runtimeSource);
      const algorithm = getFips?.() ? 'sha256' : 'md5';
      const hash = createHash(algorithm).update(realSource).digest('hex').slice(0, 8);
      const expectedArtifact = join(cacheDirectory, `src-index.${hash}.mjs`);
      assert.equal(pathResult.stdout, `${expectedArtifact}\n`);

      const missing = spawnSync(process.execPath, [script, '--verify-jiti-cache', runtimeSource, cacheDirectory], {
        encoding: 'utf8',
      });
      assert.notEqual(missing.status, 0);
      assert.equal(missing.stderr, `jiti cache artifact is missing at ${expectedArtifact}\n`);

      mkdirSync(cacheDirectory);
      mkdirSync(expectedArtifact);
      const directoryCollision = spawnSync(
        process.execPath,
        [script, '--verify-jiti-cache', runtimeSource, cacheDirectory],
        { encoding: 'utf8' },
      );
      assert.notEqual(directoryCollision.status, 0);
      assert.equal(directoryCollision.stderr, `jiti cache artifact is missing at ${expectedArtifact}\n`);
      rmSync(expectedArtifact, { recursive: true });

      writeFileSync(expectedArtifact, 'compiled cache\n');
      const present = spawnSync(process.execPath, [script, '--verify-jiti-cache', runtimeSource, cacheDirectory], {
        encoding: 'utf8',
      });
      assert.equal(present.status, 0, present.stderr);
      assert.equal(present.stdout, `${expectedArtifact}\n`);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe('REQ-AGENT-210: managed extension JITI warm-cache contract', () => {
  it('warms every requested entrypoint and fails when a managed extension produces no cache artifact', () => {
    const directory = mkdtempSync(join(tmpdir(), 'codeflare-managed-extension-cache-'));
    try {
      const cacheDirectory = join(directory, 'cache');
      const firstSource = join(directory, 'first/src/index.ts');
      const openTuiSource = join(directory, 'open-tui/extensions/open-tui/index.ts');
      mkdirSync(join(directory, 'first/src'), { recursive: true });
      mkdirSync(join(directory, 'open-tui/extensions/open-tui'), { recursive: true });
      writeFileSync(firstSource, 'export default function first() {}\n');
      writeFileSync(openTuiSource, 'export default function openTui() {}\n');

      const runWarm = (piBinary, env = {}) => spawnSync(
        process.execPath,
        [script, '--warm-jiti-entrypoints', piBinary, cacheDirectory, firstSource, openTuiSource],
        { encoding: 'utf8', env: { ...process.env, ...env } },
      );
      const argsLog = join(directory, 'args.log');
      const firstArtifact = resolveCachePath(firstSource, cacheDirectory);
      const openTuiArtifact = resolveCachePath(openTuiSource, cacheDirectory);
      const fakePi = join(directory, 'pi');
      writeFileSync(fakePi, `#!/bin/sh
printf '%s\\n' "$@" > "$ARGS_LOG"
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--extension" ]; then
    shift
    artifact="$(node "$VERIFY_SCRIPT" --jiti-cache-path "$1" "$CACHE_DIR")"
    mkdir -p "$(dirname "$artifact")"
    printf 'compiled\\n' > "$artifact"
    if [ "$JITI_DEBUG" = 1 ]; then printf '[jiti] [cache] [hit] %s ~> %s\\n' "$1" "$artifact"; fi
  fi
  shift
done
`);
      chmodSync(fakePi, 0o755);

      const success = runWarm(fakePi, {
        ARGS_LOG: argsLog,
        VERIFY_SCRIPT: script,
        CACHE_DIR: cacheDirectory,
      });
      assert.equal(success.status, 0, success.stderr);
      assert.deepEqual(success.stdout.trim().split('\n'), [firstArtifact, openTuiArtifact]);
      assert.deepEqual(
        readArgs(argsLog),
        [
          '--no-extensions',
          '--extension', firstSource,
          '--extension', openTuiSource,
          '--list-models',
        ],
      );

      const failingPi = join(directory, 'pi-failing');
      writeFileSync(failingPi, '#!/bin/sh\nexit 7\n');
      chmodSync(failingPi, 0o755);
      const failedWarm = runWarm(failingPi);
      assert.notEqual(failedWarm.status, 0);
      assert.equal(failedWarm.stderr, 'Pi JITI warm exited 7\n');

      mkdirSync(cacheDirectory, { recursive: true });
      writeFileSync(firstArtifact, 'stale\n');
      writeFileSync(openTuiArtifact, 'stale\n');
      const noArtifactPi = join(directory, 'pi-no-artifact');
      writeFileSync(noArtifactPi, '#!/bin/sh\nexit 0\n');
      chmodSync(noArtifactPi, 0o755);
      const stale = runWarm(noArtifactPi);
      assert.notEqual(stale.status, 0);
      assert.equal(stale.stderr, `jiti cache artifact is missing at ${firstArtifact}\n`);

      const firstOnlyPi = join(directory, 'pi-first-only');
      writeFileSync(firstOnlyPi, '#!/bin/sh\nprintf "compiled\\n" > "$FIRST_ARTIFACT"\n');
      chmodSync(firstOnlyPi, 0o755);
      const missingOpenTui = runWarm(firstOnlyPi, { FIRST_ARTIFACT: firstArtifact });
      assert.notEqual(missingOpenTui.status, 0);
      assert.equal(missingOpenTui.stderr, `jiti cache artifact is missing at ${openTuiArtifact}\n`);

      const missingExecutable = runWarm(join(directory, 'does-not-exist'));
      assert.notEqual(missingExecutable.status, 0);
      assert.match(missingExecutable.stderr, /Pi JITI warm failed: spawnSync .* ENOENT/);

      const signalingPi = join(directory, 'pi-signaling');
      writeFileSync(signalingPi, '#!/bin/sh\nkill -TERM $$\n');
      chmodSync(signalingPi, 0o755);
      const signaled = runWarm(signalingPi);
      assert.notEqual(signaled.status, 0);
      assert.equal(signaled.stderr, 'Pi JITI warm terminated by SIGTERM\n');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

// Execute the image-owned shell sequence with isolated fixture entrypoints.
const dockerfile = readFileSync(fileURLToPath(new URL('../../Dockerfile', import.meta.url)), 'utf8');
const piPackage = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../preseed/agents/pi/package.json', import.meta.url)), 'utf8'),
);
const NPM_ROOT = '/opt/codeflare/pi-agent/npm/node_modules';
const WARMED_NPM_ENTRYPOINTS = [
  { variable: 'todo_loop', package: '@dumbmice/pi-todo-loop', entrypoint: 'src/index.ts' },
  { variable: 'goal', package: '@narumitw/pi-goal', entrypoint: 'src/index.ts' },
  { variable: 'open_tui', package: 'pi-open-tui', entrypoint: 'extensions/open-tui/index.ts' },
  { variable: 'evaluate', package: 'pi-evaluate', entrypoint: 'extensions/evaluate.ts' },
  { variable: 'codex_fast', package: '@calesennett/pi-codex-fast', entrypoint: 'extensions/codex-fast.ts' },
  { variable: 'plan', package: '@narumitw/pi-plan-mode', entrypoint: 'dist/index.ts' },
  { variable: 'subagents', package: '@gotgenes/pi-subagents', entrypoint: 'src/index.ts' },
  { variable: 'mcp', package: 'pi-mcp-adapter', entrypoint: 'index.ts' },
  { variable: 'advisor', package: '@juicesharp/rpiv-advisor', entrypoint: 'index.ts' },
  { variable: 'ask_user', package: '@juicesharp/rpiv-ask-user-question', entrypoint: 'index.ts' },
  { variable: 'todo', package: '@juicesharp/rpiv-todo', entrypoint: 'index.ts' },
  { variable: 'web', package: 'pi-web-access', entrypoint: 'dist/index.js' },
  { variable: 'smart_memory', package: 'pi-smart-memory', entrypoint: 'dist/extension.js' },
  { variable: 'smart_session', package: 'pi-smart-session', entrypoint: 'dist/extension.js' },
  { variable: 'smart_compact', package: 'pi-smart-compact', entrypoint: 'dist/index.js' },
  { variable: 'context', package: 'context-mode', entrypoint: 'pi/index.js' },
];

function runImageWarmFixture(omitPackage = '', wrongLocalPath = false, omitHandoffCache = false) {
  const directory = mkdtempSync(join(tmpdir(), 'codeflare-image-warm-'));
  try {
    const imageRoot = join(directory, 'image');
    const home = join(directory, 'home');
    const npmRoot = join(imageRoot, 'pi-agent/npm');
    const handoffSource = join(imageRoot, 'pi-web/handoff-extension.ts');
    mkdirSync(dirname(handoffSource), { recursive: true });
    writeFileSync(handoffSource, 'export const name: string = "handoff-extension";\n');
    const localSource = join(imageRoot, 'pi-agent/extensions/local.ts');
    mkdirSync(dirname(localSource), { recursive: true });
    writeFileSync(localSource, 'export const name: string = "local";\n');
    const secondLocalSource = join(dirname(localSource), 'second.ts');
    writeFileSync(secondLocalSource, 'export const name: string = "second";\n');
    const helperSource = join(dirname(localSource), 'transcript-trim/engine.mjs');
    mkdirSync(dirname(helperSource), { recursive: true });
    writeFileSync(helperSource, 'export const helper = true;\n');
    writeFileSync(localSource, "import './transcript-trim/engine.mjs'; export const name: string = 'local';\n");
    mkdirSync(join(imageRoot, 'scripts'), { recursive: true });
    symlinkSync(script, join(imageRoot, 'scripts/verify-pi-lockstep.mjs'));
    const sources = WARMED_NPM_ENTRYPOINTS.map(({ package: name, entrypoint }) => {
      assert.ok(piPackage.dependencies[name], `${name} must be locked`);
      const source = `${NPM_ROOT}/${name}/${entrypoint}`.replace('/opt/codeflare', imageRoot);
      mkdirSync(dirname(source), { recursive: true });
      writeFileSync(source, `export const name: string = ${JSON.stringify(name)};\n`);
      writeJson(join(npmRoot, 'node_modules', name, 'package.json'), { name, version: piPackage.dependencies[name] });
      return { source, name };
    });
    const completionSource = join(npmRoot, 'node_modules/@juicesharp/rpiv-todo/completion.ts');
    writeFileSync(completionSource, 'export const name: string = "completion";\n');
    const watch = join(dirname(localSource), 'deployment-watch');
    mkdirSync(watch);
    for (const file of ['index', 'watch']) writeFileSync(join(watch, `${file}.ts`), `export const name: string = "${file}";\n`);
    const validator = join(dirname(localSource), 'todo-validator');
    mkdirSync(validator);
    for (const file of ['index', 'packet']) writeFileSync(join(validator, `${file}.ts`), `export const name: string = "${file}";\n`);
    const contextSource = sources.find(({ name }) => name === 'context-mode').source;
    writeFileSync(contextSource, `export const name = 'context-mode';
export default (pi) => pi.registerTool({ name: 'ctx_execute' });
`);
    const contextAdapter = join(dirname(localSource), 'context-mode-runtime.ts');
    copyFileSync(new URL('../../preseed/agents/pi/extensions/context-mode-runtime.ts', import.meta.url), contextAdapter);
    const hermesSource = join(npmRoot, 'node_modules/pi-hermes-memory/src/index.ts');
    mkdirSync(dirname(hermesSource), { recursive: true });
    writeFileSync(hermesSource, 'export const name: string = "pi-hermes-memory";\n');
    writeJson(join(npmRoot, 'node_modules/pi-hermes-memory/package.json'), { name: 'pi-hermes-memory', version: piPackage.dependencies['pi-hermes-memory'] });
    writeJson(join(npmRoot, 'package.json'), piPackage);
    // This fixture isolates the Docker shell and Pi replay; the actual package
    // resolver is exercised separately against a directory manifest.
    const sdk = join(npmRoot, 'node_modules/@earendil-works/pi-coding-agent/dist/index.js');
    mkdirSync(dirname(sdk), { recursive: true });
    writeFileSync(sdk, `
      export const SettingsManager = { inMemory: (settings) => settings };
      export class DefaultPackageManager {
        async resolve() {
          return { extensions: ${JSON.stringify([...sources.map(entry => entry.source), hermesSource])}
            .map(path => ({ path, enabled: true, metadata: { origin: 'package' } })) };
        }
      }
    `);
    mkdirSync(join(npmRoot, 'node_modules/.bin'), { recursive: true });
    mkdirSync(join(directory, 'bin'));
    const pi = join(npmRoot, 'fixture-pi.mjs');
    symlinkSync(pi, join(npmRoot, 'node_modules/.bin/pi'));
    symlinkSync(pi, join(directory, 'bin/pi'));
    // Compile actual fixture TypeScript rather than manufacturing marker files.
    // Real Pi/JITI loading remains covered by the deployment image build.
    writeFileSync(pi, `#!/usr/bin/env node
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { createHash, getFips } from 'node:crypto';
const args = process.argv.slice(2);
// Fail on any completion route, even with a configured provider key.
if (!args.includes('--list-models') || args.includes('-p') || args.includes('--print')) {
  console.error('fixture provider completion attempted');
  process.exit(9);
}
const sources = args.flatMap((arg, i) => arg === '--extension' ? [args[i + 1]] : []);
// Match the loader: the helper modules are dependencies, never extension factories.
const completion = ${JSON.stringify(completionSource)};
const validator = join(process.env.PI_CODING_AGENT_DIR, 'extensions/todo-validator');
const helpers = ['packet.ts'].map(file => join(validator, file));
const watcher = join(process.env.PI_CODING_AGENT_DIR, 'extensions/deployment-watch');
const watchHelper = join(watcher, 'watch.ts');
if ([completion, watchHelper, ...helpers].some(file => sources.includes(file))) throw new Error('Helper loaded as an extension');
if (sources.includes(join(validator, 'index.ts'))) sources.push(...helpers);
if (sources.includes(join(watcher, 'index.ts'))) sources.push(watchHelper);
if (sources.includes(join(dirname(completion), 'index.ts'))) sources.push(completion);
const hermes = ${JSON.stringify(hermesSource)};
if (sources.includes(hermes)) throw new Error('Hermes must load through the managed adapter');
if (process.env.CODEFLARE_HERMES_PERSISTENCE === 'new') {
  if (readFileSync(join(process.env.CODEFLARE_RUNTIME_ROOT, 'sync/hermes-ready'), 'utf8') !== 'direct:' + process.env.SESSION_ID + '\\n') {
    throw new Error('Hermes requires verified synthetic admission');
  }
  if (process.argv[1] !== ${JSON.stringify(join(directory, 'bin/pi'))}) throw new Error('Hermes must warm through the shipped CLI');
  sources.push(hermes);
}
const retainedHelperUrl = ${JSON.stringify(pathToFileURL(helperSource).href)};
const tools = new Set();
const api = { on() {}, registerTool({ name }) {
  if (tools.has(name)) throw new Error('Duplicate warmed tool: ' + name);
  tools.add(name);
} };
process.env.PI_AGENT_DIR = process.env.PI_CODING_AGENT_DIR;
for (let source of sources) {
  if (process.env.WRONG_LOCAL_PATH === '1' && source === process.env.FIXTURE_LOCAL_SOURCE) source = process.env.WRONG_LOCAL_SOURCE;
  if (process.env.OMIT_PACKAGE && (source.includes('/node_modules/' + process.env.OMIT_PACKAGE + '/') || source.endsWith('/node_modules/' + process.env.OMIT_PACKAGE))) continue;
  if (process.env.OMIT_HANDOFF_CACHE === '1' && source === ${JSON.stringify(handoffSource)}) continue;
  // Emulate JITI's path-sensitive cache directly. Never ask the verifier to
  // manufacture its own expected filename or spawn one process per dependency.
  const canonical = realpathSync(source);
  const hash = createHash(getFips?.() ? 'sha256' : 'md5').update(canonical).digest('hex').slice(0, 8);
  const stem = basename(dirname(canonical)) + '-' + basename(canonical, extname(canonical));
  const artifact = join(process.env.TMPDIR, 'jiti', stem + '.' + hash + '.mjs');
  mkdirSync(dirname(artifact), { recursive: true });
  // The cache execution assertion runs after the synthetic warm home is removed.
  const compiled = stripTypeScriptTypes(readFileSync(source, 'utf8')).replaceAll("'./transcript-trim/engine.mjs'", JSON.stringify(retainedHelperUrl));
  writeFileSync(artifact, compiled);
  if (source === ${JSON.stringify(contextSource)} || source.endsWith('/extensions/context-mode-runtime.ts')) {
    try { await (await import(pathToFileURL(source).href)).default(api); }
    catch (error) { console.error('Error: Failed to load extension ' + source + ': ' + error.message); }
  }
  if (source === process.env.FIXTURE_LOCAL_SOURCE) {
    const helper = join(dirname(source), 'transcript-trim/engine.mjs');
    await import((await import('node:url')).pathToFileURL(helper).href);
    if (process.env.JITI_DEBUG === '1') console.log('[jiti] [native] [import] ' + helper.replace(process.cwd(), '.'));
  }
  if (process.env.JITI_DEBUG === '1') {
    const displayedSource = source.replace(process.cwd(), '.');
    console.log(source.endsWith('.js') ? '[jiti] [native] [import] ' + displayedSource : '[jiti] [cache] [hit] ' + displayedSource + ' ~> ' + artifact.replace(process.cwd(), '.'));
  }
}
`);
    chmodSync(pi, 0o755);
    const start = dockerfile.indexOf('RUN --network=none mkdir -p /opt/codeflare/jiti-warm-tmp');
    assert.notEqual(start, -1, 'image warm sequence missing');
    const end = dockerfile.indexOf('\n\n', start);
    const command = dockerfile.slice(start + 'RUN --network=none '.length, end === -1 ? undefined : end)
      .replaceAll('/opt/codeflare', imageRoot).replaceAll('/home/user', home)
      .replaceAll('/usr/local/bin/pi', join(directory, 'bin/pi'));
    const result = spawnSync('bash', ['-e', '-c', command], {
      encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, OPENAI_API_KEY: 'fixture-not-a-real-key', FIXTURE_LOCAL_SOURCE: join(home, '.pi/agent/extensions/local.ts'), OMIT_PACKAGE: omitPackage, WRONG_LOCAL_PATH: wrongLocalPath ? '1' : '0', WRONG_LOCAL_SOURCE: localSource, OMIT_HANDOFF_CACHE: omitHandoffCache ? '1' : '0' },
    });
    return { directory, imageRoot, result, completionSource, hermesSource, localRuntimeSource: join(home, '.pi/agent/extensions/local.ts'), handoffSource, sources: [...sources, { source: localSource, name: 'local' }, { source: secondLocalSource, name: 'second' }, { source: handoffSource, name: 'handoff-extension' }] };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

describe('REQ-AGENT-111/REQ-AGENT-056/REQ-AGENT-133/REQ-AGENT-152/REQ-AGENT-210: image-owned extension warming', () => {
  it('declares, warms, and re-verifies each locked package entrypoint', async () => {
    const fixture = runImageWarmFixture();
    try {
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      const cache = join(fixture.imageRoot, 'jiti-cache');
      const completion = resolveCachePath(fixture.completionSource, cache);
      assert.equal((await import(pathToFileURL(completion).href)).name, 'completion');
      for (const [extension, file] of [['todo-validator', 'index'], ['todo-validator', 'packet'],
        ['deployment-watch', 'index'], ['deployment-watch', 'watch']]) {
        const source = join(dirname(fixture.localRuntimeSource), extension, `${file}.ts`);
        const hash = createHash(getFips?.() ? 'sha256' : 'md5').update(source).digest('hex').slice(0, 8);
        const compiled = await import(pathToFileURL(join(cache, `${extension}-${file}.${hash}.mjs`)).href);
        assert.equal(compiled.name, file);
      }
      for (const { source, name } of fixture.sources) {
        const algorithm = getFips?.() ? 'sha256' : 'md5';
        const artifact = ['local', 'second'].includes(name)
          ? join(fixture.imageRoot, 'jiti-cache', `extensions-${name}.${createHash(algorithm).update(join(dirname(fixture.localRuntimeSource), `${name}.ts`)).digest('hex').slice(0, 8)}.mjs`)
          : resolveCachePath(source, join(fixture.imageRoot, 'jiti-cache'));
        const compiled = await import(pathToFileURL(artifact).href);
        assert.equal(compiled.name, name);
      }
    } finally { rmSync(fixture.directory, { recursive: true, force: true }); }
  });

  it('REQ-AGENT-210: warms the admitted Hermes dependency at its installed path through the shipped CLI', async () => {
    const fixture = runImageWarmFixture();
    try {
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      const artifact = resolveCachePath(fixture.hermesSource, join(fixture.imageRoot, 'jiti-cache'));
      assert.equal((await import(pathToFileURL(artifact).href)).name, 'pi-hermes-memory');
    } finally { rmSync(fixture.directory, { recursive: true, force: true }); }
  });

  it('rejects a local cache warmed at the wrong path despite a matching basename', () => {
    const fixture = runImageWarmFixture('', true);
    try {
      assert.notEqual(fixture.result.status, 0);
      assert.match(fixture.result.stderr, /jiti cache artifact is missing at .*extensions-local/);
    } finally { rmSync(fixture.directory, { recursive: true, force: true }); }
  });

  it('rejects a missing cache for the installed Pi Web handoff extension', () => {
    const fixture = runImageWarmFixture('', false, true);
    try {
      const artifact = resolveCachePath(fixture.handoffSource, join(fixture.imageRoot, 'jiti-warm-tmp/jiti'));
      assert.notEqual(fixture.result.status, 0);
      assert.ok(fixture.result.stderr.includes(`jiti cache artifact is missing at ${artifact}`), fixture.result.stderr);
    } finally { rmSync(fixture.directory, { recursive: true, force: true }); }
  });

  it('REQ-AGENT-341: rejects a missing Todo completion dependency despite a warm entrypoint', () => {
    const fixture = runImageWarmFixture('@juicesharp/rpiv-todo/completion.ts');
    try {
      assert.notEqual(fixture.result.status, 0);
      assert.ok(fixture.result.stderr.includes(`JITI cache reuse not proven for ${fixture.completionSource}`), fixture.result.stderr);
    } finally { rmSync(fixture.directory, { recursive: true, force: true }); }
  });

  it('REQ-AGENT-293 AC2: rejects a missing managed Goal startup cache', () => {
    const fixture = runImageWarmFixture('@narumitw/pi-goal');
    try {
      const source = join(fixture.imageRoot, 'pi-agent/npm/node_modules/@narumitw/pi-goal/src/index.ts');
      const artifact = resolveCachePath(source, join(fixture.imageRoot, 'jiti-warm-tmp/jiti'));
      assert.notEqual(fixture.result.status, 0);
      assert.equal(fixture.result.stderr, `jiti cache artifact is missing at ${artifact}\n`);
    } finally { rmSync(fixture.directory, { recursive: true, force: true }); }
  });

  it('REQ-AGENT-152/REQ-AGENT-210: rejects missing managed startup caches', () => {
    for (const name of ['@calesennett/pi-codex-fast', 'pi-open-tui', '@gotgenes/pi-subagents', 'pi-mcp-adapter', '@narumitw/pi-plan-mode', '@juicesharp/rpiv-advisor', '@juicesharp/rpiv-ask-user-question', '@juicesharp/rpiv-todo', 'pi-web-access', 'pi-smart-compact', 'pi-smart-session', 'pi-smart-memory']) {
      const fixture = runImageWarmFixture(name);
      try {
        assert.notEqual(fixture.result.status, 0);
        const { source } = fixture.sources.find((entry) => entry.name === name);
        const artifact = resolveCachePath(source, join(fixture.imageRoot, 'jiti-warm-tmp/jiti'));
        const expected = source.endsWith('.js')
          ? `native import missing for ${source}`
          : `jiti cache artifact is missing at ${artifact}`;
        assert.ok(fixture.result.stderr.includes(expected), fixture.result.stderr);
      } finally { rmSync(fixture.directory, { recursive: true, force: true }); }
    }
  });
});

describe('REQ-AGENT-271 AC3: Pi image lockstep fails closed', () => {
  const sdkNames = ['@earendil-works/pi-agent-core', '@earendil-works/pi-ai', '@earendil-works/pi-tui'];
  const devDependencies = Object.fromEntries(sdkNames.map(name => [name, '0.82.0']));

  it('accepts matching runtime, prewarm, and installed Pi versions', () => {
    const directory = mkdtempSync(join(tmpdir(), 'codeflare-pi-lockstep-'));
    try {
      const runtime = join(directory, 'runtime.json');
      const prewarm = join(directory, 'prewarm.json');
      const installed = join(directory, 'installed.json');
      writeJson(runtime, { devDependencies, dependencies: { '@earendil-works/pi-coding-agent': '0.82.0' } });
      writeJson(prewarm, {
        devDependencies,
        dependencies: { '@earendil-works/pi-coding-agent': '0.82.0' },
        overrides: { '@earendil-works/pi-coding-agent': '0.82.0' },
      });
      writeJson(installed, { version: '0.82.0' });

      const result = spawnSync(process.execPath, [script, runtime, prewarm, installed], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects prewarm dependency, override, and installed version drift independently', () => {
    const directory = mkdtempSync(join(tmpdir(), 'codeflare-pi-lockstep-'));
    try {
      const runtime = join(directory, 'runtime.json');
      const prewarm = join(directory, 'prewarm.json');
      const installed = join(directory, 'installed.json');
      writeJson(runtime, { devDependencies, dependencies: { '@earendil-works/pi-coding-agent': '0.82.0' } });
      writeJson(prewarm, {
        devDependencies,
        dependencies: { '@earendil-works/pi-coding-agent': '0.81.0' },
        overrides: { '@earendil-works/pi-coding-agent': '0.82.0' },
      });
      writeJson(installed, { version: '0.82.0' });

      const dependencyDrift = spawnSync(process.execPath, [script, runtime, prewarm], { encoding: 'utf8' });
      assert.notEqual(dependencyDrift.status, 0);
      assert.match(dependencyDrift.stderr, /prewarm Pi SDK dependency 0\.81\.0 != runtime 0\.82\.0/);

      writeJson(prewarm, {
        devDependencies,
        dependencies: { '@earendil-works/pi-coding-agent': '0.82.0' },
        overrides: { '@earendil-works/pi-coding-agent': '0.81.0' },
      });
      const overrideDrift = spawnSync(process.execPath, [script, runtime, prewarm], { encoding: 'utf8' });
      assert.notEqual(overrideDrift.status, 0);
      assert.match(overrideDrift.stderr, /prewarm Pi SDK override 0\.81\.0 != runtime 0\.82\.0/);

      writeJson(prewarm, {
        devDependencies,
        dependencies: { '@earendil-works/pi-coding-agent': '0.82.0' },
        overrides: { '@earendil-works/pi-coding-agent': '0.82.0' },
      });
      writeJson(installed, { version: '0.81.0' });
      const installedDrift = spawnSync(process.execPath, [script, runtime, prewarm, installed], { encoding: 'utf8' });
      assert.notEqual(installedDrift.status, 0);
      assert.match(installedDrift.stderr, /installed prewarm Pi SDK 0\.81\.0 != runtime 0\.82\.0/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
