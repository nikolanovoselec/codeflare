#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createHash, getFips } from 'node:crypto';
import { basename, dirname, extname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';

const PI_PACKAGE = '@earendil-works/pi-coding-agent';

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export async function verifyPiRuntime(packagePath) {
  const manifest = readJson(packagePath);
  if (manifest.name !== PI_PACKAGE) throw new Error('Expected the installed Pi package manifest');
  const dependencies = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { existsSync } from 'node:fs';
    import { fileURLToPath } from 'node:url';
    for (const name of JSON.parse(process.argv[1])) {
      const resolved = import.meta.resolve(name);
      if (!existsSync(fileURLToPath(resolved))) throw new Error('Missing Pi dependency: ' + name);
    }
  `, JSON.stringify(Object.keys(manifest.dependencies ?? {}))], {
    cwd: dirname(packagePath), encoding: 'utf8', timeout: 30_000,
  });
  if (dependencies.error) throw dependencies.error;
  if (dependencies.status !== 0) throw new Error(dependencies.stderr || 'Pi dependency resolution failed');
  const { loadPhoton } = await import(pathToFileURL(join(dirname(packagePath), 'dist/utils/photon.js')).href);
  const photon = await loadPhoton();
  if (!photon) throw new Error('Pi image dependency could not be loaded');
  const image = new photon.PhotonImage(new Uint8Array([255, 0, 0, 255]), 1, 1);
  let bytes;
  try { bytes = image.get_bytes(); } finally { image.free(); }
  const { processImage } = await import(pathToFileURL(join(dirname(packagePath), 'dist/utils/image-process.js')).href);
  const result = await processImage(bytes, 'image/png');
  if (!result.ok) throw new Error(`Pi image processing failed: ${result.message}`);
}

export function resetRuntimeJitiCache(runtimeRoot) {
  if (!runtimeRoot || runtimeRoot === '/') throw new Error('A dedicated Codeflare runtime root is required');
  const cache = join(runtimeRoot, 'pi-tmp/jiti');
  // rmSync unlinks symlinks; it never traverses into the image-owned cache target.
  rmSync(cache, { recursive: true, force: true });
  mkdirSync(cache, { recursive: true });
}

export function resolveJitiCachePath(sourcePath, cacheDirectory) {
  const realSourcePath = realpathSync(sourcePath);
  const stem = `${basename(dirname(realSourcePath))}-${basename(realSourcePath, extname(realSourcePath))}`;
  const algorithm = getFips?.() ? 'sha256' : 'md5';
  const pathHash = createHash(algorithm).update(realSourcePath).digest('hex').slice(0, 8);
  return join(cacheDirectory, `${stem}.${pathHash}.mjs`);
}

export function verifyJitiCacheArtifact(sourcePath, cacheDirectory) {
  const artifactPath = resolveJitiCachePath(sourcePath, cacheDirectory);
  if (!existsSync(artifactPath) || !statSync(artifactPath).isFile()) {
    throw new Error(`jiti cache artifact is missing at ${artifactPath}`);
  }
  return artifactPath;
}

export function warmAndVerifyJitiEntrypoints(piBinary, cacheDirectory, sourcePaths, dependencyPaths = []) {
  if (!piBinary || !cacheDirectory || sourcePaths.length === 0) {
    throw new Error('Pi binary, cache directory, and at least one entrypoint are required');
  }
  const artifactPaths = sourcePaths.map((sourcePath) => resolveJitiCachePath(sourcePath, cacheDirectory));
  for (const artifactPath of artifactPaths) rmSync(artifactPath, { force: true, recursive: true });
  const extensionArgs = sourcePaths.flatMap((sourcePath) => ['--extension', sourcePath]);
  const cwd = process.cwd();
  const run = (env) => {
    const result = spawnSync(
      piBinary,
      ['--no-extensions', ...extensionArgs, '--list-models'],
      { encoding: 'utf8', env, cwd, timeout: 240_000, maxBuffer: 10 * 1024 * 1024 },
    );
    if (result.error) throw new Error(`Pi JITI warm failed: ${result.error.message}`);
    if (result.signal) throw new Error(`Pi JITI warm terminated by ${result.signal}`);
    if (result.status !== 0) throw new Error(`Pi JITI warm exited ${result.status}`);
    // Pi --list-models reports loader errors but still exits zero. Its CLI
    // diagnostic covers module imports, invalid exports, and awaited factories.
    const diagnostics = stripVTControlCharacters(`${result.stdout}\n${result.stderr}`).split(/\r?\n/);
    const failures = diagnostics.filter((line) => line.startsWith('Error: Failed to load extension '));
    if (failures.length) throw new Error(`Pi JITI extension loading failed: ${failures.join('\n')}`);
    return result;
  };
  run(process.env);
  const isJavaScript = (source) => /\.(?:js|mjs|cjs)$/.test(source);
  for (const source of sourcePaths.filter((source) => !isJavaScript(source))) {
    verifyJitiCacheArtifact(source, cacheDirectory);
  }
  // A new process must actually consume the baked cache, not merely leave files.
  // JITI logs "transpile" even on hits; its cache miss/hit records are authoritative.
  const replay = run({ ...process.env, JITI_DEBUG: '1' });
  const trace = stripVTControlCharacters(`${replay.stdout}\n${replay.stderr}`).split('\n');
  const misses = trace.filter((line) => line.includes('[cache]') && line.includes('[miss]'));
  if (misses.length) throw new Error(`JITI cache reuse not proven: ${misses.slice(0, 10).join('\n')}`);
  const cacheHits = trace.filter((line) => line.startsWith('[jiti] [cache] [hit] '));
  const nativeImports = trace.filter((line) => line.startsWith('[jiti] [native] [import] '));
  const evidence = `replay cwd=${JSON.stringify(cwd)}, cacheHits=${cacheHits.length}, nativeImports=${nativeImports.length}`;
  const artifacts = [];
  // Dependencies are verified through their importing extension, never registered
  // as extension factories or executed as maintenance jobs during prewarming.
  for (const source of [...sourcePaths, ...dependencyPaths]) {
    const realSource = realpathSync(source);
    // Pinned JITI replaces the first cwd occurrence with '.', even for cwd '/'.
    // Match the exact source field, never a basename or an arbitrary path suffix.
    const displayedSource = realSource.replace(cwd, '.');
    // Native JavaScript (notably context-mode) uses Node's V8 cache, not JITI files.
    // This proves the native import, not a V8 cache hit or a startup-time target.
    if (isJavaScript(source)) {
      if (!nativeImports.includes(`[jiti] [native] [import] ${displayedSource}`)) {
        throw new Error(`JITI cache reuse not proven: native import missing for ${realSource}; ${evidence}`);
      }
      continue;
    }
    if (!cacheHits.some((line) => line.startsWith(`[jiti] [cache] [hit] ${displayedSource} ~> `))) {
      throw new Error(`JITI cache reuse not proven for ${realSource}; ${evidence}`);
    }
    artifacts.push(verifyJitiCacheArtifact(source, cacheDirectory));
  }
  return artifacts;
}

export async function verifyJitiInventory(sdkPath, agentDir, sourcePaths) {
  const { DefaultPackageManager, SettingsManager } = await import(pathToFileURL(sdkPath).href);
  const dependencies = readJson(join(agentDir, 'npm/package.json')).dependencies;
  // Discover the whole managed inventory, including opt-in and adapter-owned
  // packages. This profile is build-only and never installs a missing package.
  const packages = Object.entries(dependencies).filter(([name]) => name !== PI_PACKAGE)
    .map(([name, version]) => {
      // Offline Pi skips absent or mismatched installations before onMissing.
      const manifest = join(agentDir, 'npm/node_modules', name, 'package.json');
      if (!existsSync(manifest)) throw new Error(`Missing locked Pi package: ${name}@${version}`);
      if (readJson(manifest).version !== version) throw new Error(`Installed Pi package does not match ${name}@${version}`);
      return `npm:${name}@${version}`;
    });
  const manager = new DefaultPackageManager({ cwd: agentDir, agentDir, settingsManager: SettingsManager.inMemory({ packages }) });
  const result = await manager.resolve(async (source) => { throw new Error(`Missing locked Pi package: ${source}`); });
  const discovered = new Set(result.extensions.filter(entry => entry.enabled && entry.metadata.origin === 'package')
    .map(entry => realpathSync(entry.path)));
  const listed = new Set(sourcePaths.map(path => realpathSync(path)));
  const missing = [...discovered].filter(path => !listed.has(path));
  const extra = [...listed].filter(path => !discovered.has(path));
  if (missing.length) throw new Error(`Pi extension missing from JITI warm inventory: ${missing.join(', ')}`);
  if (extra.length) throw new Error(`JITI warm inventory lists undiscovered package extensions: ${extra.join(', ')}`);
  return discovered.size;
}

export function warmHermesWorker(workerPath, { replayOnly = false } = {}) {
  const source = realpathSync(workerPath);
  const cwd = process.cwd();
  function run(debug) {
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `
      import { Worker } from 'node:worker_threads';
      const worker = new Worker(process.argv[1], { execArgv: [], workerData: 'codeflare-warm-jiti' });
      await new Promise((resolve, reject) => {
        worker.once('error', reject);
        worker.once('exit', code => code === 0 ? resolve() : reject(new Error('Worker exited ' + code)));
      });
    `, source], { cwd, env: { ...process.env, JITI_DEBUG: debug ? '1' : '0' }, encoding: 'utf8', timeout: 30000 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Hermes JITI worker warmup failed: ${result.stderr}`);
    return stripVTControlCharacters(result.stdout).split('\n');
  }
  if (!replayOnly) run(false);
  const trace = run(true);
  const misses = trace.filter(line => line.startsWith('[jiti] [cache] [miss] '));
  if (misses.length) throw new Error(`Hermes worker JITI cache misses: ${misses.join(', ')}`);
  const hits = trace.filter(line => line.startsWith('[jiti] [cache] [hit] '));
  // Jiti substitutes the cwd with a dot for display, so /tmp becomes .tmp
  // when the image builds from /. Match in display form, not as a relative path.
  const displayPath = path => path.replace(cwd, '.');
  for (const dependency of ['session-parser.ts', 'session-indexer.ts']) {
    const path = displayPath(realpathSync(join(dirname(source), '../store', dependency)));
    if (!hits.some(line => line.startsWith(`[jiti] [cache] [hit] ${path} ~> `))) {
      throw new Error(`Hermes worker JITI cache hit missing for ${path}`);
    }
  }
  const linkedCache = join(tmpdir(), 'jiti');
  const cache = realpathSync(linkedCache);
  for (const hit of hits) {
    const logged = hit.split(' ~> ').at(-1);
    const name = basename(logged);
    const artifact = join(cache, name);
    if (![displayPath(join(linkedCache, name)), displayPath(artifact)].includes(logged)
        || dirname(realpathSync(artifact)) !== cache) {
      throw new Error(`Hermes worker JITI cache hit outside ${cache}: ${logged}`);
    }
  }
}

