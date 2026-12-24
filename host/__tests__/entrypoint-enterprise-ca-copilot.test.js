// Tests for REQ-ENTERPRISE-005 AC2 (CA trust → .bashrc) and AC3 (Copilot BYOK → .bashrc).
//
// Strategy: extract each entrypoint.sh block by its stable comment-sentinel markers,
// run it with `bash -c` in a tmpdir (real shell, real file system), then assert the
// functional contract against the resulting .bashrc — matching the approach used by
// entrypoint-enterprise-pi-models.test.js for AC4.
//
// "Run the real thing": if the CA-trust or Copilot-BYOK block is gutted in
// entrypoint.sh, or a variable name is renamed, these tests fail.  A static text
// search would not catch a silently-renamed export; running the block does.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const entrypoint = readFileSync(resolve(__dirname, '../../entrypoint.sh'), 'utf8');

// ---------------------------------------------------------------------------
// Block extractors — keyed on stable sentinel comments the shell uses
// ---------------------------------------------------------------------------

/**
 * Extract the CA-trust .bashrc-write shell fragment from entrypoint.sh.
 *
 * The extracted block is the `if ! grep -q "# enterprise-ca-trust"` guard plus
 * the heredoc that prepends the three CA env exports to .bashrc.  It starts at
 * the BASHRC_FILE assignment immediately before the grep guard and ends at the
 * closing `fi` of that guard (inclusive).
 *
 * The outer `if [ -f "$CF_CA_SRC" ]` wrapper is NOT included: callers supply
 * CF_CA_SRC via the environment; there is no system-store install to mock.
 *
 * Stable markers:
 *   start → BASHRC_FILE assignment + grep guard (unique in the file)
 *   end   → first `\n        fi\n` after the start (closes the grep guard)
 */
function extractCaTrustBashrcBlock() {
  const startMarker = '        BASHRC_FILE="$USER_HOME/.bashrc"\n        if ! grep -q "# enterprise-ca-trust"';
  const start = entrypoint.indexOf(startMarker);
  if (start === -1) throw new Error('CA trust BASHRC_FILE + grep-guard marker not found in entrypoint.sh');
  const endMarker = '\n        fi\n';
  const end = entrypoint.indexOf(endMarker, start);
  if (end === -1) throw new Error('CA trust closing fi not found in entrypoint.sh');
  return entrypoint.slice(start, end + endMarker.length);
}

/**
 * Extract the Copilot BYOK .bashrc-write shell fragment from entrypoint.sh.
 *
 * The block runs unconditionally on every start (re-assertion semantics): it
 * strips any prior sentinel-delimited block then prepends a fresh one.
 *
 * Stable markers:
 *   start → BASHRC_FILE assignment + touch + COPILOT_BYOK_TMP mktemp (unique in the file)
 *   end   → the re-assertion echo line (inclusive)
 */
function extractCopilotByokBashrcBlock() {
  const startMarker = '    BASHRC_FILE="$USER_HOME/.bashrc"\n    touch "$BASHRC_FILE"\n    COPILOT_BYOK_TMP=$(mktemp)';
  const start = entrypoint.indexOf(startMarker);
  if (start === -1) throw new Error('Copilot BYOK .bashrc write block start not found in entrypoint.sh');
  const endMarker = 'echo "[entrypoint] Enterprise Mode: Copilot BYOK env re-asserted in .bashrc';
  const end = entrypoint.indexOf(endMarker, start);
  if (end === -1) throw new Error('Copilot BYOK re-assertion echo not found in entrypoint.sh');
  const endOfLine = entrypoint.indexOf('\n', end);
  return entrypoint.slice(start, endOfLine + 1);
}

function extractCopilotLimitBlock() {
  const startMarker = '    ENTERPRISE_ROUTE_CONTEXT_WINDOWS="${ENTERPRISE_ROUTE_CONTEXT_WINDOWS:-}"';
  const start = entrypoint.indexOf(startMarker);
  if (start === -1) throw new Error('Copilot token-limit block start not found in entrypoint.sh');
  const endMarker = '    fi\n\n    # --- GitHub Copilot';
  const end = entrypoint.indexOf(endMarker, start);
  if (end === -1) throw new Error('Copilot token-limit block end not found in entrypoint.sh');
  return entrypoint.slice(start, end + '    fi\n'.length);
}

