// Real behavioral tests for the vault boot path in entrypoint.sh.
//
// These replace the source-string-matching theater in
// host/__audits__/entrypoint-vault.audit.js (which used
// entrypoint.indexOf(...) / .includes(...) / regex on the source text —
// assertions that pass even if the shell logic is replaced with a
// no-op). Per tdd-discipline / engineering-constitution mandate 2, we
// assert on OBSERVABLE SIDE EFFECTS of RUNNING the shell:
//
//   * REQ-MEM-004 AC2: extract the real boot block that orders the calls,
//     stub establish_bisync_baseline + init_user_vault (and the daemon
//     starters) so they append a marker to a log, run the block in a
//     bash subshell, and assert the baseline marker is logged BEFORE the
//     vault-init marker.
//   * REQ-MEM-004 AC3: extract the real init_user_vault body, point it at
//     a temp HOME + temp preseed dir, pre-populate the vault with user
//     content, run init_user_vault TWICE, and assert nothing the user
//     owns was clobbered and no duplicate creation happened.
//   * REQ-VAULT-007 AC5: extract the real init_user_vault body, run it
//     against a preseed plug, assert the plug is copied into
//     Library/Codeflare; run again with identical content and assert the
//     copy is a no-op (mtime unchanged) but a changed preseed plug DOES
//     overwrite (idempotent overwrite-on-diff).
//
// Mirrors the harness pattern in entrypoint-bisync-behavior.test.js:
// extract a function/block body at test time, stub its dependencies with
// bash functions that log, spawn in a bash subshell via spawnSync, assert
// on side effects (log contents, files on disk, mtimes), not source text.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  statSync,
  readdirSync,
  rmSync,
  utimesSync,
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENTRYPOINT = resolve(__dirname, '../../entrypoint.sh');

// ---------------------------------------------------------------------------
// Extraction helpers — read the source ONLY to slice out runnable shell.
// We never assert on the sliced text; we execute it and assert on effects.
// ---------------------------------------------------------------------------

// Extract a top-level `name() { ... }` body (header to matching `^}`),
// same shape as extractDaemonBody() in entrypoint-bisync-behavior.test.js.
function extractFunctionBody(name) {
  const lines = readFileSync(ENTRYPOINT, 'utf8').split('\n');
  let start = -1;
  let end = -1;
  const header = new RegExp(`^${name}\\(\\) \\{`);
  for (let i = 0; i < lines.length; i++) {
    if (start === -1 && header.test(lines[i])) start = i;
    else if (start !== -1 && /^\}$/.test(lines[i])) {
      end = i;
      break;
    }
  }
  if (start === -1 || end === -1) {
    throw new Error(`Could not locate ${name}() in entrypoint.sh`);
  }
  return lines.slice(start, end + 1).join('\n');
}

function mkTmp(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

// Run a bash script, return { status, stdout, stderr }.
function runBash(script) {
  const runtimeRoot = mkTmp('vault-boot-runtime-');
  mkdirSync(join(runtimeRoot, 'locks'), { recursive: true });
  try {
    return spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      timeout: 10_000,
      killSignal: 'SIGKILL',
      env: { ...process.env, CODEFLARE_RUNTIME_ROOT: runtimeRoot },
    });
  } finally {
    rmSync(runtimeRoot, { recursive: true, force: true });
  }
}

// REQ-VAULT-010: Codeflare-authoritative files preseeded into the vault on every boot

