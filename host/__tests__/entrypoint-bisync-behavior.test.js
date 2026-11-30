// Real behavioral tests for the bisync daemon in entrypoint.sh.
//
// The previous static text-matching tests (entrypoint-bisync-cadence,
// entrypoint-bisync-trigger, entrypoint-shutdown-budget, vault-r2-sync,
// sync-fanout-static, pro-mode-gating-static) asserted the script
// contained specific substrings — they passed even if the
// implementation was replaced with a no-op. Per tdd-discipline they
// have been deleted; this file is their behavioral replacement.
//
// Strategy: extract the `start_sync_daemon` body from entrypoint.sh at
// test time, patch `sleep 900` -> `sleep 1` so iterations complete in
// seconds, stub its dependencies with bash functions that log their
// invocations to disk, and spawn the daemon in a bash subshell. Assert
// on observable side effects: the log file (which records which stubs
// fired with which args), the exit code, and the timing of SIGUSR1
// wake-up vs the patched cadence.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENTRYPOINT = resolve(__dirname, '../../entrypoint.sh');

function syncCompositionFixture(managedResourcePolicy = 'mutable') {
  const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../entrypoint.sh'), 'utf8');
  const functions = source.slice(source.indexOf('prepare_managed_resource_filter() {'), source.indexOf('# Step 1: One-way sync FROM R2 TO local'));
  return `${functions}
MANAGED_RESOURCE_POLICY=${JSON.stringify(managedResourcePolicy)}
MANAGED_RESOURCE_FILTER_FILE="$CODEFLARE_RUNTIME_ROOT/sync/managed.filter"
RECOVERY_FILTER_FILE="$CODEFLARE_RUNTIME_ROOT/sync/recovery-filters.txt"
: > "$RECOVERY_FILTER_FILE"
`;
}

