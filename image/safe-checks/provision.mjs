// Image-owned setup, separate from the bounded wrapper. There is deliberately
// no install CLI, command string, project script, registry or path override.
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { diskBudget, download, matchesPin, selectPackages, unpackPackages } from './packages.mjs';

const cache = `/tmp/codeflare-checks-${process.getuid()}`;
const image = '/opt/codeflare/safe-checks';
const metadata = async (name, source) => JSON.parse(await readFile(import.meta.dirname === image
  ? join(image, name) : new URL(`../../${source}`, import.meta.url), 'utf8'));
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const encode = data => `${JSON.stringify(data, null, 2)}\n`;
const optional = error => { if (error.code !== 'ENOENT') throw error; };
const single = new Map([['ts-syntax', 'esbuild'], ['yaml', 'yaml'], ['oxlint', 'oxlint'], ['biome', '@biomejs/biome'],
  ['prettier', 'prettier'], ['eslint', 'eslint']]);
const testLibraries = /^(?:@testing-library\/|@solidjs\/(?:vite-plugin|testing-library)$|@cloudflare\/vitest-plugin$|@vitejs\/plugin-|vite-plugin-|@vitest\/(?:ui|browser)|vitest-|jsdom$|happy-dom$|typebox$|fast-check$|wrangler$|vite$|esbuild$|yaml$|sinon$|chai$|msw$)/u;

async function input(dir, name) {
  const path = join(dir, name);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(optional);
  if (!file) return;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 8 * 1024 ** 2 || await realpath(`/proc/self/fd/${file.fd}`) !== path) throw Error(`Invalid ${name}`);
    const bytes = Buffer.alloc(info.size + 1);
    if ((await file.read(bytes)).bytesRead !== info.size) throw Error(`Changed ${name}`);
    return bytes.toString('utf8', 0, info.size);
  } finally { await file.close(); }
}

async function sessionDirectory(dir, create = false) {
  if (create) await mkdir(dir, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
  const info = await lstat(dir).catch(optional);
  if (!info) return false;
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) || await realpath(dir) !== dir) {
    throw Error('Unsafe local check storage');
  }
  return true;
}

async function inputs(directory, mode) {
  if (mode === 'shellcheck' || mode === 'actionlint') return {};
  const manifest = await input(directory, 'package.json');
  if (manifest === undefined) return {};
  return { 'package.json': manifest, 'package-lock.json': await input(directory, 'package-lock.json') };
}
const prefix = (directory, mode, files) => join(cache, hash([directory, mode, files]));

// Lookup does not plan, download, run code or create a directory. Publishing the
// complete private tree by rename makes a partial download invisible to checks.
export async function findPrepared(directory, mode) {
  if (!await sessionDirectory(cache)) return;
  directory = await realpath(directory);
  const path = prefix(directory, mode, await inputs(directory, mode));
  if (await sessionDirectory(path)) return path;
}

async function nativeTool(mode) {
  if (mode === 'shellcheck') return { version: '0.12.0', sha256: '28827970d4166f58329182a0593f506ea54b40e34f18414ff43392baff9dc754',
    url: 'https://github.com/koalaman/shellcheck/releases/download/v0.12.0/shellcheck-v0.12.0.linux.x86_64.tar.xz', member: 'shellcheck-v0.12.0/shellcheck' };
  const { actionlint: pin } = await metadata('workflow-tool-pins.json', '.github/workflow-tool-pins.json');
  return { ...pin, url: `https://github.com/rhysd/actionlint/releases/download/v${pin.version}/actionlint_${pin.version}_linux_amd64.tar.gz`, member: 'actionlint' };
}

async function unpackNative(stage, mode, pin, signal, fetchArchive) {
  const archive = await fetchArchive(pin.url, signal);
  if (createHash('sha256').update(archive).digest('hex') !== pin.sha256) throw Error('Release integrity mismatch');
  const path = join(stage, 'release');
  await writeFile(path, archive, { flag: 'wx' });
  // Read only the pinned binary from the archive; never extract archive paths.
  const { stdout } = await promisify(execFile)('/usr/bin/python3', ['-I', '-c',
    'import sys,tarfile; f=tarfile.open(sys.argv[1]); sys.stdout.buffer.write(f.extractfile(sys.argv[2]).read())', path, pin.member],
  { env: {}, encoding: 'buffer', maxBuffer: 32 * 1024 ** 2, signal });
  await rm(path);
  await mkdir(join(stage, 'bin'));
  await writeFile(join(stage, 'bin', mode), stdout, { flag: 'wx', mode: 0o755 });
}

async function defaults(name) {
  if (name === 'esbuild' || name === 'vitest') return metadata('backend-lock.json', 'package-lock.json');
  if (name === '@solidjs/vite-plugin') return metadata('ui-lock.json', 'web-ui/package-lock.json');
  return metadata('lint-lock.json', 'image/oxlint/package-lock.json');
}