describe('entrypoint.sh vault boot behavior (real) / REQ-MEM-004 (vault R2 sync + idempotent init) / REQ-VAULT-007 (preseeded plugs)', () => {
  // -------------------------------------------------------------------------
  // REQ-MEM-004 AC2 — establish_bisync_baseline runs BEFORE init_user_vault.
  // -------------------------------------------------------------------------
  it('runs establish_bisync_baseline BEFORE init_user_vault at boot (REQ-MEM-004 AC2)', () => {
    const dir = mkTmp('vault-boot-order-');
    const logFile = join(dir, 'order.log');
    const startupFunction = extractFunctionBody('complete_managed_curation_startup');

    // Execute the production orchestration function with observable stubs. The two
    // calls under test append markers; unrelated startup dependencies are no-ops.
    // Strip the trailing `&` so the background subshell runs synchronously here.
    const script = `
      set +e
      establish_bisync_baseline() {
        echo "BASELINE $(date +%s%N)" >> "${logFile}"
        return 0
      }
      init_user_vault() {
        echo "VAULT_INIT $(date +%s%N)" >> "${logFile}"
        return 0
      }
      prepare_managed_resource_filter() { :; }
relay_managed_pi_extensions() { :; }
      configure_pi_hermes_memory() { :; }
      release_agent_pty_after_fast_start_updates() { :; }
      renice() { :; }
      ionice() { :; }
      start_sync_daemon() { echo "SYNC_DAEMON" >> "${logFile}"; }
      start_vault_monitor_daemon() { echo "VAULT_MONITOR" >> "${logFile}"; }
      start_silverbullet_supervisor() { echo "SB_SUPERVISOR" >> "${logFile}"; }
      RCLONE_CONFIG_RESULT=0
      STEP1_RESULT=0
      SESSION_MODE=default

      ${startupFunction.replace(/\) &$/m, ')')}
      complete_managed_curation_startup

      wait 2>/dev/null
    `;

    const res = runBash(script);
    assert.equal(res.status, 0, `boot block must run cleanly; stderr: ${res.stderr}`);
    assert.ok(existsSync(logFile), 'boot block must have produced a log');
    const log = readFileSync(logFile, 'utf8');

    const baselineIdx = log.indexOf('BASELINE');
    const vaultIdx = log.indexOf('VAULT_INIT');
    assert.notEqual(baselineIdx, -1, 'establish_bisync_baseline must be invoked at boot');
    assert.notEqual(vaultIdx, -1, 'init_user_vault must be invoked at boot');
    assert.ok(
      baselineIdx < vaultIdx,
      `establish_bisync_baseline must run BEFORE init_user_vault so the R2 pull ` +
        `precedes the skeleton write. Got log:\n${log}`,
    );
  });

  // -------------------------------------------------------------------------
  // REQ-MEM-004 AC3 — init_user_vault is existence-guarded idempotent.
  // REQ-VAULT-007 AC5 — per-boot Library/Codeflare plug copy is idempotent
  //                     overwrite-on-diff.
  // Both exercise the SAME real init_user_vault body, so they share a file
  // with separate it() blocks per the task brief.
  // -------------------------------------------------------------------------

  // Build a runnable harness around the real init_user_vault body:
  //  - point USER_HOME at a temp dir
  //  - override PRESEED_DIR (it is `local` inside the function, so we
  //    patch the literal assignment to our temp preseed root)
  //  - default to disabling graphify; the offline merge bridge may supply its
  //    isolated CLI directory instead (never the real user's graph workspace)
  // Returns the rendered script that runs init_user_vault N times.
  function buildInitVaultHarness({ userHome, preseedDir, pluginDir = join(preseedDir, 'plugins'), runs = 1, graphifyBin }) {
    let body = extractFunctionBody('init_user_vault');
    // Repoint the function's local PRESEED_DIR at our temp preseed root.
    body = body.replace(
      /local PRESEED_DIR=\/opt\/silverbullet-preseed/,
      `local PRESEED_DIR=${preseedDir}`,
    );
    const calls = Array.from({ length: runs }, () => 'init_user_vault >/dev/null 2>&1').join('\n');
    return `
      set +e
      ${graphifyBin ? `export HOME=${JSON.stringify(userHome)} PYTHONPATH="" PYTHONNOUSERSITE=1 PYTHONDONTWRITEBYTECODE=1
      export PATH=${JSON.stringify(graphifyBin)}:/usr/local/bin:/usr/bin:/bin` : `command() {
        if [ "$1" = "-v" ] && [ "$2" = "graphify" ]; then return 1; fi
        builtin command "$@"
      }`}
      USER_HOME=${userHome}
      PLUGIN_DIR=${pluginDir}
      export USER_HOME PLUGIN_DIR

      ${body}

      ${calls}
    `;
  }

  it('init_user_vault does not clobber existing user vault content on re-run (REQ-MEM-004 AC3)', () => {
    const root = mkTmp('vault-idem-');
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    const vault = join(userHome, 'Vault');

    // A preseed page (preseed-authoritative — overwrite-on-diff) and a
    // user note (user-owned — must never be touched).
    mkdirSync(preseedDir, { recursive: true });
    writeFileSync(join(preseedDir, 'Index.md'), 'PRESEED INDEX V1\n');

    // Pre-populate the vault as a "returning session" would look after the
    // R2 pull: a user note + a populated graph + the preseed page already
    // matching preseed (so the overwrite-on-diff branch is a no-op).
    mkdirSync(join(vault, 'Notes'), { recursive: true });
    mkdirSync(join(vault, 'graphify-out'), { recursive: true });
    const userNote = join(vault, 'Notes', 'my-secret-note.md');
    writeFileSync(userNote, 'USER WROTE THIS — do not touch\n');
    writeFileSync(join(vault, 'Index.md'), 'PRESEED INDEX V1\n'); // identical to preseed
    const populatedGraph = '{"directed":true,"nodes":[{"id":"real"}],"links":[]}';
    writeFileSync(join(vault, 'graphify-out', 'graph.json'), populatedGraph);

    // Run init_user_vault TWICE.
    const res = runBash(buildInitVaultHarness({ userHome, preseedDir, runs: 2 }));
    assert.equal(res.status, 0, `init_user_vault must run cleanly; stderr: ${res.stderr}`);

    // User note untouched (content + only one copy, no duplication).
    assert.ok(existsSync(userNote), 'user note must survive init_user_vault');
    assert.equal(
      readFileSync(userNote, 'utf8'),
      'USER WROTE THIS — do not touch\n',
      'init_user_vault must NOT overwrite user-owned Notes content',
    );
    const notes = readdirSync(join(vault, 'Notes'));
    assert.deepEqual(notes, ['my-secret-note.md'], 'init_user_vault must not create stray Notes files');

    // Populated graph must be preserved (recreate-if-missing only).
    assert.equal(
      readFileSync(join(vault, 'graphify-out', 'graph.json'), 'utf8'),
      populatedGraph,
      'init_user_vault must NOT overwrite a populated graphify-out/graph.json with the empty stub',
    );

    // Skeleton dirs the function guarantees exist (mkdir -p, idempotent).
    for (const d of ['Raw/Sessions', 'Notes', 'References', 'graphify-out', '.silverbullet/_plug']) {
      assert.ok(existsSync(join(vault, d)), `init_user_vault must ensure ~/Vault/${d} exists`);
    }
  });

  it('REQ-VAULT-001 AC5: initializer creates missing Uploads and Temporary and preserves user content on re-run', (t) => {
    const root = mkTmp('vault-trays-');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    const note = join(userHome, 'Vault', 'Notes', 'retained.md');
    mkdirSync(dirname(note), { recursive: true });
    mkdirSync(preseedDir);
    writeFileSync(note, 'restored user note\n');
    for (const tray of ['Uploads', 'Temporary']) {
      assert.equal(existsSync(join(userHome, tray)), false);
    }

    const script = buildInitVaultHarness({ userHome, preseedDir });
    const first = runBash(script);
    assert.equal(first.status, 0, first.stderr);
    for (const tray of ['Uploads', 'Temporary']) {
      assert.ok(statSync(join(userHome, tray)).isDirectory(), `${tray} must be created by init_user_vault`);
      writeFileSync(join(userHome, tray, 'user.txt'), `${tray} user bytes\n`);
    }
    assert.equal(readFileSync(note, 'utf8'), 'restored user note\n');

    const second = runBash(script);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readFileSync(note, 'utf8'), 'restored user note\n');
    for (const tray of ['Uploads', 'Temporary']) {
      assert.equal(readFileSync(join(userHome, tray, 'user.txt'), 'utf8'), `${tray} user bytes\n`);
    }
  });

  it('REQ-VAULT-001 AC3: creates missing Raw/Pasted on first initialization and restores it on reinitialization', (t) => {
    const root = mkTmp('vault-pasted-');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    mkdirSync(preseedDir);
    const pasted = join(userHome, 'Vault', 'Raw', 'Pasted');
    const script = buildInitVaultHarness({ userHome, preseedDir });
    assert.equal(existsSync(pasted), false);
    for (let boot = 0; boot < 2; boot++) {
      const result = runBash(script);
      assert.equal(result.status, 0, result.stderr);
      assert.ok(statSync(pasted).isDirectory());
      rmSync(pasted, { recursive: true });
    }
  });

  it('REQ-VAULT-001 AC2: readiness reconstructs the merged graph from restored source artifacts, excluding stale merged input', (t) => {
    const python = process.env.GRAPHIFY_TEST_PYTHON;
    assert.ok(python, 'Use the existing offline Graphify interpreter supplied by host CI; never install or stub it');
    const root = mkTmp('vault-boot-offline-merge-');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const userHome = join(root, 'home');
    const remote = join(root, 'remote');
    const preseedDir = join(root, 'preseed');
    const bin = join(root, 'bin');
    for (const path of [userHome, remote, preseedDir, bin]) mkdirSync(path);
    const put = (path, bytes) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    };
    const sourcePath = 'Vault/graphify-out/vault-graph.json';
    const sourceBytes = JSON.stringify({ directed: false, multigraph: false, graph: {},
      nodes: [
        { id: 'note', label: 'RestoredNote', source_file: 'Notes/saved.md' },
        { id: 'capture', label: 'RestoredCapture', source_file: 'Raw/Sessions/saved.md' },
      ], links: [{ source: 'note', target: 'capture', relation: 'references' }] });
    const staleBytes = JSON.stringify({ directed: false, multigraph: false, graph: {},
      nodes: [{ id: 'stale', label: 'StaleMergedInput', source_file: 'obsolete.md' }], links: [] });
    put(join(remote, sourcePath), sourceBytes);
    put(join(remote, 'Vault/graphify-out/vault-extract-initialized'), '1\n');
    put(join(remote, '.graphify/global-graph.json'), staleBytes);
    put(join(remote, '.graphify/global-manifest.json'), '{"version":1,"repos":{"obsolete":{}}}\n');
    put(join(remote, 'Vault/graphify-out/graph.json'), staleBytes);

    // Same production filter/composition slices as entrypoint-rclone-filters:
    // restore local fixture artifacts, not a substitute filtering algorithm.
    const entrypoint = readFileSync(ENTRYPOINT, 'utf8');
    const filterStart = entrypoint.indexOf('if [ "${SESSION_MODE:-default}" = "advanced" ]; then');
    const filterEnd = entrypoint.indexOf('# ============================================================================\n# Recovery filter', filterStart);
    const policyStart = entrypoint.indexOf('prepare_managed_resource_filter() {');
    const policyEnd = entrypoint.indexOf('\n# Step 1: One-way sync FROM R2 TO local', policyStart);
    assert.ok(filterStart >= 0 && filterEnd > filterStart && policyStart >= 0 && policyEnd > policyStart);
    const restored = runBash(`
      set -eu
      USER_HOME=${JSON.stringify(userHome)}
      SESSION_MODE=advanced
      SESSION_ID=offline-boot
      SYNC_MODE=full
      SYNC_POLICY_MODE=include
      MANAGED_RESOURCE_POLICY=mutable
      mkdir -p "$CODEFLARE_RUNTIME_ROOT/sync"
      MANAGED_RESOURCE_FILTER_FILE="$CODEFLARE_RUNTIME_ROOT/sync/managed.filter"
      RECOVERY_FILTER_FILE="$CODEFLARE_RUNTIME_ROOT/sync/recovery.filter"
      : > "$RECOVERY_FILTER_FILE"
      ${entrypoint.slice(filterStart, filterEnd)}
      ${entrypoint.slice(policyStart, policyEnd)}
      compose_rclone_filters
      rclone copy --config /dev/null "\${RCLONE_EFFECTIVE_FILTERS[@]}" ${JSON.stringify(remote)} "$USER_HOME"
    `);
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(readFileSync(join(userHome, sourcePath), 'utf8'), sourceBytes);
    const globalGraph = join(userHome, '.graphify', 'global-graph.json');
    const manifest = join(userHome, '.graphify', 'global-manifest.json');
    assert.equal(existsSync(globalGraph), false);
    assert.equal(existsSync(manifest), false);
    assert.equal(existsSync(join(userHome, 'Vault/graphify-out/graph.json')), false);

    // Reuse actualFixture's offline CLI protocol. No extraction/model command,
    // fake merger or fake lock: real global add runs under real fixture flock.
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    put(join(bin, 'graphify'), `#!/bin/sh\nexec ${quote(python)} -m graphify "$@"\n`);
    chmodSync(join(bin, 'graphify'), 0o755);
    const boot = runBash(buildInitVaultHarness({ userHome, preseedDir, graphifyBin: bin }));
    assert.equal(boot.status, 0, boot.stderr);
    assert.equal(existsSync(globalGraph), false, 'boot leaves graph publication until workspace readiness');
    const opened = runBash(`
      export HOME=${quote(userHome)} PATH=${quote(bin)}:"$PATH"
      bash ${quote(resolve(__dirname, '../../scripts/publish-workspace-graphs.sh'))} ${quote(userHome)} ${quote(join(userHome, 'workspace'))}
    `);
    assert.equal(opened.status, 0, opened.stderr);
    const merged = JSON.parse(readFileSync(globalGraph, 'utf8'));
    assert.deepEqual(merged.nodes.map(node => node.label).sort(), ['RestoredCapture', 'RestoredNote']);
    const labels = new Map(merged.nodes.map(node => [node.id, node.label]));
    assert.deepEqual(merged.links.map(link => ({
      endpoints: [labels.get(link.source), labels.get(link.target)].sort(), relation: link.relation,
    })), [{ endpoints: ['RestoredCapture', 'RestoredNote'], relation: 'references' }]);
    const repos = JSON.parse(readFileSync(manifest, 'utf8')).repos;
    assert.deepEqual(Object.keys(repos), ['user_vault']);
    assert.equal(repos.user_vault.source_path, join(userHome, sourcePath));
    assert.equal(readFileSync(join(userHome, sourcePath), 'utf8'), sourceBytes);
    assert.equal(readFileSync(join(remote, '.graphify/global-graph.json'), 'utf8'), staleBytes);
  });

  it('REQ-VAULT-010 AC2: authoritative page refresh preserves bytes and mtimes in every user-owned content directory', (t) => {
    const root = mkTmp('vault-owned-');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    const vault = join(userHome, 'Vault');
    mkdirSync(preseedDir);
    const retained = [];
    const oldTime = new Date('2025-02-03T04:05:06Z');
    for (const directory of ['Notes', 'References', 'Inbox', 'Journal', 'Raw/Pasted', 'Raw/Sessions']) {
      const path = join(vault, directory, 'nested', 'user.md');
      const bytes = Buffer.from(`User-owned ${directory}\n\0\u00e9\n`);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
      utimesSync(path, oldTime, oldTime);
      retained.push({ path, bytes, mtime: statSync(path).mtimeMs });
      const preseedPath = join(preseedDir, directory, 'nested', 'user.md');
      mkdirSync(dirname(preseedPath), { recursive: true });
      writeFileSync(preseedPath, 'must not replace user content\n');
    }
    const script = buildInitVaultHarness({ userHome, preseedDir });
    for (const revision of ['first', 'second']) {
      for (const page of ['CONFIG.md', 'README.md', 'STYLES.md']) {
        writeFileSync(join(preseedDir, page), `${revision} authoritative ${page}\n`);
      }
      const result = runBash(script);
      assert.equal(result.status, 0, result.stderr);
      for (const page of ['CONFIG.md', 'README.md', 'STYLES.md']) {
        assert.equal(readFileSync(join(vault, page), 'utf8'), `${revision} authoritative ${page}\n`);
      }
      for (const { path, bytes, mtime } of retained) {
        assert.deepEqual(readFileSync(path), bytes, path);
        assert.equal(statSync(path).mtimeMs, mtime, path);
      }
    }
  });

  for (const restored of [false, true]) {
    it(`REQ-VAULT-010 AC3: initializer never writes a partial built-in library (${restored ? 'restored user overlay' : 'fresh Vault'})`, (t) => {
      const root = mkTmp('vault-no-builtin-overlay-');
      t.after(() => rmSync(root, { recursive: true, force: true }));
      const userHome = join(root, 'home');
      const preseedDir = join(root, 'preseed');
      const vault = join(userHome, 'Vault');
      const builtin = join(vault, 'Library', 'Std');
      const userPage = join(builtin, 'Query.md');
      const userBytes = 'User-retained old overlay\n';
      const userTime = new Date('2025-04-05T06:07:08Z');
      // Competing built-in pages must not be copied, even if present in preseed.
      // A Codeflare plug is a positive control that real initialization ran.
      mkdirSync(join(preseedDir, 'Library', 'Std'), { recursive: true });
      mkdirSync(join(preseedDir, 'plugs', 'activity'), { recursive: true });
      writeFileSync(join(preseedDir, 'Library', 'Std', 'Query.md'), 'partial replacement\n');
      writeFileSync(join(preseedDir, 'Library', 'Std', 'Widgets.md'), 'partial addition\n');
      if (restored) {
        mkdirSync(builtin, { recursive: true });
        writeFileSync(userPage, userBytes);
        utimesSync(userPage, userTime, userTime);
      }
      const script = buildInitVaultHarness({ userHome, preseedDir });
      for (const version of ['first', 'second']) {
        writeFileSync(join(preseedDir, 'plugs', 'activity', 'activity.plug.js'), `${version} managed plug\n`);
        const result = runBash(script);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(readFileSync(join(vault, 'Library', 'Codeflare', 'activity.plug.js'), 'utf8'), `${version} managed plug\n`);
        assert.deepEqual(readdirSync(join(vault, 'Library')).sort(), restored ? ['Codeflare', 'Std'] : ['Codeflare']);
        if (restored) {
          assert.deepEqual(readdirSync(builtin), ['Query.md']);
          assert.equal(readFileSync(userPage, 'utf8'), userBytes);
          assert.equal(statSync(userPage).mtimeMs, userTime.getTime());
        } else {
          assert.equal(existsSync(builtin), false, 'fresh initialization must not create a partial built-in overlay');
        }
      }
    });
  }

  it('REQ-VAULT-010 AC4: seeds a valid empty graph only when absent and preserves populated graph bytes on rerun', (t) => {
    const root = mkTmp('vault-empty-graph-');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    mkdirSync(preseedDir);
    const graph = join(userHome, 'Vault', 'graphify-out', 'graph.json');
    const script = buildInitVaultHarness({ userHome, preseedDir });
    assert.equal(existsSync(graph), false);
    const first = runBash(script);
    assert.equal(first.status, 0, first.stderr);
    // Intentional serialized graph contract, not a snapshot of implementation.
    assert.deepEqual(JSON.parse(readFileSync(graph, 'utf8')), {
      directed: true, multigraph: false, graph: {}, nodes: [], links: [],
    });
    const populated = '{"directed":true,"multigraph":false,"graph":{},"nodes":[{"id":"retained"}],"links":[]}\n';
    writeFileSync(graph, populated);
    const second = runBash(script);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readFileSync(graph, 'utf8'), populated);
  });

  for (const page of ['README.md', 'STYLES.md']) {
    for (const state of ['changed', 'unchanged']) {
      it(`REQ-VAULT-023 AC1: ${page} ${state} bytes receive the preseed mtime on each boot`, (t) => {
        const root = mkTmp('vault-page-mtime-');
        t.after(() => rmSync(root, { recursive: true, force: true }));
        const userHome = join(root, 'home');
        const preseedDir = join(root, 'preseed');
        const vault = join(userHome, 'Vault');
        mkdirSync(preseedDir);
        mkdirSync(vault, { recursive: true });
        const source = join(preseedDir, page);
        const target = join(vault, page);
        writeFileSync(source, `authoritative ${page}\n`);
        const sourceTime = new Date('2025-03-04T05:06:07Z');
        utimesSync(source, sourceTime, sourceTime);
        const script = buildInitVaultHarness({ userHome, preseedDir });
        for (let boot = 0; boot < 2; boot++) {
          writeFileSync(target, state === 'changed' ? `stale boot ${boot}\n` : readFileSync(source));
          const drifted = new Date('2026-07-08T09:10:11Z');
          utimesSync(target, drifted, drifted);
          const result = runBash(script);
          assert.equal(result.status, 0, result.stderr);
          assert.deepEqual(readFileSync(target), readFileSync(source));
          assert.equal(statSync(target).mtimeMs, statSync(source).mtimeMs);
        }
      });
    }
  }

  // -------------------------------------------------------------------------
  // Deterministic preseed-page mtimes — the warm 2nd-start "stuck preparing"
  // fix for the force-overwritten authoritative config pages (CONFIG/README/
  // STYLES). The SW sync engine keys "changed on secondary" off lastModified; a
  // fresh boot mtime on a byte-identical page diverges from the REQ-VAULT-023
  // persisted sync snapshot and re-enqueues an index op every watch-poll.
  // init_user_vault must stamp these pages with the immutable preseed source
  // mtime on EVERY boot (even when cmp-skip leaves content untouched). Index.md
  // is exempt — it is create-if-missing (see the no-clobber test below).
  // -------------------------------------------------------------------------
  it('stamps codeflare-authoritative config pages with the deterministic preseed mtime even when cmp-skip leaves content untouched', () => {
    const root = mkTmp('vault-mtime-');
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    const vault = join(userHome, 'Vault');

    mkdirSync(preseedDir, { recursive: true });
    writeFileSync(join(preseedDir, 'CONFIG.md'), 'CONFIG CONTENT\n');
    // Pin the preseed source to a fixed, image-stable instant (the value the
    // in-container SilverBullet server should report every session).
    const PRESEED_MTIME = new Date('2025-01-01T00:00:00.000Z');
    utimesSync(join(preseedDir, 'CONFIG.md'), PRESEED_MTIME, PRESEED_MTIME);

    // Returning session: byte-IDENTICAL CONFIG.md (so cmp -s SKIPS the cp) but
    // with a DRIFTED mtime, exactly as a fresh container boot / bisync produces.
    mkdirSync(vault, { recursive: true });
    writeFileSync(join(vault, 'CONFIG.md'), 'CONFIG CONTENT\n');
    const DRIFTED = new Date('2026-06-25T12:00:00.000Z');
    utimesSync(join(vault, 'CONFIG.md'), DRIFTED, DRIFTED);

    const res = runBash(buildInitVaultHarness({ userHome, preseedDir, runs: 1 }));
    assert.equal(res.status, 0, `init_user_vault must run cleanly; stderr: ${res.stderr}`);

    // Content untouched (cmp -s skipped the cp) ...
    assert.equal(readFileSync(join(vault, 'CONFIG.md'), 'utf8'), 'CONFIG CONTENT\n');
    // ... but the mtime is stamped to the deterministic preseed mtime, NOT the
    // drifted boot mtime. Gut-check: drop the `touch -r` and this fails (the
    // cmp-skip leaves the drifted mtime in place).
    const vaultMtime = statSync(join(vault, 'CONFIG.md')).mtimeMs;
    assert.ok(
      Math.abs(vaultMtime - PRESEED_MTIME.getTime()) < 1000,
      `CONFIG.md mtime must be stamped to the preseed source (${PRESEED_MTIME.toISOString()}); ` +
        `got ${new Date(vaultMtime).toISOString()}`,
    );
    assert.ok(
      Math.abs(vaultMtime - DRIFTED.getTime()) > 1000,
      'CONFIG.md mtime must NOT remain the drifted boot mtime (that divergence is the bug)',
    );
  });

  // Index.md is create-if-missing, NOT force-overwritten. The editor normalizes
  // and saves Index.md on open; a boot-time cp revert to preseed bytes fought
  // that save and produced a perpetual "changed on both ends" sync conflict that
  // hung the 2nd-start prewarm. init_user_vault must seed it only when absent.
  it('seeds Index.md create-if-missing but NEVER force-overwrites an existing differing Index.md (prevents the 2nd-start sync conflict)', () => {
    const root = mkTmp('vault-index-');
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    const vault = join(userHome, 'Vault');
    mkdirSync(preseedDir, { recursive: true });
    writeFileSync(join(preseedDir, 'Index.md'), 'PRESEED DASHBOARD\n');

    // Run 1: Index.md missing -> seeded from preseed so the landing page exists.
    let res = runBash(buildInitVaultHarness({ userHome, preseedDir, runs: 1 }));
    assert.equal(res.status, 0, `run 1 must run cleanly; stderr: ${res.stderr}`);
    assert.equal(
      readFileSync(join(vault, 'Index.md'), 'utf8'),
      'PRESEED DASHBOARD\n',
      'Index.md must be seeded from preseed when missing',
    );

    // Run 2: the editor has normalized + saved Index.md, so the vault copy now
    // DIFFERS from preseed. init_user_vault must leave it alone. Gut-check: if
    // Index.md were still in PRESEED_PAGES, the cp would revert it to
    // 'PRESEED DASHBOARD' here and this fails — that revert vs the client save is
    // exactly the "changed on both ends" conflict that hangs the 2nd start.
    writeFileSync(join(vault, 'Index.md'), 'CLIENT-NORMALIZED DASHBOARD\n');
    for (const page of ['CONFIG.md', 'README.md', 'STYLES.md']) {
      writeFileSync(join(vault, page), `STALE ${page}\n`);
      writeFileSync(join(preseedDir, page), `UPDATED ${page}\n`);
    }
    res = runBash(buildInitVaultHarness({ userHome, preseedDir, runs: 1 }));
    assert.equal(res.status, 0, `run 2 must run cleanly; stderr: ${res.stderr}`);
    assert.equal(
      readFileSync(join(vault, 'Index.md'), 'utf8'),
      'CLIENT-NORMALIZED DASHBOARD\n',
      'init_user_vault must NOT clobber an existing Index.md that differs from preseed',
    );
    for (const page of ['CONFIG.md', 'README.md', 'STYLES.md']) {
      assert.equal(readFileSync(join(vault, page), 'utf8'), `UPDATED ${page}\n`);
    }
  });

  it('seeds Notes.md / References.md landing pages create-if-missing and never clobbers a user edit', () => {
    const root = mkTmp('vault-landing-');
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    const vault = join(userHome, 'Vault');
    mkdirSync(preseedDir, { recursive: true });
    writeFileSync(join(preseedDir, 'Notes.md'), '# Notes\n');
    writeFileSync(join(preseedDir, 'References.md'), '# References\n');

    // Run 1: both missing -> seeded so [[Notes]] / [[References]] resolve.
    let res = runBash(buildInitVaultHarness({ userHome, preseedDir, runs: 1 }));
    assert.equal(res.status, 0, `run 1 must run cleanly; stderr: ${res.stderr}`);
    assert.ok(existsSync(join(vault, 'Notes.md')), 'Notes.md landing page must be seeded when missing');
    assert.ok(existsSync(join(vault, 'References.md')), 'References.md landing page must be seeded when missing');

    // Run 2: user edited Notes.md -> create-if-missing must leave it untouched.
    writeFileSync(join(vault, 'Notes.md'), 'USER EDITED\n');
    res = runBash(buildInitVaultHarness({ userHome, preseedDir, runs: 1 }));
    assert.equal(res.status, 0, `run 2 must run cleanly; stderr: ${res.stderr}`);
    assert.equal(
      readFileSync(join(vault, 'Notes.md'), 'utf8'),
      'USER EDITED\n',
      'create-if-missing landing page must not clobber a user edit',
    );
  });

  it('every bare page wikilink in the real preseed Index.md resolves to a seeded preseed page (no broken links)', () => {
    const preseedRoot = resolve(__dirname, '../../preseed/silverbullet');
    const index = readFileSync(join(preseedRoot, 'Index.md'), 'utf8');
    // Bare inline page links only: [[Name]] on a single line, without a folder
    // slash, anchor, or alias. Excluding newlines skips Space Lua `query[[ ... ]]`
    // long-bracket strings (multi-line Lua, not page links).
    const links = [...index.matchAll(/\[\[([^\]|#/\n]+)\]\]/g)].map((m) => m[1].trim());
    assert.ok(links.length > 0, 'Index.md must contain at least one wikilink to validate');
    for (const page of links) {
      assert.ok(
        existsSync(join(preseedRoot, `${page}.md`)),
        `Index.md links to [[${page}]] but preseed/silverbullet/${page}.md does not exist ` +
          `— SilverBullet 404s it as a broken/aspiring page (perpetual index churn risk)`,
      );
    }
  });

  it('init_user_vault re-creates a deleted skeleton dir but leaves a populated graph alone (REQ-MEM-004 AC3: existence-guarded)', () => {
    // Gut-check companion: if the guard logic were replaced with an
    // unconditional `printf > graph.json`, the populated graph below would
    // be clobbered and this assertion would fail. If init were a no-op,
    // the missing skeleton dir would not be re-created and this fails too.
    const root = mkTmp('vault-guard-');
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    const vault = join(userHome, 'Vault');
    mkdirSync(preseedDir, { recursive: true });

    // Vault exists but a critical dir (Raw/Sessions) was deleted by the user.
    mkdirSync(join(vault, 'graphify-out'), { recursive: true });
    const populatedGraph = '{"nodes":[{"id":"keep-me"}],"links":[]}';
    writeFileSync(join(vault, 'graphify-out', 'graph.json'), populatedGraph);

    const res = runBash(buildInitVaultHarness({ userHome, preseedDir, runs: 1 }));
    assert.equal(res.status, 0, `init_user_vault must run cleanly; stderr: ${res.stderr}`);

    assert.ok(
      existsSync(join(vault, 'Raw', 'Sessions')),
      'init_user_vault must re-create a user-deleted critical dir (Raw/Sessions)',
    );
    assert.equal(
      readFileSync(join(vault, 'graphify-out', 'graph.json'), 'utf8'),
      populatedGraph,
      'init_user_vault must leave a pre-existing populated graph.json untouched',
    );
  });

  it('removes orphaned legacy graph markdown and HTML independently (REQ-VAULT-010 AC5)', () => {
    for (const orphan of ['Global Graph.md', 'global-graph.html']) {
      const root = mkTmp('vault-legacy-graph-');
      const userHome = join(root, 'home');
      const preseedDir = join(root, 'preseed');
      const graphDir = join(userHome, 'Vault', 'Raw', 'Graphs');
      mkdirSync(preseedDir, { recursive: true });
      mkdirSync(graphDir, { recursive: true });
      writeFileSync(join(graphDir, orphan), 'stale\n');

      const res = runBash(buildInitVaultHarness({ userHome, preseedDir }));
      assert.equal(res.status, 0, `legacy cleanup must run cleanly; stderr: ${res.stderr}`);
      assert.equal(existsSync(join(graphDir, orphan)), false, `${orphan} must be removed without its sibling`);
    }
  });

  it('baselines only the first durable Vault initialization and leaves a later missing manifest full-delta eligible (REQ-VAULT-026 AC3/AC4/AC7)', () => {
    const root = mkTmp('vault-manifest-init-');
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    const pluginDir = join(root, 'plugins');
    const manifestScriptDir = join(pluginDir, 'codeflare-vault', 'scripts');
    const vault = join(userHome, 'Vault');
    const manifest = join(vault, 'graphify-out', 'vault-extract-manifest.json');
    const initialized = join(vault, 'graphify-out', 'vault-extract-initialized');
    mkdirSync(preseedDir, { recursive: true });
    mkdirSync(manifestScriptDir, { recursive: true });
    writeFileSync(join(manifestScriptDir, 'vault-manifest.py'), [
      'import json, pathlib, sys',
      'target = pathlib.Path(sys.argv[3])',
      'if target.with_name("vault-extract-initialized").exists(): raise SystemExit("initialization marker written before baseline")',
      'target.write_text(json.dumps({"version": 1, "files": {"Notes/first.md": "baseline"}}))',
    ].join('\n'));

    let res = runBash(buildInitVaultHarness({ userHome, preseedDir, pluginDir }));
    assert.equal(res.status, 0, `first initialization must run cleanly; stderr: ${res.stderr}`);
    assert.ok(existsSync(manifest), 'first initialization must create the baseline manifest');
    assert.equal(readFileSync(initialized, 'utf8'), '1\n', 'durable initialization state must be non-empty for R2 sync');

    rmSync(manifest, { force: true });
    mkdirSync(join(vault, 'Notes'), { recursive: true });
    writeFileSync(join(vault, 'Notes', 'later.md'), 'unextracted\n');
    res = runBash(buildInitVaultHarness({ userHome, preseedDir, pluginDir }));
    assert.equal(res.status, 0, `returning initialization must run cleanly; stderr: ${res.stderr}`);
    assert.equal(existsSync(manifest), false, 'a returning Vault with a missing restore must not rebaseline current bytes');
    assert.equal(readFileSync(initialized, 'utf8'), '1\n', 'returning initialization state must remain durable');

    const legacyHome = join(root, 'legacy-home');
    const legacyVault = join(legacyHome, 'Vault');
    mkdirSync(join(legacyVault, 'Notes'), { recursive: true });
    writeFileSync(join(legacyVault, 'Notes', 'pre-marker.md'), 'unextracted on older release\n');
    res = runBash(buildInitVaultHarness({ userHome: legacyHome, preseedDir, pluginDir }));
    assert.equal(res.status, 0, `legacy migration must run cleanly; stderr: ${res.stderr}`);
    assert.equal(
      existsSync(join(legacyVault, 'graphify-out', 'vault-extract-manifest.json')),
      false,
      'an existing pre-marker Vault must stay full-delta eligible instead of receiving a new baseline',
    );
    assert.equal(readFileSync(join(legacyVault, 'graphify-out', 'vault-extract-initialized'), 'utf8'), '1\n');
  });

  it('init_user_vault copies preseeded plugs into Library/Codeflare and is idempotent overwrite-on-diff (REQ-VAULT-007 AC5)', () => {
    const root = mkTmp('vault-plug-');
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    const vault = join(userHome, 'Vault');

    // Preseed plug lives under plugs/<group>/<name>.plug.js (the glob the
    // function iterates: "$PRESEED_DIR/plugs"/*/*.plug.js).
    const plugSrcDir = join(preseedDir, 'plugs', 'activity');
    mkdirSync(plugSrcDir, { recursive: true });
    const plugSrc = join(plugSrcDir, 'activity.plug.js');
    writeFileSync(plugSrc, 'PLUG BUNDLE V1\n');

    const plugDst = join(vault, 'Library', 'Codeflare', 'activity.plug.js');

    // --- Run 1: plug must be copied in. ---
    let res = runBash(buildInitVaultHarness({ userHome, preseedDir, runs: 1 }));
    assert.equal(res.status, 0, `init_user_vault run 1 must run cleanly; stderr: ${res.stderr}`);
    assert.ok(existsSync(plugDst), 'preseeded plug must be copied into Library/Codeflare on first boot');
    assert.equal(readFileSync(plugDst, 'utf8'), 'PLUG BUNDLE V1\n', 'copied plug content must match preseed');

    // --- Run 2: identical content => no needless rewrite (mtime stable). ---
    const mtime1 = statSync(plugDst).mtimeMs;
    // Sleep so a rewrite would produce a measurably newer mtime.
    res = runBash(`sleep 1.1\n${buildInitVaultHarness({ userHome, preseedDir, runs: 1 })}`);
    assert.equal(res.status, 0, `init_user_vault run 2 must run cleanly; stderr: ${res.stderr}`);
    const mtime2 = statSync(plugDst).mtimeMs;
    assert.equal(
      mtime2,
      mtime1,
      'identical preseed plug must NOT be rewritten (cmp -s guard); mtime should be unchanged',
    );
    assert.equal(readFileSync(plugDst, 'utf8'), 'PLUG BUNDLE V1\n', 'plug content stays correct on no-op run');

    // --- Run 3: changed preseed content => overwrite-on-diff propagates. ---
    writeFileSync(plugSrc, 'PLUG BUNDLE V2 (pin bumped)\n');
    res = runBash(buildInitVaultHarness({ userHome, preseedDir, runs: 1 }));
    assert.equal(res.status, 0, `init_user_vault run 3 must run cleanly; stderr: ${res.stderr}`);
    assert.equal(
      readFileSync(plugDst, 'utf8'),
      'PLUG BUNDLE V2 (pin bumped)\n',
      'a changed preseed plug must overwrite the vault copy (idempotent overwrite-on-diff)',
    );
  });

  it('init_user_vault leaves a user plug in a non-Codeflare Library subdir untouched (REQ-VAULT-007 AC5: only Codeflare namespace managed)', () => {
    const root = mkTmp('vault-userplug-');
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    const vault = join(userHome, 'Vault');

    const plugSrcDir = join(preseedDir, 'plugs', 'activity');
    mkdirSync(plugSrcDir, { recursive: true });
    writeFileSync(join(plugSrcDir, 'activity.plug.js'), 'PLUG BUNDLE V1\n');

    // A user-installed plug under a DIFFERENT Library subdir must be untouched.
    const userPlug = join(vault, 'Library', 'MyStuff', 'custom.plug.js');
    mkdirSync(dirname(userPlug), { recursive: true });
    writeFileSync(userPlug, 'USER PLUG — keep me\n');

    const res = runBash(buildInitVaultHarness({ userHome, preseedDir, runs: 1 }));
    assert.equal(res.status, 0, `init_user_vault must run cleanly; stderr: ${res.stderr}`);

    assert.ok(existsSync(userPlug), 'user plug under Library/MyStuff must survive');
    assert.equal(
      readFileSync(userPlug, 'utf8'),
      'USER PLUG — keep me\n',
      'init_user_vault must only manage Library/Codeflare, never other Library subdirs',
    );
  });
});

describe('SilverBullet supervisor launch boundary (real entrypoint function)', () => {
  async function exerciseSupervisor(overrideHost) {
    const expectedHost = overrideHost ?? '127.0.0.1';
    const root = mkTmp('vault-supervisor-');
    const home = join(root, 'home');
    const runtime = join(root, 'runtime');
    const launchesFile = join(root, 'launches.jsonl');
    const binary = join(root, 'silverbullet-peer.cjs');
    const pidFile = join(runtime, 'services', 'silverbullet.pid');
    mkdirSync(join(home, 'Vault'), { recursive: true });
    mkdirSync(join(runtime, 'services'), { recursive: true });

    // Controlled editor executable, not a replacement supervisor: consume the
    // real launcher's argv, bind that address, and keep running until killed.
    writeFileSync(binary, `#!${process.execPath}
const http = require('node:http');
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2);
const server = http.createServer((_req, res) => res.end(JSON.stringify({ pid: process.pid })));
server.listen(Number(args[args.indexOf('--port') + 1]), args[args.indexOf('--hostname') + 1], () => {
  appendFileSync(process.env.LAUNCHES_FILE, JSON.stringify({
    pid: process.pid, address: server.address(), vault: args.at(-1), index: process.env.SB_INDEX_PAGE
  }) + '\\n');
});
`);
    chmodSync(binary, 0o755);
    const env = { ...process.env, HOME: home, CODEFLARE_RUNTIME_ROOT: runtime,
      SILVERBULLET_BIN: binary, SILVERBULLET_PORT: '0', LAUNCHES_FILE: launchesFile };
    // Do not let inherited configuration turn the default case into an override.
    delete env.SILVERBULLET_HOST;
    if (overrideHost !== undefined) env.SILVERBULLET_HOST = overrideHost;
    const host = spawn('bash', ['-c', `${extractFunctionBody('start_silverbullet_supervisor')}
start_silverbullet_supervisor
wait "$SILVERBULLET_SUPERVISOR_PID"
`], { env, stdio: 'ignore' });
    const hostExit = once(host, 'exit');
    const launches = () => existsSync(launchesFile)
      ? readFileSync(launchesFile, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
      : [];
    const waitForLaunch = async (count) => {
      const deadline = Date.now() + 9000;
      while (Date.now() < deadline) {
        const observed = launches();
        if (observed.length >= count) return observed[count - 1];
        assert.equal(host.exitCode, null, 'launcher host must remain alive');
        await delay(25);
      }
      assert.fail(`editor launch ${count} not observed; log: ${readFileSync(join(runtime, 'services', 'silverbullet.log'), 'utf8')}`);
    };
    const probe = (port) => new Promise((resolve, reject) => {
      const request = http.get({ hostname: expectedHost, port }, (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { body += chunk; });
        response.on('end', () => resolve(JSON.parse(body)));
        response.on('error', reject);
      });
      request.setTimeout(1000, () => request.destroy(new Error('editor probe timed out')));
      request.on('error', reject);
    });
    try {
      await once(host, 'spawn');
      const first = await waitForLaunch(1);
      assert.equal(first.address.address, expectedHost);
      assert.equal(first.vault, join(home, 'Vault'));
      assert.equal(first.index, 'Index');
      assert.deepEqual(await probe(first.address.port), { pid: first.pid });
      const supervisorPid = readFileSync(pidFile, 'utf8');

      const crashedAt = Date.now();
      process.kill(first.pid, 'SIGKILL');
      const restarted = await waitForLaunch(2);
      assert.notEqual(restarted.pid, first.pid);
      assert.equal(restarted.address.address, expectedHost);
      assert.deepEqual(await probe(restarted.address.port), { pid: restarted.pid });
      assert.ok(Date.now() - crashedAt < 9000, 'restart must complete within the 5s backoff plus local scheduling allowance');
      assert.equal(readFileSync(pidFile, 'utf8'), supervisorPid, 'same supervisor survives the editor crash');
      assert.equal(host.exitCode, null, 'surrounding launcher host must survive the editor crash');
      assert.equal(host.signalCode, null);
    } finally {
      // The production supervisor owns a separate process group. Stop that
      // entire group before removing the isolated runtime, including on failure.
      if (existsSync(pidFile)) {
        try { process.kill(-Number(readFileSync(pidFile, 'utf8').trim()), 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
      host.kill('SIGKILL');
      await hostExit;
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('REQ-VAULT-005 AC2/AC6: launches on loopback and restarts a crashed editor without restarting its host', { timeout: 15000 }, () => exerciseSupervisor());

  it('REQ-VAULT-005 AC2/AC6: launches on loopback and restarts a crashed editor without restarting its host (SILVERBULLET_HOST=127.0.0.2)', { timeout: 15000 }, () => exerciseSupervisor('127.0.0.2'));
});

// ---------------------------------------------------------------------------
// REQ-MEM-034: publication uses the cumulative graph, not the scaffold.
// Vault initialization itself must not publish either source.
// ---------------------------------------------------------------------------

describe('entrypoint.sh ready-workspace Vault graph publication (real init_user_vault) / REQ-MEM-009 (cumulative vault graph is the source of truth)', () => {
  // Run real initialization and optionally the publisher with a recording Graphify CLI.
  function runSeed({ withCumulativeGraph, open = false, repos = [], hint }) {
    const root = mkTmp('vault-seed-');
    const userHome = join(root, 'home');
    const preseedDir = join(root, 'preseed');
    const binDir = join(root, 'bin');
    const logFile = join(root, 'graphify-calls.log');
    const vault = join(userHome, 'Vault');

    mkdirSync(preseedDir, { recursive: true });
    mkdirSync(binDir, { recursive: true });
    mkdirSync(join(vault, 'graphify-out'), { recursive: true });
    writeFileSync(join(preseedDir, 'Index.md'), 'PRESEED INDEX V1\n');
    for (const name of repos) {
      const repo = join(userHome, 'workspace', name);
      mkdirSync(join(repo, '.git'), { recursive: true });
      mkdirSync(join(repo, 'graphify-out'));
      writeFileSync(join(repo, 'graphify-out/graph.json'), '{"nodes":[],"links":[]}');
    }
    if (hint) {
      mkdirSync(join(userHome, '.cache/codeflare-hooks'), { recursive: true });
      writeFileSync(join(userHome, '.cache/codeflare-hooks/graphify-active-cwd'), join(userHome, 'workspace', hint) + '\n');
    }


    if (withCumulativeGraph) {
      writeFileSync(
        join(vault, 'graphify-out', 'vault-graph.json'),
        '{"directed":true,"multigraph":false,"graph":{},"nodes":[{"id":"captured"}],"links":[]}',
      );
    }

    writeFileSync(join(binDir, 'graphify'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${logFile}"\n`);
    // Mirrors the real call shape: flock -w <secs> <lockfile> <cmd...>
    writeFileSync(join(binDir, 'flock'), '#!/bin/sh\nshift 3\nexec "$@"\n');
    chmodSync(join(binDir, 'graphify'), 0o755);
    chmodSync(join(binDir, 'flock'), 0o755);

    let body = extractFunctionBody('init_user_vault');
    body = body.replace(
      /local PRESEED_DIR=\/opt\/silverbullet-preseed/,
      `local PRESEED_DIR=${preseedDir}`,
    );

    const res = runBash(`
      set +e
      export PATH="${binDir}:$PATH"
      USER_HOME=${userHome}
      PLUGIN_DIR=${join(preseedDir, 'plugins')}
      export USER_HOME PLUGIN_DIR

      ${body}

      init_user_vault >/dev/null 2>&1
      ${open ? `bash ${JSON.stringify(resolve(__dirname, "../../scripts/publish-workspace-graphs.sh"))} ${JSON.stringify(userHome)} ${JSON.stringify(join(userHome, "workspace"))}` : ""}
    `);

    return {
      res,
      vault,
      calls: existsSync(logFile)
        ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean)
        : [],
    };
  }

  it('does not publish the restored graph during Vault initialization', () => {
    const { res, calls } = runSeed({ withCumulativeGraph: true });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(calls, []);
  });

  it('publishes vault-graph.json under the user_vault tag, never the empty scaffold (REQ-MEM-009)', () => {
    const { res, vault, calls } = runSeed({ withCumulativeGraph: true, open: true });
    assert.equal(res.status, 0, `init_user_vault must run cleanly; stderr: ${res.stderr}`);

    const adds = calls.filter((c) => c.startsWith('global add'));
    assert.equal(adds.length, 1, `expected exactly one global add, got ${JSON.stringify(calls)}`);
    assert.equal(
      adds[0],
      `global add ${join(vault, 'graphify-out', 'vault-graph.json')} --as user_vault`,
      'readiness must publish the cumulative vault graph under the user_vault tag',
    );
    // The derived graph.json exists alongside the cumulative graph in this
    // fixture, so the assertion above is a real choice between two present
    // files rather than the only available one.
    assert.ok(
      existsSync(join(vault, 'graphify-out', 'graph.json')),
      'the derived graph.json is present and was passed over as the seed source',
    );
  });

  it('publishes the selected checkout after readiness without guessing among multiple repositories', () => {
    const ambiguous = runSeed({ withCumulativeGraph: false, open: true, repos: ['a', 'b'] });
    assert.equal(ambiguous.res.status, 0, ambiguous.res.stderr);
    assert.deepEqual(ambiguous.calls, []);
    const selected = runSeed({ withCumulativeGraph: true, open: true, repos: ['a', 'b'], hint: 'b' });
    assert.equal(selected.res.status, 0, selected.res.stderr);
    assert.deepEqual(selected.calls.map(line => line.split(' ').at(-1)), ['user_vault', 'b']);
  });

  it('waits for clone restore and resolves a changed active checkout under the shared lock', (t) => {
    const root = mkTmp('workspace-restore-graphs-');
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const userHome = join(root, 'home');
    const bin = join(root, 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'graphify'), '#!/bin/sh\nprintf "%s\\n" "$*"\n', { mode: 0o755 });
    writeFileSync(join(bin, 'flock'), '#!/bin/sh\nif [ ! -e "$HOME/lock-attempt" ]; then touch "$HOME/lock-attempt"; exit 1; fi\nexec /usr/bin/flock "$@"\n', { mode: 0o755 });
    const publisher = resolve(__dirname, '../../scripts/publish-workspace-graphs.sh');
    const result = runBash(`
      set -eu
      export HOME=${JSON.stringify(userHome)} PATH=${JSON.stringify(bin)}:"$PATH"
      export CODEFLARE_CLONE_RESTORE_FLAG_FILE="$CODEFLARE_RUNTIME_ROOT/services/clone-restore-complete"
      mkdir -p "$CODEFLARE_RUNTIME_ROOT/services" "$HOME/.cache/codeflare-hooks" "$HOME/workspace/old/.git" "$HOME/workspace/old/graphify-out"
      hint="$HOME/.cache/codeflare-hooks/graphify-active-cwd"
      printf '%s\n' "$HOME/workspace/old" > "$hint"
      : > "$HOME/workspace/old/graphify-out/graph.json"
      (
        sleep 0.1
        mkdir -p "$HOME/workspace/restored/.git" "$HOME/workspace/restored/graphify-out"
        : > "$HOME/workspace/restored/graphify-out/graph.json"
        printf '%s\n' "$HOME/workspace/restored" > "$hint"
        printf '%s\n' complete > "$CODEFLARE_CLONE_RESTORE_FLAG_FILE"
      ) &
      bash ${JSON.stringify(publisher)} "$HOME" "$HOME/workspace"
      wait
    `);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), `global add ${join(userHome, 'workspace/restored/graphify-out/graph.json')} --as restored`);
  });

  // REQ-MEM-034 AC2: current ownership; historical test title unchanged.
  it('publishes nothing when no cumulative vault graph exists yet (REQ-MEM-009)', () => {
    const { res, vault, calls } = runSeed({ withCumulativeGraph: false, open: true });
    assert.equal(res.status, 0, `init_user_vault must run cleanly; stderr: ${res.stderr}`);

    // The scaffold is still created, so a path-only guard would have fired here.
    assert.ok(
      existsSync(join(vault, 'graphify-out', 'graph.json')),
      'init_user_vault still creates the graph.json scaffold',
    );
    assert.deepEqual(
      calls.filter((c) => c.startsWith('global')),
      [],
      'a first boot with no captures must not publish anything to the global graph',
    );
  });
});
