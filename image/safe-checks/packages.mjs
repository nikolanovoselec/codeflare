// Read lock metadata, not npm configuration or executable project files. Use
// the same pinned tar and semver libraries npm uses, without invoking npm.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { chmod, mkdir, readFile, realpath, symlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';

const npm = createRequire(resolve(dirname(process.execPath), '../lib/node_modules/npm/package.json'));
const { satisfies } = npm('semver');
const tar = npm('tar');
const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/iu;
const version = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/u;
const MiB = 1024 ** 2;

function compatible(name, entry) {
  // Some releases don't mark their libc variant in package-lock.json.
  return (!entry.os || entry.os.includes('linux')) && (!entry.cpu || entry.cpu.includes('x64'))
    && (!entry.libc || entry.libc.includes('glibc')) && !/linux.*musl/u.test(name);
}

function validate(name, entry) {
  const actual = entry.name ?? name;
  if (!packageName.test(actual) || !version.test(entry.version) || entry.link
    || !/^sha512-[A-Za-z0-9+/]{86}==$/u.test(entry.integrity)
    || entry.resolved !== `https://registry.npmjs.org/${actual}/-/${actual.split('/').at(-1)}-${entry.version}.tgz`) {
    throw Error(`Expected an integrity-pinned public npm tarball for ${name}`);
  }
}

