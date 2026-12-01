import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const entrypoint = readFileSync(new URL('../../entrypoint.sh', import.meta.url), 'utf8');
const restore = entrypoint.match(/^restore_pi_hermes_masters\(\) \{[\s\S]*?^\}/m)?.[0];
assert.ok(restore);

test('REQ-MEM-044: a failed fixed master transfer joins the other downloads before returning', t => {
  const root = mkdtempSync(join(tmpdir(), 'hermes-master-join-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = spawnSync('bash', ['-c', `
set -euo pipefail
USER_HOME="$1"
R2_BUCKET_NAME=fixture
RCLONE_CONFIG=unused
${restore}
timeout() {
  case "$3" in
    lsf)
      printf '%s\\n' USER.md MEMORY.md failures.md Projects/workspace/MEMORY.md ;;
    copyto)
      local key="\${4#r2:fixture/Vault/Memory/}"
      local start="$USER_HOME/start-\${key//\\//_}"
      : > "$start"
      local deadline=$((SECONDS + 3))
      while [ "$(find "$USER_HOME" -maxdepth 1 -name 'start-*' | wc -l)" -lt 4 ]; do
        [ "$deadline" -gt "$SECONDS" ] || return 97
        sleep .01
      done
      if [ "$key" = USER.md ]; then return 1; fi
      # The other transfers are still pending at the first failure.
      sleep .1
      printf '%s\\n' "$key" > "$5" ;;
    *) return 99 ;;
  esac
}
rc=0
restore_pi_hermes_masters "$((SECONDS + 6))" true || rc=$?
[ "$rc" -eq 1 ]
# Check before Bash exits so inherited output streams cannot mask an early return.
for key in MEMORY.md failures.md Projects/workspace/MEMORY.md; do
  [ "$(cat "$USER_HOME/Vault/Memory/$key")" = "$key" ]
done
`, '_', root], { encoding: 'utf8', timeout: 9000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.equal(existsSync(join(root, 'Vault/Memory/USER.md')), false);
});
