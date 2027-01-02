// Image-owned setup, separate from the bounded wrapper. There is deliberately
// no install CLI, command string, project script, registry or path override.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, rmdir, statfs, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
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

async function input(dir, name, raw = false) {
  const path = join(dir, name);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(optional);
  if (!file) return;
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 8 * 1024 ** 2 || await realpath(`/proc/self/fd/${file.fd}`) !== path) throw Error(`Invalid ${name}`);
    const bytes = Buffer.alloc(info.size + 1);
    if ((await file.read(bytes)).bytesRead !== info.size) throw Error(`Changed ${name}`);
    return raw ? bytes.subarray(0, info.size) : bytes.toString('utf8', 0, info.size);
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
  const files = await inputs(directory, mode);
  const path = prefix(directory, mode, files);
  if (!await sessionDirectory(path)) return;
  if (mode === 'node-test' || mode === 'vitest') {
    // The manifest and lock key cannot detect a missing or replaced local
    // dependency. Validate the same physical graph, without planning edits.
    const standalone = mode === 'vitest' && !files['package.json'];
    const lock = standalone ? await defaults('vitest') : JSON.parse(files['package-lock.json']);
    const roots = standalone ? ['vitest', 'typebox'] : testRoots(mode, JSON.parse(files['package.json']));
    const { entries } = await projectPackages(directory, mode, roots, lock);
    await checkPrepared(path, entries);
  }
  return path;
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

function addPin(lock, name, pins, development) {
  // Preserve all platform variants in the repository lock. Only Linux/glibc
  // packages will be provisioned. Don't rewrite an existing dependency graph.
  for (const [path, entry] of selectPackages(pins, [name], true)) {
    const existing = lock.packages[path];
    if (existing && existing.integrity !== entry.integrity) throw Error(`Resolve conflicting ${name} lock versions in CI`);
    if (!existing) lock.packages[path] = { ...entry, dev: development || undefined };
  }
}

