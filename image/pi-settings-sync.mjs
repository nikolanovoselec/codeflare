import { createHash, randomUUID } from 'node:crypto';
import { chownSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join } from 'node:path';

const [operation, home, runtime, legacy] = process.argv.slice(2);
const agent = join(home, '.pi/agent');
const live = join(agent, 'settings.json');
const projected = join(agent, 'settings.sync.json');
const checkpoint = join(runtime, 'pi-settings-sync.sha256');
const reconciled = join(runtime, 'pi-settings-reconciled.sha256');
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

// This key is never part of home bisync's mutable listings. Compare normalized
// contents, then fence an outbound write against the exact GET receipt.
function exchangePreferences() {
  const { R2_ENDPOINT, R2_BUCKET_NAME, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_SSE_DISABLED, ENCRYPTION_KEY } = process.env;
  const endpoint = new URL(R2_ENDPOINT);
  const localFixture = endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1';
  if ((endpoint.protocol !== 'https:' && !localFixture) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || !/^[a-z0-9][a-z0-9-]*$/.test(R2_BUCKET_NAME ?? '') || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
    throw new Error('invalid R2 preferences transport configuration');
  }
  const url = `${endpoint.href.replace(/\/$/, '')}/${R2_BUCKET_NAME}/.pi/agent/settings.sync.json`;
  const scratch = mkdtempSync(join(runtime, 'pi-settings-r2-'));
  const body = join(scratch, 'body');
  const headers = join(scratch, 'headers');
  const outbound = join(scratch, 'outbound');
  // Send credentials and SSE-C headers on stdin, never in argv or logs.
  const options = [`user = ${JSON.stringify(`${R2_ACCESS_KEY_ID}:${R2_SECRET_ACCESS_KEY}`)}`];
  if (R2_SSE_DISABLED !== 'true' && ENCRYPTION_KEY) {
    const md5 = createHash('md5').update(Buffer.from(ENCRYPTION_KEY, 'base64')).digest('base64');
    for (const [name, value] of [['algorithm', 'AES256'], ['key', ENCRYPTION_KEY], ['key-md5', md5]]) {
      options.push(`header = ${JSON.stringify(`x-amz-server-side-encryption-customer-${name}: ${value}`)}`);
    }
  }
  const request = (...args) => {
    const result = spawnSync('curl', ['-q', '--silent', '--config', '-', '--aws-sigv4', 'aws:amz:auto:s3',
      '--connect-timeout', '5', '--max-time', '10', '--max-filesize', String(maxSettingsBytes),
      '--output', body, '--dump-header', headers, '--write-out', '%{http_code}', ...args, url],
    { input: `${options.join('\n')}\n`, encoding: 'utf8', timeout: 11_000 });
    if (result.status !== 0) throw new Error('preferences transport failed');
    return Number(result.stdout);
  };
  try {
    const local = read(projected);
    if (local === undefined || read(checkpoint, 64) !== digest(local)) throw new Error('preferences stage changed');
    const status = request();
    let remote;
    let etag;
    if (status === 200) {
      etag = /^etag:[ \t]*("[a-f0-9]+(?:-[0-9]+)?")[ \t]*\r?$/im.exec(read(headers, 64 * 1024))?.[1];
      if (!etag) throw new Error('missing preferences receipt');
      remote = encode(preferences(parse(read(body))));
    } else if (status !== 404) throw new Error('preferences read failed');
    const base = read(reconciled, 64) ?? digest(undefined);
    if (remote !== undefined && remote !== local && digest(remote) !== base) {
      if (digest(local) !== base) throw new Error('preferences diverged');
      write(projected, remote);
    } else {
      if (remote !== local) {
        write(outbound, local);
        const status = request('--request', 'PUT', '--data-binary', `@${outbound}`, '--header',
          etag ? `If-Match: ${etag}` : 'If-None-Match: *', '--header', 'Content-Type: application/json');
        if (status !== 200) throw new Error('conditional preferences write failed');
      }
      write(reconciled, digest(local));
    }
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

async function syncSettings() {
  if (!isAbsolute(home) || !isAbsolute(runtime)) throw new Error('invalid settings directories');
  for (const path of [home, join(home, '.pi'), agent]) {
    try { if (!lstatSync(path).isDirectory()) throw new Error('invalid settings directory'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  mkdirSync(agent, { recursive: true, mode: 0o700 });
  if (operation === 'exchange') return exchangePreferences();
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
        const incoming = read(projected);
        if (incoming !== undefined) {
          const next = preferences(parse(incoming));
          const incomingDigest = digest(encode(next));
          if (pending !== incomingDigest) {
            const liveDigest = digest(encode(preferences(settings)));
            if (liveDigest === incomingDigest) {
              write(reconciled, incomingDigest);
            } else if (pending === liveDigest) {
              for (const key of managedKeys) if (Object.hasOwn(settings, key)) next[key] = settings[key];
              replaceLive(next);
              write(reconciled, incomingDigest);
            } else if (operation === 'apply') {
              throw new Error('preferences diverged before apply');
            }
            // On a retry, restage the live edit without advancing the base.
            // The exchange checks current R2 contents instead of the stale download.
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
      const saved = read(projected);
      if (saved !== undefined) write(reconciled, digest(encode(preferences(parse(saved)))));
      else remove(reconciled);
      remove(checkpoint);
    } else throw new Error('invalid settings sync operation');
  } finally { await unlock(); }
}

try { await syncSettings(); } catch {
  // Settings can contain private values; never emit file contents or parser errors.
  console.error('[sync] Pi preferences projection could not be applied safely');
  process.exitCode = 1;
}
