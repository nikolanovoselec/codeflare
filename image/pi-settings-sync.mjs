import { createHash, randomUUID } from 'node:crypto';
import { chownSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync,
  renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

const [operation, home, runtime, legacy] = process.argv.slice(2);
const agent = join(home, '.pi/agent');
const live = join(agent, 'settings.json');
const projected = join(agent, 'settings.sync.json');
const checkpoint = join(runtime, 'pi-settings-sync.sha256');
const lock = `${live}.lock`;
const managedKeys = ['smartCompact', 'semanticCompact'];

function read(path, max = 4 * 1024 * 1024) {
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

function syncSettings() {
  if (!isAbsolute(home) || !isAbsolute(runtime)) throw new Error('invalid settings directories');
  for (const path of [home, join(home, '.pi'), agent]) {
    try { if (!lstatSync(path).isDirectory()) throw new Error('invalid settings directory'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  mkdirSync(agent, { recursive: true, mode: 0o700 });
  mkdirSync(lock, { mode: 0o700 });
  try {
    const current = read(live);
    const settings = current === undefined ? {} : parse(current);
    if (operation === 'stage') {
      const text = encode(preferences(settings));
      // Keep the existing mtime if the projected bytes are already identical.
      if (read(projected) !== text) write(projected, text);
      write(checkpoint, digest(text));
    } else if (operation === 'apply' || operation === 'restore') {
      if (operation === 'apply' && read(checkpoint, 64) !== digest(encode(preferences(settings)))) return;
      const incoming = read(projected) ?? (operation === 'restore' && legacy ? read(legacy) : undefined);
      if (incoming === undefined) return;
      const next = preferences(parse(incoming));
      if (operation === 'apply') {
        if (encode(next) === encode(preferences(settings))) return;
        for (const key of managedKeys) if (Object.hasOwn(settings, key)) next[key] = settings[key];
      }
      // Protect writes by older extensions that do not honor Pi's lock.
      const text = encode(next);
      if (current !== text && current === read(live)) write(live, text);
    } else throw new Error('invalid settings sync operation');
  } finally { rmdirSync(lock); }
}

try { syncSettings(); } catch {
  // Settings can contain private values; never emit file contents or parser errors.
  console.error('[sync] Pi preferences projection could not be applied safely');
  process.exitCode = 1;
}