async function testSetup(files, manifest, lock, declared, edits, missingLock, wrangler) {
  const workers = declared['@cloudflare/vitest-plugin'] || wrangler;
  const solid = declared['@solidjs/vite-plugin'] || declared['solid-js'];
  const config = files.some(f => /^(?:vite|vitest)\.config\.[cm]?[jt]s$/u.test(f));
  if (workers && solid && !config) throw Error('Select the package owning the Workers or Solid checks');
  const pins = await defaults(solid ? '@solidjs/vite-plugin' : 'vitest');
  if (missingLock) {
    // Reconstruct only from reviewed pins, never from an installed version or
    // a registry range lookup. Runtime dependencies win for shared packages.
    for (const field of ['dependencies', 'devDependencies']) {
      if (!manifest[field]) continue;
      for (const [name, spec] of Object.entries(manifest[field])) {
        if (!matchesPin(pins.packages[`node_modules/${name}`], spec)) throw Error(`No compatible reviewed pin for ${name}; resolve in CI`);
        addPin(lock, name, pins, field === 'devDependencies');
      }
      lock.packages[''][field] = manifest[field];
    }
  }
  const required = ['vitest'];
  if (workers) required.push('@cloudflare/vitest-plugin', 'wrangler');
  if (solid) required.push('@solidjs/vite-plugin', 'jsdom');
  for (const name of required) {
    if (Object.hasOwn(declared, name)) continue;
    addPin(lock, name, pins, true);
    manifest.devDependencies = { ...manifest.devDependencies, [name]: pins.packages[`node_modules/${name}`].version };
    lock.packages[''].devDependencies = manifest.devDependencies;
    edits['package.json'] = encode(manifest);
  }
  if (missingLock || edits['package.json']) edits['package-lock.json'] = encode(lock);
  if (!config && (workers || solid)) {
    const options = wrangler ? `{ wrangler: { configPath: './${wrangler}' } }` : '{}';
    edits['vitest.config.mjs'] = workers
      ? `import { cloudflareTest } from '@cloudflare/vitest-plugin';\nexport default { plugins: [cloudflareTest(${options})] };\n`
      : "import solid from '@solidjs/vite-plugin';\nexport default { plugins: [solid()], test: { environment: 'jsdom', server: { deps: { inline: ['@solidjs/testing-library'] } } }, resolve: { conditions: ['development', 'browser'] } };\n";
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
  const missingLock = files['package-lock.json'] === undefined;
  const lock = missingLock
    ? { name: manifest.name, version: manifest.version, lockfileVersion: 3, requires: true,
      packages: { '': { name: manifest.name, version: manifest.version } } } : JSON.parse(files['package-lock.json']);
  const local = single.get(mode);
  if (local && missingLock) {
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
  if (lock?.lockfileVersion !== 3 || !object(lock.packages) || !object(lock.packages[''])) throw Error('A matching npm v3 lock is required');
  if (!missingLock || mode !== 'vitest') {
    const locked = { ...lock.packages[''].devDependencies, ...lock.packages[''].dependencies };
    for (const [name, spec] of Object.entries(declared)) {
      if (spec !== locked[name] || !matchesPin(lock.packages[`node_modules/${name}`], spec)) throw Error('Missing or inconsistent project lock; resolve in CI');
    }
  }
  if (local) return { roots: [local], lock };
  if (mode === 'vitest') {
    const names = await readdir(directory);
    const wrangler = names.find(f => /^wrangler\.(?:toml|jsonc?)$/u.test(f));
    if (!files['package.json'] && !wrangler) return { roots: ['vitest', 'typebox'], lock: await defaults('vitest') };
    if (missingLock && (manifest.peerDependencies || manifest.optionalDependencies)) {
      throw Error('Resolve existing optional or peer dependencies in the project lock first');
    }
    if (missingLock && (manifest.workspaces || manifest.packageManager && !manifest.packageManager.startsWith('npm@')
      || names.some(f => ['bun.lock', 'bun.lockb', 'pnpm-lock.yaml', 'yarn.lock', 'npm-shrinkwrap.json', 'package-lock.json'].includes(f)))) {
      throw Error('Do not introduce a second package manager; use project CI');
    }
    await testSetup(names, manifest, lock, declared, edits, missingLock, wrangler);
  }
  return { roots: testRoots(mode, manifest), lock };
}

function testRoots(mode, manifest) {
  // Workers can import the Cloudflare Agents SDK in a Durable Object even
  // when the bundler supplies it from devDependencies. Never add it implicitly.
  const worker = mode === 'vitest' && (manifest.devDependencies?.['@cloudflare/vitest-plugin'] || manifest.dependencies?.['@cloudflare/vitest-plugin']);
  return [...new Set([...(mode === 'vitest' ? ['vitest'] : []), ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}).filter(name => testLibraries.test(name) || (worker && name === 'agents'))])];
}

