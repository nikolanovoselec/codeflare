import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('../../image/r2-restore-quarantine.mjs', import.meta.url));
const entrypoint = readFileSync(new URL('../../entrypoint.sh', import.meta.url), 'utf8');
const etag = '"00000000000000000000000000000001"';
const replacementTag = '"00000000000000000000000000000003"';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'restore-quarantine-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const state = join(root, 'sync');
  const stored = join(root, 'object');
  mkdirSync(join(home, 'workspace'), { recursive: true });
  mkdirSync(state);
  const peer = join(root, 'rclone');
  // Synthetic S3 peer with atomic If-Match behavior. Counts are not the contract:
  // assert the resulting remote bytes and whether the exclusion can be released.
  writeFileSync(peer, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (process.env.CF_TEST_STALL && args[2].endsWith('/slow.json')) { setInterval(() => {}, 1000); } else {
const remote = JSON.parse(fs.readFileSync(${JSON.stringify(stored)}, 'utf8'));
if (args[0] !== 'copyto' || args[2] !== 'r2:fixture/' + remote.key) process.exit(3);
if (args[args.indexOf('--header-upload') + 1] !== 'If-Match: ' + remote.etag) process.exit(1);
remote.body = fs.readFileSync(args[1], 'utf8');
remote.etag = ${JSON.stringify(replacementTag)};
if (process.env.CF_TEST_EDIT) fs.writeFileSync(process.env.CF_TEST_EDIT, 'edited during upload');
fs.writeFileSync(${JSON.stringify(stored)}, JSON.stringify(remote));
if (process.env.CODEFLARE_RCLONE_RESTORE_REPAIR) fs.writeFileSync(process.env.CODEFLARE_RCLONE_RESTORE_REPAIR, remote.etag);
}
`, { mode: 0o700 });
  const key = 'workspace/cache [1]*.json';
  const setRemote = (body, tag = etag) => writeFileSync(stored, JSON.stringify({ key, etag: tag, body }));
  const body = () => JSON.parse(readFileSync(stored, 'utf8')).body;
  const command = (action, env = {}) => execFileSync(process.execPath, [helper, action, state, home, 'fixture', join(root, 'rclone.conf')], {
    encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}`, ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  const report = (entries = [{ key, etag }]) => writeFileSync(join(state, 'restore-skipped.jsonl'), entries.map(row => JSON.stringify(row)).join('\n') + '\n');
  return { root, home, state, stored, key, setRemote, body, command, report };
}

test('REQ-STOR-004: excludes just the unreadable key and never deletes a missing or unsafe local copy', t => {
  const f = fixture(t);
  f.setRemote('unreadable');
  f.report();
  assert.equal(f.command('admit'), '1');
  assert.equal(f.command('filters'), '');
  f.command('activate');
  assert.equal(f.command('filters'), '- /workspace/cache \\[1\\]\\*.json');
  assert.equal(f.command('repair'), '0');
  symlinkSync('/etc/passwd', join(f.home, f.key));
  assert.equal(f.command('repair'), '0');
  assert.equal(f.body(), 'unreadable');
});

test('REQ-STOR-045: rebuilt content repairs only the recorded object version', t => {
  const f = fixture(t);
  f.setRemote('unreadable');
  f.report();
  f.command('admit');
  f.command('activate');
  writeFileSync(join(f.home, f.key), 'regenerated');
  f.setRemote('other session', '"00000000000000000000000000000002"');
  assert.equal(f.command('repair'), '0');
  assert.equal(f.body(), 'other session');
  assert.notEqual(f.command('filters'), '');
  f.setRemote('unreadable');
  assert.equal(f.command('repair'), '1');
  assert.equal(f.body(), 'regenerated');
  assert.equal(f.command('count'), '0');
  assert.notEqual(f.command('filters'), '', 'ordinary bisync waits for a fresh baseline on the next restore');
  assert.equal(f.command('repair'), '0', 'unchanged rebuilt bytes are already synced');
});

test('a local edit made during repair syncs against our own PUT identity, never a rival’s', t => {
  const f = fixture(t);
  f.setRemote('unreadable');
  f.report();
  f.command('admit');
  f.command('activate');
  const local = join(f.home, f.key);
  writeFileSync(local, 'regenerated');
  assert.equal(f.command('repair', { CF_TEST_EDIT: local }), '1');
  assert.equal(f.body(), 'regenerated');
  assert.equal(f.command('count'), '1');
  f.setRemote('newer remote', '"00000000000000000000000000000004"');
  assert.equal(f.command('repair'), '0');
  assert.equal(f.body(), 'newer remote');
  assert.equal(readFileSync(local, 'utf8'), 'edited during upload');
  f.setRemote('regenerated', replacementTag);
  assert.equal(f.command('repair'), '1');
  assert.equal(f.body(), 'edited during upload');
  assert.equal(f.command('count'), '0');
});

