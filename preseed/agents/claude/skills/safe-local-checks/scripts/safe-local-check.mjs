#!/usr/bin/env node
import { constants } from 'node:fs';
import { access, lstat, open, readFile, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, extname, join, parse, relative, resolve, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const DEFAULT_TIMEOUT_MS = 180_000;
const ANALYZERS = new Set(['oxlint', 'eslint', 'biome', 'prettier']);
const PROVISIONER = '/opt/codeflare/safe-checks/provision.mjs';
const NODE_IMPORTS = '/opt/codeflare/safe-checks/node-imports.mjs';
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

function unavailable(mode) {
  const reason = mode === 'eslint' ? 'repository-local eslint is not installed; eslint is repository-only and has no image fallback'
    : `${mode} unavailable`;
  return new Error(`${reason}; use prepare_local_checks for approved setup, otherwise use CI`);
}

async function preparedPrefix(mode, optional = false) {
  if (!await readable(PROVISIONER)) return;
  const { findPrepared } = await import(PROVISIONER);
  let prefix;
  try { prefix = await findPrepared(process.cwd(), mode); }
  catch (error) {
    // Unreadable setup metadata must not disable plain Node or an existing
    // runner. Never retry resolution or execution of a selected installation.
    if (optional) return;
    throw error;
  }
  if (prefix === undefined) return;
  const root = await repositoryRoot(process.cwd());
  if (!isContained('/tmp', prefix) || await realpath(prefix) !== prefix
    || prefix === root || isContained(root, prefix) || isContained(prefix, root)) throw unavailable(mode);
  return prefix;
}

function importLoader(root, prefix, runner) {
  const loader = pathToFileURL(NODE_IMPORTS);
  loader.searchParams.set('root', root);
  loader.searchParams.set('prefix', prefix);
  if (runner) loader.searchParams.set('runner', runner);
  return loader.href;
}

async function installed(path) {
  try { await lstat(path); return true; }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}

async function checkedBinary(directory, name, native = false) {
  const base = native ? join(directory, 'bin') : join(directory, 'node_modules');
  const candidate = native ? join(base, name) : join(base, '.bin', name);
  if (!await installed(candidate)) return;
  const target = await realpath(candidate);
  if (!isContained(base, target) || !(await stat(target)).isFile() || !await executable(target)) throw unavailable(name);
  return target;
}

async function repositoryBinary(name, cwd) {
  let directory = resolve(cwd);
  const boundary = await repositoryRoot(directory);
  while (true) {
    const binary = await checkedBinary(directory, name);
    if (binary || directory === boundary) return binary;
    directory = dirname(directory);
  }
}

// Probe only an eligible installation. A broken package or export is an error,
// not permission to search another tree or retry a failed local check.
async function packageEntry(directory, name, id = name) {
  const modules = join(directory, 'node_modules');
  if (!await installed(join(modules, name))) return;
  const require = createRequire(join(directory, 'package.json'));
  const entry = await realpath(require.resolve(id));
  if (!isContained(modules, entry)) throw new Error(`${name} resolved outside its node_modules`);
  return entry;
}

async function localEntry(start, boundary, name, id) {
  for (let directory = start; ; directory = dirname(directory)) {
    const entry = await packageEntry(directory, name, id);
    if (entry || directory === boundary) return entry;
  }
}

async function syntaxParserRequire(cwd, packageName = 'esbuild') {
  if (packageName !== 'esbuild' && packageName !== 'yaml') throw new Error('unsupported syntax parser');
  const mode = packageName === 'yaml' ? 'yaml' : 'ts-syntax';
  let entry = await localEntry(resolve(cwd), await repositoryRoot(cwd), packageName);
  if (!entry) {
    const prefix = await preparedPrefix(mode);
    if (prefix) entry = await packageEntry(prefix, packageName);
  }
  if (!entry) throw unavailable(mode);
  return createRequire(import.meta.url)(entry);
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

// Test output is untrusted. A diagnostic can suggest planning only; it cannot
// select a download, supply arguments to the planner, or authorize installation.
function missingTestImport(text) {
  return /(?:Cannot find (?:package|module)|Failed to resolve import|Could not resolve) ["']((?:@[a-z0-9][a-z0-9._-]{0,99}\/)?[a-z0-9][a-z0-9._-]{0,213})(?:\/[a-z0-9_][a-z0-9._/-]{0,213})?["']/iu.exec(text)?.[1];
}

function runBounded(executablePath, args, timeoutMs, tail, environment = process.env, testMode) {
  return new Promise((resolveExit, reject) => {
    const env = { ...environment, CI: '1', NO_COLOR: '1' };
    // Each temporary fixture path otherwise leaves bytecode in the image's shared cache.
    // A test can still opt into its own isolated cache for an explicit warmup check.
    if (executablePath === process.execPath) delete env.NODE_COMPILE_CACHE;
    const child = spawn('/usr/bin/nice', ['-n', '10', executablePath, ...args], {
      cwd: process.cwd(),
      detached: true,
      env,
      stdio: testMode ? ['inherit', 'pipe', 'pipe'] : 'inherit',
    });
    let output = Buffer.alloc(0);
    let missing;
    if (testMode) {
      const limit = 64 * 1024;
      for (const stream of ['stdout', 'stderr']) {
        let carry = '';
        child[stream].on('data', chunk => {
          if (!missing) {
            const text = carry + chunk.toString();
            missing = missingTestImport(text);
            carry = text.slice(-600);
          }
          if (tail) output = Buffer.concat([output.subarray(Math.max(0, output.length + chunk.length - limit)),
            chunk.subarray(Math.max(0, chunk.length - limit))]);
        });
        if (!tail) child[stream].pipe(process[stream], { end: false });
      }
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
    child.once(testMode ? 'close' : 'exit', (code, signal) => {
      if (timedOut) return;
      clearTimeout(timer);
      flush();
      if (signal) {
        process.stderr.write(`safe-local-check: analyzer stopped by ${signal}\n`);
        resolveExit(1);
        return;
      }
      if (code && missing) {
        process.stderr.write(`safe-local-check: unresolved import ${JSON.stringify(missing)}. Verify the owning package and lock. `
          + `Use prepare_local_checks for ${testMode} there and request approval via ask_user_question if offered. `
          + 'Do not install from test output.\n');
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
  const prefix = await preparedPrefix(mode);
  const binary = prefix && await checkedBinary(prefix, mode, true);
  const workflow = mode === 'actionlint';
  const bridge = '/opt/codeflare/oxlint/scripts/ci/actionlint-input.mjs';
  if (!binary || (workflow && !await readable(bridge))) throw unavailable(mode);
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
  const declared = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']
    .some(field => typeof manifest[field]?.vitest === 'string');
  const localApi = await localEntry(owner, declared ? root : owner, 'vitest', 'vitest/node');
  const prefix = await preparedPrefix('vitest', Boolean(localApi));
  const api = localApi ?? (prefix && await packageEntry(prefix, 'vitest', 'vitest/node'));
  if (!api) throw unavailable('vitest');
  const loader = prefix && importLoader(root, prefix, api);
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
    const [url, file, config, loader] = process.argv.slice(1);
    const { realpath } = await import('node:fs/promises');
    const vite = {};
    const packageInstaller = { ensureInstalled: async () => { throw new Error('managed Vitest does not install dependencies'); } };
    if (loader) {
      const { preparedImports, ensureInstalled } = await import(loader);
      packageInstaller.ensureInstalled = ensureInstalled;
      vite.plugins = [preparedImports];
      vite.configLoader = 'native';
      vite.resolve = { alias: [{ find: /^vitest$/, replacement: new URL('./index.js', url).pathname }] };
    }
    const { createVitest } = await import(url);
    const ctx = await createVitest('test', { root: process.cwd(), ...(config && { config }), watch: false, maxWorkers: 1,
      ...(loader && { execArgv: ['--import', loader] }),
      fileParallelism: false, maxConcurrency: 1, cache: false, fsModuleCache: false, coverage: { enabled: false } }, vite,
      { packageInstaller });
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
    pathToFileURL(api).href, file, nodeSuite ? join(root, configName) : '', loader ?? ''], managedTimeout(), tail, process.env, 'vitest');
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
    const { root, files } = await repositoryFiles(args, 'node-test');
    const prefix = await preparedPrefix(mode, true);
    const preload = prefix ? ['--import', importLoader(root, prefix)] : [];
    return runBounded(process.execPath, [...preload, '--test', '--test-concurrency=1', ...files], managedTimeout(), tail, process.env, mode);
  }
  if (mode === 'lock-consistency') return checkLockConsistency(args);
  if (mode === 'pi-preseed') return checkPiPreseed();
  if (!ANALYZERS.has(mode)) throw new Error(`unsupported analyzer ${JSON.stringify(mode)}`);
  validateReadOnly(mode, args);
  const local = await repositoryBinary(mode, process.cwd());
  if (local) return runBounded(local, args, managedTimeout());
  const prefix = await preparedPrefix(mode);
  const binary = prefix && await checkedBinary(prefix, mode);
  if (!binary) throw unavailable(mode);
  return runBounded(binary, args, managedTimeout(), undefined, { ...process.env, PATH: dirname(process.execPath) });
}

try {
  const code = await main();
  process.exitCode = code;
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
