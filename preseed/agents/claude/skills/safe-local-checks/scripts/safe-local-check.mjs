#!/usr/bin/env node
import { constants } from 'node:fs';
import { access, lstat, open, readFile, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, extname, join, parse, relative, resolve, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const DEFAULT_TIMEOUT_MS = 180_000;
const ANALYZERS = new Set(['oxlint', 'eslint', 'biome', 'prettier']);
const IMAGE_ANALYZERS = new Set(['oxlint', 'biome', 'prettier']);
const FORBIDDEN_ARGUMENTS = [
  /^--fix(?:$|=|-)/u,
  /^--write(?:$|=)/u,
  /^--apply(?:$|=|-)/u,
  /^--watch(?:$|=)/u,
  /^--output-file(?:$|=)/u,
  /^-o(?:$|=|[^-])/u,
  /^--cache(?:$|=|-)/u,
  /^--cache-location(?:$|=)/u,
  /^--concurrency(?:$|=)/u,
  /^--init$/u,
  /^-w$/u,
];

function fail(message) {
  process.stderr.write(`safe-local-check: ${message}\n`);
  process.exitCode = 2;
}

function usage() {
  return [
    'Usage:',
    '  safe-local-check.mjs oxlint [arguments...]',
    '  safe-local-check.mjs eslint [arguments...]',
    '  safe-local-check.mjs biome check [arguments...]',
    '  safe-local-check.mjs prettier --check [arguments...]',
    '  safe-local-check.mjs syntax <file...>',
    '  safe-local-check.mjs ts-syntax <file...>',
    '  safe-local-check.mjs json <file...>',
    '  safe-local-check.mjs yaml <file...>',
    '  safe-local-check.mjs shell-syntax <file...>',
    '  safe-local-check.mjs shellcheck <file...>',
    '  safe-local-check.mjs actionlint <workflow...>',
    '  safe-local-check.mjs node-test [--tail=N] <file...>',
    '  safe-local-check.mjs operator-build <tested-source-sha256>',
    '  safe-local-check.mjs vitest [--tail=N] [--node-suite] <file>',
    '  safe-local-check.mjs lock-consistency [package-lock.json...]',
    '  safe-local-check.mjs pi-preseed',
  ].join('\n');
}

function managedTimeout() {
  const requested = Number(process.env.SAFE_LOCAL_CHECK_TIMEOUT_MS);
  return Number.isFinite(requested) && requested > 0
    ? Math.min(requested, DEFAULT_TIMEOUT_MS)
    : DEFAULT_TIMEOUT_MS;
}

async function executable(path) {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function readable(path) {
  try {
    await access(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function repositoryRoot(cwd) {
  const start = resolve(cwd);
  const filesystemRoot = parse(start).root;
  let directory = start;
  while (true) {
    try {
      await access(join(directory, '.git'), constants.F_OK);
      return directory;
    } catch { /* keep looking for the enclosing repository */ }
    if (directory === filesystemRoot) return start;
    directory = dirname(directory);
  }
}

async function repositoryBinary(name, cwd) {
  let directory = resolve(cwd);
  const boundary = await repositoryRoot(directory);
  while (true) {
    const candidate = join(directory, 'node_modules', '.bin', name);
    if (await executable(candidate)) return candidate;
    if (directory === boundary) return undefined;
    directory = dirname(directory);
  }
}

async function repositoryRequire(cwd, packageName) {
  const root = await realpath(await repositoryRoot(cwd));
  try {
    const require = createRequire(join(root, 'package.json'));
    const resolved = await realpath(require.resolve(packageName));
    const rel = relative(join(root, 'node_modules'), resolved);
    if (rel.startsWith('..') || rel === '' || parse(rel).root) throw new Error('outside repository');
    return require(resolved);
  } catch {
    throw new Error(`repository-local ${packageName} is not installed`);
  }
}

async function syntaxParserRequire(cwd, packageName = 'esbuild') {
  if (packageName !== 'esbuild' && packageName !== 'yaml') throw new Error('unsupported syntax parser');
  try {
    return await repositoryRequire(cwd, packageName);
  } catch (repositoryError) {
    try {
      const imageTools = packageName === 'yaml' ? '/opt/codeflare/oxlint' : '/opt/codeflare/npm-tools';
      const imageRoot = await realpath(join(imageTools, 'node_modules'));
      const require = createRequire(join(imageTools, 'package.json'));
      const resolved = await realpath(require.resolve(packageName));
      const rel = relative(imageRoot, resolved);
      if (rel.startsWith('..') || rel === '' || parse(rel).root) throw new Error('outside image tools');
      return require(resolved);
    } catch {
      throw repositoryError;
    }
  }
}

function isContained(root, target) {
  const rel = relative(root, target);
  return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !parse(rel).root;
}

async function repositoryFiles(args, mode) {
  if (args.length === 0) throw new Error(`${mode} requires at least one file`);
  const root = await realpath(await repositoryRoot(process.cwd()));
  const files = [];
  for (const file of args) {
    const path = resolve(process.cwd(), file);
    if (!(await readable(path))) throw new Error(`${file} is not readable`);
    const resolvedPath = await realpath(path);
    if (!(await stat(resolvedPath)).isFile()) throw new Error(`${file} is not a regular file`);
    if (!isContained(root, resolvedPath)) {
      throw new Error(`${file} is outside repository ${root}`);
    }
    files.push(resolvedPath);
  }
  return { root, files };
}

function validateReadOnly(mode, args) {
  const forbidden = args.find((argument) => FORBIDDEN_ARGUMENTS.some((pattern) => pattern.test(argument)));
  if (forbidden) throw new Error(`${forbidden} is not allowed; managed local checks are read-only`);
  if (mode === 'biome' && args[0] !== 'check') {
    throw new Error('Biome is limited to the read-only `check` command');
  }
  if (mode === 'prettier' && !args.some((argument) => argument === '--check' || argument === '-c')) {
    throw new Error('Prettier requires --check');
  }
}

function runBounded(executablePath, args, timeoutMs, tail, environment = process.env) {
  return new Promise((resolveExit, reject) => {
    const env = { ...environment, CI: '1', NO_COLOR: '1' };
    // Each temporary fixture path otherwise leaves bytecode in the image's shared cache.
    // A test can still opt into its own isolated cache for an explicit warmup check.
    if (executablePath === process.execPath) delete env.NODE_COMPILE_CACHE;
    const child = spawn('/usr/bin/nice', ['-n', '10', executablePath, ...args], {
      cwd: process.cwd(),
      detached: true,
      env,
      stdio: tail ? ['inherit', 'pipe', 'pipe'] : 'inherit',
    });
    let output = Buffer.alloc(0);
    if (tail) {
      const limit = 64 * 1024;
      const collect = chunk => {
        output = Buffer.concat([output.subarray(Math.max(0, output.length + chunk.length - limit)),
          chunk.subarray(Math.max(0, chunk.length - limit))]);
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
    }
    let timedOut = false;
    const flush = () => {
      if (!tail || !output.length) return;
      const lines = output.toString().replace(/\r?\n$/u, '').split(/\r?\n/u);
      process.stdout.write(`${lines.slice(-tail).join('\n')}\n`);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ }
      setTimeout(() => {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
        flush();
        process.stderr.write(`safe-local-check: stopped after ${timeoutMs}ms\n`);
        resolveExit(124);
      }, 250);
    }, timeoutMs);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once(tail ? 'close' : 'exit', (code, signal) => {
      if (timedOut) return;
      clearTimeout(timer);
      flush();
      if (signal) {
        process.stderr.write(`safe-local-check: analyzer stopped by ${signal}\n`);
        resolveExit(1);
        return;
      }
      resolveExit(code ?? 1);
    });
  });
}

async function parseJsonFile(file) {
  try {
    JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function checkJson(args) {
  const { files } = await repositoryFiles(args, 'json');
  for (const file of files) await parseJsonFile(file);
  return 0;
}

async function checkYaml(args) {
  const { files } = await repositoryFiles(args, 'yaml');
  const yaml = await syntaxParserRequire(process.cwd(), 'yaml');
  for (const file of files) {
    const doc = yaml.parseDocument(await readFile(file, 'utf8'));
    if (doc.errors?.length) throw new Error(`${file}: ${doc.errors[0].message}`);
  }
  return 0;
}

async function checkTsSyntax(args) {
  const { files } = await repositoryFiles(args, 'ts-syntax');
  const esbuild = await syntaxParserRequire(process.cwd());
  for (const file of files) {
    const extension = extname(file).toLowerCase();
    const loader = extension === '.tsx' ? 'tsx' : extension === '.jsx' ? 'jsx' : extension === '.json' ? 'json' : extension === '.js' || extension === '.mjs' || extension === '.cjs' ? 'js' : 'ts';
    try {
      await esbuild.transform(await readFile(file, 'utf8'), { loader, logLevel: 'silent' });
    } catch (error) {
      throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return 0;
}

async function lintNamedFiles(mode, args) {
  if (args.some(arg => arg.startsWith('-'))) throw new Error(`${mode} only accepts file paths`);
  const { files } = await repositoryFiles(args, mode);
  const binary = `/opt/codeflare/oxlint/bin/${mode}`;
  const workflow = mode === 'actionlint';
  const bridge = '/opt/codeflare/oxlint/scripts/ci/actionlint-input.mjs';
  if (!await executable(binary) || (workflow && !await readable(bridge))) {
    throw new Error(`${mode} unavailable in this image; use CI`);
  }
  // No user flags, shell rc files, or optional linters discovered through PATH.
  const env = { PATH: '/dev/null', GOMAXPROCS: '1' };
  const deadline = Date.now() + Math.min(managedTimeout(), 15_000);
  for (const file of files) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return 124;
    const code = await runBounded(workflow ? process.execPath : binary,
      workflow ? [bridge, binary, file] : ['--norc', file], remaining, undefined, env);
    if (code !== 0) return code;
  }
  return 0;
}

async function checkShellSyntax(args) {
  const { files } = await repositoryFiles(args, 'shell-syntax');
  const deadline = Date.now() + managedTimeout();
  for (const file of files) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return 124;
    const code = await runBounded('/usr/bin/bash', ['-n', file], remaining);
    if (code !== 0) return code;
  }
  return 0;
}

function dependencyMaps(manifest) {
  return Object.assign(
    {},
    manifest.optionalDependencies ?? {},
    manifest.peerDependencies ?? {},
    manifest.devDependencies ?? {},
    manifest.dependencies ?? {},
  );
}

function packageEntryName(name) {
  return `node_modules/${name}`;
}

function expectedTarballSegment(name, version) {
  return `/-/${name.split('/').pop()}-${version}.tgz`;
}

async function checkLockFile(lockPath) {
  const lock = JSON.parse(await readFile(lockPath, 'utf8'));
  if (lock.lockfileVersion !== 3 || !lock.packages || typeof lock.packages !== 'object') {
    throw new Error(`${lockPath}: expected npm lockfileVersion 3 with packages`);
  }
  const packagePath = join(dirname(lockPath), 'package.json');
  const manifest = JSON.parse(await readFile(packagePath, 'utf8'));
  const manifestDeps = dependencyMaps(manifest);
  const lockDeps = dependencyMaps(lock.packages[''] ?? {});
  for (const name of Object.keys(lockDeps)) {
    if (!(name in manifestDeps)) throw new Error(`${lockPath}: extra root dependency ${name}`);
  }
  for (const [name, spec] of Object.entries(manifestDeps)) {
    if (lockDeps[name] !== spec) throw new Error(`${lockPath}: root dependency ${name} mismatch`);
    if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(spec)) continue;
    const entry = lock.packages[packageEntryName(name)];
    if (!entry) throw new Error(`${lockPath}: missing ${name} package entry`);
    if (entry.version !== spec) throw new Error(`${lockPath}: ${name} entry version ${entry.version} != ${spec}`);
    if (typeof entry.integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]+={0,2}$/u.test(entry.integrity)) {
      throw new Error(`${lockPath}: ${name} missing sha512 integrity`);
    }
    if (typeof entry.resolved === 'string' && !entry.resolved.includes(expectedTarballSegment(name, spec))) {
      throw new Error(`${lockPath}: ${name} resolved URL does not match ${spec}`);
    }
  }
}

async function checkLockConsistency(args) {
  const paths = args.length > 0 ? args : ['package-lock.json'];
  const { files } = await repositoryFiles(paths, 'lock-consistency');
  for (const file of files) await checkLockFile(file);
  return 0;
}

async function checkPiPreseed() {
  const root = await repositoryRoot(process.cwd());
  const packagePath = join(root, 'preseed/agents/pi/package.json');
  const lockPath = join(root, 'preseed/agents/pi/package-lock.json');
  const entrypointPath = join(root, 'entrypoint.sh');
  const seedPath = join(root, 'src/lib/agent-seed.generated.ts');
  for (const path of [packagePath, lockPath, entrypointPath, seedPath]) {
    if (!(await readable(path))) throw new Error(`${path} is not readable`);
  }
  await checkLockFile(lockPath);
  const manifest = JSON.parse(await readFile(packagePath, 'utf8'));
  const entrypoint = await readFile(entrypointPath, 'utf8');
  for (const [name, version] of Object.entries(manifest.dependencies ?? {})) {
    if (name === '@earendil-works/pi-coding-agent') continue;
    const spec = `npm:${name}@${version}`;
    if (!entrypoint.includes(`'${spec}'`)) throw new Error(`entrypoint.sh missing ${spec}`);
  }
  const seed = await readFile(seedPath, 'utf8');
  const packageJson = `${JSON.stringify(manifest, null, 2)}\n`;
  if (!seed.includes(JSON.stringify(packageJson))) throw new Error('generated agent seed does not embed preseed/agents/pi/package.json');
  return 0;
}

async function checkVitest(args, tail) {
  const nodeSuite = args[0] === '--node-suite';
  if (nodeSuite) args.shift();
  if (args.length !== 1 || args[0].startsWith('-')) throw new Error('vitest requires exactly one test file and no runner flags');
  const { root, files: [file] } = await repositoryFiles(args, 'vitest');
  const configName = 'vitest.node.config.ts';
  if (nodeSuite && (resolve(process.cwd()) !== root || await realpath(join(root, configName)) !== join(root, configName)
    || !(await stat(join(root, configName))).isFile())) throw new Error('--node-suite requires the repository-root Vitest Node config');
  const image = '/opt/codeflare/npm-tools';
  let owner = await realpath(process.cwd());
  let manifest = {};
  for (;;) {
    const path = join(owner, 'package.json');
    const entry = await lstat(path).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (entry) {
      const canonical = await realpath(path);
      const assertContained = target => {
        if (!isContained(root, target)) {
          throw new Error('package manifest is outside repository');
        }
      };
      assertContained(canonical);
      if (!(await stat(canonical)).isFile()) throw new Error('package manifest is not a regular file');
      const file = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!(await file.stat()).isFile()) throw new Error('package manifest is not a regular file');
        // O_NOFOLLOW only protects the last component; verify what open actually reached.
        assertContained(await realpath(`/proc/self/fd/${file.fd}`));
        manifest = JSON.parse(await file.readFile('utf8'));
      } finally { await file.close(); }
      break;
    }
    if (owner === root) break;
    owner = dirname(owner);
  }
  const manifestPath = join(owner, 'package.json');
  const declared = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
    .some(field => typeof manifest[field]?.vitest === 'string');
  const resolveApi = async (require, boundary, packageDir, allowHoist) => {
    let candidate;
    try { candidate = require.resolve('vitest/node'); }
    catch (error) {
      if (error.code === 'MODULE_NOT_FOUND' || error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') return;
      throw error;
    }
    const api = await realpath(candidate);
    for (let directory = dirname(candidate); ; directory = dirname(directory)) {
      if (directory === boundary) break;
      if (directory === dirname(directory)) return;
      if (directory === join(packageDir, 'node_modules')
        || (allowHoist && directory.endsWith('/node_modules') && packageDir.startsWith(`${dirname(directory)}/`))) {
        if (isContained(directory, api) && isContained(boundary, directory)) return api;
      }
    }
  };
  const localApi = await resolveApi(createRequire(manifestPath), root, owner, declared);
  const api = localApi ?? await resolveApi(createRequire(join(image, 'package.json')), image, image, false);
  if (!api) throw new Error('no repository-local or image-bundled Vitest is installed; no runtime download');
  // Vitest CLI filters are substring matches. Select one exact physical file
  // and refuse ambiguous multi-project matches instead of running more tests.
  // Do not force an input type: Miniflare's CommonJS eval worker inherits Node flags.
  return runBounded(process.execPath, ['-e', `
  // Guard both event-loop drain with a pending promise and an explicit exit.
  const unfinished = () => {
    process.exitCode ||= 1;
    console.error('managed Vitest exited before the run or teardown completed');
  };
  process.once('exit', unfinished);
  (async () => {
    // Miniflare's implicit Request.cf fetch writes a metadata cache in the checkout.
    process.env.CLOUDFLARE_CF_FETCH_ENABLED = 'false';
    const [url, file, config, bundled] = process.argv.slice(1);
    const { realpath } = await import('node:fs/promises');
    const { createVitest } = await import(url);
    const vite = {};
    if (bundled === 'yes') {
      // Make the same bundled Vitest exports visible to native config loading
      // and to Vite's test transform without attaching node_modules to the repo.
      const { createRequire, registerHooks } = await import('node:module');
      const image = createRequire(url);
      const typebox = id => id === 'typebox' || id.startsWith('typebox/');
      registerHooks({ resolve(specifier, context, next) {
        if (specifier === 'vitest' || specifier.startsWith('vitest/')) {
          return next(specifier, { ...context, parentURL: url });
        }
        if (!typebox(specifier)) return next(specifier, context);
        try { return next(specifier, context); }
        catch (error) {
          if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
          return next(specifier, { ...context, parentURL: url });
        }
      } });
      // Let Vite resolve project dependencies first, then use Pi's bundled TypeBox.
      vite.plugins = [{ name: 'image-typebox', enforce: 'post', resolveId(id) {
        if (typebox(id)) return image.resolve(id);
      } }];
      vite.configLoader = 'native';
      vite.resolve = { alias: [{ find: /^vitest$/, replacement: new URL('./index.js', url).pathname }] };
    }
    const ctx = await createVitest('test', { root: process.cwd(), ...(config && { config }), watch: false, maxWorkers: 1,
      fileParallelism: false, maxConcurrency: 1, cache: false, fsModuleCache: false, coverage: { enabled: false } }, vite,
      { packageInstaller: { ensureInstalled: async () => { throw new Error('managed Vitest does not install dependencies'); } } });
    try {
      if (typeof ctx.standalone === 'function') await ctx.standalone();
      else await ctx.init();
      const matches = [];
      for (const spec of await ctx.globTestSpecifications([file])) {
        if (await realpath(spec.moduleId) === file) matches.push(spec);
      }
      if (matches.length !== 1) throw new Error('expected exactly one Vitest project match for the requested file');
      const { testModules, unhandledErrors } = await ctx.runTestSpecifications(matches);
      if (unhandledErrors.length || testModules.length !== 1 || testModules[0].state() !== 'passed'
        || [...testModules[0].children.allTests()].length === 0) process.exitCode = 1;
    } finally { await ctx.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; })
    .finally(() => process.removeListener('exit', unfinished));`,
    pathToFileURL(api).href, file, nodeSuite ? join(root, configName) : '', localApi ? 'no' : 'yes'], managedTimeout(), tail);
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  if (!mode || mode === '--help' || mode === '-h') {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }
  if (mode === 'syntax') {
    const { files } = await repositoryFiles(args, 'syntax');
    const deadline = Date.now() + managedTimeout();
    for (const file of files) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return 124;
      const code = await runBounded(process.execPath, ['--check', file], remaining);
      if (code !== 0) return code;
    }
    return 0;
  }
  if (mode === 'json') return checkJson(args);
  if (mode === 'yaml') return checkYaml(args);
  if (mode === 'ts-syntax') return checkTsSyntax(args);
  if (mode === 'shell-syntax') return checkShellSyntax(args);
  if (mode === 'shellcheck' || mode === 'actionlint') return lintNamedFiles(mode, args);
  if (mode === 'operator-build') {
    if (args.length !== 1 || !/^[0-9a-f]{64}$/u.test(args[0])) throw new Error('operator-build requires one tested source digest');
    const builder = '/opt/codeflare/operator-package/private-build.mjs';
    if (!await readable(builder)) throw new Error('Managed Operator compiler unavailable in this image. Do not install.');
    return runBounded(process.execPath, [builder, args[0]], 15000, undefined, {});
  }
  if (mode === 'node-test' || mode === 'vitest') {
    let tail;
    if (args[0]?.startsWith('--tail=')) {
      const option = args.shift();
      if (!/^--tail=(?:[1-9]\d?|1\d\d|200)$/u.test(option)) throw new Error('--tail must be between 1 and 200 lines');
      tail = Number(option.slice(7));
    }
    if (mode === 'vitest') return checkVitest(args, tail);
    const { files } = await repositoryFiles(args, 'node-test');
    return runBounded(process.execPath, ['--test', '--test-concurrency=1', ...files], managedTimeout(), tail);
  }
  if (mode === 'lock-consistency') return checkLockConsistency(args);
  if (mode === 'pi-preseed') return checkPiPreseed();
  if (!ANALYZERS.has(mode)) throw new Error(`unsupported analyzer ${JSON.stringify(mode)}`);
  validateReadOnly(mode, args);
  let binary = await repositoryBinary(mode, process.cwd());
  if (!binary && !IMAGE_ANALYZERS.has(mode)) {
    throw new Error(`repository-local ${mode} is not installed; ${mode} is repository-only and has no image fallback`);
  }
  const imageBinary = join('/opt/codeflare/oxlint/node_modules/.bin', mode);
  if (!binary && await executable(imageBinary)) binary = imageBinary;
  if (!binary) throw new Error(`repository-local ${mode} is not installed and no approved image analyzer is available`);
  return runBounded(binary, args, managedTimeout());
}

try {
  const code = await main();
  process.exitCode = code;
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