// Use only the hoists the wrapper can select. A package that would shadow
// preparation with an incompatible copy is a conflict, not a missing tool.
async function projectPackages(directory, mode, roots, lock) {
  const edges = [];
  const entries = selectPackages(lock, roots, false, edge => edges.push(edge));
  if (!entries.size) return { entries, tools: [] };
  const locations = [directory];
  for (let dir = directory; ; dir = dirname(dir)) {
    if (await lstat(join(dir, '.git')).catch(optional)) break;
    if (dirname(dir) === dir) { locations.length = 1; break; }
    locations.push(dirname(dir));
  }
  const provided = new Map();
  const analyzer = single.has(mode) && !['yaml', 'ts-syntax'].includes(mode);
  for (const dir of locations) {
    const modules = join(dir, 'node_modules');
    if (!await lstat(modules).catch(optional)) continue;
    if (await realpath(modules) !== modules) throw Error('Unsafe project dependencies');
    for (const [path, entry] of entries) {
      if (provided.has(path)) continue;
      const nested = path.lastIndexOf('/node_modules/');
      if (nested !== -1 && provided.get(path.slice(0, nested)) !== dir) continue;
      const name = path.split('node_modules/').at(-1);
      if (single.has(mode) && name !== single.get(mode)) continue;
      if (name === 'vitest' && dir !== directory && !lock.packages[''].devDependencies?.vitest && !lock.packages[''].dependencies?.vitest) continue;
      const installed = await lstat(join(dir, path)).catch(optional);
      const bin = analyzer && await lstat(join(modules, '.bin', mode)).catch(optional);
      if (!installed && !bin) continue;
      const raw = installed?.isDirectory() && await input(dir, `${path}/package.json`);
      const pkg = raw && JSON.parse(raw);
      if (!pkg || pkg.name !== (entry.name ?? name) || pkg.version !== entry.version || (analyzer && !bin)) {
        throw Error(`Conflicting project installation of ${name}; resolve in CI`);
      }
      provided.set(path, dir);
    }
  }
  // Standalone parsers and analyzers do not use the test import hook.
  if (single.has(mode) && provided.size) return { entries: new Map(), provided, tools: [] };
  for (const path of provided.keys()) entries.delete(path);

  // Disclose missing roots and each missing dependency reached directly from
  // an installed package. The disk budget includes their entire missing tree.
  const tools = new Set();
  for (const { parent, path, name, nearer } of edges) {
    const dir = provided.get(parent);
    if (parent && !dir) {
      if (single.has(mode) || !parent.includes('/node_modules/')) continue;
      // A prepared child can import project siblings at each enclosing package.
      // Skip its own private dependencies and the already checked root hoist.
      for (const sibling of [...nearer, path].slice(1)) {
        if (!sibling.includes('/node_modules/')) break;
        for (const base of locations) {
          if (provided.get(sibling) === base) break;
          if (await lstat(join(base, sibling)).catch(optional)) throw Error(`Conflicting project sibling of ${name}`);
        }
      }
      continue;
    }
    if (dir) {
      // A closer, untracked nested copy would shadow the selected lock path.
      for (const candidate of nearer) {
        if (await lstat(join(dir, candidate)).catch(optional)) throw Error(`Conflicting nested installation of ${name}`);
      }
      if (provided.has(path) && locations.indexOf(provided.get(path)) < locations.indexOf(dir)) {
        throw Error(`Project installation of ${name} is not visible to its importer`);
      }
    }
    if (entries.has(path)) tools.add(`${name}@${entries.get(path).version}`);
  }
  return { entries, provided, tools: [...tools] };
}

async function checkPrepared(destination, entries) {
  for (const [path, entry] of entries) {
    const raw = await input(destination, `${path}/package.json`);
    const pkg = raw && JSON.parse(raw);
    if (pkg?.name !== (entry.name ?? path.split('node_modules/').at(-1)) || pkg.version !== entry.version) {
      throw Error('Project installation changed or preparation incomplete; resolve in CI');
    }
  }
}

async function inspect(directory, mode) {
  if (!single.has(mode) && !['shellcheck', 'actionlint', 'node-test', 'vitest'].includes(mode)) throw Error('Unsupported check mode');
  directory = await realpath(directory);
  const files = await inputs(directory, mode);
  const edits = {};
  const pin = ['shellcheck', 'actionlint'].includes(mode) ? await nativeTool(mode) : undefined;
  const { roots, lock } = pin ? { roots: [] } : await packagePlan(directory, mode, files, edits);
  const { entries, provided, tools: missing } = pin ? { entries: new Map(), tools: [`${mode}@${pin.version}`] }
    : await projectPackages(directory, mode, roots, lock);
  const final = { ...files };
  for (const name of ['package.json', 'package-lock.json']) if (edits[name]) final[name] = edits[name];
  const destination = prefix(directory, mode, final);
  const prepared = await sessionDirectory(cache) && await sessionDirectory(destination);
  if (prepared) {
    await checkPrepared(destination, entries);
    entries.clear();
  }
  const tools = prepared ? [] : missing;
  const ready = !Object.keys(edits).length && !tools.length;
  const peakMiB = !tools.length ? 0 : pin ? 40 : diskBudget(entries);
  const disk = await statfs('/tmp');
  const freeMiB = Math.floor(disk.bsize * disk.bavail / 1024 ** 2);
  if (!ready && (peakMiB > freeMiB || disk.ffree < entries.size * 16)) throw Error(`Insufficient disk space: ${peakMiB} MiB required, ${freeMiB} MiB free or too few inodes`);
  const id = hash([directory, mode, files, edits, pin, [...entries], provided && [...provided], prepared, peakMiB]);
  return { files, edits, entries, pin, prepared, destination,
    plan: { directory, mode, id, ready, tools, edits: Object.keys(edits), peakMiB, freeMiB } };
}

