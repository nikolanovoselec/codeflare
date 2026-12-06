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

it('REQ-AGENT-223 AC4: Pi settings never transfer in either R2 policy', t => {
  const fx = mkdtempSync(join(tmpdir(), 'pi-settings-local-'));
  t.after(() => rmSync(fx, { recursive: true, force: true }));
  for (const policy of ['include', 'exclude']) {
    for (const phase of ['bootstrap', 'normal']) {
      const from = join(fx, policy, phase, 'source');
      const to = join(fx, policy, phase, 'destination');
      for (const dir of [from, to]) mkdirSync(join(dir, '.pi/agent'), { recursive: true });
      for (const key of ['settings.json', 'settings.sync.json']) {
        writeFileSync(join(from, '.pi/agent', key), 'source settings');
        writeFileSync(join(to, '.pi/agent', key), 'destination settings');
      }
      writeFileSync(join(from, '.pi/agent', 'unrelated.json'), 'ordinary Pi data');
      const result = spawnSync('bash', ['-c', [
        'set -eu', 'SESSION_MODE=advanced', 'SYNC_MODE=full', 'SESSION_ID=abc12345', 'SYNC_POLICY_MODE="$1"',
        filterSlice, composeFixture,
        'rclone sync --config /dev/null "${RCLONE_EFFECTIVE_FILTERS[@]}" "$3" "$4"',
      ].join('\n'), '_', policy, phase, from, to], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      for (const key of ['settings.json', 'settings.sync.json']) {
        assert.equal(readFileSync(join(to, '.pi/agent', key), 'utf8'), 'destination settings', `${policy}/${phase}/${key}`);
      }
      assert.equal(readFileSync(join(to, '.pi/agent/unrelated.json'), 'utf8'), 'ordinary Pi data');
    }
  }
});