function extractTopLevelFunction(name, managedResourcePolicy = 'mutable') {
  const src = readFileSync(ENTRYPOINT, 'utf8');
  const lines = src.split('\n');
  const start = lines.findIndex((line) => line === `${name}() {`);
  if (start === -1) throw new Error(`Could not locate ${name}() in entrypoint.sh`);
  let end = -1;
  let heredocDelimiter = null;
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index];
    // Embedded source can contain column-zero braces; skip its complete heredoc.
    if (heredocDelimiter !== null) {
      if (line === heredocDelimiter) heredocDelimiter = null;
      continue;
    }
    const heredoc = line.match(/<<\s*(['"]?)(\w+)\1/);
    if (heredoc) heredocDelimiter = heredoc[2];
    if (line === '}') {
      end = index;
      break;
    }
  }
  if (end === -1) throw new Error(`Could not locate end of ${name}() in entrypoint.sh`);
  const body = lines.slice(start, end + 1).join('\n');
  if (['initial_sync_from_r2', 'establish_bisync_baseline', 'bisync_with_r2'].includes(name)) {
    return `${syncCompositionFixture(managedResourcePolicy)}\nsource ${JSON.stringify(resolve(__dirname, '../../scripts/rclone-conflict-cleanup.sh'))}\n${body}`;
  }
  return body;
}

// Extract just the `start_sync_daemon` function body (from header to
// matching close brace at column zero). Done at module load time so
// every test gets the current entrypoint.sh source.
function extractDaemonBody() {
  const src = readFileSync(ENTRYPOINT, 'utf8');
  const lines = src.split('\n');
  let start = -1;
  let end = -1;
  for (let i = 0; i < lines.length; i++) {
    if (start === -1 && /^start_sync_daemon\(\) \{/.test(lines[i])) {
      start = i;
    } else if (start !== -1 && /^\}$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  if (start === -1 || end === -1) {
    throw new Error('Could not locate start_sync_daemon() in entrypoint.sh');
  }
  return lines.slice(start, end + 1).join('\n');
}

// Build a self-contained harness script for one test. Provides:
//   - A logfile path (HARNESS_LOG)
//   - Stubs for daemon dependencies that append their invocation to
//     HARNESS_LOG with a tag, so the test can assert on call shape.
//   - The patched daemon body (sleep 900 -> sleep 1).
//   - A trailing line that runs `start_sync_daemon &`, captures PID,
//     and sets up an exit trap so the daemon dies cleanly.
function buildHarness({
  daemonBody,
  logFile,
  bisyncBehavior = 'success',
  recoveryReturns = 1, // default: no vanished-file recovery
  resyncBehavior = 'success',
  blockReleaseFile, // for bisyncBehavior='block-until-released'
  listingPresent = false,
  recordSleepDurations = false,
  recordCompaction = false,
  observeRepair = false,
  realRecovery = false,
}) {
  const runtimeRoot = join(dirname(logFile), 'runtime');
  const listingDir = join(runtimeRoot, 'sync/rclone');
  mkdirSync(listingDir, { recursive: true });
  if (listingPresent) {
    writeFileSync(join(listingDir, 'home_user..r2_test-bucket.path1.lst'), 'listing');
  }

  // Patch the daemon body: shrink cadence so tests finish in <2s and isolate
  // all protected runtime state under this harness fixture.
  const patched = daemonBody
    // Match any literal sleep unless this fixture records the requested
    // duration through a bounded fake sleep implementation.
    .replace(recordSleepDurations ? /$a/ : /sleep [0-9]+(?!\d)/g, 'sleep 1')
    .replace(recordSleepDurations ? /$a/ : /sleep \$\(\(CONSECUTIVE_FAILURES > 0 \? 120 : 900\)\)/g, 'sleep 1')
    // Also remove the log-rotation block; harnesses must not mutate shared
    // process-lifetime state under /run.
    .replace(/if \[ -f \/run\/codeflare\/sync\/sync\.log \].*?fi$/ms, ':');

  // Stub bodies, indexed by behavior selector.
  const bisyncStub =
    bisyncBehavior === 'success'
      ? `BISYNC_CALL_COUNT=0
         bisync_with_r2() {
          BISYNC_CALL_COUNT=$((BISYNC_CALL_COUNT + 1))
          echo "BISYNC_CALLED n=$BISYNC_CALL_COUNT args=$*" >> "${logFile}"
          return 0
        }`
      : bisyncBehavior === 'disk-full-until-released'
        ? `${readFileSync(ENTRYPOINT, 'utf8').match(/^record_sync_disk_failure\(\) \{[\s\S]*?^\}/m)[0]}
           bisync_with_r2() {
             echo "BISYNC_CALLED" >> "${logFile}"
             if [ -f "${blockReleaseFile}" ]; then return 0; fi
             printf 'preallocate: file too big for remaining disk space' > "$CODEFLARE_RUNTIME_ROOT/sync/error.log"
             record_sync_disk_failure "$CODEFLARE_RUNTIME_ROOT/sync/error.log"
             return 7
           }`
      : bisyncBehavior === 'failure'
        ? `bisync_with_r2() {
            echo "BISYNC_CALLED args=$*" >> "${logFile}"
            return 7
          }`
        : bisyncBehavior === 'block-until-released'
          ? // First call blocks on a sentinel file until the test
            // writes it, so SIGUSR1 has time to land while
            // BISYNC_IN_FLIGHT=1 (the RERUN_REQUESTED branch). All
            // subsequent calls return immediately so the rerun cycle
            // visibly completes.
            `BISYNC_CALL_COUNT=0
             bisync_with_r2() {
              BISYNC_CALL_COUNT=$((BISYNC_CALL_COUNT + 1))
              echo "BISYNC_CALLED n=$BISYNC_CALL_COUNT args=$*" >> "${logFile}"
              if [ $BISYNC_CALL_COUNT -eq 1 ]; then
                # Block until the test creates the release sentinel.
                # Upper-bound the poll so a forgotten release file fails
                # fast with a clear log line instead of hanging until the
                # harness's outer timeout fires (code-reviewer flagged
                # the unbounded poll as a flake/debug-time risk).
                BISYNC_WAIT_COUNT=0
                while [ ! -f "${blockReleaseFile}" ]; do
                  sleep 0.05
                  BISYNC_WAIT_COUNT=$((BISYNC_WAIT_COUNT + 1))
                  if [ $BISYNC_WAIT_COUNT -gt 200 ]; then
                    echo "BISYNC_RELEASE_TIMEOUT after ~10s waiting on ${blockReleaseFile}" >> "${logFile}"
                    break
                  fi
                done
              fi
              return 0
            }`
          : // recover-then-success: first call fails (vanished file), second succeeds
            `BISYNC_CALL_COUNT=0
             bisync_with_r2() {
              BISYNC_CALL_COUNT=$((BISYNC_CALL_COUNT + 1))
              echo "BISYNC_CALLED n=$BISYNC_CALL_COUNT args=$*" >> "${logFile}"
              if [ $BISYNC_CALL_COUNT -eq 1 ]; then return 7; fi
              ${realRecovery ? 'compose_rclone_filters || return 7' : ''}
              return 0
            }`;

  const resyncStub =
    resyncBehavior === 'success'
      ? `establish_bisync_baseline() {
          echo "RESYNC_CALLED" >> "${logFile}"
          return 0
        }`
      : `establish_bisync_baseline() {
          echo "RESYNC_CALLED_AND_FAILED" >> "${logFile}"
          return 1
        }`;

  return `#!/usr/bin/env bash
# Test harness: stubs + patched daemon body + launch.
set +e
${recordSleepDurations ? `sleep() { echo "SLEEP seconds=$1" >> "${logFile}"; command sleep 0.02; }` : ''}
${bisyncStub}
${realRecovery ? extractTopLevelFunction('recover_vanished_files') : `recover_vanished_files() {
  echo "RECOVER_CALLED" >> "${logFile}"
  return ${recoveryReturns}
}`}
${resyncStub}
cleanup_old_transcripts() { : ; }
${recordCompaction ? `${extractTopLevelFunction('run_vault_session_compaction_after_sync')}
run_daily_vault_session_compaction() { printf 'DAILY_COMPACTION\\n' >> "${logFile}"; }`
    : 'run_vault_session_compaction_after_sync() { : ; }'}
${observeRepair ? `${extractTopLevelFunction('update_sync_status')}
repair_unavailable_restore_files() {
  jq -r '.status' "$SYNC_RUNTIME_DIR/sync-status.json" >> "${logFile}.repair"
  command sleep 0.25
  echo done >> "${logFile}.repair"
}` : `
update_sync_status() {
  echo "STATUS status=$1 err=$2" >> "${logFile}"
}`}
# A minimal R2_BUCKET_NAME is referenced by the listing-glob block.
R2_BUCKET_NAME=test-bucket
CODEFLARE_RUNTIME_ROOT='${runtimeRoot}'
SYNC_RUNTIME_DIR='${runtimeRoot}/sync'
HOME='${runtimeRoot}/home'
USER_HOME="$HOME"
mkdir -p "$HOME" "$SYNC_RUNTIME_DIR/rclone"
touch "$SYNC_RUNTIME_DIR/last-bisync-output.txt"
${realRecovery ? `${extractTopLevelFunction('prepare_managed_resource_filter')}
${extractTopLevelFunction('compose_rclone_filters')}
USER_HOME="$HOME"
MANAGED_RESOURCE_POLICY=mutable
MANAGED_RESOURCE_FILTER_FILE="$SYNC_RUNTIME_DIR/managed.filter"
RCLONE_FILTERS=(--filter '+ .claude/**' --filter '+ /workspace/**')
RECOVERY_FILTER_FILE="$SYNC_RUNTIME_DIR/recovery-filters.txt"
: > "$RECOVERY_FILTER_FILE"
touch "$SYNC_RUNTIME_DIR/rclone/stale.lck"
cat > "$SYNC_RUNTIME_DIR/last-bisync-output.txt" <<'OUTPUT'
ERROR : failed to open source object: lstat /home/user/.claude/settings.json: no such file or directory
ERROR : failed to open source object: lstat /home/user/.claude/settings.json: no such file or directory
ERROR : failed to open source object: lstat /home/user/workspace/user-code.ts: no such file or directory
ERROR : permission denied: lstat /home/user/do-not-exclude: no such file or directory
OUTPUT` : ''}

${patched}

# The production function backgrounds its loop and returns its exact PID.
start_sync_daemon
DAEMON_PID=$SYNC_DAEMON_PID
echo "DAEMON_PID=$DAEMON_PID" >> "${logFile}"
# Distinguish the PID protocol from ordinary production startup messages.
echo "DAEMON_PID=$DAEMON_PID"
# Block on the daemon (tests kill it externally).
wait $DAEMON_PID 2>/dev/null
echo "DAEMON_EXITED" >> "${logFile}"
`;
}

// Spawn a harness, return { pid, scriptPath, logFile, child } so tests
// can send signals and assert on observable behavior.
function spawnHarness(opts, detached = false) {
  const dir = mkdtempSync(join(tmpdir(), 'bisync-harness-'));
  const logFile = join(dir, 'log.txt');
  const scriptPath = join(dir, 'harness.sh');
  writeFileSync(scriptPath, buildHarness({ logFile, ...opts }));
  // Run the harness; the script's first line of stdout is the daemon PID.
  const child = spawn('bash', [scriptPath], { stdio: ['ignore', 'pipe', 'pipe'], detached });
  return { child, logFile, scriptPath, dir };
}

// Helper: wait up to `timeoutMs` for `predicate(readLog())` to return true.
async function waitFor(logFile, predicate, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const log = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
    if (predicate(log)) return log;
    await new Promise((r) => setTimeout(r, 50));
  }
  return existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
}

// Read daemon PID from the harness child's stdout (first line). The
// shell script echoes the PID and then blocks on `wait`.
async function readDaemonPid(child) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      const match = buf.match(/^DAEMON_PID=(\d+)\r?$/m);
      if (match) {
        child.stdout.off('data', onData);
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    };
    const timer = setTimeout(() => {
      child.stdout.off('data', onData);
      reject(new Error('Timeout waiting for daemon PID from harness'));
    }, 2000);
    child.stdout.on('data', onData);
  });
}