export async function planChecks(directory, mode) {
  return (await inspect(directory, mode)).plan;
}

// A private hard link pins each published inode through writer close. Never
// infer ownership from a filename and matching text, or reuse a closed handle.
async function ownsEdit(identity, path, value, links = 1n) {
  const matches = async () => {
    const current = await lstat(path, { bigint: true }).catch(optional);
    // Linking and renaming change ctime, not the last content write (mtime).
    return current?.isFile() && current.dev === identity.dev && current.ino === identity.ino
      && current.mtimeNs === identity.mtimeNs && current.nlink === links && current.size === BigInt(value.length);
  };
  if (!await matches()) return false;
  const contents = await input(dirname(path), basename(path), true);
  // An editor can save identical bytes while the read is in flight.
  return contents?.equals(value) && matches();
}

async function restore(saved, path) {
  // An editor may already have saved again. Never truncate or rename over it.
  try {
    await link(saved, path);
    await unlink(saved);
  } catch (cause) {
    throw Error(`File retained at ${saved}: ${cause.message}`, { cause });
  }
}

async function undoEdit(edit) {
  const { identity, path, staged, value } = edit;
  if (edit.published) {
    if (!await ownsEdit(identity, path, value, 2n)) return;
    // There is no conditional unlink. Check the entry actually displaced.
    const moved = `${staged}.rollback`;
    try { await rename(path, moved); }
    catch (error) { return optional(error); }
    try {
      if (!await ownsEdit(identity, moved, value, 2n)) return restore(moved, path);
      await unlink(moved);
    } catch (cause) { throw Error(`File retained at ${moved}: ${cause.message}`, { cause }); }
  }
  if (!edit.saved) return;
  // A concurrent save won publication. Only discard a verified, unchanged
  // original; a different displaced entry must be restored or reported.
  if (edit.verified && await lstat(path).catch(optional)) return;
  const saved = edit.saved;
  edit.saved = undefined;
  await restore(saved, path);
}