export function verifyPiLockstep(runtimeManifestPath, prewarmManifestPath, installedPackagePath) {
  const runtimeManifest = readJson(runtimeManifestPath);
  const runtimeVersion = runtimeManifest.dependencies?.[PI_PACKAGE];
  const prewarmManifest = readJson(prewarmManifestPath);
  const prewarmDependencyVersion = prewarmManifest.dependencies?.[PI_PACKAGE];
  const prewarmOverrideVersion = prewarmManifest.overrides?.[PI_PACKAGE];
  if (!runtimeVersion || !prewarmDependencyVersion || !prewarmOverrideVersion) {
    throw new Error('Pi runtime and prewarm manifests must contain exact pins');
  }
  if (prewarmDependencyVersion !== runtimeVersion) {
    throw new Error(`prewarm Pi SDK dependency ${prewarmDependencyVersion} != runtime ${runtimeVersion}`);
  }
  if (prewarmOverrideVersion !== runtimeVersion) {
    throw new Error(`prewarm Pi SDK override ${prewarmOverrideVersion} != runtime ${runtimeVersion}`);
  }

  for (const [label, manifest] of [['runtime', runtimeManifest], ['prewarm', prewarmManifest]]) {
    for (const name of ['@earendil-works/pi-agent-core', '@earendil-works/pi-ai', '@earendil-works/pi-tui']) {
      const pin = manifest.devDependencies?.[name];
      if (pin !== runtimeVersion) throw new Error(`${label} ${name} ${pin ?? 'missing'} != runtime ${runtimeVersion}`);
    }
  }

  if (installedPackagePath) {
    const installedVersion = readJson(installedPackagePath).version;
    if (installedVersion !== runtimeVersion) {
      throw new Error(`installed prewarm Pi SDK ${installedVersion ?? 'missing'} != runtime ${runtimeVersion}`);
    }
  }
}