function declare(manifest, lock, name, pins) {
  const spec = pins.packages[`node_modules/${name}`].version;
  // Preserve all platform variants in the repository lock. Only Linux/glibc
  // packages will be provisioned. Don't rewrite an existing dependency graph.
  for (const [path, entry] of selectPackages(pins, [name], true)) {
    const existing = lock.packages[path];
    if (existing && existing.integrity !== entry.integrity) throw Error(`Resolve conflicting ${name} lock versions in CI`);
    if (!existing) lock.packages[path] = { ...entry, dev: true };
  }
  manifest.devDependencies = { ...manifest.devDependencies, [name]: spec };
  lock.packages[''].devDependencies = { ...manifest.devDependencies };
}

async function testSetup(directory, manifest, lock, declared, edits) {
  const files = await readdir(directory);
  const workers = declared['@cloudflare/vitest-plugin'] || files.some(f => /^wrangler\.(?:toml|jsonc?)$/u.test(f));
  const solid = declared['@solidjs/vite-plugin'] || declared['solid-js'];
  const config = files.some(f => /^(?:vite|vitest)\.config\.[cm]?[jt]s$/u.test(f));
  if (workers && solid && !config) throw Error('Select the package owning the Workers or Solid checks');
  const pins = await defaults(solid ? '@solidjs/vite-plugin' : 'vitest');
  const required = ['vitest'];
  if (workers) required.push('@cloudflare/vitest-plugin', 'wrangler');
  if (solid) required.push('@solidjs/vite-plugin', 'jsdom');
  for (const name of required) {
    if (declared[name]) continue;
    declare(manifest, lock, name, pins);
    edits['package.json'] = encode(manifest);
    edits['package-lock.json'] = encode(lock);
  }
  if (!config && (workers || solid)) {
    const wrangler = files.find(f => /^wrangler\.(?:toml|jsonc?)$/u.test(f));
    const options = wrangler ? `{ wrangler: { configPath: './${wrangler}' } }` : '{}';
    edits['vitest.config.mjs'] = workers
      ? `import { cloudflareTest } from '@cloudflare/vitest-plugin';\nexport default { plugins: [cloudflareTest(${options})] };\n`
      : "import solid from '@solidjs/vite-plugin';\nexport default { plugins: [solid()], test: { environment: 'jsdom' }, resolve: { conditions: ['development', 'browser'] } };\n";
  }
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function packagePlan(directory, mode, files, edits) {
  const manifest = JSON.parse(files['package.json'] ?? '{}');
  if (!object(manifest) || ['devDependencies', 'dependencies', 'optionalDependencies', 'peerDependencies']
    .some(field => Object.hasOwn(manifest, field) && !object(manifest[field]))) throw Error('Invalid npm manifest');
  const declared = { ...manifest.devDependencies, ...manifest.dependencies };
  const lock = files['package-lock.json'] === undefined
    ? { name: manifest.name, version: manifest.version, lockfileVersion: 3, requires: true,
      packages: { '': { name: manifest.name, version: manifest.version } } } : JSON.parse(files['package-lock.json']);
  const local = single.get(mode);
  if (local && !files['package-lock.json']) {
    // A compatible installation is usable offline. Never turn its version into
    // a download pin or evaluate its entry point while checking availability.
    const path = `node_modules/${local}/package.json`;
    if (await realpath(join(directory, path)).catch(optional) === join(directory, path)) {
      const existing = JSON.parse(await input(directory, path));
      if (existing.name === local && matchesPin({ version: existing.version }, declared[local] ?? '*')) return { roots: [], lock };
    }
  }
  if (local && !Object.hasOwn(declared, local)) {
    if (mode === 'eslint') throw Error('ESLint requires a declared project dependency and lock');
    return { roots: [local], lock: await defaults(local) };
  }
  if (mode === 'vitest' && !files['package.json']) return { roots: ['vitest', 'typebox'], lock: await defaults('vitest') };
  if (lock?.lockfileVersion !== 3 || !object(lock.packages) || !object(lock.packages[''])) throw Error('A matching npm v3 lock is required');
  const locked = { ...lock.packages[''].devDependencies, ...lock.packages[''].dependencies };
  for (const [name, spec] of Object.entries(declared)) {
    if (spec !== locked[name] || !matchesPin(lock.packages[`node_modules/${name}`], spec)) throw Error('Missing or inconsistent project lock; resolve in CI');
  }
  if (local) return { roots: [local], lock };
  if (mode === 'vitest') {
    if (!files['package-lock.json'] && (manifest.peerDependencies || manifest.optionalDependencies)) {
      throw Error('Resolve existing optional or peer dependencies in the project lock first');
    }
    if (!files['package-lock.json'] && (manifest.workspaces || manifest.packageManager && !manifest.packageManager.startsWith('npm@')
      || (await readdir(directory)).some(f => ['bun.lock', 'bun.lockb', 'pnpm-lock.yaml', 'yarn.lock'].includes(f)))) {
      throw Error('Do not introduce a second package manager; use project CI');
    }
    await testSetup(directory, manifest, lock, declared, edits);
  }
  return { roots: [...new Set([...(mode === 'vitest' ? ['vitest'] : []), ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}).filter(name => testLibraries.test(name))])], lock };
}

