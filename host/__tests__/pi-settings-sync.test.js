import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';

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
compose_rclone_filters "$2"
`;

it('REQ-AGENT-223 AC4: both R2 policies transfer user Pi settings and startup enforces only Smart Compact', async t => {
  const { configureSmartCompact } = await import('../../preseed/agents/pi/extensions/00-smart-compact-config.ts');
  const fx = mkdtempSync(join(tmpdir(), 'pi-settings-sync-'));
  const user = { theme: 'dark', defaultProvider: 'openai-codex', defaultModel: 'fixture-model', modelThinkingLevels: { 'openai-codex/fixture-model': 'high' } };
  t.after(() => rmSync(fx, { recursive: true, force: true }));
  for (const policy of ['include', 'exclude']) {
    for (const [phase, scope] of [['bootstrap', 'full'], ['bootstrap', 'none'], ['normal', 'full'], ['normal', 'none']]) {
      const from = join(fx, policy, phase, scope, 'source');
      const to = join(fx, policy, phase, scope, 'destination');
      for (const dir of [from, to]) mkdirSync(join(dir, '.pi/agent'), { recursive: true });
      writeFileSync(join(from, '.pi/agent/settings.json'), JSON.stringify({ ...user, smartCompact: { mode: 'light' } }));
      writeFileSync(join(from, '.pi/agent/settings.sync.json'), 'retired projection');
      writeFileSync(join(to, '.pi/agent/settings.sync.json'), 'destination projection');
      for (const artifact of ['settings.json.lock', 'settings.json.Ab1Cd2']) {
        writeFileSync(join(from, '.pi/agent', artifact), 'transient');
      }
      writeFileSync(join(from, '.pi/agent', 'unrelated.json'), 'ordinary Pi data');
      const result = spawnSync('bash', ['-c', [
        'set -eu', 'SESSION_MODE=advanced', 'SYNC_MODE="$5"', 'SESSION_ID=abc12345', 'SYNC_POLICY_MODE="$1"',
        filterSlice, composeFixture,
        'rclone sync --config /dev/null "${RCLONE_EFFECTIVE_FILTERS[@]}" "$3" "$4"',
      ].join('\n'), '_', policy, phase, from, to, scope], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const restored = join(to, '.pi/agent/settings.json');
      assert.deepEqual(JSON.parse(readFileSync(restored, 'utf8')), { ...user, smartCompact: { mode: 'light' } });
      assert.equal(readFileSync(join(to, '.pi/agent/settings.sync.json'), 'utf8'), 'destination projection');
      for (const artifact of ['settings.json.lock', 'settings.json.Ab1Cd2']) {
        assert.throws(() => readFileSync(join(to, '.pi/agent', artifact)), { code: 'ENOENT' });
      }
      assert.equal(configureSmartCompact(join(to, '.pi/agent'), true), true);
      const { smartCompact, ...preferences } = JSON.parse(readFileSync(restored, 'utf8'));
      assert.deepEqual(preferences, user);
      assert.equal(smartCompact.mode, 'auto');
      assert.equal(smartCompact.prepareContextPercent, 70);
      assert.equal(smartCompact.minContextPercent, 75);
      assert.equal(readFileSync(join(to, '.pi/agent/unrelated.json'), 'utf8'), 'ordinary Pi data');
    }
  }
});