try {
  const args = process.argv.slice(2);
  if (args[0] === '--verify-runtime') {
    await verifyPiRuntime(args[1]);
  } else if (args[0] === '--reset-runtime-jiti') {
    resetRuntimeJitiCache(args[1]);
  } else if (args[0] === '--jiti-cache-path' || args[0] === '--verify-jiti-cache') {
    const [command, sourcePath, cacheDirectory] = args;
    if (!sourcePath || !cacheDirectory) {
      throw new Error(`usage: verify-pi-lockstep.mjs ${command} <source> <cache-directory>`);
    }
    const artifactPath = command === '--verify-jiti-cache'
      ? verifyJitiCacheArtifact(sourcePath, cacheDirectory)
      : resolveJitiCachePath(sourcePath, cacheDirectory);
    process.stdout.write(`${artifactPath}\n`);
  } else if (args[0] === '--verify-jiti-inventory') {
    const [, sdk, agentDir, ...paths] = args;
    process.stdout.write(`Verified ${await verifyJitiInventory(sdk, agentDir, paths)} installed Pi package entrypoints\n`);
  } else if (args[0] === '--warm-hermes-worker') {
    warmHermesWorker(args[1], { replayOnly: args[2] === '--replay-only' });
    process.stdout.write('Hermes worker JITI cache reuse verified\n');
  } else if (args[0] === '--warm-jiti-entrypoints') {
    const [, piBinary, cacheDirectory, ...paths] = args;
    const dependencyMarker = paths.indexOf('--dependencies');
    const sourcePaths = dependencyMarker < 0 ? paths : paths.slice(0, dependencyMarker);
    const dependencyPaths = dependencyMarker < 0 ? [] : paths.slice(dependencyMarker + 1);
    const artifacts = warmAndVerifyJitiEntrypoints(piBinary, cacheDirectory, sourcePaths, dependencyPaths);
    process.stdout.write(`${artifacts.join('\n')}\n`);
  } else {
    const [runtimeManifestPath, prewarmManifestPath, installedPackagePath] = args;
    if (!runtimeManifestPath || !prewarmManifestPath) {
      throw new Error('usage: verify-pi-lockstep.mjs <runtime-manifest> <prewarm-manifest> [installed-package]');
    }
    verifyPiLockstep(runtimeManifestPath, prewarmManifestPath, installedPackagePath);
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
