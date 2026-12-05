import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const selectorPath = join(root, 'scripts/ci/coding-agent-selection.mjs');
const source = readFileSync(join(root, 'entrypoint.sh'), 'utf8');
const lines = source.split('\n');
const companionDeclaration = lines.find((line) => line.startsWith('readonly -a IMAGE_OWNED_MANAGED_EXTENSION_COMPANIONS='));
assert.ok(companionDeclaration, 'image-owned companion declaration missing');
const companionResult = spawnSync('bash', ['-c', `${companionDeclaration}\nprintf '%s\\n' "\${IMAGE_OWNED_MANAGED_EXTENSION_COMPANIONS[@]}"`], { encoding: 'utf8' });
assert.equal(companionResult.status, 0, companionResult.stderr);
const imageOwnedCompanions = companionResult.stdout.trim().split('\n').filter(Boolean);
const retiredExtensions = ['review-job-helpers.ts', 'review-jobs.ts', 'review-lane-guards.ts'];

function functionSource(name) {
  const start = lines.findIndex((line) => line === `${name}() {`);
  assert.notEqual(start, -1, `${name} missing`);
  let end = -1;
  let heredoc;
  for (let index = start + 1; index < lines.length; index++) {
    const line = lines[index];
    if (heredoc) {
      if (line.replace(/^\t+/, '') === heredoc) heredoc = undefined;
      continue;
    }
    const marker = line.match(/<<-?\s*['"]?([A-Za-z_]\w*)['"]?/);
    if (marker) heredoc = marker[1];
    else if (line === '}') { end = index; break; }
  }
  assert.notEqual(end, -1, `${name} terminator missing`);
  return lines.slice(start, end + 1).join('\n');
}

function productionInvocation(name) {
  const invocation = lines.find((line) => line === name);
  assert.equal(invocation, name, `${name} production invocation missing`);
  return invocation;
}

const validateSelection = functionSource('validate_coding_agent_selection');
const codingAgentSelected = functionSource('coding_agent_is_selected');
const layDown = functionSource('lay_down_agent_seed_preseed');
const relay = functionSource('relay_managed_pi_extensions');
const initialRestore = functionSource('run_initial_r2_restore');
const configurePiSettings = functionSource('configure_pi_packages_and_review_inventory');
const configurePiMemory = functionSource('configure_pi_hermes_memory');
const completeStartup = functionSource('complete_managed_curation_startup');
const managedStartup = functionSource('run_managed_curation_startup');
const managedStartupInvocation = productionInvocation('run_managed_curation_startup');

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'managed-entrypoint-'));
  const home = join(root, 'home');
  const bake = join(root, 'bake');
  const warm = join(root, 'warm');
  mkdirSync(join(home, '.pi/agent/extensions'), { recursive: true });
  mkdirSync(join(bake, 'default/.claude'), { recursive: true });
  mkdirSync(join(bake, 'default/.pi/agent/extensions'), { recursive: true });
  mkdirSync(warm, { recursive: true });
  const runtimeRoot = join(root, 'runtime');
  mkdirSync(join(runtimeRoot, 'sync'), { recursive: true });
  writeFileSync(join(bake, 'default/.claude/company.md'), 'baked claude');
  writeFileSync(join(bake, 'default/.pi/agent/extensions/company.ts'), 'baked pi');
  writeFileSync(join(home, '.pi/agent/extensions/codeflare.ts'), 'restored release');
  writeFileSync(join(warm, 'codeflare.ts'), 'baked image');
  writeFileSync(join(warm, 'warm-only.ts'), 'unfiltered image only');
  for (const name of retiredExtensions) {
    writeFileSync(join(home, '.pi/agent/extensions', name), `restored release ${name}`);
  }
  for (const companion of imageOwnedCompanions) {
    writeFileSync(join(warm, companion), `image-owned ${companion}`);
  }
  return { root, home, bake, warm, runtimeRoot, events: join(root, 'events') };
}