async function apply(directory, files, edits, signal) {
  signal.throwIfAborted();
  if (!Object.keys(edits).length) return;
  const work = await mkdtemp(join(directory, '.check-setup-'));
  const changes = Object.entries(edits).map(([name, value]) => ({
    path: join(directory, name), staged: join(work, name), value: Buffer.from(value),
    original: files[name] === undefined ? undefined : Buffer.from(files[name]),
  }));
  const handles = [], failures = [];
  try {
    // Pin every destination before the first write. A lock can be replaced
    // while the preceding manifest is still being staged.
    for (const edit of changes) {
      if (!edit.original) continue;
      const source = await open(edit.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      handles.push(source);
      edit.prior = await source.stat({ bigint: true });
      if (!await ownsEdit(edit.prior, edit.path, edit.original)) throw Error('Project changed during setup');
    }
    for (const edit of changes) {
      signal.throwIfAborted();
      const { path, staged, value, prior, original } = edit;
      const file = await open(staged, 'wx+', prior ? 0o600 : 0o666);
      handles.push(file);
      try { await writeFile(file, value); }
      catch (cause) { failures.push(cause); }
      // Snapshot the descriptor after writing, before exposing the file. If
      // the probe fails, leave the unverified entry and keep any write error first.
      try { edit.identity = await file.stat({ bigint: true }); }
      catch (cause) { throw Error(`Cannot verify file retained at ${staged}: ${cause.message}`, { cause }); }
      if (failures.length) {
        edit.value = value.subarray(0, Number(edit.identity.size));
        break;
      }
      signal.throwIfAborted();
      if (!await ownsEdit(edit.identity, staged, value)) throw Error('Project changed during setup');
      if (prior) {
        await file.chmod(Number(prior.mode & 0o777n));
        if (!await ownsEdit(prior, path, original)) throw Error('Project changed during setup');
        signal.throwIfAborted();
        const saved = `${staged}.original`;
        await rename(path, saved);
        edit.saved = saved;
        if (!await ownsEdit(prior, saved, original)) throw Error('Project changed during setup');
        edit.verified = true;
      }
      signal.throwIfAborted();
      await link(staged, path);
      edit.published = true;
      signal.throwIfAborted();
    }
  } catch (cause) { failures.push(cause); }

  // Finish all writers before committing any edit. A delayed write failure
  // still needs the originals, and must not hide an earlier cancellation.
  for (const file of handles) {
    try { await file.close(); }
    catch (cause) { failures.push(cause); }
  }
  if (!failures.length) {
    try {
      for (const edit of changes) {
        if (!await ownsEdit(edit.identity, edit.path, edit.value, 2n)
          || (edit.saved && !await ownsEdit(edit.prior, edit.saved, edit.original))) throw Error('Project changed during setup');
      }
      signal.throwIfAborted();
    } catch (cause) { failures.push(cause); }
  }
  // Commit only after every close, ownership check and cancellation check.
  // Removing private links below can discard the last rollback material.
  const committed = failures.length === 0;
  for (const edit of changes.reverse()) {
    if (!edit.identity) continue;
    try {
      if (!committed) await undoEdit(edit);
      if (edit.saved) {
        if (!await ownsEdit(edit.prior, edit.saved, edit.original)) throw Error('Original changed');
        await unlink(edit.saved);
      }
    } catch (cause) {
      const recovery = edit.saved ? `; original retained at ${edit.saved}` : '';
      failures.push(new Error(`${edit.path}: ${cause.message}${recovery}`, { cause }));
    }
    try {
      const current = await lstat(edit.staged, { bigint: true }).catch(optional);
      if (!current) continue;
      const pinned = current.dev === edit.identity.dev && current.ino === edit.identity.ino;
      // An editor can still write through an open descriptor after rollback
      // removes the public name. The private link may now be its only copy.
      if (pinned && (current.nlink > 1n || await ownsEdit(edit.identity, edit.staged, edit.value))) {
        await unlink(edit.staged);
      } else failures.push(Error(`File retained at ${edit.staged}`));
    } catch (cause) { failures.push(Error(`Cannot clean up ${edit.staged}: ${cause.message}`, { cause })); }
  }
  try { await rmdir(work); }
  catch (cause) { if (committed || cause.code !== 'ENOTEMPTY') failures.push(cause); }
  if (committed) {
    // Do not reject and remove the tools after their project edits committed.
    if (failures.length) console.warn(`[safe-checks] Setup completed, but cleanup was incomplete. Inspect ${basename(work)} in the project directory.`);
    return;
  }
  if (failures.length === 1) throw failures[0];
  const details = failures.map(e => e?.message ?? String(e)).join('; ');
  throw new AggregateError(failures, `Setup failed: ${details}`, { cause: failures[0] });
}

export async function prepareChecks(approved, signal, fetchArchive = download) {
  const deadline = AbortSignal.timeout(180_000);
  signal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  signal.throwIfAborted();
  const { directory, mode, id } = approved;
  const { plan, entries, files, edits, pin, prepared, destination } = await inspect(directory, mode);
  if (plan.id !== id || plan.ready) throw Error('Plan changed; check the current requirements');
  signal.throwIfAborted();
  if (!plan.tools.length) {
    await apply(directory, files, edits, signal);
    return prepared ? destination : undefined;
  }
  await sessionDirectory(cache, true);
  const stage = await mkdtemp(join(cache, 'partial-'));
  let owned = stage;
  try {
    if (pin) await unpackNative(stage, mode, pin, signal, fetchArchive);
    else await unpackPackages(stage, entries, plan.peakMiB, signal, fetchArchive);
    if ((await planChecks(directory, mode)).id !== id) throw Error('Project changed during download');
    signal.throwIfAborted();
    await rename(stage, destination);
    owned = destination;
    await apply(directory, files, edits, signal);
    return destination;
  } catch (error) {
    try { await rm(owned, { recursive: true, force: true }); }
    catch (cleanup) {
      throw new AggregateError([error, cleanup], `${error?.message ?? error}; ${cleanup.message}`, { cause: error });
    }
    throw error;
  }
}