test('a stalled first repair leaves the next eligible key a turn', { timeout: 15000 }, t => {
  const f = fixture(t);
  f.setRemote('unreadable');
  f.report([{ key: 'workspace/slow.json', etag }, { key: f.key, etag }]);
  f.command('admit');
  f.command('activate');
  writeFileSync(join(f.home, 'workspace/slow.json'), 'slow');
  writeFileSync(join(f.home, f.key), 'rebuilt');
  const start = performance.now();
  assert.equal(f.command('repair', { CF_TEST_STALL: '1' }), '0');
  assert.ok(performance.now() - start < 6500, 'a stalled upload must not exceed the cycle budget');
  assert.equal(f.body(), 'unreadable');
  assert.equal(f.command('repair', { CF_TEST_STALL: '1' }), '1');
  assert.equal(f.body(), 'rebuilt');
});

test('REQ-STOR-004: bootstrap still restores healthy siblings and never excuses another transfer failure', t => {
  const f = fixture(t);
  f.setRemote('original bytes');
  f.report();
  mkdirSync(join(f.root, 'runtime/sync'), { recursive: true });
  const sync = join(f.root, 'runtime/sync');
  const slice = (start, end) => entrypoint.slice(entrypoint.indexOf(start), entrypoint.indexOf(end, entrypoint.indexOf(start)));
  const shell = `${slice('prepare_managed_resource_filter() {', 'transfer_pi_hermes_memory() {')}
${slice('initial_sync_from_r2() {', '# Entries in ~/.claude/hooks/')}
save_pi_preferences() { :; }
${slice('bisync_with_r2() {', '# A repair is optional')}
restore_quarantine() { node "$HELPER" "$1" "$CODEFLARE_RUNTIME_ROOT/sync" "$USER_HOME"; }
cleanup_rclone_conflicts() { return "$3"; }
cleanup_main_transcripts() { :; }
cleanup_remote_pi_transcript_conflicts() { :; }
record_sync_disk_failure() { :; }
repair_hook_exec_bits() { :; }
persist_pi_hermes_memory() { :; }
SYNC_RUNTIME_DIR="$CODEFLARE_RUNTIME_ROOT/sync"
MANAGED_RESOURCE_FILTER_FILE="$SYNC_RUNTIME_DIR/managed.filter"
RECOVERY_FILTER_FILE="$SYNC_RUNTIME_DIR/recovery.filter"
: > "$RECOVERY_FILTER_FILE"
RCLONE_FILTERS=()
case "$EXTRA_FAILURE" in
  save|save-quarantined) bisync_with_r2 ;;
  *) initial_sync_from_r2 ;;
esac`;
  writeFileSync(join(f.root, 'rclone'), `#!${process.execPath}
const fs = require('node:fs');
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
const filterIndex = args.indexOf('--filter-from');
assert.ok(filterIndex > 0 && args.lastIndexOf('--filter-from') === filterIndex && !args.includes('--filter'));
const rules = fs.readFileSync(args[filterIndex + 1], 'utf8');
const remote = JSON.parse(fs.readFileSync(${JSON.stringify(f.stored)}, 'utf8'));
const local = process.env.USER_HOME + '/' + remote.key;
const excluded = process.env.EXTRA_FAILURE === 'save-quarantined' || process.env.CODEFLARE_RCLONE_RESTORE_REPORT?.endsWith('.replay');
// A normal save also reserves the exact Pi projection for its separate transfer.
const preferenceRules = args[0] === 'bisync' ? '- /.pi/agent/settings.sync.json\\n- /.pi/agent/settings.sync.json.rclonelink\\n' : '';
assert.equal(rules, (excluded ? ${JSON.stringify('- /workspace/cache \\[1\\]\\*.json\n')} : '') + preferenceRules);
if (args[0] === 'bisync') {
  if (!excluded) {
    remote.body = fs.readFileSync(local, 'utf8');
    fs.writeFileSync(${JSON.stringify(f.stored)}, JSON.stringify(remote));
  }
} else if (args[0] === 'sync') {
  if (process.env.EXTRA_FAILURE === 'clean' && !excluded) fs.writeFileSync(local, remote.body);
  else if (!excluded) { fs.copyFileSync(${JSON.stringify(join(f.state, 'restore-skipped.jsonl'))}, process.env.CODEFLARE_RCLONE_RESTORE_REPORT); process.exit(1); }
  fs.writeFileSync(process.env.USER_HOME + '/workspace/healthy.txt', 'fully restored');
  if (process.env.EXTRA_FAILURE === '1') process.exit(1);
} else process.exit(3);
`, { mode: 0o700 });
  const run = (extraFailure = '0') => execFileSync('bash', ['-euo', 'pipefail', '-c', shell], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...process.env, PATH: `${f.root}:${process.env.PATH}`, HELPER: helper, USER_HOME: f.home, EXTRA_FAILURE: extraFailure,
    CODEFLARE_RUNTIME_ROOT: join(f.root, 'runtime'), R2_BUCKET_NAME: 'fixture', RCLONE_CONFIG: 'fixture', MANAGED_RESOURCE_POLICY: 'mutable',
  } });
  assert.match(run(), /R2 restore settled/);
  assert.equal(readFileSync(join(f.home, 'workspace/healthy.txt'), 'utf8'), 'fully restored');
  const local = join(f.home, f.key);
  const omitted = JSON.parse(readFileSync(join(sync, 'restore-quarantine.json'), 'utf8'));
  assert.deepEqual(omitted.rows.map(row => row.key), [f.key]);
  assert.throws(() => readFileSync(local), { code: 'ENOENT' });
  run('save-quarantined');
  assert.equal(f.body(), 'original bytes');

  assert.match(run('clean'), /R2 restore settled/);
  assert.equal(readFileSync(local, 'utf8'), 'original bytes');
  assert.equal(f.body(), 'original bytes');
  assert.throws(() => readFileSync(join(sync, 'restore-quarantine.json')), { code: 'ENOENT' });
  writeFileSync(local, 'ordinary edit after restore');
  run('save');
  assert.equal(f.body(), 'ordinary edit after restore');

  assert.throws(() => run('1'));
  assert.throws(() => readFileSync(join(sync, 'restore-quarantine.json')), { code: 'ENOENT' });
  assert.throws(() => readFileSync(join(sync, 'restore-candidate.json')), { code: 'ENOENT' });
  assert.equal(readFileSync(join(sync, 'effective-bootstrap.filter'), 'utf8'), '- /workspace/cache \\[1\\]\\*.json\n');
});