function runStartup(remoteCurationActive, codingAgents = 'claude-code,codex,copilot,antigravity,opencode,pi', policyFails = false, releaseProof) {
  const f = fixture();
  const snapshot = join(f.home, '.codeflare/herdr/sessions/cf-restore01/session.json');
  const snapshotSource = join(f.root, 'persisted-session.json');
  const restoreObserved = join(f.root, 'restore-observed.json');
  const releaseObserved = join(f.root, 'release-observed.json');
  if (releaseProof) {
    releaseProof.t.after(() => rmSync(f.root, { recursive: true, force: true }));
    mkdirSync(dirname(snapshot), { recursive: true });
    writeFileSync(snapshotSource, releaseProof.bytes);
  }
  const result = spawnSync(releaseProof ? 'timeout' : 'bash', [
    ...(releaseProof ? ['--signal=KILL', '10s', 'bash'] : []), '-c', [
    'set -euo pipefail',
    `USER_HOME='${f.home}'`,
    `USER_WORKSPACE='${join(f.home, 'workspace')}'`,
    `AGENT_SEED_BAKE_DIR='${f.bake}'`,
    `PI_WARM_EXTENSIONS_DIR='${f.warm}'`,
    `EVENTS='${f.events}'`,
    `PI_SETTINGS_FILE='${join(f.home, '.pi/agent/settings.json')}'`,
    `CODING_AGENT_SELECTOR='${selectorPath}'`,
    `CODEFLARE_CODING_AGENTS='${codingAgents}'`,
    "R2_SSE_DISABLED='true'",
    "RCLONE_CONFIG_RESULT='0'",
    `CODEFLARE_INIT_FLAG_FILE='${join(f.root, 'init-complete')}'`,
    'CODEFLARE_POLICY_STATUS_FILE=',
    "ENTERPRISE_MODE=''",
    `CF_CA_SRC='${join(f.root, 'unmounted-ca.crt')}'`,
    "SYNC_ERROR='null'",
    "SESSION_MODE='default'",
    `REMOTE_CURATION_ACTIVE='${remoteCurationActive ? 'true' : 'false'}'`,
    'cp() {',
    '  case "$*" in',
    '    *"$AGENT_SEED_BAKE_DIR"/*) echo laydown >> "$EVENTS" ;;',
    '    *"$PI_WARM_EXTENSIONS_DIR"/*) echo relay >> "$EVENTS" ;;',
    '  esac',
    '  command cp "$@"',
    '}',
    'restore_pi_preferences() { :; }',
    'update_sync_status() { :; }',
    `initial_sync_from_r2() {
      echo initial >> "$EVENTS"
      ${releaseProof ? `
      test ! -e "$CODEFLARE_INIT_FLAG_FILE" || return 91
      test ! -e '${snapshot}' || return 92
      command cp '${snapshotSource}' '${snapshot}.restoring' || return 93
      test ! -e "$CODEFLARE_INIT_FLAG_FILE" || return 94
      # Keep the filesystem restore incomplete briefly, not just an event counter.
      sleep 0.1
      test ! -e "$CODEFLARE_INIT_FLAG_FILE" || return 95
      mv '${snapshot}.restoring' '${snapshot}' || return 96
      test ! -e "$CODEFLARE_INIT_FLAG_FILE" || return 97
      command cp '${snapshot}' '${restoreObserved}' || return 98
      ` : ''}
      printf '%s\\n' '{"theme":"restored-user-theme","packages":["npm:pi-caveman@1.0.0"],"extensions":["./user-extension.ts","builtin:mcp"]}' > "$PI_SETTINGS_FILE"
    }`,
    `prepare_managed_resource_filter() { echo prepare-filter >> "$EVENTS"; return ${policyFails ? 1 : 0}; }`,
    ...(releaseProof ? [
      'update_pi_and_codex_when_fast_start_disabled() { :; }',
      `cleanup_main_transcripts() {
        test ! -e "$CODEFLARE_INIT_FLAG_FILE"
        cmp '${snapshotSource}' '${snapshot}'
        echo cleanup >> "$EVENTS"
      }`,
      functionSource('release_agent_pty_after_cleanup'),
      functionSource('release_agent_pty_after_fast_start_updates'),
    ] : ['release_agent_pty_after_fast_start_updates() { echo cleanup >> "$EVENTS"; touch "$CODEFLARE_INIT_FLAG_FILE"; }']),
    `establish_bisync_baseline() { command cp "$PI_SETTINGS_FILE" '${join(f.root, 'baseline-settings.json')}'; echo baseline >> "$EVENTS"; }`,
    'init_user_vault() { :; }',
    'start_sync_daemon() { :; }',
    'start_vault_monitor_daemon() { :; }',
    'start_silverbullet_supervisor() { :; }',
    'start_openvscode_supervisor() { :; }',
    'run_post_restore_startup() { echo post-restore >> "$EVENTS"; }',
    `restore_startup_repositories() {
      test -f "$CODEFLARE_INIT_FLAG_FILE"
      ${releaseProof ? `command cp '${snapshot}' '${releaseObserved}'` : ''}
      echo clones >> "$EVENTS"
    }`,
    'renice() { :; }',
    'ionice() { :; }',
    validateSelection,
    codingAgentSelected,
    layDown,
    companionDeclaration,
    relay,
    initialRestore,
    configurePiSettings,
    configurePiMemory,
    completeStartup,
    managedStartup,
    managedStartupInvocation,
    'wait',
  ].join('\n')], {
    encoding: 'utf8',
    env: releaseProof ? {
      PATH: '/usr/local/bin:/usr/bin:/bin',
      HOME: f.home,
      TMPDIR: f.root,
      CODEFLARE_RUNTIME_ROOT: f.runtimeRoot,
    } : { ...process.env, CODEFLARE_RUNTIME_ROOT: f.runtimeRoot },
    ...(releaseProof ? { timeout: 12_000, killSignal: 'SIGKILL' } : {}),
  });
  return {
    ...f,
    result,
    snapshot,
    restoreObserved,
    releaseObserved,
    companyFile: join(f.home, '.claude/company.md'),
    piCompanyFile: join(f.home, '.pi/agent/extensions/company.ts'),
    extensionFile: join(f.home, '.pi/agent/extensions/codeflare.ts'),
    companionFiles: imageOwnedCompanions.map((companion) => ({
      content: `image-owned ${companion}`,
      destination: join(f.home, '.pi/agent/extensions', companion),
    })),
  };
}

