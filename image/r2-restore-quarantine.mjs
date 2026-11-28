import { spawnSync } from 'node:child_process';
import { constants, closeSync, copyFileSync, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [action, stateDir, home, bucket, config, policyPath] = process.argv.slice(2);
const state = join(stateDir, 'restore-quarantine.json');
const rebaseline = join(stateDir, 'restore-rebaseline');
const limit = 16;

function absent(path) {
  try { lstatSync(path); return false; }
  catch (error) { if (error.code === 'ENOENT') return true; throw error; }
}

function entries() {
  return absent(state) ? [] : JSON.parse(readFileSync(state, 'utf8'));
}

function save(rows) {
  if (!rows.length) { unlinkSync(state); return; }
  const temp = `${state}.${process.pid}`;
  writeFileSync(temp, JSON.stringify(rows), { mode: 0o600, flag: 'wx' });
  renameSync(temp, state);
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
      || /[\\\x00-\x1f\x7f]|\s$/u.test(key) || typeof etag !== 'string' || !/^"[a-f0-9]{32}(?:-[1-9][0-9]{0,4})?"$/i.test(etag)
      || protectedKey(policy, key)) {
      throw Error('A failed object is not eligible for degraded restore');
    }
    if (seen.has(key) && seen.get(key).etag !== etag) throw Error('Object changed during restore');
    // A file already on disk is not evidence it was regenerated after the failure.
    seen.set(key, { key, etag, missing: absent(join(home, key)) });
  }
  if (!seen.size || seen.size > limit) throw Error('Too many unreadable objects for degraded restore');
  save([...seen.values()]);
  return seen.size;
}

function repair(rows) {
  const retained = [];
  const policy = currentPolicy();
  for (const row of rows) {
    const path = resolve(home, row.key);
    let fd, scratch;
    try {
      // Use an opened regular file, not a path that can be swapped before rclone opens it.
      if (!row.missing || protectedKey(policy, row.key)) { retained.push(row); continue; }
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const file = fstatSync(fd);
      const fdPath = `/proc/self/fd/${fd}`;
      if (!file.isFile() || file.size === 0 || realpathSync(fdPath) !== path) { retained.push(row); continue; }
      scratch = mkdtempSync(join(stateDir, 'restore-upload-'));
      const snapshot = join(scratch, 'replacement');
      copyFileSync(fdPath, snapshot, constants.COPYFILE_FICLONE);
      const after = fstatSync(fd);
      if (after.size !== file.size || after.ctimeMs !== file.ctimeMs) { retained.push(row); continue; }
      const result = spawnSync('rclone', ['copyto', snapshot, `r2:${bucket}/${row.key}`, '--config', config,
        '--inplace', '--ignore-times', '--retries', '1', '--low-level-retries', '1', '--contimeout', '10s', '--timeout', '30s',
        '--multi-thread-streams', '0', '--header-upload', `If-Match: ${row.etag}`], {
        env: { ...process.env, CODEFLARE_RCLONE_RESTORE_REPAIR: '1' }, stdio: ['ignore', 'ignore', 'inherit'],
      });
      if (result.status === 0) {
        const current = lstatSync(path);
        if (current.dev === file.dev && current.ino === file.ino && current.ctimeMs === file.ctimeMs) continue;
      }
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ELOOP') throw error;
    } finally {
      if (fd !== undefined) closeSync(fd);
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    }
    retained.push(row);
  }
  if (retained.length !== rows.length) {
    // Publish the rebaseline obligation first: never use an old listing after
    // removing an exclusion, even if the daemon stops during this update.
    writeFileSync(rebaseline, '', { mode: 0o600 });
    save(retained);
  }
  return rows.length - retained.length;
}

if (action === 'admit') console.log(admit());
else {
  const rows = entries();
  if (action === 'filters') {
    for (const { key } of rows) console.log(`- /${key.replace(/[\\*?\[\]{}]/g, char => `\\${char}`)}`);
  } else if (action === 'repair') console.log(repair(rows));
  else if (action === 'count') console.log(rows.length);
  else throw Error('Invalid restore-quarantine operation');
}