test('quarantine preserves incremental deletes and saves healthy files and Hermes before optional repair', t => {
  const f = fixture(t);
  writeFileSync(join(f.state, 'restore-quarantine.json'), '{}');
  const healthy = join(f.root, 'remote-healthy');
  const deleted = join(f.root, 'remote-deleted');
  const saved = join(f.root, 'hermes-saved');
  writeFileSync(deleted, 'previously synced');
  const slice = (start, end) => entrypoint.slice(entrypoint.indexOf(start), entrypoint.indexOf(end, entrypoint.indexOf(start)));
  execFileSync('bash', ['-euo', 'pipefail', '-c', `
save_pi_preferences() { :; }
${slice('bisync_with_r2() {', '# Compact cold session')}
${slice('update_sync_status() {', '# Configure tab auto-start')}
compose_rclone_filters() { RCLONE_EFFECTIVE_FILTERS=(); }
cleanup_main_transcripts() { :; }
cleanup_remote_pi_transcript_conflicts() { :; }
cleanup_rclone_conflicts() { return "$3"; }
record_sync_disk_failure() { :; }
repair_hook_exec_bits() { :; }
persist_pi_hermes_memory() { printf 'saved' > "$SAVED"; }
restore_quarantine() { return 1; }
rclone() {
    [ "$1" = bisync ] || return 1
    for arg in "$@"; do [ "$arg" != --resync ] || return 1; done
    printf 'healthy edit' > "$HEALTHY"
    rm "$DELETED"
}
update_sync_status syncing null
bisync_with_r2
update_sync_status success null
`], { stdio: ['ignore', 'pipe', 'pipe'], env: {
    ...process.env, USER_HOME: f.home, SYNC_RUNTIME_DIR: f.state, CODEFLARE_RUNTIME_ROOT: f.root,
    R2_BUCKET_NAME: 'fixture', RCLONE_CONFIG: 'fixture', HEALTHY: healthy, DELETED: deleted, SAVED: saved,
  } });
  assert.equal(readFileSync(healthy, 'utf8'), 'healthy edit');
  assert.throws(() => readFileSync(deleted), { code: 'ENOENT' });
  assert.equal(readFileSync(saved, 'utf8'), 'saved');
  assert.equal(JSON.parse(readFileSync(join(f.root, 'sync/sync-status.json'), 'utf8')).status, 'success');
});

test('REQ-STOR-004: unsafe, policy-owned, and conflicting identities never enter degraded restore', t => {
  const f = fixture(t);
  for (const entries of [
    [{ key: '../outside', etag }],
    [{ key: '.codeflare/managed-paths.json', etag }],
    [{ key: f.key, etag }, { key: f.key, etag: '"00000000000000000000000000000002"' }],
  ]) {
    f.report(entries);
    assert.throws(() => f.command('admit'));
    assert.equal(f.command('filters'), '');
  }
});