describe('managed curation entrypoint behavior', () => {
  it('REQ-TERM-033 AC2: production release follows restored snapshot bytes and failed policy never releases', async (t) => {
    // Serialized nonempty transport fixture, not a claim of Herdr hydration or R2 qualification.
    const bytes = Buffer.from('{"version":3}\n');
    for (const policyFails of [false, true]) {
      await t.test(policyFails ? 'failed policy keeps the flag absent' : 'real release publishes after restore', (t) => {
        const run = runStartup(true, undefined, policyFails, { t, bytes });
        assert.equal(run.result.error, undefined);
        assert.equal(run.result.signal, null);
        assert.equal(run.result.status, policyFails ? 1 : 0, run.result.stderr);
        // This receipt is copied only after all before/during/after-restore flag checks pass.
        assert.deepEqual(readFileSync(run.restoreObserved), bytes);
        assert.deepEqual(readFileSync(run.snapshot), bytes);
        assert.equal(existsSync(join(run.root, 'init-complete')), !policyFails);
        if (policyFails) {
          assert.equal(existsSync(run.releaseObserved), false);
        } else {
          // The existing post-release caller reads bytes with the real flag already present.
          assert.deepEqual(readFileSync(run.releaseObserved), bytes);
        }
      });
    }
  });

  it('reports bounded restore and environment readiness milestones without logging profile data', t => {
    const run = runStartup(true);
    t.after(() => rmSync(run.root, { recursive: true, force: true }));
    assert.equal(run.result.status, 0, run.result.stderr);
    const stages = run.result.stderr.split('\n').filter(line => line.startsWith('[startup-timing]'));
    assert.deepEqual(stages.map(line => line.match(/^\[startup-timing\] ([a-z0-9-]+) elapsed_seconds=[0-9]+$/)?.[1]),
      ['r2-restore', 'post-restore-config', 'managed-inventory', 'hermes-prepare', 'workspace-release']);
  });

  it('REQ-STOR-004 AC3/AC4 / REQ-STOR-031: baseline observes real post-restore Pi settings and managed content', (t) => {
    const run = runStartup(true);
    t.after(() => rmSync(run.root, { recursive: true, force: true }));

    assert.equal(run.result.status, 0, run.result.stderr);
    const snapshot = JSON.parse(readFileSync(join(run.root, 'baseline-settings.json'), 'utf8'));
    assert.equal(snapshot.theme, 'restored-user-theme', 'baseline must retain settings restored by initial sync');
    assert.ok(!snapshot.packages.some(spec => (typeof spec === 'string' ? spec : spec.source).startsWith('npm:pi-caveman@')),
      'baseline must observe the real settings migration, not the restored stale package');
    assert.deepEqual(snapshot.extensions, ['./user-extension.ts', '-builtin:mcp']);
    assert.deepEqual(snapshot, JSON.parse(readFileSync(join(run.home, '.pi/agent/settings.json'), 'utf8')),
      'no later settings write may invalidate the captured baseline input');
    assert.equal(existsSync(run.companyFile), false);
    assert.equal(readFileSync(run.extensionFile, 'utf8'), 'restored release');
    assert.equal(existsSync(run.piCompanyFile), false, 'remote curation must not backfill from the mode bake');
    assert.equal(existsSync(join(run.home, '.pi/agent/extensions/warm-only.ts')), false,
      'undeclared image files must not be restored as companions');
    for (const name of retiredExtensions) {
      assert.equal(readFileSync(join(run.home, '.pi/agent/extensions', name), 'utf8'),
        `restored release ${name}`, 'remote relay must not apply baked-only local pruning');
    }
    for (const companion of run.companionFiles) {
      assert.equal(readFileSync(companion.destination, 'utf8'), companion.content);
    }
    // Relay is a phase, not a fixed number of file-copy calls. Every declared
    // companion's bytes are checked above; all relay writes must precede cleanup.
    const events = readFileSync(run.events, 'utf8').trim().split('\n');
    assert.deepEqual(events.filter(event => event !== 'relay'), [
      'initial', 'prepare-filter', 'post-restore', 'cleanup', 'clones', 'baseline',
    ]);
    assert.ok(events.indexOf('relay') > events.indexOf('prepare-filter'));
    assert.ok(events.lastIndexOf('relay') < events.indexOf('cleanup'));
  });

  it('executes the reachable baked restore, relay, cleanup, and baseline in order when curation is disabled', () => {
    const run = runStartup(false);

    assert.equal(run.result.status, 0, run.result.stderr);
    assert.equal(readFileSync(run.companyFile, 'utf8'), 'baked claude');
    assert.equal(readFileSync(run.extensionFile, 'utf8'), 'baked image');
    assert.deepEqual(readFileSync(run.events, 'utf8').trim().split('\n'), [
      'laydown',
      'laydown',
      'initial',
      'prepare-filter',
      'post-restore',
      'relay',
      'cleanup',
      'clones',
      'baseline',
    ]);
  });

  it('REQ-SESSION-015: a failed policy check prevents terminal release and cloning', t => {
    const run = runStartup(true, undefined, true);
    t.after(() => rmSync(run.root, { recursive: true, force: true }));
    assert.equal(run.result.status, 1);
    assert.deepEqual(readFileSync(run.events, 'utf8').trim().split('\n'), ['initial', 'prepare-filter']);
  });

  it('REQ-STOR-024: lays down only selected agent roots and skips the Pi relay when Pi is inactive', () => {
    const run = runStartup(false, 'claude-code');

    assert.equal(run.result.status, 0, run.result.stderr);
    assert.equal(readFileSync(run.companyFile, 'utf8'), 'baked claude');
    assert.equal(existsSync(run.piCompanyFile), false);
    assert.equal(readFileSync(run.extensionFile, 'utf8'), 'restored release');
    assert.equal(readFileSync(run.events, 'utf8').trim().split('\n').includes('relay'), false);
  });

  it('REQ-STOR-024: rejects invalid explicit selection before initial restore or baseline work', () => {
    const run = runStartup(false, 'pi,unknown');

    assert.notEqual(run.result.status, 0);
    assert.match(run.result.stderr, /unknown coding agent.*unknown/i);
    assert.equal(existsSync(run.events), false);
    assert.equal(existsSync(run.companyFile), false);
    assert.equal(existsSync(run.piCompanyFile), false);
  });
});