// Follow the physical paths in the lock, including nested versions and required
// peers. Never interpret a lock key as a filesystem path supplied by a project.
export function selectPackages(lock, roots, allPlatforms = false, onEdge) {
  const entries = new Map();
  function include(parent, name, optional = false) {
    if (!packageName.test(name) || name === 'node_modules') throw Error('Invalid npm dependency name');
    let path;
    const nearer = [];
    for (let base = parent; ; base = base.replace(/(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+$/u, '')) {
      path = `${base && base + '/'}node_modules/${name}`;
      if (Object.hasOwn(lock.packages, path)) break;
      nearer.push(path);
      if (!base) {
        if (optional) return;
        throw Error(`No locked package for ${name}; update the project lock in CI`);
      }
    }
    const entry = lock.packages[path];
    if (!allPlatforms && !compatible(name, entry)) {
      if (optional) return;
      throw Error(`Unsupported platform for ${name}`);
    }
    onEdge?.({ parent, path, name, nearer });
    if (entries.has(path)) return;
    validate(name, entry);
    entries.set(path, entry);
    if (entries.size > 2000 || path.length > 1024) throw Error('Dependency set exceeds the local check limit; use CI');
    for (const dep of Object.keys(entry.dependencies ?? {})) include(path, dep, Object.hasOwn(entry.optionalDependencies ?? {}, dep));
    for (const dep of Object.keys(entry.optionalDependencies ?? {})) include(path, dep, true);
    for (const dep of Object.keys(entry.peerDependencies ?? {})) {
      if (!entry.peerDependenciesMeta?.[dep]?.optional) include(path, dep);
    }
  }
  for (const name of roots) include('', name);
  return entries;
}

export function matchesPin(entry, spec) {
  if (!entry || typeof spec !== 'string') return false;
  // npm records a different package identity only for an explicit alias.
  if (entry.name && !spec.startsWith(`npm:${entry.name}@`)) return false;
  const range = entry.name ? spec.slice(entry.name.length + 5) : spec;
  return Boolean(range.trim()) && satisfies(entry.version, range);
}

// Conservative allocation budget, inclusive of block rounding and temporary
// overhead. Enforced again at extraction; no unbounded cache or second tree.
export function diskBudget(entries) {
  let mib = 8;
  for (const path of entries.keys()) {
    const name = path.split('node_modules/').at(-1);
    if (name.startsWith('@cloudflare/workerd-')) mib += 180;
    else if (name.startsWith('@biomejs/cli-')) mib += 104;
    else if (name.startsWith('@oxlint/binding-')) mib += 80;
    else if (/linux|^typescript$|^wrangler$/u.test(name)) mib += 32;
    else if (['prettier', 'esbuild', 'vitest', 'vite', 'miniflare', '@cloudflare/vitest-plugin', 'typebox'].includes(name)) mib += 16;
    else mib += 1;
  }
  return mib;
}

export async function download(url, signal) {
  let response = await fetch(url, { signal, redirect: 'manual', credentials: 'omit' });
  if (url.startsWith('https://github.com/') && response.status === 302) {
    const asset = new URL(response.headers.get('location'));
    if (!['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'].includes(asset.origin)) {
      throw Error('Unexpected release asset redirect');
    }
    response = await fetch(asset, { signal, redirect: 'error', credentials: 'omit' });
  }
  if (response.status !== 200 || !response.body) throw Error(`Check dependency download failed (${response.status})`);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 96 * MiB) throw Error('Check dependency archive exceeds the download limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

// Some npm archives contain both package/./dist/file and package/dist/file.
// Admit just the redundant dot immediately below the root. Extract once and
// check the duplicate payloads without buffering files or allowing overwrites.
function archivePath(name) {
  return name.replace(/^([^/]+)\/\.\//u, '$1/').replace(/\/$/u, '');
}

async function verifyDuplicates(bytes, duplicates, signal) {
  const digests = new Map();
  let conflict = false;
  const stream = tar.t({ strict: true, filter: name => duplicates.has(archivePath(name)), onReadEntry(item) {
    const key = archivePath(item.path);
    const hash = createHash('sha256');
    item.on('data', chunk => hash.update(chunk));
    item.on('end', () => {
      const digest = `${item.type}:${item.mode}:${hash.digest('hex')}`;
      if (digests.has(key) && digests.get(key) !== digest) conflict = true;
      digests.set(key, digest);
    });
  } });
  await pipeline(Readable.from([bytes]), stream, { signal });
  if (conflict || digests.size !== duplicates.size) throw Error('Conflicting dependency archive entries');
}

export async function unpackPackages(stage, entries, peakMiB, signal, fetchArchive) {
  let remaining = peakMiB * MiB;
  const queue = entries.entries();
  // A tarball cannot populate a nested package. Only lock-selected packages
  // may create node_modules, and only the named analyzer gets a launcher.
  async function worker() {
    for (const [path, entry] of queue) {
      signal.throwIfAborted();
      const bytes = await fetchArchive(entry.resolved, signal);
      if (`sha512-${createHash('sha512').update(bytes).digest('base64')}` !== entry.integrity) throw Error('Package integrity mismatch');
      const target = join(stage, path);
      await mkdir(target, { recursive: true });
      const name = path.split('node_modules/').at(-1);
      const actual = entry.name ?? name;
      // DefinitelyTyped also publishes older lines under e.g. 'node v25.9'.
      // Accept only the pinned package's own name and exact major.minor.
      const roots = new Set(['package']);
      if (actual.startsWith('@types/')) {
        const leaf = actual.slice('@types/'.length);
        roots.add(leaf);
        roots.add(`${leaf} v${entry.version.split('.', 2).join('.')}`);
      }
      let root, invalid = false;
      const seen = new Set(), duplicates = new Set();
      const stream = tar.x({ cwd: target, strip: 1, strict: true, noChmod: true, preserveOwner: false,
        filter(name, item) {
          const key = archivePath(name);
          const parts = key.split('/');
          remaining -= 4096 + Math.ceil(item.size / 4096) * 4096;
          root ??= parts[0];
          if (remaining < 0 || !['File', 'Directory', 'OldFile'].includes(item.type)
            || !roots.has(root) || parts[0] !== root || (parts.length === 1 && item.type !== 'Directory')
            || name.includes('\\') || parts.some(p => ['', '.', '..', 'node_modules'].includes(p))) invalid = true;
          if (invalid) return false;
          if (seen.has(key)) {
            duplicates.add(key);
            return false;
          }
          seen.add(key);
          item.path = key;
          return true;
        },
      });
      await pipeline(Readable.from([bytes]), stream, { signal });
      if (invalid) throw Error(`Unsafe or oversized dependency archive for ${actual}`);
      if (duplicates.size) await verifyDuplicates(bytes, duplicates, signal);
      const manifest = JSON.parse(await readFile(join(target, 'package.json'), 'utf8'));
      if (manifest.name !== actual || manifest.version !== entry.version) throw Error('Archive does not match the approved package');
      if (path !== `node_modules/${name}`) continue;
      const tool = name === '@biomejs/biome' ? 'biome' : name;
      if (!['oxlint', 'biome', 'eslint', 'prettier'].includes(tool)) continue;
      const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[tool];
      const executable = resolve(target, bin);
      if (!executable.startsWith(target + '/') || await realpath(executable) !== executable) throw Error('Invalid analyzer executable');
      await chmod(executable, 0o755);
      await mkdir(join(stage, 'node_modules/.bin'), { recursive: true });
      await symlink(`../${name}/${bin}`, join(stage, 'node_modules/.bin', tool));
    }
  }
  const results = await Promise.allSettled(Array.from({ length: Math.min(4, entries.size) }, worker));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
}
