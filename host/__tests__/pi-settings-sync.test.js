import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { configureSmartCompact } from '../../preseed/agents/pi/extensions/00-smart-compact-config.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(__dirname, '../../entrypoint.sh'), 'utf8');
function slice(start, end) {
  const a = source.indexOf(start);
  const b = source.indexOf(end, a + start.length);
  assert.ok(a >= 0 && b > a);
  return source.slice(a, b);
}
const filterSlice = slice('if [ "${SESSION_MODE:-default}" = "advanced" ]; then', '# ============================================================================\n# Recovery filter for vanishing files');
const policyFunctions = slice('prepare_managed_resource_filter() {', '# Step 1: One-way sync FROM R2 TO local');
const composeFixture = `
CODEFLARE_RUNTIME_ROOT=$(mktemp -d)
trap 'rm -rf "$CODEFLARE_RUNTIME_ROOT"' EXIT
mkdir -p "$CODEFLARE_RUNTIME_ROOT/sync"
USER_HOME="$CODEFLARE_RUNTIME_ROOT"
MANAGED_RESOURCE_POLICY=mutable
MANAGED_RESOURCE_FILTER_FILE="$CODEFLARE_RUNTIME_ROOT/sync/managed.filter"
RECOVERY_FILTER_FILE="$CODEFLARE_RUNTIME_ROOT/sync/recovery.filter"
: > "$RECOVERY_FILTER_FILE"
${policyFunctions}
compose_rclone_filters bootstrap
`;

describe('REQ-STOR-011 / REQ-AGENT-223: Smart Compact settings round-trip', () => {
  for (const policy of ['include', 'exclude']) {
    it(`syncs only unrelated Pi preferences and ignores old Smart Compact config (${policy})`, (t) => {
      const fx = mkdtempSync(join(tmpdir(), 'smart-compact-roundtrip-'));
      t.after(() => rmSync(fx, { recursive: true, force: true }));
      const home = join(fx, 'home');
      const remote = join(fx, 'remote');
      const restored = join(fx, 'restored');
      const runtime = join(fx, 'runtime');
      const settings = '.pi/agent/settings.json';
      const projected = '.pi/agent/settings.sync.json';
      const scriptPath = resolve(__dirname, '../../image/pi-settings-sync.mjs');
      for (const root of [home, remote, restored]) mkdirSync(dirname(join(root, settings)), { recursive: true });
      mkdirSync(runtime);
      const legacy = { theme: 'legacy', semanticCompact: { autoTrigger: false }, smartCompact: { maxContextTokens: 42 } };
      writeFileSync(join(remote, settings), JSON.stringify(legacy));
      const helper = (op, root, expected = 0) => {
        const result = spawnSync(process.execPath, [scriptPath, op, root, runtime], { encoding: 'utf8' });
        assert.equal(result.status, expected, result.stderr);
      };
      const config = join(fx, 'rclone.conf');
      writeFileSync(config, `[r2]\ntype = alias\nremote = ${fx}\n`);
      const restore = root => {
        const result = spawnSync('bash', ['-c', [
          'set -eu', policyFunctions, 'restore_pi_preferences',
        ].join('\n')], { encoding: 'utf8', env: { ...process.env, USER_HOME: root, R2_BUCKET_NAME: 'remote',
          RCLONE_CONFIG: config, PI_SETTINGS_SYNC_HELPER: scriptPath, CODEFLARE_RUNTIME_ROOT: runtime } });
        assert.equal(result.status, 0, result.stderr);
      };
      mkdirSync(join(runtime, 'sync'));
      restore(home);
      assert.deepEqual(JSON.parse(readFileSync(join(home, settings), 'utf8')), { theme: 'legacy' });
      assert.equal(configureSmartCompact(join(home, '.pi/agent'), true), true);
      const live = readFileSync(join(home, settings), 'utf8');
      helper('stage', home);
      const graph = '.pi/agent/.cache/smart-compact/context-graph.sqlite';
      mkdirSync(dirname(join(home, graph)), { recursive: true });
      writeFileSync(join(home, graph), 'container-local memory fixture');
      const result = spawnSync('bash', ['-c', [
        'set -eu', 'SESSION_MODE=advanced', 'SYNC_MODE=full', 'SESSION_ID=abc12345', 'SYNC_POLICY_MODE="$1"',
        filterSlice, composeFixture,
        'rclone sync --config /dev/null "${RCLONE_EFFECTIVE_FILTERS[@]}" "$2" "$3"',
        'rclone sync --config /dev/null "${RCLONE_EFFECTIVE_FILTERS[@]}" "$3" "$4"',
      ].join('\n'), '_', policy, home, remote, restored], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(readFileSync(join(remote, projected), 'utf8')), { theme: 'legacy' });
      assert.deepEqual(JSON.parse(readFileSync(join(remote, settings), 'utf8')), legacy, 'legacy object is neither overwritten nor deleted');
      assert.equal(existsSync(join(restored, settings)), false, 'raw Pi settings must not restore');
      assert.equal(existsSync(join(remote, graph)), false);
      assert.equal(readFileSync(join(home, settings), 'utf8'), live, 'outbound sync cannot rewrite live preferences');
      restore(restored);
      assert.deepEqual(JSON.parse(readFileSync(join(restored, settings), 'utf8')), { theme: 'legacy' });
      helper('stage', home);
      writeFileSync(join(home, projected), JSON.stringify({ theme: 'remote', smartCompact: { autoTrigger: false } }));
      const lock = join(home, `${settings}.lock`);
      mkdirSync(lock);
      helper('restore', home, 1);
      helper('apply', home, 1);
      helper('stage', home, 1);
      assert.equal(JSON.parse(readFileSync(join(home, projected), 'utf8')).theme, 'remote');
      rmSync(lock, { recursive: true });
      helper('stage', home);
      assert.deepEqual(JSON.parse(readFileSync(join(home, projected), 'utf8')), { theme: 'remote' });
      const merged = JSON.parse(readFileSync(join(home, settings), 'utf8'));
      assert.equal(merged.theme, 'remote');
      assert.deepEqual(merged.smartCompact, JSON.parse(live).smartCompact);
      helper('stage', home);
      writeFileSync(join(home, projected), JSON.stringify({ theme: 'other session' }));
      writeFileSync(join(home, settings), JSON.stringify({ ...merged, theme: 'edited while syncing' }));
      helper('apply', home, 1);
      assert.equal(JSON.parse(readFileSync(join(home, settings), 'utf8')).theme, 'edited while syncing');
      const past = new Date(Date.now() - 60_000);
      mkdirSync(lock);
      utimesSync(lock, past, past);
      helper('restore', home);
      assert.equal(JSON.parse(readFileSync(join(home, settings), 'utf8')).theme, 'other session');
      helper('stage', home);
      const savedProjection = readFileSync(join(home, projected));
      writeFileSync(join(home, settings), JSON.stringify({ list: Array(700_000).fill(0) }));
      helper('stage', home, 1);
      assert.deepEqual(readFileSync(join(home, projected)), savedProjection);
    });
  }
});