describe('REQ-STOR-031 / REQ-MEM-030: advanced trim dependency delivery', () => {
  const main = 'active-session-transcript-trimming.ts';
  const helper = 'transcript-trim/engine.mjs';
  function runRelay(t, { mode = 'advanced', remote = false, returning = false, missing = false } = {}) {
    const f = fixture();
    t.after(() => rmSync(f.root, { recursive: true, force: true }));
    const dest = join(f.home, '.pi/agent/extensions');
    for (const base of [f.warm, join(f.bake, 'advanced/.pi/agent/extensions')]) {
      mkdirSync(join(base, 'transcript-trim'), { recursive: true });
      writeFileSync(join(base, main), "export { value } from './transcript-trim/engine.mjs';\n");
      if (!missing) writeFileSync(join(base, helper), 'export const value = 42;\n');
    }
    if (returning) {
      mkdirSync(join(dest, 'transcript-trim'), { recursive: true });
      writeFileSync(join(dest, main), 'export const value = 7;\n');
      writeFileSync(join(dest, helper), 'export const value = 7;\n');
    }
    const result = spawnSync('bash', ['-c', `set -eu
USER_HOME=${JSON.stringify(f.home)}
PI_WARM_EXTENSIONS_DIR=${JSON.stringify(f.warm)}
AGENT_SEED_BAKE_DIR=${JSON.stringify(f.bake)}
CODEFLARE_RUNTIME_ROOT=${JSON.stringify(f.runtimeRoot)}
SESSION_MODE=${mode}
REMOTE_CURATION_ACTIVE=${remote}
coding_agent_is_selected() { return 0; }
${companionDeclaration}
${relay}
relay_managed_pi_extensions
`], { encoding: 'utf8' });
    return { ...f, dest, result };
  }
  for (const returning of [false, true]) it(`delivers an importable helper before advanced extension ${returning ? 'relay' : 'backfill'}`, t => {
    const f = runRelay(t, { returning });
    assert.equal(f.result.status, 0, f.result.stderr);
    const imported = spawnSync(process.execPath, ['--input-type=module', '-e', 'const m=await import(process.argv[1]); process.stdout.write(String(m.value));', join(f.dest, main)], { encoding: 'utf8' });
    assert.equal(imported.status, 0, imported.stderr);
    assert.equal(imported.stdout, '42');
  });
  it('does not add advanced trimmer assets to default mode', t => {
    const f = runRelay(t, { mode: 'default' });
    assert.equal(f.result.status, 0, f.result.stderr);
    assert.equal(existsSync(join(f.dest, main)), false);
    assert.equal(existsSync(join(f.dest, helper)), false);
  });
  it('preserves release-owned extension and helper bytes under remote curation', t => {
    const f = runRelay(t, { remote: true, returning: true });
    assert.equal(f.result.status, 0, f.result.stderr);
    assert.equal(readFileSync(join(f.dest, main), 'utf8'), 'export const value = 7;\n');
    assert.equal(readFileSync(join(f.dest, helper), 'utf8'), 'export const value = 7;\n');
  });
  it('does not replace a missing release-owned helper with image bytes', t => {
    const f = runRelay(t, { remote: true });
    assert.equal(f.result.status, 0, f.result.stderr);
    assert.equal(existsSync(join(f.dest, helper)), false);
  });
  it('leaves the existing extension unchanged when the image helper is missing', t => {
    const f = runRelay(t, { returning: true, missing: true });
    assert.notEqual(f.result.status, 0);
    assert.equal(readFileSync(join(f.dest, main), 'utf8'), 'export const value = 7;\n');
  });
});