function killHarness(child, daemonPid) {
  // Kill the daemon (the subshell running start_sync_daemon) then the
  // wrapper shell. Errors are ignored — both may already be gone.
  try { process.kill(daemonPid, 'SIGKILL'); } catch {}
  try { child.kill('SIGKILL'); } catch {}
}

const daemonBody = extractDaemonBody();

// REQ-AGENT-008: Preseed Deployed to Container on Start
// REQ-SEC-005: R2 files encrypted at rest with SSE-C when operator configures an encryption key
// REQ-SESSION-008: Container restart preserves R2 bucket

describe('entrypoint.sh bisync daemon behavior (real) / REQ-STOR-002 (file persistence) / REQ-STOR-004 (initial sync) / REQ-STOR-005 (graceful shutdown final sync) / REQ-SESSION-003 AC3 (entrypoint initial rclone sync) + AC4 (bisync daemon + SIGUSR1) / REQ-SESSION-011 (graceful shutdown with final sync) / REQ-VAULT-006 (shutdown bisync vault writes) / REQ-OPS-010 (graceful container shutdown) / REQ-MEM-004 (memory dirs in bisync filter)', () => {
  // REQ-MEM-004 AC4: bisync fires on three triggers - cadence (this test),
  // SIGUSR1 from Sync-now button (next test), and final shutdown bisync
  // (REQ-STOR-005 / REQ-VAULT-006, covered in entrypoint-vault.audit.js).
  it('runs bisync within one cadence tick of starting (REQ-STOR-003 AC1 / REQ-STOR-002 AC1 / REQ-MEM-004 AC4: cadence trigger)', async () => {
    // REQ-STOR-003 AC1: periodic rclone bisync runs within the cadence window
    const h = spawnHarness({ daemonBody, bisyncBehavior: 'success' });
    const pid = await readDaemonPid(h.child);
    try {
      // With sleep patched to 1s, the daemon should call bisync_with_r2
      // within ~2s of launching. We give 4s of headroom for slow CI.
      const log = await waitFor(h.logFile, (s) => /STATUS status=success/.test(s), 4000);
      assert.match(log, /BISYNC_CALLED/, 'bisync_with_r2 must be called after the cadence sleep');
      assert.match(log, /STATUS status=syncing/, 'the daemon must publish syncing before each bisync run');
      assert.ok(
        log.indexOf('STATUS status=syncing') < log.indexOf('BISYNC_CALLED'),
        'syncing must be observable before bisync starts so final-sync can arm the correct run',
      );
      assert.match(log, /STATUS status=success/, 'success path must invoke update_sync_status with "success"');
    } finally {
      killHarness(h.child, pid);
    }
  });

  it('disk-space recovery requires explicit Sync now, then resumes periodic sync', async () => {
    // REQ-STOR-041: disk-space recovery remains explicit and observable.
    const h = spawnHarness({ daemonBody, bisyncBehavior: 'success' });
    const marker = join(h.dir, 'runtime/sync/disk-space-blocked');
    writeFileSync(marker, 'blocked');
    const pid = await readDaemonPid(h.child);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      process.kill(pid, 'SIGUSR1');
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(existsSync(marker), true, 'automatic triggers must not clear the block');
      assert.doesNotMatch(readFileSync(h.logFile, 'utf8'), /BISYNC_CALLED|RESYNC_CALLED/);
      process.kill(pid, 'SIGUSR2');
      const recovered = await waitFor(h.logFile, (s) => /BISYNC_CALLED/.test(s));
      assert.match(recovered, /BISYNC_CALLED/);
      assert.equal(existsSync(marker), false);
      const resumed = await waitFor(h.logFile, (s) => (s.match(/BISYNC_CALLED/g) || []).length >= 2);
      assert.ok((resumed.match(/BISYNC_CALLED/g) || []).length >= 2, 'periodic sync must resume');
    } finally { killHarness(h.child, pid); }
  });

  it('failed manual recovery blocks again until a later successful explicit retry', async () => {
    // REQ-STOR-041: disk-space recovery remains explicit and observable.
    const releaseDir = mkdtempSync(join(tmpdir(), 'bisync-release-'));
    const release = join(releaseDir, 'freed');
    const h = spawnHarness({ daemonBody, bisyncBehavior: 'disk-full-until-released', blockReleaseFile: release });
    const pid = await readDaemonPid(h.child);
    const calls = (text) => (text.match(/BISYNC_CALLED/g) || []).length;
    try {
      const first = await waitFor(h.logFile, (s) => /Local disk full/.test(s));
      assert.equal(calls(first), 1);
      process.kill(pid, 'SIGUSR2');
      const second = await waitFor(h.logFile, (s) => calls(s) === 2 && (s.match(/Local disk full/g) || []).length >= 2);
      assert.equal(calls(second), 2);
      process.kill(pid, 'SIGUSR1');
      await new Promise((resolve) => setTimeout(resolve, 1200));
      assert.equal(calls(readFileSync(h.logFile, 'utf8')), 2);
      assert.doesNotMatch(readFileSync(h.logFile, 'utf8'), /RESYNC_CALLED/);
      writeFileSync(release, 'space available');
      process.kill(pid, 'SIGUSR2');
      const successful = await waitFor(h.logFile, (s) => /STATUS status=success/.test(s));
      assert.match(successful, /STATUS status=success/);
      assert.equal(existsSync(join(h.dir, 'runtime/sync/disk-space-blocked')), false);
    } finally { killHarness(h.child, pid); }
  });

  it('REQ-SESSION-043: the published sync daemon PID accepts a final sync signal', async () => {
    // Pause between handler installations while the parent keeps running.
    const h = spawnHarness({ daemonBody: `trap() {
      if [ "\${2:-}" = USR2 ]; then
        printf 'INSTALLING_TRAPS\\n' >> "$HOME/../../log.txt"
        while [ ! -f "$HOME/release-traps" ]; do command sleep 0.02; done
      fi
      builtin trap "$@"
    }
    ${daemonBody}` });
    const pid = await readDaemonPid(h.child);
    const pidFile = join(h.dir, 'runtime/sync/sync-daemon.pid');
    try {
      assert.match(await waitFor(h.logFile, s => s.includes('INSTALLING_TRAPS')), /INSTALLING_TRAPS/);
      assert.equal(existsSync(pidFile), false, 'the PID must not be visible before the daemon installs its wake handlers');
      writeFileSync(join(h.dir, 'runtime/home/release-traps'), '');
      const deadline = Date.now() + 2_000;
      while (!existsSync(pidFile) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(Number(readFileSync(pidFile, 'utf8')), pid);
      process.kill(pid, 'SIGURG');
      assert.match(await waitFor(h.logFile, s => s.includes('BISYNC_CALLED')), /BISYNC_CALLED/);
    } finally {
      killHarness(h.child, pid);
    }
  });

  describe('REQ-SESSION-043: a sync signal just before the cadence wait starts a manual cycle', () => {
    for (const boundary of ['before-pid', 'after-pid']) it(boundary, async t => {
      const h = spawnHarness({ recordCompaction: true, daemonBody: `
    sleep() { exec /bin/sleep "$((10))"; }
    signal_at_boundary() {
      BOUNDARY_SIGNALED=1
      kill -USR1 "$BASHPID"
    }
    ${boundary === 'before-pid' ? `set -T
    trap 'if [[ $BASH_COMMAND == "SYNC_SLEEP_PID=\\$!" && -z "\${BOUNDARY_SIGNALED:-}" ]]; then signal_at_boundary; fi' DEBUG` : ''}
    wait() {
      if [ -n "\${SYNC_SLEEP_PID:-}" ]; then
        if [ "$BISYNC_CALL_COUNT" -gt 0 ]; then
          printf 'NEXT_CADENCE\\n' >> "$HOME/../../log.txt"
        elif [ "${boundary}" = after-pid ] && [ -z "\${BOUNDARY_SIGNALED:-}" ]; then
          signal_at_boundary
        fi
      fi
      builtin wait "$@"
    }
    ${daemonBody}` }, true);
      const closed = new Promise(resolve => h.child.once('close', resolve));
      t.after(async () => {
        if (h.child.pid) {
          try { process.kill(-h.child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
        }
        await closed;
      });
      await readDaemonPid(h.child);
      const log = await waitFor(h.logFile, s => s.includes('NEXT_CADENCE'), 2_000);
      assert.match(log, /STATUS status=success[\s\S]*NEXT_CADENCE/, 'the signal must complete sync before the ten-second cadence');
      assert.doesNotMatch(log, /DAILY_COMPACTION/, 'a signaled sync must not run daily compaction');
    });
  });

  // REQ-MEM-004 AC4: SIGUSR1 trigger (Sync-now button).
  it('ordinary sync acknowledges before repair and a final-sync wake skips repair', async () => {
    const { child, logFile, dir } = spawnHarness({ daemonBody, observeRepair: true });
    const pid = await readDaemonPid(child);
    const sync = join(dir, 'runtime/sync');
    const status = () => JSON.parse(readFileSync(join(sync, 'sync-status.json'), 'utf8'));
    try {
      assert.match(await waitFor(join(sync, 'sync-daemon.pid'), text => !!text), /^\d+\s*$/);
      writeFileSync(join(sync, 'restore-quarantine.json'), '{}');
      process.kill(pid, 'SIGUSR1');
      const repair = await waitFor(`${logFile}.repair`, text => text.includes('done'));
      assert.equal(repair, 'success\ndone\n');
      const previous = status().ts;
      process.kill(pid, 'SIGURG');
      const logs = await waitFor(logFile, text => text.includes('BISYNC_CALLED n=2'));
      assert.match(logs, /BISYNC_CALLED n=2/);
      const observation = await waitFor(join(sync, 'sync-status.json'), text => {
        try { const entry = JSON.parse(text); return entry.status === 'success' && entry.ts > previous; } catch { return false; }
      });
      assert.equal(JSON.parse(observation).status, 'success');
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(readFileSync(`${logFile}.repair`, 'utf8'), repair);
    } finally {
      killHarness(child, pid);
    }
  });

  it('SIGUSR1 interrupts the cadence sleep and triggers bisync immediately (REQ-STOR-003 AC2 / REQ-STOR-015 AC5 / REQ-MEM-004 AC4: SIGUSR1 trigger)', async () => {
    // REQ-STOR-003 AC2: sleep is interruptible by an external signal
    // Use sleep 10 in the patched daemon to make the test deterministic:
    // without SIGUSR1, bisync would not fire for 10s; with SIGUSR1, the
    // `wait $SYNC_SLEEP_PID` returns >128 within ~50ms.
    const slowerBody = daemonBody.replace(/sleep [0-9]+(?!\d)/g, 'sleep 10');
    const h = spawnHarness({ daemonBody: slowerBody, bisyncBehavior: 'success' });
    const pid = await readDaemonPid(h.child);
    try {
      // Wait briefly for the trap to install + the daemon to enter sleep.
      await new Promise((r) => setTimeout(r, 300));
      // Send SIGUSR1 — daemon should interrupt and bisync within ~1s.
      process.kill(pid, 'SIGUSR1');
      const log = await waitFor(h.logFile, (s) => /BISYNC_CALLED/.test(s), 3000);
      assert.match(log, /BISYNC_CALLED/,
        'SIGUSR1 must interrupt the 10s sleep and fire bisync within ~1s');
    } finally {
      killHarness(h.child, pid);
    }
  });

  it('N SIGUSR1s arriving mid-flight coalesce into exactly one rerun (REQ-STOR-003 AC2 / REQ-STOR-015 AC5: in-flight coalesce branch)', async () => {
    // REQ-STOR-003 AC2: signals delivered while a bisync is mid-flight coalesce into exactly one rerun
    // The spec wording for AC5 is: "a SIGUSR1 sent to the bisync daemon
    // while a bisync is already in flight causes exactly one rerun
    // after the current cycle completes (N concurrent signals coalesce
    // to one rerun, not N)." The sleep-interrupt test above only
    // covers the BISYNC_REQUESTED=1 branch; this test covers the
    // BISYNC_RERUN_REQUESTED=1 branch (entrypoint.sh:646 trap, with
    // BISYNC_IN_FLIGHT=1 active).
    //
    // Mechanism: bisync_with_r2 blocks on a sentinel file the test
    // controls. Daemon enters the in-flight state. Test fires 5
    // SIGUSR1s while bisync is blocked. Test releases the block.
    // The daemon must run EXACTLY ONE additional bisync (n=2), not 5.
    const releaseFile = join(tmpdir(), `bisync-release-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    const h = spawnHarness({
      daemonBody: daemonBody.replace(
        'sleep $((CONSECUTIVE_FAILURES > 0 ? 120 : 900))',
        'sleep $((BISYNC_CALL_COUNT > 0 ? 10 : 1))',
      ),
      bisyncBehavior: 'block-until-released',
      blockReleaseFile: releaseFile,
    });
    const pid = await readDaemonPid(h.child);
    try {
      // Wait until the daemon enters the first bisync (now blocked).
      const active = await waitFor(h.logFile, (s) => /BISYNC_CALLED n=1/.test(s), 4000);
      assert.match(active, /BISYNC_CALLED n=1/, 'first cycle must be active before triggers are sent');
      // Fire 5 SIGUSR1s mid-flight. BISYNC_IN_FLIGHT=1, so each trap
      // call sets BISYNC_RERUN_REQUESTED=1 (idempotent — N signals
      // collapse to one rerun, not N).
      for (let i = 0; i < 5; i++) {
        process.kill(pid, 'SIGUSR1');
        // Space deliveries across the fixture's 50ms blocking poll so this
        // exercises repeated active-cycle requests, not only OS signal merging.
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.equal(existsSync(releaseFile), false, 'all triggers precede release of the active cycle');
      // Release the in-flight bisync. The daemon now finishes cycle 1,
      // sees BISYNC_RERUN_REQUESTED=1, runs ONE rerun (cycle 2), then
      // continues to the next sleep.
      writeFileSync(releaseFile, '');
      // Wait for the rerun (n=2) to appear.
      const completed = await waitFor(h.logFile,
        (s) => (s.match(/STATUS status=success/g) || []).length === 2, 5000);
      assert.equal((completed.match(/STATUS status=success/g) || []).length, 2,
        'both the blocked cycle and its real daemon rerun must publish successful completion');
      // The first fixture cadence is one second, later natural cadences ten.
      // Observe queued reruns without counting unrelated scheduled cycles.
      await new Promise((r) => setTimeout(r, 3500));
      const finalLog = readFileSync(h.logFile, 'utf8');
      const matches = finalLog.match(/BISYNC_CALLED n=\d+/g) || [];
      const ns = matches.map((m) => m.match(/n=(\d+)/)[1]);
      assert.deepEqual(ns, ['1', '2'],
        'five active-cycle triggers must produce only the original cycle and one rerun');
      assert.equal((finalLog.match(/STATUS status=success/g) || []).length, 2);
      assert.doesNotMatch(finalLog, /RECOVER_CALLED|RESYNC_CALLED|STATUS status=failed/,
        'ordinary triggers must not enter recovery or baseline fallback');
    } finally {
      // Make sure the daemon never hangs the test cleanup.
      try { writeFileSync(releaseFile, ''); } catch { /* ignore */ }
      killHarness(h.child, pid);
    }
  });

  it('daemon retries two minutes after transient failure and continues the cycle (REQ-STOR-003 AC4)', async () => {
    // A single failure must not stop the daemon. The next requested wait is two minutes,
    // while the initial healthy cadence remains fifteen minutes.
    const h = spawnHarness({
      daemonBody,
      bisyncBehavior: 'failure',
      recoveryReturns: 1, // nothing to recover -> CONSECUTIVE_FAILURES increments
      resyncBehavior: 'success',
      listingPresent: true,
      recordSleepDurations: true,
    });
    const pid = await readDaemonPid(h.child);
    try {
      // Wait for at least two BISYNC_CALLED entries to confirm the daemon
      // looped rather than exiting after the first failure.
      const log = await waitFor(h.logFile, (s) => (s.match(/BISYNC_CALLED args=/g) || []).length >= 2, 6000);
      const callCount = (log.match(/BISYNC_CALLED args=/g) || []).length;
      assert.ok(
        callCount >= 2,
        `daemon must continue the cycle after transient failure; got ${callCount} bisync call(s)`
      );
      assert.deepEqual([...log.matchAll(/SLEEP seconds=(\d+)/g)].slice(0, 2).map((match) => match[1]), ['900', '120']);
      // Status must have been updated to "failed" (not "success") on the failed cycle
      assert.match(log, /STATUS status=failed/, 'failure path must call update_sync_status with "failed"');
    } finally {
      killHarness(h.child, pid);
    }
  });

  it('REQ-STOR-003 AC5: real vanished-file parsing excludes once, preserves workspace retry, and clears stale locks', async () => {
    const h = spawnHarness({
      daemonBody,
      bisyncBehavior: 'recover-then-success',
      realRecovery: true,
    });
    const pid = await readDaemonPid(h.child);
    try {
      const log = await waitFor(h.logFile, (s) => /STATUS status=success/.test(s), 5000);
      assert.match(log, /STATUS status=success err=null/, 'recovered cycle must publish successful completion');
      assert.doesNotMatch(log, /STATUS status=failed|RESYNC_CALLED/,
        'recoverable failure must not consume the failure budget or force a baseline');
      assert.equal(readFileSync(join(h.dir, 'runtime/sync/recovery-filters.txt'), 'utf8'), '- .claude/settings.json\n',
        'duplicate transient config errors exclude once; workspace and unrelated errors must not become exclusions');
      assert.equal(readFileSync(join(h.dir, 'runtime/sync/effective-normal.filter'), 'utf8'),
        '- .claude/settings.json\n+ .claude/**\n+ /workspace/**\n',
        'rclone first-match filter contract: recovered exclusions must precede positive persistence rules');
      assert.equal(existsSync(join(h.dir, 'runtime/sync/rclone/stale.lck')), false,
        'retry must not retain the failed cycle lock');
    } finally {
      killHarness(h.child, pid);
    }
  });

  it('REQ-STOR-045 AC1+AC3 / REQ-STOR-002 AC1: three consecutive failures trigger resync fallback', async () => {
    // REQ-STOR-045 AC1: after 3 consecutive unrecoverable failures, daemon falls back to --resync
    // bisync always fails (return 7), recover_vanished_files returns 1
    // (no recovery), so CONSECUTIVE_FAILURES accumulates and the resync
    // fallback fires on the third iteration.
    const h = spawnHarness({
      daemonBody,
      bisyncBehavior: 'failure',
      recoveryReturns: 1,
      resyncBehavior: 'success',
      listingPresent: true,
    });
    const pid = await readDaemonPid(h.child);
    try {
      const log = await waitFor(h.logFile, (s) => /RESYNC_CALLED/.test(s) && /STATUS status=success err=null/.test(s), 8000);
      assert.match(log, /RESYNC_CALLED/,
        'three consecutive failures must invoke establish_bisync_baseline (the --resync fallback)');
      const beforeFallback = log.slice(0, log.indexOf('RESYNC_CALLED'));
      assert.deepEqual(beforeFallback.split('\n').filter(line => line.startsWith('STATUS ')), [
        'STATUS status=syncing err=null',
        'STATUS status=failed err=Bisync exit code 7',
        'STATUS status=syncing err=null',
        'STATUS status=failed err=Bisync exit code 7',
        'STATUS status=syncing err=null',
        'STATUS status=failed err=Bisync exit code 7',
        'STATUS status=failed err=Resync fallback triggered',
      ], 'fallback must follow three published failure cycles, never the first or second');
      assert.match(log, /STATUS status=failed/,
        'failure path must call update_sync_status with "failed" before the resync fallback');
      assert.match(log, /STATUS status=success err=null/,
        'a successful fallback must publish recovery instead of leaving failed status visible');
    } finally {
      killHarness(h.child, pid);
    }
  });

  it('REQ-STOR-045 AC2: uses protected workdir listings before forcing immediate resync', async () => {
    const h = spawnHarness({
      daemonBody,
      bisyncBehavior: 'failure',
      recoveryReturns: 1,
      resyncBehavior: 'success',
      listingPresent: true,
    });
    const pid = await readDaemonPid(h.child);
    try {
      await waitFor(h.logFile, (s) => /BISYNC_CALLED/.test(s), 3000);
      await new Promise((resolve) => setTimeout(resolve, 250));
      const first = readFileSync(h.logFile, 'utf8');
      assert.doesNotMatch(first, /RESYNC_CALLED/, 'one failure with protected listings must not force immediate resync');
    } finally {
      killHarness(h.child, pid);
    }
  });

  it('REQ-STOR-045 AC2: forces immediate resync when protected workdir listings are absent', async () => {
    const h = spawnHarness({
      daemonBody,
      bisyncBehavior: 'failure',
      recoveryReturns: 1,
      resyncBehavior: 'success',
    });
    const pid = await readDaemonPid(h.child);
    try {
      const log = await waitFor(h.logFile, (s) => /RESYNC_CALLED/.test(s), 3000);
      assert.match(log, /RESYNC_CALLED/);
    } finally {
      killHarness(h.child, pid);
    }
  });
});

describe('REQ-STOR-003 / REQ-SESSION-011: quiet rclone keeps summaries', () => {
  it('an explicit empty verbosity argument reaches periodic and final bisync without -v', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bisync-quiet-'));
    const script = join(dir, 'harness.sh');
    const output = join(dir, 'output.log');
    const functionBody = extractTopLevelFunction('bisync_with_r2');
    writeFileSync(script, `#!/usr/bin/env bash
set -e
CODEFLARE_RUNTIME_ROOT='${dir}/runtime'
SYNC_RUNTIME_DIR="$CODEFLARE_RUNTIME_ROOT/sync"
USER_HOME='${dir}/home'
R2_BUCKET_NAME=test-bucket
RCLONE_CONFIG='${dir}/rclone.conf'
SESSION_MODE=default
RECOVERY_FILTER_FILE='${dir}/filter'
RCLONE_FILTERS=()
mkdir -p "$SYNC_RUNTIME_DIR/rclone" "$USER_HOME"
cleanup_main_transcripts() { :; }
cleanup_remote_pi_transcript_conflicts() { :; }
record_sync_disk_failure() { :; }
repair_hook_exec_bits() { :; }
pgrep() { return 1; }
timeout() { shift; "$@"; }
rclone() {
  case "$1" in delete|deletefile) return 0;; bisync) ;; *) return 1;; esac
  printf 'ARGS:%s\\n' "$*"
  case " $* " in *' -v '*) printf 'Transferred: secret/path.txt\\n';; esac
  printf 'Transferred: 1 / 1, 100%%\\nElapsed time: 1.0s\\n'
}
${functionBody}
bisync_with_r2 ""
cat "$CODEFLARE_RUNTIME_ROOT/sync/last-bisync-output.txt"
`, { mode: 0o700 });

    const result = spawnSync('bash', [script], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
    writeFileSync(output, result.stdout);
    assert.doesNotMatch(result.stdout, /ARGS:.*(?:^| )-v(?: |$)/m);
    assert.doesNotMatch(result.stdout, /secret\/path\.txt/);
    assert.match(result.stdout, /Transferred: 1 \/ 1, 100%/);
    assert.match(result.stdout, /Elapsed time: 1\.0s/);
  });
});