async function inspect(directory, mode) {
  if (!single.has(mode) && !['shellcheck', 'actionlint', 'node-test', 'vitest'].includes(mode)) throw Error('Unsupported check mode');
  directory = await realpath(directory);
  const files = await inputs(directory, mode);
  const edits = {};
  const pin = ['shellcheck', 'actionlint'].includes(mode) ? await nativeTool(mode) : undefined;
  const { roots, lock } = pin ? { roots: [] } : await packagePlan(directory, mode, files, edits);
  const entries = pin ? new Map() : selectPackages(lock, roots);
  const tools = pin ? [`${mode}@${pin.version}`] : roots.map(name => `${name}@${entries.get(`node_modules/${name}`).version}`);
  let installed = !pin;
  for (const name of roots) {
    const path = join(directory, 'node_modules', name, 'package.json');
    if (await realpath(path).catch(optional) !== path) { installed = false; break; }
    const manifest = JSON.parse(await input(directory, `node_modules/${name}/package.json`));
    const entry = entries.get(`node_modules/${name}`);
    if (manifest.name !== (entry.name ?? name) || manifest.version !== entry.version) { installed = false; break; }
  }
  const ready = !Object.keys(edits).length && (installed || Boolean(await findPrepared(directory, mode)));
  const peakMiB = ready ? 0 : pin ? 40 : diskBudget(entries);
  const disk = await statfs('/tmp');
  const freeMiB = Math.floor(disk.bsize * disk.bavail / 1024 ** 2);
  if (!ready && (peakMiB > freeMiB || disk.ffree < entries.size * 16)) throw Error(`Insufficient disk space: ${peakMiB} MiB required, ${freeMiB} MiB free or too few inodes`);
  const id = hash([directory, mode, files, edits, pin, [...entries], peakMiB]);
  return { files, edits, entries, pin, plan: { directory, mode, id, ready, tools, edits: Object.keys(edits), peakMiB, freeMiB } };
}

export async function planChecks(directory, mode) {
  return (await inspect(directory, mode)).plan;
}

// Stage all content first. On error roll back only our own unchanged writes.
async function apply(directory, files, edits) {
  const written = [];
  try {
    for (const [name, value] of Object.entries(edits)) {
      const path = join(directory, name);
      if (await input(directory, name) !== files[name]) throw Error('Project changed during setup');
      if (files[name] === undefined) await writeFile(path, value, { flag: 'wx' });
      else {
        const temp = `${path}.${randomUUID()}.tmp`;
        await writeFile(temp, value, { flag: 'wx', mode: 0o600 });
        try {
          await chmod(temp, (await lstat(path)).mode & 0o777);
          if (await input(directory, name) !== files[name]) throw Error('Project changed during setup');
          await rename(temp, path);
        } finally { await rm(temp, { force: true }); }
      }
      written.push(name);
    }
  } catch (error) {
    for (const name of written.reverse()) {
      if (await input(directory, name) !== edits[name]) continue;
      if (files[name] === undefined) await rm(join(directory, name));
      else await writeFile(join(directory, name), files[name]);
    }
    throw error;
  }
}

export async function prepareChecks(approved, signal, fetchArchive = download) {
  const deadline = AbortSignal.timeout(180_000);
  signal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  signal.throwIfAborted();
  const { directory, mode, id } = approved;
  const { plan, entries, files, edits, pin } = await inspect(directory, mode);
  if (plan.id !== id || plan.ready) throw Error('Plan changed; check the current requirements');
  await sessionDirectory(cache, true);
  const stage = await mkdtemp(join(cache, 'partial-'));
  try {
    if (pin) await unpackNative(stage, mode, pin, signal, fetchArchive);
    else await unpackPackages(stage, entries, plan.peakMiB, signal, fetchArchive);
    if ((await planChecks(directory, mode)).id !== id) throw Error('Project changed during download');
    signal.throwIfAborted();
    const final = { ...files };
    for (const name of ['package.json', 'package-lock.json']) if (edits[name]) final[name] = edits[name];
    const destination = prefix(directory, mode, final);
    await rename(stage, destination);
    try { await apply(directory, files, edits); }
    catch (error) { await rm(destination, { recursive: true, force: true }); throw error; }
    return destination;
  } finally { await rm(stage, { recursive: true, force: true }); }
}
