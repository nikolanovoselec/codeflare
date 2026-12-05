import { createHash, randomUUID } from 'node:crypto';
import { chownSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';

const [operation, home, runtime, legacy] = process.argv.slice(2);
const agent = join(home, '.pi/agent');
const live = join(agent, 'settings.json');
const projected = join(agent, 'settings.sync.json');
const checkpoint = join(runtime, 'pi-settings-sync.sha256');
const maxSettingsBytes = 4 * 1024 * 1024;
const managedKeys = ['smartCompact', 'semanticCompact'];

function read(path, max = maxSettingsBytes) {
  let fd;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > max) throw new Error('invalid settings file');
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

function write(path, text) {
  if (Buffer.byteLength(text) > maxSettingsBytes) throw new Error('oversized settings');
  const temp = join(dirname(path), `.pi-settings-sync-${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, text, { mode: 0o600, flag: 'wx' });
    if (path === live && process.getuid() === 0) {
      const { uid, gid } = lstatSync(dirname(live));
      chownSync(temp, uid, gid);
    }
    renameSync(temp, path);
  } finally { remove(temp); }
}

function remove(path) {
  try { unlinkSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function parse(text) {
  const data = JSON.parse(text);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('invalid settings');
  return data;
}

function preferences(settings) {
  return Object.fromEntries(Object.entries(settings).filter(([key]) => !managedKeys.includes(key)));
}

const encode = settings => `${JSON.stringify(settings, null, 2)}\n`;
const digest = text => createHash('sha256').update(text ?? '').digest('hex');

async function acquireSettingsLock() {
  // Resolve from the pinned SDK, just as its settings manager does.
  const sdk = 'node_modules/@earendil-works/pi-coding-agent/package.json';
  const repoSdk = new URL(`../preseed/agents/pi/${sdk}`, import.meta.url);
  const { lock } = createRequire(existsSync(repoSdk) ? repoSdk : `/opt/codeflare/pi-agent/npm/${sdk}`)('proper-lockfile');
  return lock(live, { realpath: false, retries: { retries: 2, minTimeout: 50, maxTimeout: 50 } });
}

async function syncSettings() {
  if (!isAbsolute(home) || !isAbsolute(runtime)) throw new Error('invalid settings directories');
  for (const path of [home, join(home, '.pi'), agent]) {
    try { if (!lstatSync(path).isDirectory()) throw new Error('invalid settings directory'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  mkdirSync(agent, { recursive: true, mode: 0o700 });
  const unlock = await acquireSettingsLock();
  try {
    let current = read(live);
    let settings = current === undefined ? {} : parse(current);
    const replaceLive = next => {
      const text = encode(next);
      if (current !== read(live)) throw new Error('settings changed while syncing');
      if (current !== text) write(live, text);
      current = text;
      settings = next;
    };
    if (operation === 'stage' || operation === 'apply') {
      // A pending checkpoint survives a busy lock or a failed apply. A new
      // stage reconciles it first instead of overwriting the received copy.
      const pending = read(checkpoint, 64);
      if (pending !== undefined) {
        if (pending === digest(encode(preferences(settings)))) {
          const incoming = read(projected);
          if (incoming !== undefined) {
            const next = preferences(parse(incoming));
            if (pending !== digest(encode(next))) {
              for (const key of managedKeys) if (Object.hasOwn(settings, key)) next[key] = settings[key];
              replaceLive(next);
            }
          }
        }
        remove(checkpoint);
      }
      if (operation === 'stage') {
        const text = encode(preferences(settings));
        if (read(projected) !== text) write(projected, text);
        write(checkpoint, digest(text));
      }
    } else if (operation === 'restore') {
      const incoming = read(projected) ?? (legacy ? read(legacy) : undefined);
      if (incoming !== undefined) replaceLive(preferences(parse(incoming)));
    } else throw new Error('invalid settings sync operation');
  } finally { await unlock(); }
}

try { await syncSettings(); } catch {
  // Settings can contain private values; never emit file contents or parser errors.
  console.error('[sync] Pi preferences projection could not be applied safely');
  process.exitCode = 1;
}