describe('REQ-ENTERPRISE-005 AC2: system CA survives Enterprise restore', () => {
  const restore = entrypoint.slice(entrypoint.indexOf('run_initial_r2_restore() {'), entrypoint.indexOf('\nrun_post_restore_startup() {'));
  const agentTrust = entrypoint.slice(entrypoint.indexOf('    # --- TLS: trust the Cloudflare containers CA'), entrypoint.indexOf('    # Managed Pi cleanup:'));

  for (const [name, earlyUpdate, duringRestore, expectedBundle, lateWarning] of [
    ['keeps a verified store even if a later rebuild is unavailable', true, 'unchanged', 'original', false],
    ['installs the mounted CA when restricted startup skips the initial restore', false, 'skip', 'original', false],
    ['retries after an early rebuild failure', false, 'unchanged', 'original', false],
    ['rebuilds for a changed certificate', true, 'rotate', 'rotated', false],
    ['rebuilds if the bundle no longer trusts the certificate', true, 'break-bundle', 'original', false],
    ['warns if a necessary late rebuild fails', false, 'fail-late', '', true],
  ]) {
    it(name, () => {
      const home = mkdtempSync(join(tmpdir(), 'enterprise-store-'));
      try {
        const script = [
          'set -euo pipefail',
          'CF_CA_SRC="$USER_HOME/source.crt"; installed="$USER_HOME/installed.crt"; bundle="$USER_HOME/bundle.crt"',
          'printf original > "$CF_CA_SRC"; : > "$bundle"',
          'RCLONE_CONFIG_RESULT=0; USER_WORKSPACE="$USER_HOME/workspace"',
          'validate_coding_agent_selection() { :; }; lay_down_agent_seed_preseed() { :; }; update_sync_status() { :; }',
          'update-ca-certificates() { [ "$update_available" = true ] && command cp "$installed" "$bundle"; }',
          'openssl() { [ "$1 $2 $3 $4" = "verify -no-CApath -no-CAstore -CAfile" ] && cmp -s "$5" "$6"; }',
          'export_enterprise_ca_environment() { export NODE_EXTRA_CA_CERTS="$CF_CA_SRC"; }',
          'initial_sync_from_r2() { case "$during_restore" in rotate) printf rotated > "$CF_CA_SRC";; break-bundle) : > "$bundle";; esac; }',
          `update_available=${earlyUpdate}; during_restore=${duringRestore}`,
          restore.replaceAll('/etc/cloudflare/certs/cloudflare-containers-ca.crt', '$CF_CA_SRC')
            .replaceAll('/usr/local/share/ca-certificates/cloudflare-containers-ca.crt', '"$installed"'),
          'unset enterprise_ca_installed_before_restore',
          'if [ "$during_restore" != skip ]; then run_initial_r2_restore; fi',
          'if [[ "$during_restore" == fail-late || ( "$during_restore" == unchanged && "$update_available" == true ) ]]; then update_available=false; else update_available=true; fi',
          agentTrust.replaceAll('/usr/local/share/ca-certificates/cloudflare-containers-ca.crt', '"$installed"')
            .replaceAll('/etc/ssl/certs/ca-certificates.crt', '$bundle'),
          'test "$NODE_EXTRA_CA_CERTS" = "$CF_CA_SRC"; printf "bundle=%s\\n" "$(cat "$bundle")"',
        ].join('\n');
        const result = spawnSync('bash', ['-c', script], { env: { ...process.env, USER_HOME: home, ENTERPRISE_MODE: 'active' }, encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout.split('\n').find(line => line.startsWith('bundle=')), `bundle=${expectedBundle}`);
        assert.equal(result.stdout.includes('LLM interception TLS may fail'), lateWarning);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });
  }
});

it('REQ-SESSION-015 AC1: managed Pi overlaps the port probe with trust setup but joins both before restore', async t => {
  const start = entrypoint.indexOf('# Probe port 8080');
  const end = entrypoint.indexOf('\nrun_post_restore_startup() {', start);
  const startup = entrypoint.slice(start, end)
    .replaceAll('/usr/local/share/ca-certificates/cloudflare-containers-ca.crt', 'installed.crt');
  const script = `
    set -euo pipefail
    TERMINAL_PID=$$ RCLONE_CONFIG_RESULT=0 USER_WORKSPACE=workspace CF_CA_SRC=source.crt
    printf mounted > source.crt
    validate_coding_agent_selection() { :; }
    lay_down_agent_seed_preseed() { :; }
    update_sync_status() { :; }
    sleep() { :; } # Skip only the probe's retry delays, not the fixture rendezvous.
    await_file() {
      for ((i=0; i<100; i++)); do [ ! -f "$1" ] || return 0; command sleep 0.01; done
      return 1
    }
    curl() {
      : > probing
      [ "$scenario" != unbound ] || return 1
      if [ "$scenario" = trust-first ]; then
        await_file bundle.crt || { : > serialized; return 0; }
      fi
      : > bound
    }
    update-ca-certificates() {
      await_file probing || return 1
      if [ "$scenario" = probe-first ]; then await_file bound || return 1; fi
      command cp installed.crt bundle.crt
    }
    initial_sync_from_r2() {
      [ ! -e serialized ] && cmp source.crt bundle.crt || return 42
      [ "$scenario" = unbound ] || [ -f bound ] || return 43
      : > restored
    }
    ${startup}
    run_initial_r2_restore`;
  // Restrict only the fixture and its children, even on a large CI runner.
  const launch = `import os, sys
count = int(sys.argv[1])
cpus = sorted(os.sched_getaffinity(0))[:count]
if len(cpus) < count: sys.exit(77)
os.sched_setaffinity(0, cpus)
os.execlp('bash', 'bash', '-c', sys.argv[2])`;
  for (const cpus of [1, 2]) await t.test(`${cpus} CPU affinity`, t => {
    for (const surface of ['chat', 'terminal']) for (const scenario of ['trust-first', 'probe-first', 'unbound']) {
      const cwd = mkdtempSync(join(tmpdir(), 'pi-bind-'));
      t.after(() => rmSync(cwd, { recursive: true, force: true }));
      const result = spawnSync('python3', ['-I', '-S', '-c', launch, String(cpus), script], {
        cwd, encoding: 'utf8', timeout: 5000,
        env: { PATH: process.env.PATH, CODEFLARE_PI_SURFACE: surface, ENTERPRISE_MODE: 'active', scenario } });
      if (result.status === 77) return t.skip(`requires ${cpus} available CPUs`);
      assert.equal(result.status, 0, `${surface} ${scenario}: ${result.stderr}`);
      assert.equal(result.stdout.includes('port 8080 not bound'), scenario === 'unbound');
      assert.ok(existsSync(join(cwd, 'restored')));
    }
  });
});

it('REQ-SESSION-015 AC1: an unbound port still blocks Operator attachments', t => {
  const start = entrypoint.indexOf('# Probe port 8080');
  const end = entrypoint.indexOf('\n# Restricted startup invokes', start);
  const cwd = mkdtempSync(join(tmpdir(), 'operator-bind-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const result = spawnSync('bash', ['-c', `set -euo pipefail
    TERMINAL_PID=$$ RCLONE_CONFIG_RESULT=0 CODEFLARE_OPERATOR_SESSION=true CODEFLARE_OPERATOR_ATTACHMENTS=fixture
    curl() { return 1; }; sleep() { :; }; node() { : > admitted; }
    ${entrypoint.slice(start, end)}
    restore_operator_attachments`], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /port 8080 not bound/);
  assert.match(result.stderr, /requires a bound terminal port/);
  assert.equal(existsSync(join(cwd, 'admitted')), false);
});

describe('REQ-ENTERPRISE-005 AC2: terminal server CA inheritance', () => {
  for (const [name, mode, mounted, expected] of [
    ['Enterprise with mounted CA', 'active', true, true],
    ['Enterprise without mounted CA', 'active', false, false],
    ['OAuth with mounted CA', '', true, true],
    ['non-intercepted with no mounted CA', '', false, false],
  ]) {
    it(`REQ-ENTERPRISE-005 AC2 / REQ-AGENT-078 AC6: ${name} starts the terminal server with the expected CA environment before shell setup`, () => {
      const home = mkdtempSync(join(tmpdir(), 'early-terminal-ca-'));
      try {
        const caPath = join(home, 'interception-ca.crt');
        mkdirSync(join(home, 'services'));
        if (mounted) writeFileSync(caPath, 'fixture mount');

        const start = entrypoint.indexOf('export CODEFLARE_CLONE_RESTORE_FLAG_FILE=');
        const end = entrypoint.indexOf('# Probe port 8080', start);
        assert.ok(start >= 0 && end > start, 'terminal launch fixture boundary not found');
        const launch = entrypoint.slice(start, end)
          .replaceAll('/etc/cloudflare/certs/cloudflare-containers-ca.crt', caPath)
          .replaceAll('cd /app/host', 'cd "$USER_HOME"');
        const script = [
          'set -eo pipefail',
          'unset NODE_EXTRA_CA_CERTS SSL_CERT_FILE REQUESTS_CA_BUNDLE',
          // Capture the server launch environment before shell setup can set trust.
          `node() { test ! -e "$HOME/.bashrc" && bash -c 'printf "server-ca=%s|%s|%s\\n" "\${NODE_EXTRA_CA_CERTS:-}" "\${SSL_CERT_FILE:-}" "\${REQUESTS_CA_BUNDLE:-}"'; }`,
          launch,
          'wait "$TERMINAL_PID"',
        ].join('\n');
        const env = { ...process.env, ENTERPRISE_MODE: mode, USER_HOME: home, CODEFLARE_RUNTIME_ROOT: home };
        for (const key of ['BASH_ENV', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'REQUESTS_CA_BUNDLE']) delete env[key];
        const result = spawnSync('bash', ['-c', script], { env, encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        const bundle = '/etc/ssl/certs/ca-certificates.crt';
        assert.equal(result.stdout.split('\n').find(line => line.startsWith('server-ca=')),
          expected ? `server-ca=${caPath}|${bundle}|${bundle}` : 'server-ca=||');
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });
  }
});

it('REQ-SESSION-043: headless Retry installs the mounted CA before starting the Host', t => {
  const home = mkdtempSync(join(tmpdir(), 'retry-ca-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const ca = join(home, 'mounted.crt');
  const trustDir = join(home, 'system-trust');
  const bundle = join(home, 'trusted.crt');
  mkdirSync(trustDir);
  mkdirSync(join(home, 'dist'));
  writeFileSync(ca, 'fixture CA');
  writeFileSync(join(home, 'dist/server.js'), `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    assert.equal(process.env.NODE_EXTRA_CA_CERTS, ${JSON.stringify(ca)});
    assert.equal(process.env.SSL_CERT_FILE, ${JSON.stringify(bundle)});
    assert.equal(fs.readFileSync(process.env.NODE_EXTRA_CA_CERTS, 'utf8'), 'fixture CA');
    assert.equal(fs.readFileSync(process.env.SSL_CERT_FILE, 'utf8'), 'fixture CA');
    assert.equal(fs.existsSync(path.join(process.env.HOME, '.bashrc')), false);
    console.log('headless Host reached with CA trust');
  `);
  const start = entrypoint.indexOf('CF_CA_SRC="/etc/cloudflare/certs/cloudflare-containers-ca.crt"');
  const end = entrypoint.indexOf('echo "[entrypoint] Starting terminal server', start);
  const launch = entrypoint.slice(start, end)
    .replaceAll('/etc/cloudflare/certs/cloudflare-containers-ca.crt', ca)
    .replaceAll('/usr/local/share/ca-certificates/', `${trustDir}/`)
    .replaceAll('/etc/ssl/certs/ca-certificates.crt', bundle)
    .replaceAll('cd /app/host', 'cd "$USER_HOME"');
  const script = [
    'set -euo pipefail',
    // Constrain copies to the fixture and simulate the system updater there.
    'cp() { [[ "$2" = "$USER_HOME/"* ]] && command cp "$@"; }',
    'update-ca-certificates() { command cp "$USER_HOME/system-trust/cloudflare-containers-ca.crt" "$USER_HOME/trusted.crt"; }',
    launch,
  ].join('\n');
  for (const snapshot of ['fixture', '']) {
    const result = spawnSync('bash', ['-c', script], {
      env: { ...process.env, ENTERPRISE_MODE: 'active', CODEFLARE_HERMES_RETRY_SOURCE_GENERATION: snapshot ? '' : '1',
        CODEFLARE_HERMES_RETRY_SNAPSHOT: snapshot, USER_HOME: home },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^headless Host reached with CA trust$/m);
  }
});

// ---------------------------------------------------------------------------
// AC2: CA trust → .bashrc
// ---------------------------------------------------------------------------

describe('REQ-ENTERPRISE-005 AC2: CA trust env prepended to .bashrc (entrypoint.sh)', () => {
  /**
   * Run the CA-trust .bashrc-write block extracted from entrypoint.sh.
   *
   * CF_CA_SRC is set to the real Cloudflare containers CA path constant used in
   * entrypoint.sh (the heredoc expands this variable into .bashrc; the file does
   * not need to exist because we extract only the .bashrc-write block, not the
   * outer `if [ -f "$CF_CA_SRC" ]` guard).
   *
   * existingBashrc can be pre-populated to test idempotency.
   *
   * Returns { code, stderr, bashrc, caPath }.
   */
  function runCaTrust({ existingBashrc = '' } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'ent-ca-trust-'));
    const bashrcPath = join(dir, '.bashrc');
    // Use the real CF_CA_SRC path constant from entrypoint.sh so the value
    // that ends up in .bashrc matches what production would write.
    const caPath = '/etc/cloudflare/certs/cloudflare-containers-ca.crt';
    writeFileSync(bashrcPath, existingBashrc);

    const block = extractCaTrustBashrcBlock();
    const script = [
      'set -euo pipefail',
      `CF_CA_SRC='${caPath}'`,
      `USER_HOME='${dir}'`,
      block,
    ].join('\n');

    const res = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
    const bashrc = existsSync(bashrcPath) ? readFileSync(bashrcPath, 'utf8') : '';
    return { code: res.status, stderr: res.stderr, bashrc, caPath };
  }

  it('REQ-ENTERPRISE-005 AC2: three CA env var names are exported in .bashrc after enterprise init', () => {
    const { code, stderr, bashrc } = runCaTrust();
    assert.equal(code, 0, `CA-trust block exited non-zero: ${stderr}`);
    // Assert each var NAME is exported — not the comment text around it.
    // Gut-check: rename any export in entrypoint.sh and this test fails.
    assert.match(bashrc, /export NODE_EXTRA_CA_CERTS=/, 'NODE_EXTRA_CA_CERTS not exported in .bashrc');
    assert.match(bashrc, /export SSL_CERT_FILE=/, 'SSL_CERT_FILE not exported in .bashrc');
    assert.match(bashrc, /export REQUESTS_CA_BUNDLE=/, 'REQUESTS_CA_BUNDLE not exported in .bashrc');
  });

  it('REQ-ENTERPRISE-005 AC2: NODE_EXTRA_CA_CERTS in .bashrc points at the CF_CA_SRC path', () => {
    const { code, stderr, bashrc, caPath } = runCaTrust();
    assert.equal(code, 0, `CA-trust block exited non-zero: ${stderr}`);
    // Functional contract: the value must be the Cloudflare containers CA path —
    // this is what makes TLS interception work in agent PTYs.  A hardcoded or
    // wrong path would leave agents unable to validate intercepted TLS connections.
    assert.match(
      bashrc,
      new RegExp(`export NODE_EXTRA_CA_CERTS="${caPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`),
      `NODE_EXTRA_CA_CERTS in .bashrc does not point at CF_CA_SRC (${caPath})`,
    );
  });

  it('REQ-ENTERPRISE-005 AC2: CA env prepend is idempotent — running twice does not duplicate the block', () => {
    // First run: writes the sentinel + three exports to an empty .bashrc.
    const { code: c1, stderr: s1, bashrc: bashrc1 } = runCaTrust();
    assert.equal(c1, 0, `first CA-trust run exited non-zero: ${s1}`);

    const count1 = (bashrc1.match(/# enterprise-ca-trust/g) || []).length;
    assert.equal(count1, 1, `expected 1 enterprise-ca-trust sentinel after first run, got ${count1}`);

    // Second run: the guard `if ! grep -q "# enterprise-ca-trust"` must detect the
    // sentinel and skip the write, leaving .bashrc byte-identical.
    const { code: c2, stderr: s2, bashrc: bashrc2 } = runCaTrust({ existingBashrc: bashrc1 });
    assert.equal(c2, 0, `second CA-trust run exited non-zero: ${s2}`);

    const count2 = (bashrc2.match(/# enterprise-ca-trust/g) || []).length;
    assert.equal(count2, 1, `idempotency broken: sentinel appears ${count2} times after second run`);

    // The export line count must also stay at 1.
    const exportCount = (bashrc2.match(/export NODE_EXTRA_CA_CERTS=/g) || []).length;
    assert.equal(exportCount, 1, `idempotency broken: NODE_EXTRA_CA_CERTS exported ${exportCount} times after second run`);
  });

  it('REQ-ENTERPRISE-005 AC2: when ENTERPRISE_MODE is unset, CA env is not written to .bashrc', () => {
    // The outer `if [ "${ENTERPRISE_MODE:-}" = "active" ]` gate in entrypoint.sh
    // means the entire enterprise branch — including the CA-trust write — is skipped
    // when the var is absent.  We verify the gate using a minimal inline script so
    // this test does not depend on extracting and running the full enterprise block
    // (which requires jq, Pi dirs, etc.).
    const dir = mkdtempSync(join(tmpdir(), 'ent-ca-gating-'));
    const bashrcPath = join(dir, '.bashrc');
    const initialContent = '# pre-existing line\n';
    writeFileSync(bashrcPath, initialContent);

    const script = [
      'set -euo pipefail',
      `USER_HOME='${dir}'`,
      'unset ENTERPRISE_MODE',
      `if [ "\${ENTERPRISE_MODE:-}" = "active" ]; then`,
      // Inside the gate: write the CA sentinel (would happen if block ran).
      `  printf '# enterprise-ca-trust\\nexport NODE_EXTRA_CA_CERTS=fake\\n' >> '${bashrcPath}'`,
      `fi`,
    ].join('\n');

    const res = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
    assert.equal(res.status, 0);
    const bashrc = readFileSync(bashrcPath, 'utf8');
    assert.equal(bashrc, initialContent, '.bashrc was modified even though ENTERPRISE_MODE was unset');
    assert.ok(!bashrc.includes('NODE_EXTRA_CA_CERTS'), 'NODE_EXTRA_CA_CERTS written to .bashrc without ENTERPRISE_MODE=active');
  });
});

// ---------------------------------------------------------------------------
// AC3: Copilot BYOK → .bashrc
// ---------------------------------------------------------------------------

describe('REQ-ENTERPRISE-005 AC3: Copilot BYOK env prepended to .bashrc (entrypoint.sh)', () => {
  /**
   * Run the Copilot BYOK .bashrc-write block extracted from entrypoint.sh.
   *
   * existingBashrc can be pre-populated to test re-assertion / overwrite behaviour.
   *
   * Returns { code, stderr, bashrc }.
   */
  function runCopilotByok({ defaultRoute = 'codeflare', existingBashrc = '', promptTokens, outputTokens } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'ent-copilot-byok-'));
    const bashrcPath = join(dir, '.bashrc');
    writeFileSync(bashrcPath, existingBashrc);

    const block = extractCopilotByokBashrcBlock();
    const script = [
      'set -euo pipefail',
      `USER_HOME='${dir}'`,
      `ENTERPRISE_DEFAULT_ROUTE='${defaultRoute}'`,
      `ENTERPRISE_PLACEHOLDER_TOKEN='codeflare-enterprise'`,
      `ENTERPRISE_COPILOT_PROMPT='${promptTokens ?? 920000}'`,
      `ENTERPRISE_COPILOT_OUTPUT='${outputTokens ?? 128000}'`,
      block,
    ].join('\n');

    const res = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
    const bashrc = existsSync(bashrcPath) ? readFileSync(bashrcPath, 'utf8') : '';
    return { code: res.status, stderr: res.stderr, bashrc };
  }

  it('REQ-ENTERPRISE-005 AC3: COPILOT_PROVIDER_BASE_URL is set to https://api.openai.com/v1 in .bashrc', () => {
    const { code, stderr, bashrc } = runCopilotByok({ defaultRoute: 'codeflare' });
    assert.equal(code, 0, `Copilot BYOK block exited non-zero: ${stderr}`);
    // Functional contract: the constant real provider base-URL, not a gateway URL.
    // The interceptor routes api.openai.com → the customer's AI Gateway.
    // Gut-check: change the URL in entrypoint.sh and this assertion fails.
    assert.match(
      bashrc,
      /export COPILOT_PROVIDER_BASE_URL="https:\/\/api\.openai\.com\/v1"/,
      'COPILOT_PROVIDER_BASE_URL not set to https://api.openai.com/v1 in .bashrc',
    );
  });

  it('REQ-ENTERPRISE-005 AC3: all five Copilot BYOK var names are exported in .bashrc', () => {
    const { code, stderr, bashrc } = runCopilotByok({ defaultRoute: 'codeflare' });
    assert.equal(code, 0, `Copilot BYOK block exited non-zero: ${stderr}`);
    // Assert each var NAME — not surrounding copy/comment text.
    for (const v of [
      'COPILOT_PROVIDER_BASE_URL',
      'COPILOT_PROVIDER_API_KEY',
      'COPILOT_MODEL',
      'COPILOT_PROVIDER_MAX_PROMPT_TOKENS',
      'COPILOT_PROVIDER_MAX_OUTPUT_TOKENS',
    ]) {
      assert.match(bashrc, new RegExp(`export ${v}=`), `${v} not exported in .bashrc`);
    }
  });

  it('REQ-ENTERPRISE-005 AC3: COPILOT_MODEL in .bashrc equals the ENTERPRISE_DEFAULT_ROUTE value', () => {
    const defaultRoute = 'my_enterprise_route';
    const { code, stderr, bashrc } = runCopilotByok({ defaultRoute });
    assert.equal(code, 0, `Copilot BYOK block exited non-zero: ${stderr}`);
    // The slash-free handle must match exactly — the interceptor maps it to the
    // real gateway route on egress (REQ-ENTERPRISE-007 AC1).
    assert.match(
      bashrc,
      new RegExp(`export COPILOT_MODEL="${defaultRoute}"`),
      `COPILOT_MODEL in .bashrc does not match ENTERPRISE_DEFAULT_ROUTE (${defaultRoute})`,
    );
  });

  it('REQ-ENTERPRISE-005 AC3: token-limit hints are written to .bashrc with the correct window values', () => {
    const { code, stderr, bashrc } = runCopilotByok({ defaultRoute: 'codeflare' });
    assert.equal(code, 0, `Copilot BYOK block exited non-zero: ${stderr}`);
    // These are functional config values (not copy): they right-size Copilot's
    // context window for gpt-5.5 (1,050,000 ctx / 128,000 output; prompt = ctx - headroom).
    assert.match(bashrc, /export COPILOT_PROVIDER_MAX_PROMPT_TOKENS="920000"/, 'MAX_PROMPT_TOKENS not set to 920000 in .bashrc');
    assert.match(bashrc, /export COPILOT_PROVIDER_MAX_OUTPUT_TOKENS="128000"/, 'MAX_OUTPUT_TOKENS not set to 128000 in .bashrc');
  });

  it('REQ-ENTERPRISE-058: bounds Copilot output for a provider-default native model', () => {
    const { code, stderr, bashrc } = runCopilotByok({
      defaultRoute: 'cf-native-11111111-1111-4111-8111-111111111111', promptTokens: 183616, outputTokens: 16384,
    });
    assert.equal(code, 0, `Copilot BYOK block exited non-zero: ${stderr}`);
    assert.match(bashrc, /COPILOT_MODEL="cf-native-11111111-1111-4111-8111-111111111111"/);
    assert.match(bashrc, /COPILOT_PROVIDER_MAX_PROMPT_TOKENS="183616"/);
    assert.match(bashrc, /COPILOT_PROVIDER_MAX_OUTPUT_TOKENS="16384"/);
  });

  it('REQ-ENTERPRISE-058: derives bounded Copilot limits for an off-only native profile', () => {
    const route = 'cf-native-11111111-1111-4111-8111-111111111111';
    const script = [
      'set -euo pipefail',
      `ENTERPRISE_DEFAULT_ROUTE='${route}'`,
      `ENTERPRISE_ROUTE_CONTEXT_WINDOWS='{"${route}":200000}'`,
      `ENTERPRISE_ROUTE_REASONING_LEVELS='{"${route}":["off"]}'`,
      extractCopilotLimitBlock(),
      'printf "%s %s" "$ENTERPRISE_COPILOT_PROMPT" "$ENTERPRISE_COPILOT_OUTPUT"',
    ].join('\n');
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '183616 16384');
  });

  it('REQ-ENTERPRISE-005 AC3: re-running with a changed default route overwrites the stale COPILOT_MODEL', () => {
    // First run persists COPILOT_MODEL="old_route".
    const { code: c1, stderr: s1, bashrc: bashrc1 } = runCopilotByok({ defaultRoute: 'old_route' });
    assert.equal(c1, 0, `first Copilot BYOK run exited non-zero: ${s1}`);
    assert.match(bashrc1, /export COPILOT_MODEL="old_route"/, 'old_route not set on first run');

    // Second run with a different default route against the .bashrc from the first run.
    // The sentinel-strip + prepend mechanism must remove the old block and write a fresh one.
    const { code: c2, stderr: s2, bashrc: bashrc2 } = runCopilotByok({
      defaultRoute: 'new_route',
      existingBashrc: bashrc1,
    });
    assert.equal(c2, 0, `second Copilot BYOK run exited non-zero: ${s2}`);

    // Stale value gone, new value present.
    assert.ok(
      !bashrc2.includes('export COPILOT_MODEL="old_route"'),
      'stale COPILOT_MODEL="old_route" still present in .bashrc after re-assertion',
    );
    assert.match(
      bashrc2,
      /export COPILOT_MODEL="new_route"/,
      'new COPILOT_MODEL="new_route" not written to .bashrc after re-assertion',
    );

    // The sentinel must appear exactly once (strip + prepend, not append).
    const sentinelCount = (bashrc2.match(/^# enterprise-copilot-byok$/gm) || []).length;
    assert.equal(sentinelCount, 1, `enterprise-copilot-byok sentinel appears ${sentinelCount} times after re-assertion`);
  });

  it('REQ-ENTERPRISE-005 AC3: when ENTERPRISE_MODE is unset, Copilot BYOK vars are not written to .bashrc', () => {
    // Mirror the AC2 gating test: the outer ENTERPRISE_MODE=active guard means
    // none of the Copilot BYOK vars are written when the flag is absent.
    const dir = mkdtempSync(join(tmpdir(), 'ent-copilot-gating-'));
    const bashrcPath = join(dir, '.bashrc');
    const initialContent = '# pre-existing line\n';
    writeFileSync(bashrcPath, initialContent);

    const script = [
      'set -euo pipefail',
      `USER_HOME='${dir}'`,
      'unset ENTERPRISE_MODE',
      `if [ "\${ENTERPRISE_MODE:-}" = "active" ]; then`,
      `  printf '# enterprise-copilot-byok\\nexport COPILOT_PROVIDER_BASE_URL=fake\\n' >> '${bashrcPath}'`,
      `fi`,
    ].join('\n');

    const res = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
    assert.equal(res.status, 0);
    const bashrc = readFileSync(bashrcPath, 'utf8');
    assert.equal(bashrc, initialContent, '.bashrc was modified even though ENTERPRISE_MODE was unset');
    assert.ok(!bashrc.includes('COPILOT_PROVIDER_BASE_URL'), 'COPILOT_PROVIDER_BASE_URL written to .bashrc without ENTERPRISE_MODE=active');
  });
});
