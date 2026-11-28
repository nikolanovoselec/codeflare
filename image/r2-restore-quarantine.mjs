import { spawnSync } from 'node:child_process';
import { constants, closeSync, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { join, resolve } from 'node:path';

const [action, stateDir, home, bucket, config, policyPath] = process.argv.slice(2);
const state = join(stateDir, 'restore-quarantine.json');
const candidate = join(stateDir, 'restore-candidate.json');
const limit = 16;
const validETag = value => typeof value === 'string' && /^"[a-f0-9]{32}(?:-[1-9][0-9]{0,4})?"$/i.test(value);

function absent(path) {
  try { lstatSync(path); return false; }
  catch (error) { if (error.code === 'ENOENT') return true; throw error; }
}

function entries(file = state) {
  return absent(file) ? [] : JSON.parse(readFileSync(file, 'utf8')).rows;
}

function save(file, rows) {
  const temp = `${file}.${process.pid}`;
  writeFileSync(temp, JSON.stringify({ rows, unavailable: availability(rows) }), { mode: 0o600, flag: 'wx' });
  renameSync(temp, file);
}

function protectedKey(policy, key) {
  return key.startsWith('.codeflare/') || key.startsWith('Vault/Memory/') || key.split('/').some(part => part.includes('.conflict'))
    || policy.paths.includes(key) || policy.resourceRoots.some(root => key === root.slice(0, -1) || key.startsWith(root));
}

function currentPolicy() {
  return policyPath ? JSON.parse(readFileSync(policyPath, 'utf8')) : { paths: [], resourceRoots: [] };
}

function admit() {
  const report = join(stateDir, 'restore-skipped.jsonl');
  if (lstatSync(report).size > 64 * 1024) throw Error('Restore failure report exceeds limit');
  const policy = currentPolicy();
  const seen = new Map();
  for (const line of readFileSync(report, 'utf8').trimEnd().split('\n')) {
    const { key, etag } = JSON.parse(line);
    // Reject names that cannot round-trip through rclone's line-based filter.
    if (typeof key !== 'string' || Buffer.byteLength(key) > 1024 || key.split('/').some(part => !part || part === '.' || part === '..')
      || /[\\\x00-\x1f\x7f]|\s$/u.test(key) || !validETag(etag)
      || protectedKey(policy, key)) {
      throw Error('A failed object is not eligible for degraded restore');
    }
    if (seen.has(key) && seen.get(key).etag !== etag) throw Error('Object changed during restore');
    // A file already on disk is not evidence it was regenerated after the failure.
    seen.set(key, { key, etag, missing: absent(join(home, key)) });
  }
  if (!seen.size || seen.size > limit) throw Error('Too many unreadable objects for degraded restore');
  save(candidate, [...seen.values()]);
  return seen.size;
}

function fingerprint(file) {
  return `${file.dev}:${file.ino}:${file.size}:${file.ctimeNs}`;
}

function availability(rows) {
  return rows.filter(row => {
    if (!row.saved) return true;
    const path = join(home, row.key);
    try { return fingerprint(lstatSync(path, { bigint: true })) !== row.saved; }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return true; throw error; }
  }).length;
}

function repair(rows) {
  const policy = currentPolicy();
  const deadline = performance.now() + 5000;
  let repaired = 0;
  let next = 0;
  while (next < rows.length && performance.now() < deadline) {
    const row = rows[next++];
    const path = resolve(home, row.key);
    let fd, scratch;
    try {
      // Use an opened regular file, not a path that can be swapped before rclone opens it.
      if (!row.missing || protectedKey(policy, row.key)) continue;
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const file = fstatSync(fd, { bigint: true });
      const version = fingerprint(file);
      if (!file.isFile() || file.size === 0n || version === row.saved || realpathSync(`/proc/self/fd/${fd}`) !== path) continue;
      scratch = mkdtempSync(join(stateDir, 'restore-upload-'));
      const snapshot = join(scratch, 'replacement');
      const receipt = join(scratch, 'etag');
      const options = () => ({ timeout: Math.max(1, Math.floor(deadline - performance.now())), killSignal: 'SIGKILL' });
      const staged = spawnSync('cp', ['--reflink=auto', '/proc/self/fd/3', snapshot], {
        ...options(), stdio: ['ignore', 'ignore', 'inherit', fd],
      });
      if (staged.status !== 0 || fingerprint(fstatSync(fd, { bigint: true })) !== version || performance.now() >= deadline) continue;
      const result = spawnSync('rclone', ['copyto', snapshot, `r2:${bucket}/${row.key}`, '--config', config,
        '--inplace', '--ignore-times', '--retries', '1', '--low-level-retries', '1', '--contimeout', '10s', '--timeout', '30s',
        '--multi-thread-streams', '0', '--header-upload', `If-Match: ${row.etag}`], {
        ...options(), env: { ...process.env, CODEFLARE_RCLONE_RESTORE_REPAIR: receipt }, stdio: ['ignore', 'ignore', 'inherit'],
      });
      if (absent(receipt)) continue;
      const committed = readFileSync(receipt, 'utf8');
      if (!validETag(committed)) throw Error('Invalid repair upload identity');
      // The receipt is from our conditional write, not from whatever is now at
      // the key. Later edits remain eligible against our write, never a rival's.
      row.etag = committed;
      row.saved = result.status === 0 ? version : undefined;
      save(state, rows);
      if (result.status === 0) repaired++;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw error;
    } finally {
      if (fd !== undefined) closeSync(fd);
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
  }
  if (rows.length) save(state, [...rows.slice(next), ...rows.slice(0, next)]);
  // Keep these keys out of ordinary bisync for this container. A fresh restore
  // can re-admit them without rewriting an existing deletion history.
  return repaired;
}

if (action === 'admit') console.log(admit());
else if (action === 'activate') renameSync(candidate, state);
else {
  const rows = entries(action === 'candidate-filters' ? candidate : state);
  if (action === 'filters' || action === 'candidate-filters') {
    for (const { key } of rows) console.log(`- /${key.replace(/[\\*?\[\]{}]/g, char => `\\${char}`)}`);
  } else if (action === 'repair') console.log(repair(rows));
  else if (action === 'count') console.log(availability(rows));
  else throw Error('Invalid restore-quarantine operation');
}
