import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENTRYPOINT = resolve(__dirname, '../../entrypoint.sh');

function syncCompositionFixture() {
  const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../entrypoint.sh'), 'utf8');
  const functions = source.slice(source.indexOf('prepare_managed_resource_filter() {'), source.indexOf('# Step 1: One-way sync FROM R2 TO local'));
  return `${functions}
MANAGED_RESOURCE_FILTER_FILE="$CODEFLARE_RUNTIME_ROOT/sync/managed.filter"
RECOVERY_FILTER_FILE="$CODEFLARE_RUNTIME_ROOT/sync/recovery-filters.txt"
: > "$RECOVERY_FILTER_FILE"
`;
}

function runtimeEnv(env = {}) {
  const runtimeRoot = env.CODEFLARE_RUNTIME_ROOT ?? mkdtempSync(join(tmpdir(), 'entrypoint-runtime-'));
  mkdirSync(join(runtimeRoot, 'sync'), { recursive: true });
  // These ordinary-start fixtures must not inherit the runner's protected policy.
  return { ...process.env, MANAGED_RESOURCE_POLICY: 'mutable', CODEFLARE_RUNTIME_ROOT: runtimeRoot, ...env };
}

function extractFunction(name) {
  const lines = readFileSync(ENTRYPOINT, 'utf8').split('\n');
  const start = lines.findIndex((line) => new RegExp(`^${name}\\(\\) \\{`).test(line));
  if (start === -1) throw new Error(`Could not locate ${name}() in entrypoint.sh`);
  let inNodeHeredoc = false;
  const end = lines.findIndex((line, index) => {
    if (index <= start) return false;
    if (line.includes("<<'NODE'")) { inNodeHeredoc = true; return false; }
    if (line === 'NODE') { inNodeHeredoc = false; return false; }
    if (inNodeHeredoc || line !== '}') return false;
    if (name !== 'warm_pi_npm_dependencies') return true;
    return lines[index + 2] === 'update_pi_and_codex_when_fast_start_disabled() {';
  });
  if (end === -1) throw new Error(`Could not locate the end of ${name}()`);
  const body = lines.slice(start, end + 1).join('\n');
  if (['initial_sync_from_r2', 'establish_bisync_baseline', 'bisync_with_r2'].includes(name)) {
    return `${syncCompositionFixture()}\nsource ${JSON.stringify(resolve(__dirname, '../../scripts/rclone-conflict-cleanup.sh'))}\n${body}`;
  }
  return body;
}

function runFunction(name, setup, invocation, env = {}) {
  return spawnSync('bash', ['-c', `${extractFunction(name)}\n${setup}\n${invocation}`], {
    encoding: 'utf8',
    env: runtimeEnv(env),
  });
}

function runStartupInvocation(name, env = {}) {
  const lines = readFileSync(ENTRYPOINT, 'utf8').split('\n');
  const invocation = lines.find((line) => line === name || line.startsWith(`${name} || `));
  if (!invocation) throw new Error(`Could not locate production startup invocation for ${name}()`);
  return spawnSync('bash', ['-c', `${extractFunction(name)}\n${invocation}`], {
    encoding: 'utf8',
    env: runtimeEnv(env),
  });
}

const EXPECTED_PLAN_MODE_SETTINGS = {
  thinkingLevel: 'inherit',
  implementationPlanRetention: 'keep',
  defaultPlanTools: [
    'bash',
    'find',
    'grep',
    'ls',
    'read',
    'browser_content',
    'browser_markdown',
    'browser_scrape',
    'fetch_content',
    'get_search_content',
    'source_check',
    'web_search',
    'ctx_index',
    'ctx_search',
    'graphify_explain',
    'graphify_path',
    'graphify_query',
  ],
};

describe('entrypoint production helpers', () => {
  it('REQ-AGENT-056 AC1: enforces the approved Open TUI settings on fresh and restored startup without changing unrelated data', (t) => {
    const home = mkdtempSync(join(tmpdir(), 'pi-open-tui-settings-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const path = join(home, '.pi/agent/open-tui.json');
    const expected = {
      enabled: true, settingsLanguage: 'en', inlineFooter: false, cursorStyle: 'block',
      icons: { mode: 'ascii' }, thinkingPeek: { lines: 2 },
      footerSegments: { cwd: false, hostname: false, sessionName: true, gitBranch: false,
        gitStatus: false, gitCommit: false, runtime: false, context: true, contextBar: true, tokens: false,
        cost: false, liveTps: false, extensionStatuses: true, capitalizeProviderName: false },
      telemetry: { enabled: false, tps: true, ttft: true, duration: true, tokens: true, stalls: true, cost: true },
    };
    const env = { USER_HOME: home };
    const fresh = runStartupInvocation('configure_pi_open_tui', env);
    assert.equal(fresh.status, 0, fresh.stderr);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), expected);
    assert.equal(lstatSync(path).mode & 0o777, 0o600);
    const adjacent = join(home, '.pi/agent/auth.json');
    writeFileSync(adjacent, 'synthetic-user-data');
    const restored = { ...expected, enabled: false, settingsLanguage: 'zh', inlineFooter: true, cursorStyle: 'bar',
      custom: { keep: true }, icons: { mode: 'unicode', custom: 'keep' }, thinkingPeek: { lines: 0, custom: 'keep' },
      footerSegments: { ...Object.fromEntries(Object.entries(expected.footerSegments).map(([key, value]) => [key, !value])), custom: 'keep' },
      telemetry: { ...Object.fromEntries(Object.entries(expected.telemetry).map(([key, value]) => [key, !value])), custom: 'keep' } };
    const merged = { ...expected, custom: restored.custom,
      icons: { ...expected.icons, custom: 'keep' }, thinkingPeek: { ...expected.thinkingPeek, custom: 'keep' },
      footerSegments: { ...expected.footerSegments, custom: 'keep' }, telemetry: { ...expected.telemetry, custom: 'keep' } };
    for (let i = 0; i < 2; i++) {
      writeFileSync(path, JSON.stringify(restored));
      const result = runStartupInvocation('configure_pi_open_tui', env);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), merged);
      assert.equal(lstatSync(path).mode & 0o777, 0o600);
      assert.equal(readFileSync(adjacent, 'utf8'), 'synthetic-user-data');
    }
  });

  it('REQ-AGENT-056 AC1: preserves malformed or unsafe Open TUI configuration with a content-free warning', (t) => {
    const home = mkdtempSync(join(tmpdir(), 'pi-open-tui-unsafe-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const path = join(home, '.pi/agent/open-tui.json');
    mkdirSync(dirname(path), { recursive: true });
    for (const bytes of ['{synthetic-private-value', 'null', '[]',
      ...['icons', 'thinkingPeek', 'footerSegments', 'telemetry'].flatMap(key =>
        [null, [], 'synthetic-private-value'].map(value => JSON.stringify({ [key]: value })))]) {
      writeFileSync(path, bytes);
      const result = runStartupInvocation('configure_pi_open_tui', { USER_HOME: home });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /existing preferences preserved/);
      assert.equal(readFileSync(path, 'utf8'), bytes);
      assert.doesNotMatch(result.stdout + result.stderr, /synthetic-private-value/);
    }
    rmSync(path);
    const target = join(home, 'target'); writeFileSync(target, 'synthetic-private-value');
    symlinkSync(target, path);
    let result = runStartupInvocation('configure_pi_open_tui', { USER_HOME: home });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /existing preferences preserved/);
    assert.equal(lstatSync(path).isSymbolicLink(), true);
    assert.equal(readFileSync(target, 'utf8'), 'synthetic-private-value');
    rmSync(path); mkdirSync(path);
    result = runStartupInvocation('configure_pi_open_tui', { USER_HOME: home });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /existing preferences preserved/);
    assert.equal(lstatSync(path).isDirectory(), true);
    rmSync(path, { recursive: true });
    const fifo = spawnSync('mkfifo', [path], { encoding: 'utf8' });
    assert.equal(fifo.status, 0, fifo.stderr);
    result = runStartupInvocation('configure_pi_open_tui', { USER_HOME: home });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /existing preferences preserved/);
    assert.equal(lstatSync(path).isFIFO(), true);
    assert.doesNotMatch(result.stdout + result.stderr, /synthetic-private-value/);
  });

  it('REQ-AGENT-069/217: first-session MCP ownership disables only the native duplicate before Pi loads and is idempotent', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'pi-first-session-mcp-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const settings = join(root, 'settings.json');
    writeFileSync(settings, JSON.stringify({ extensions: ['custom-extension.ts', '+builtin:codemode', '+builtin:mcp', '-builtin:mcp'],
      customPreference: { retained: true }, packages: ['npm:user-package@1.0.0'] }));
    const env = { PI_SETTINGS_FILE: settings };
    const first = runFunction('configure_pi_packages_and_review_inventory', '', 'configure_pi_packages_and_review_inventory', env);
    assert.equal(first.status, 0, first.stderr);
    const configured = JSON.parse(readFileSync(settings, 'utf8'));
    // Pi's documented extensions contract disables the eager native client before session_start.
    assert.deepEqual(configured.extensions, ['custom-extension.ts', '+builtin:codemode', '-builtin:mcp']);
    assert.deepEqual(configured.customPreference, { retained: true });
    assert.ok(configured.packages.includes('npm:user-package@1.0.0'));
    const before = readFileSync(settings, 'utf8');
    const second = runFunction('configure_pi_packages_and_review_inventory', '', 'configure_pi_packages_and_review_inventory', env);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readFileSync(settings, 'utf8'), before);
  });
  it('REQ-TERM-040: defaults fresh and upgraded Pi profiles to Regular without replacing an explicit choice', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'pi-renderer-default-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const [name, initial, expected] of [
      ['fresh', undefined, 'regular'], ['restored', { quietMode: true }, 'regular'],
      ['fullscreen', { tuiMode: 'fullscreen' }, 'fullscreen'], ['regular', { tuiMode: 'regular' }, 'regular'],
    ]) {
      const settings = join(root, `${name}.json`);
      if (initial) writeFileSync(settings, JSON.stringify(initial));
      const result = runFunction('configure_pi_packages_and_review_inventory', '', 'configure_pi_packages_and_review_inventory', { PI_SETTINGS_FILE: settings });
      assert.equal(result.status, 0, result.stderr);
      const configured = JSON.parse(readFileSync(settings, 'utf8'));
      assert.equal(configured.tuiMode, expected, name);
      if (initial?.quietMode) assert.equal(configured.quietMode, true);
    }
  });

  it('REQ-AGENT-012: Classic Codex launch honors Fast Start without changing user settings', () => {
    for (const fastStart of [undefined, 'true', 'false']) {
      const home = mkdtempSync(join(tmpdir(), 'classic-codex-fast-start-'));
      try {
        const config = join(home, '.codex/config.toml');
        mkdirSync(dirname(config), { recursive: true });
        writeFileSync(config, 'model = "user-model"\n');
        const args = join(home, 'codex-args');
        const env = { HOME: home, USER_HOME: home, CODEX_TEST_ARGS: args, SESSION_ID: '',
          TAB_CONFIG: JSON.stringify([{ id: '1', command: 'codex', label: 'Codex' }]),
          FAST_CLI_START: fastStart };
        const generated = runFunction('configure_tab_autostart',
          'mkdir -p "$CODEFLARE_RUNTIME_ROOT/services"', 'configure_tab_autostart', env);
        assert.equal(generated.status, 0, generated.stderr);
        const launched = spawnSync('script', ['-qec',
          `bash --noprofile --norc -c 'codex() { printf "%s\\n" "$@" > "$CODEX_TEST_ARGS"; }; source "$HOME/.bashrc"'`, '/dev/null'],
          { encoding: 'utf8', env: runtimeEnv({ ...env, TERMINAL_APP_STARTED: '', MANUAL_TAB: '', TERMINAL_ID: '1' }) });
        assert.equal(launched.status, 0, launched.stderr);
        assert.deepEqual(readFileSync(args, 'utf8').trim().split('\n').filter(Boolean), fastStart === 'false' ? [] : ['--no-daemon']);
        assert.equal(readFileSync(config, 'utf8'), 'model = "user-model"\n');
      } finally { rmSync(home, { recursive: true, force: true }); }
    }
  });
  it('REQ-AGENT-216: startup disables subagent mid-run updates for new and restored homes without changing other preferences', () => {
    const home = mkdtempSync(join(tmpdir(), 'pi-subagent-settings-'));
    try {
      const path = join(home, '.pi/agent/subagents.json');
      const fresh = runStartupInvocation('configure_pi_subagent_defaults', { USER_HOME: home });
      assert.equal(fresh.status, 0, fresh.stderr);
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { midRunUpdates: false });
      const restored = { midRunUpdates: true, maxConcurrent: 3, graceTurns: 8, abortAllOnInterrupt: false, custom: { keep: true } };
      writeFileSync(path, JSON.stringify(restored));
      for (let i = 0; i < 2; i++) {
        const result = runStartupInvocation('configure_pi_subagent_defaults', { USER_HOME: home });
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { ...restored, midRunUpdates: false });
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it('REQ-AGENT-216: invalid subagent preferences are preserved without exposing their contents', () => {
    const home = mkdtempSync(join(tmpdir(), 'pi-subagent-invalid-'));
    try {
      const path = join(home, '.pi/agent/subagents.json');
      mkdirSync(dirname(path), { recursive: true });
      for (const bytes of ['{invalid-synthetic-secret', '[]', 'null']) {
        writeFileSync(path, bytes);
        const result = runStartupInvocation('configure_pi_subagent_defaults', { USER_HOME: home });
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /existing preferences preserved/);
        assert.equal(readFileSync(path, 'utf8'), bytes);
        assert.doesNotMatch(`${result.stdout}${result.stderr}`, /synthetic-secret/);
      }
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
  it('REQ-AGENT-216 AC2: unsafe filesystem entries are preserved with a sanitized startup warning', () => {
    for (const kind of ['dangling-link', 'live-link', 'directory']) {
      const home = mkdtempSync(join(tmpdir(), 'pi-subagent-unsafe-'));
      try {
        const path = join(home, '.pi/agent/subagents.json');
        const target = join(home, 'fixture-private-target');
        mkdirSync(dirname(path), { recursive: true });
        if (kind === 'directory') mkdirSync(path);
        else {
          if (kind === 'live-link') writeFileSync(target, 'fixture-private-preferences');
          symlinkSync(target, path);
        }
        const result = runStartupInvocation('configure_pi_subagent_defaults', { USER_HOME: home });
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /Pi subagent update defaults could not be applied; existing preferences preserved/);
        assert.doesNotMatch(`${result.stdout}${result.stderr}`, /fixture-private/);
        if (kind === 'directory') assert.equal(lstatSync(path).isDirectory(), true);
        else {
          assert.equal(lstatSync(path).isSymbolicLink(), true);
          assert.equal(readlinkSync(path), target);
          if (kind === 'live-link') assert.equal(readFileSync(target, 'utf8'), 'fixture-private-preferences');
          else assert.equal(existsSync(target), false, 'startup must not create a dangling link target');
        }
      } finally { rmSync(home, { recursive: true, force: true }); }
    }
  });

  it('REQ-AGENT-223 AC1: enforces Smart Compact before Pi discovery and preserves unrelated settings', (t) => {
    const home = mkdtempSync(join(tmpdir(), 'pi-smart-compact-startup-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const settingsPath = join(home, '.pi/agent/settings.json');
    const env = { USER_HOME: home, PI_WARM_EXTENSIONS_DIR: resolve(__dirname, '../../preseed/agents/pi/extensions') };
    const first = runStartupInvocation('configure_pi_smart_compact_defaults', env);
    assert.equal(first.status, 0, first.stderr);
    const { smartCompact } = JSON.parse(readFileSync(settingsPath, 'utf8'));
    assert.deepEqual(smartCompact, {
      mode: 'auto', profile: 'balanced',
      profiles: {
        light: { summaryBudgetTokens: 10000, keepRecentTokens: 30000, minChunkTokens: 800, maxChunkTokens: 12000, singlePassMaxTokens: 40000, batchMaxTokens: 30000 },
        balanced: { summaryBudgetTokens: 6000, keepRecentTokens: 20000, minChunkTokens: 500, maxChunkTokens: 8000, singlePassMaxTokens: 30000, batchMaxTokens: 24000 },
        aggressive: { summaryBudgetTokens: 3000, keepRecentTokens: 10000, minChunkTokens: 300, maxChunkTokens: 6000, singlePassMaxTokens: 20000, batchMaxTokens: 18000 },
      },
      summaryModel: null, segmentationModel: null, verificationModel: null,
      summaryThinkingLevel: 'low', segmentationThinkingLevel: 'low',
      agentToolAccess: 'inherit', toolLoading: 'lazy', autoTrigger: true, showStatus: false,
      autoTriggerStrategy: 'background', autoTriggerTimeoutMs: 300000,
      backupEnabled: false, backupDir: '', minContextPercent: 75, prepareContextPercent: 70,
      maxContextTokens: 0, requireApproval: false, scrubSecrets: true, scrubPii: false,
      maxLlmCalls: 10, maxLlmInputTokens: 0, codexMaxCallMs: 0, maxLatencyMs: 0,
      pendingTtlMs: 300000, pendingFingerprintTtlMs: 0, focusWeighting: true,
      zeroCallEnabled: false, contextGraphEnabled: true, compactionEngines: ['eesv'], memoryBackend: 'local',
      hindsightBaseUrl: null, hindsightBankId: null, hindsightApiKeyEnv: null, hindsightTimeoutMs: 12000,
      hindsightRecallMaxTokens: 2048, mnemopiDataDir: null, visualArchiveEnabled: false, artifactOffloadEnabled: true,
      contextHygieneEnabled: true, contextPressureOnly: true, providerContextEditing: 'off',
      autoTrimBreakEvenRequests: 24, autoTrimMinSavingChars: 16384, contextNavigationEnabled: true,
      contextRecallEnabled: true, contextPivotEnabled: true, contextAnchorCacheEnabled: true,
      contextAnchorStatusEnabled: false, contextGuidanceEnabled: true, promptCacheRoutingEnabled: false,
      telemetryChannel: 'stable', adaptiveDamageFeedback: true, onlineDamageMonitor: true, pinPaths: [],
    });
    for (const restored of [
      { smartCompact: { mode: 'thorough', minContextPercent: 80, prepareContextPercent: 70 } },
      { smartCompact: { autoTrigger: false, maxContextTokens: 500000, summaryModel: 'user/model',
        profiles: { balanced: { maxChunkTokens: 999 } }, hindsightApiKeyEnv: 'USER_OVERRIDE', unknown: true } },
      { smartCompact: null },
      { smartCompact: {}, semanticCompact: [] },
    ]) {
      writeFileSync(settingsPath, JSON.stringify({ ...restored, theme: 'user' }));
      const next = runStartupInvocation('configure_pi_smart_compact_defaults', env);
      assert.equal(next.status, 0, next.stderr);
      assert.deepEqual(JSON.parse(readFileSync(settingsPath, 'utf8')), { smartCompact, theme: 'user' });
    }
  });

  it('REQ-AGENT-223 AC6: Smart Compact startup leaves invalid UTF-8 settings untouched', t => {
    const home = mkdtempSync(join(tmpdir(), 'pi-smart-compact-invalid-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const agent = join(home, '.pi/agent');
    mkdirSync(agent, { recursive: true });
    const path = join(agent, 'settings.json');
    const bytes = Buffer.from('{"theme":"\xff"}', 'latin1');
    writeFileSync(path, bytes);
    const result = runStartupInvocation('configure_pi_smart_compact_defaults', {
      USER_HOME: home, PI_WARM_EXTENSIONS_DIR: resolve(__dirname, '../../preseed/agents/pi/extensions'),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Smart Compact defaults unavailable; continuing startup/);
    assert.deepEqual(readFileSync(path), bytes);
  });

  it('REQ-AGENT-217: boot preserves active stock MCP config when package reconciliation fails', t => {
    const home = mkdtempSync(join(tmpdir(), 'pi-stock-mcp-invalid-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const agent = join(home, '.pi/agent');
    mkdirSync(agent, { recursive: true });
    const settings = Buffer.from('{"theme":"\xff"}', 'latin1');
    const stock = '{"mcpServers":{"existing":{"command":"example"}}}';
    writeFileSync(join(agent, 'settings.json'), settings);
    writeFileSync(join(agent, 'mcp.json'), stock);
    const lines = readFileSync(ENTRYPOINT, 'utf8').split('\n');
    const warm = lines.find(line => line.startsWith('warm_pi_npm_dependencies ||'));
    const migration = lines.find(line => line.endsWith('then configure_pi_mcp_adapter; fi'));
    assert.ok(warm && migration);
    const module = resolve(__dirname, '../../preseed/agents/pi/extensions/00-mcp-adapter-config.ts');
    const result = runFunction('warm_pi_npm_dependencies', [
      extractFunction('configure_pi_packages_and_review_inventory'), extractFunction('configure_pi_mcp_adapter'),
      'RCLONE_FILTERS=(--filter "+ **")',
    ].join('\n'), `${warm}\n${migration.replace("configure_pi_mcp_adapter", `configure_pi_mcp_adapter ${JSON.stringify(module)}`)}\nprintf '%s\n' "\${RCLONE_FILTERS[@]}"`, { USER_HOME: home });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(readFileSync(join(agent, 'settings.json')), settings);
    assert.equal(readFileSync(join(agent, 'mcp.json'), 'utf8'), stock);
    assert.equal(existsSync(join(agent, 'mcp-adapter.json')), false);
    assert.doesNotMatch(result.stdout, /- \/\.pi\/agent\/mcp\.json/);
  });

  it('REQ-AGENT-293: creates every Codeflare-owned Goal startup default when config is absent', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'pi-goal-settings-'));
    const configPath = join(fixture, '.pi/agent/pi-goal.json');
    const conflictingPath = join(fixture, 'legacy/pi-goal.json');
    const env = { USER_HOME: fixture, PI_GOAL_CONFIG_FILE: conflictingPath };

    const result = runStartupInvocation('configure_pi_goal_defaults', env);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(readFileSync(configPath, 'utf8')), {
      toolVisibility: 'after-first-goal',
      continuationLimits: { automaticTurns: null, noProgressTurns: 5, minIntervalMs: 180_000 },
    });
    assert.equal(existsSync(conflictingPath), false);
  });

  it('REQ-AGENT-293: enforces three-minute pacing while preserving unrelated preferences', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'pi-goal-settings-merge-'));
    const configPath = join(fixture, '.pi/agent/pi-goal.json');
    const env = { USER_HOME: fixture };
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify({
      toolVisibility: 'always',
      continuationLimits: {
        automaticTurns: null,
        noProgressTurns: 8,
        customLimit: 'keep',
      },
      rpc: { enabled: true, customTransport: 'keep' },
      unknownRoot: { enabled: null },
    }));

    const explicit = runStartupInvocation('configure_pi_goal_defaults', env);
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.deepEqual(JSON.parse(readFileSync(configPath, 'utf8')), {
      toolVisibility: 'always',
      continuationLimits: {
        automaticTurns: null,
        noProgressTurns: 5,
        customLimit: 'keep',
        minIntervalMs: 180_000,
      },
      rpc: { enabled: true, customTransport: 'keep' },
      unknownRoot: { enabled: null },
    });

    writeFileSync(configPath, JSON.stringify({
      continuationLimits: { minIntervalMs: 0 },
      rpc: { enabled: false },
      unknownRoot: 'keep',
    }));
    const missing = runStartupInvocation('configure_pi_goal_defaults', env);
    assert.equal(missing.status, 0, missing.stderr);
    assert.deepEqual(JSON.parse(readFileSync(configPath, 'utf8')), {
      toolVisibility: 'after-first-goal',
      continuationLimits: { minIntervalMs: 180_000, automaticTurns: null, noProgressTurns: 5 },
      rpc: { enabled: false },
      unknownRoot: 'keep',
    });
  });

  it('REQ-AGENT-293 AC3: treats three minutes as a floor and preserves explicit retry preferences', (t) => {
    const fixture = mkdtempSync(join(tmpdir(), 'pi-goal-interval-floor-'));
    t.after(() => rmSync(fixture, { recursive: true, force: true }));
    const configPath = join(fixture, '.pi/agent/pi-goal.json');
    mkdirSync(dirname(configPath), { recursive: true });
    const env = { USER_HOME: fixture };

    for (const [minIntervalMs, expectedInterval, retryUsageLimits] of [
      [179_999, 180_000, false],
      [300_000, 180_000, true],
      [600_000, 600_000, true],
    ]) {
      writeFileSync(configPath, JSON.stringify({ retryUsageLimits, continuationLimits: { minIntervalMs } }));
      const result = runStartupInvocation('configure_pi_goal_defaults', env);
      assert.equal(result.status, 0, result.stderr);
      const expected = {
        retryUsageLimits,
        toolVisibility: 'after-first-goal',
        continuationLimits: { minIntervalMs: expectedInterval, automaticTurns: null, noProgressTurns: 5 },
      };
      assert.deepEqual(JSON.parse(readFileSync(configPath, 'utf8')), expected);
      const bytes = JSON.stringify(expected) + '\n';
      writeFileSync(configPath, bytes);
      const repeated = runStartupInvocation('configure_pi_goal_defaults', env);
      assert.equal(repeated.status, 0, repeated.stderr);
      assert.equal(readFileSync(configPath, 'utf8'), bytes);
    }
  });

  it('REQ-AGENT-293: repairs disabled or legacy stall safety even when cadence is already correct', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'pi-goal-stall-migration-'));
    const configPath = join(fixture, '.pi/agent/pi-goal.json');
    mkdirSync(dirname(configPath), { recursive: true });
    try {
      for (const noProgressTurns of [undefined, null, 3, 8]) {
        for (const automaticTurns of [null, 2]) {
          const original = {
            toolVisibility: 'always', rpc: { enabled: true }, custom: { preserve: 'owned' },
            continuationLimits: { automaticTurns, ...(noProgressTurns === undefined ? {} : { noProgressTurns }),
              minIntervalMs: 180_000, custom: 'keep' },
          };
          writeFileSync(configPath, JSON.stringify(original));
          const first = runStartupInvocation('configure_pi_goal_defaults', { USER_HOME: fixture });
          assert.equal(first.status, 0, first.stderr);
          const expected = { ...original, continuationLimits: { ...original.continuationLimits, noProgressTurns: 5 } };
          assert.deepEqual(JSON.parse(readFileSync(configPath, 'utf8')), expected);
          const repeated = runStartupInvocation('configure_pi_goal_defaults', { USER_HOME: fixture });
          assert.equal(repeated.status, 0, repeated.stderr);
          assert.deepEqual(JSON.parse(readFileSync(configPath, 'utf8')), expected);
        }
      }
    } finally { rmSync(fixture, { recursive: true, force: true }); }
  });

  it('REQ-AGENT-293: preserves malformed Goal config byte-for-byte', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'pi-goal-settings-malformed-'));
    const configPath = join(fixture, '.pi/agent/pi-goal.json');
    const env = { USER_HOME: fixture };
    mkdirSync(dirname(configPath), { recursive: true });

    for (const malformed of [
      '{"toolVisibility":"always",\n',
      '{"toolVisibility":"always","continuationLimits":null}\n',
      '{"continuationLimits":{"noProgressTurns":"5"}}\n',
      '{"continuationLimits":{"noProgressTurns":0}}\n',
      '{"continuationLimits":{"automaticTurns":0}}\n',
      '{"retryUsageLimits":"true"}\n',
      '{"retryUsageLimits":0}\n',
      '{"retryUsageLimits":null}\n',
    ]) {
      writeFileSync(configPath, malformed);
      const result = runStartupInvocation('configure_pi_goal_defaults', env);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(configPath, 'utf8'), malformed);
    }
  });

  it('REQ-AGENT-152 AC5/AC6: overwrites Plan Mode settings with the Codeflare policy on every start', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'pi-plan-mode-settings-'));
    const configPath = join(fixture, '.pi/agent/pi-plan-mode.json');
    const conflictingPath = join(fixture, 'legacy/pi-plan-mode.json');
    const env = { USER_HOME: fixture, PI_PLAN_MODE_CONFIG_FILE: conflictingPath };

    const first = runStartupInvocation('configure_pi_plan_mode', env);
    assert.equal(first.status, 0, first.stderr);
    assert.deepEqual(JSON.parse(readFileSync(configPath, 'utf8')), EXPECTED_PLAN_MODE_SETTINGS);
    assert.equal(existsSync(conflictingPath), false);

    const oldBytes = '{"thinkingLevel":"max","toggleShortcut":"ctrl+alt+p","unknown":"drop"}\n';
    writeFileSync(configPath, oldBytes);
    const priorReader = openSync(configPath, 'r');
    try {
      const second = runStartupInvocation('configure_pi_plan_mode', env);
      assert.equal(second.status, 0, second.stderr);
      // A reader that opened the old document before publication still sees it whole.
      assert.equal(readFileSync(priorReader, 'utf8'), oldBytes);
      assert.deepEqual(JSON.parse(readFileSync(configPath, 'utf8')), EXPECTED_PLAN_MODE_SETTINGS);
    } finally { closeSync(priorReader); }
  });

  it('REQ-AGENT-266 AC1: a blocked Plan Mode replacement warns and leaves startup eligible', (t) => {
    const home = mkdtempSync(join(tmpdir(), 'pi-plan-mode-blocked-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const configPath = join(home, '.pi/agent/pi-plan-mode.json');
    mkdirSync(configPath, { recursive: true });
    const sentinel = join(configPath, 'keep.json');
    writeFileSync(sentinel, '{"unchanged":true}\n');

    const result = runStartupInvocation('configure_pi_plan_mode', {
      USER_HOME: home, CODEFLARE_RUNTIME_ROOT: join(home, 'runtime'),
    });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /WARNING: Pi Plan Mode configuration failed; continuing startup/);
    assert.doesNotMatch(result.stdout, /Pi Plan Mode policy configured/);
    assert.equal(readFileSync(sentinel, 'utf8'), '{"unchanged":true}\n');
    assert.deepEqual(readdirSync(dirname(configPath)), ['pi-plan-mode.json']);
  });

  it('REQ-AGENT-023: restores a missing Graphify CLI path without replacing an existing destination', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'graphify-path-'));
    const source = join(fixture, 'tools/graphify');
    const destination = join(fixture, 'bin/graphify');
    mkdirSync(dirname(source), { recursive: true });
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(source, '#!/bin/sh\n', { mode: 0o755 });

    const first = runFunction(
      'ensure_graphify_cli_path',
      '',
      'ensure_graphify_cli_path',
      { GRAPHIFY_BIN_SRC: source, GRAPHIFY_BIN_DST: destination },
    );
    assert.equal(first.status, 0, first.stderr);
    assert.equal(lstatSync(destination).isSymbolicLink(), true);
    assert.equal(resolve(dirname(destination), readlinkSync(destination)), source);

    rmSync(destination);
    symlinkSync(join(fixture, 'missing-target'), destination);
    assert.equal(existsSync(destination), false);
    const dangling = runFunction('ensure_graphify_cli_path', '', 'ensure_graphify_cli_path',
      { GRAPHIFY_BIN_SRC: source, GRAPHIFY_BIN_DST: destination });
    assert.equal(dangling.status, 0, dangling.stderr);
    assert.equal(resolve(dirname(destination), readlinkSync(destination)), source);
    assert.equal(spawnSync(destination).status, 0, 'repaired command must be executable');

    rmSync(destination);
    writeFileSync(destination, 'operator-owned\n');
    const second = runFunction(
      'ensure_graphify_cli_path',
      '',
      'ensure_graphify_cli_path',
      { GRAPHIFY_BIN_SRC: source, GRAPHIFY_BIN_DST: destination },
    );
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readFileSync(destination, 'utf8'), 'operator-owned\n');
  });

  it('REQ-AGENT-210: Fast Start updates cannot restore conflicting RPIV host dependencies', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'rpiv-startup-repair-'));
    const shared = join(fixture, 'shared'); const profile = join(fixture, 'profile');
    const roots = [join(profile, 'node_modules')];
    const names = ['rpiv-advisor', 'rpiv-ask-user-question', 'rpiv-todo'];
    for (const root of roots) for (const name of names) mkdirSync(join(root, '@juicesharp', name), { recursive: true });
    const reset = join(fixture, 'reset.mjs');
    writeFileSync(reset, `import { writeFileSync } from 'node:fs';
      for (const root of ${JSON.stringify(roots)}) for (const name of ${JSON.stringify(names)})
        writeFileSync(root + '/@juicesharp/' + name + '/package.json', JSON.stringify({
          name: '@juicesharp/' + name, dependencies: { typebox: '^1.1.24' }
        }));`);
    try {
      const result = runFunction('update_pi_and_codex_when_fast_start_disabled', `
        command() { if [ "$1" = -v ] && [ "$2" = codex ]; then return 1; else builtin command "$@"; fi; }
        pi() { if [ "$1" = update ]; then "$NODE_BIN" "$RESET"; else echo fixture-pi; fi; }
        npm() { if [ "$1" = view ]; then echo 1.0.0; else "$NODE_BIN" "$RESET"; fi; }
        node() { case "$1" in */patch-rpiv-host-peers.mjs) "$NODE_BIN" "$PATCH" "$2";; *) return 0;; esac; }
      `, 'update_pi_and_codex_when_fast_start_disabled', {
        FAST_CLI_START: 'false', USER_HOME: fixture, CODEFLARE_NPM_TOOLS_DIR: shared, PI_NPM_DIR: profile,
        NODE_BIN: process.execPath, RESET: reset, PATCH: resolve(__dirname, '../../scripts/patch-rpiv-host-peers.mjs'),
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(existsSync(join(shared, 'node_modules/@juicesharp/rpiv-advisor')), false);
      for (const root of roots) for (const name of names) {
        const manifest = JSON.parse(readFileSync(join(root, '@juicesharp', name, 'package.json')));
        assert.equal(manifest.dependencies.typebox, undefined);
        assert.equal(manifest.peerDependencies.typebox, '*');
      }
    } finally { rmSync(fixture, { recursive: true, force: true }); }
  });

  it('REQ-AGENT-012/REQ-AGENT-206: Fast Start controls suppression and updates Pi and Codex', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'agent-fast-start-'));
    const calls = join(fixture, 'calls.log');
    const script = `${extractFunction('configure_fast_start_environment')}\n${extractFunction('update_pi_and_codex_when_fast_start_disabled')}\n` +
      `CALLS=${JSON.stringify(calls)}\n` +
      `pi() { if [ "$1" = "--version" ]; then echo 'pi 0.84.4'; else printf 'pi:%s offline=%s skip=%s\\n' "$*" "\${PI_OFFLINE:-}" "\${PI_SKIP_VERSION_CHECK:-}" >> "$CALLS"; fi; }\n` +
      `codex() { echo 'codex-cli 0.151.0'; }\n` +
      `npm() { printf 'npm:%s\\n' "$*" >> "$CALLS"; case "$*" in "view @earendil-works/pi-coding-agent@latest version") echo 0.85.1 ;; "view @openai/codex@latest version") echo 0.151.0 ;; esac; }\n` +
      'node() { return 0; }\n' +
      'FAST_CLI_START=true\nconfigure_fast_start_environment\nupdate_pi_and_codex_when_fast_start_disabled\n' +
      'printf "on:%s:%s:%s:%s:%s\\n" "$DISABLE_AUTOUPDATER" "$OPENCODE_DISABLE_AUTOUPDATE" "$COPILOT_AUTO_UPDATE" "$PI_OFFLINE" "$PI_SKIP_VERSION_CHECK"\n' +
      'FAST_CLI_START=false PI_OFFLINE=1 PI_SKIP_VERSION_CHECK=1 DISABLE_AUTOUPDATER=1 OPENCODE_DISABLE_AUTOUPDATE=1 DISABLE_INSTALLATION_CHECKS=1 COPILOT_AUTO_UPDATE=false\n' +
      'configure_fast_start_environment\nupdate_pi_and_codex_when_fast_start_disabled\n' +
      'printf "off:%s:%s:%s:%s:%s:%s\\n" "${PI_OFFLINE-unset}" "${PI_SKIP_VERSION_CHECK-unset}" "${DISABLE_AUTOUPDATER-unset}" "${OPENCODE_DISABLE_AUTOUPDATE-unset}" "${DISABLE_INSTALLATION_CHECKS-unset}" "${COPILOT_AUTO_UPDATE-unset}"\n' +
      'cat "$CALLS"\n';
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8' });

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split('\n'), [
      'on:1:1:false:1:1',
      '[entrypoint] Fast Start disabled; Pi version before update: pi 0.84.4',
      '[entrypoint] Fast Start disabled; Codex version before update: codex-cli 0.151.0',
      '[entrypoint] Fast Start disabled; Pi version after update: pi 0.84.4',
      '[entrypoint] Fast Start disabled; Codex version after update: codex-cli 0.151.0',
      'off:unset:unset:unset:unset:unset:unset',
      'npm:view @earendil-works/pi-coding-agent@latest version',
      'npm:view @openai/codex@latest version',
      'npm:install --prefix /opt/codeflare/npm-tools --omit=dev --save-exact --ignore-scripts --no-audit --no-fund @earendil-works/pi-coding-agent@0.85.1 @openai/codex@0.151.0',
    ]);
  });

  it('REQ-AGENT-206: repairs incomplete dependencies from the lock and isolates the updated cache', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'pi-update-repair-'));
    const calls = join(fixture, 'calls');
    const healthy = join(fixture, 'healthy');
    const script = `${extractFunction('update_pi_and_codex_when_fast_start_disabled')}\n` +
      `pi() { [ "$1" != "--version" ] || echo 'pi 0.85.1'; }\n` +
      'codex() { echo codex; }\n' +
      `npm() { if [ "$1" = view ]; then echo 0.85.1; return; fi; echo "$1" >> '${calls}'; [ "$1" != ci ] || touch '${healthy}'; }\n` +
      `node() { if [[ "$1" = *prune-npm-platform-artifacts.mjs ]]; then echo prune >> '${calls}'; elif [ "$2" = --verify-runtime ]; then [ -f '${healthy}' ]; elif [ "$2" = --reset-runtime-jiti ]; then echo cache-reset >> '${calls}'; fi; }\n` +
      'FAST_CLI_START=false\nupdate_pi_and_codex_when_fast_start_disabled\n';
    try {
      const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: runtimeEnv() });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), ['install', 'install', 'ci', 'prune', 'cache-reset']);
      assert.equal(existsSync(healthy), true);
      assert.match(result.stdout, /repairing Pi dependencies from the lockfile/);
    } finally { rmSync(fixture, { recursive: true, force: true }); }
  });

  it('REQ-STOR-045 AC2: recovery baseline uses the real workdir and newest-side convergence', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'bisync-newest-baseline-'));
    const calls = join(fixture, 'calls');
    const runtimeRoot = join(fixture, 'runtime');
    mkdirSync(join(runtimeRoot, 'sync/rclone'), { recursive: true });
    const result = runFunction(
      'establish_bisync_baseline',
      [
        `timeout() { shift; printf '%s\\n' "$*" >> '${calls}'; return 0; }`,
        'rclone() { case "$1" in delete) return 0;; *) return 1;; esac; }',
        'record_sync_disk_failure() { :; }',
        'recover_vanished_files() { return 1; }',
        'RCLONE_FILTERS=()',
        `RECOVERY_FILTER_FILE='${join(runtimeRoot, 'sync/recovery-filters.txt')}'`,
        `SYNC_RUNTIME_DIR='${join(runtimeRoot, 'sync')}'`,
        `USER_HOME='${join(fixture, 'home')}'`,
        "R2_BUCKET_NAME='bucket'",
        "RCLONE_CONFIG='/tmp/rclone.conf'",
        'mkdir -p "$USER_HOME"',
      ].join('\n'),
      'establish_bisync_baseline',
      { CODEFLARE_RUNTIME_ROOT: runtimeRoot },
    );

    assert.equal(result.status, 0, result.stderr);
    const args = readFileSync(calls, 'utf8').split('\n').find(line => line.startsWith('rclone bisync '));
    assert.ok(args, 'baseline transfer invocation must be recorded');
    assert.match(args, /--workdir .*\/sync\/rclone(?: |$)/);
    assert.match(args, /--resync --resync-mode newer/);
  });

  it('starts a reachable recovery daemon when baseline fails for disk space', () => {
    // REQ-STOR-041: disk-space recovery remains explicit and observable.
    const directory = mkdtempSync(join(tmpdir(), 'bisync-startup-disk-'));
    try {
      const source = readFileSync(ENTRYPOINT, 'utf8');
      const start = source.indexOf('\n            if establish_bisync_baseline; then');
      const end = source.indexOf('\n            start_sync_daemon', start);
      assert.ok(start >= 0 && end > start);
      const startup = source.slice(start, end) + '\nstart_sync_daemon';
      const code = `${extractFunction('update_sync_status')}\n${extractFunction('record_sync_disk_failure')}\n${extractFunction('establish_bisync_baseline')}\n` +
        'timeout() { shift; "$@"; }\nrclone() { case "$1" in delete) return 0;; esac; echo "preallocate: file too big for remaining disk space"; return 7; }\n' +
        'init_user_vault() { :; }\nstart_sync_daemon() { echo recovery-daemon-reachable; }\n' + startup;
      const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', env: runtimeEnv({ CODEFLARE_RUNTIME_ROOT: directory, USER_HOME: directory, R2_BUCKET_NAME: 'fixture-bucket' }) });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /recovery-daemon-reachable/);
      const status = JSON.parse(readFileSync(join(directory, 'sync/sync-status.json'), 'utf8'));
      assert.equal(status.status, 'failed');
      assert.match(status.error, /Local disk full.*cloud Sync now/);
      assert.equal(existsSync(join(directory, 'sync/disk-space-blocked')), true);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('blocks recovery when the disk-failure marker cannot be written', () => {
    // REQ-STOR-041: disk-space recovery remains explicit and observable.
    const directory = mkdtempSync(join(tmpdir(), 'bisync-marker-failure-'));
    try {
      const log = join(directory, 'error.log');
      writeFileSync(log, 'No space left on device');
      const code = `${extractFunction('record_sync_disk_failure')}\n${extractFunction('establish_bisync_baseline')}\n` +
        `touch() { return 1; }\nupdate_sync_status() { :; }\nrclone() { echo unexpected-transfer; }\nrecord_sync_disk_failure '${log}'\nestablish_bisync_baseline`;
      const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', env: runtimeEnv({ CODEFLARE_RUNTIME_ROOT: directory, USER_HOME: directory, R2_BUCKET_NAME: 'fixture-bucket' }) });
      assert.equal(result.status, 1, result.stderr);
      assert.equal(existsSync(join(directory, 'sync/disk-space-blocked')), false);
      assert.doesNotMatch(result.stdout, /unexpected-transfer/);
      assert.match(result.stdout, /disk space/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  it('keeps disk-full sync blocked when subsequent errors report missing listings', () => {
    // REQ-STOR-041: disk-space recovery remains explicit and observable.
    const directory = mkdtempSync(join(tmpdir(), 'bisync-disk-block-'));
    try {
      mkdirSync(join(directory, 'sync'));
      const log = join(directory, 'failure.log');
      writeFileSync(log, 'preallocate: file too big for remaining disk space');
      const code = `${extractFunction('update_sync_status')}\n${extractFunction('record_sync_disk_failure')}\n${extractFunction('establish_bisync_baseline')}\n` +
        `record_sync_disk_failure '${log}'\nprintf 'cannot find prior Path1 or Path2 listings' > '${log}'\nrecord_sync_disk_failure '${log}'\n` +
        'rclone() { echo unexpected-transfer; return 0; }\nestablish_bisync_baseline\n';
      const result = spawnSync('bash', ['-c', code], { encoding: 'utf8', env: runtimeEnv({ CODEFLARE_RUNTIME_ROOT: directory, USER_HOME: directory, R2_BUCKET_NAME: 'fixture-bucket' }) });
      assert.notEqual(result.status, 0);
      assert.equal(existsSync(join(directory, 'sync/disk-space-blocked')), true);
      assert.doesNotMatch(result.stdout, /unexpected-transfer/);
      assert.match(result.stdout, /disk space/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });

  for (const separateSdk of [false, true]) {
  it('REQ-AGENT-206: restores a real locked installation and reports unrecoverable repair', (t) => {
    t.diagnostic(`SDK layout: ${separateSdk ? 'separate' : 'shared'}`);
    const fixture = mkdtempSync(join(tmpdir(), 'pi-locked-repair-'));
    const tools = join(fixture, 'tools');
    const source = join(fixture, 'packages/node_modules/@earendil-works/pi-coding-agent');
    const aiSource = join(dirname(source), 'pi-ai');
    const home = join(fixture, 'home');
    const agentDir = join(home, '.pi/agent');
    const agentNpm = separateSdk ? join(agentDir, 'npm') : tools;
    const agentSdk = join(agentNpm, 'node_modules/@earendil-works/pi-coding-agent');
    const scripts = resolve(__dirname, '../../scripts');
    const env = runtimeEnv({ CODEFLARE_RUNTIME_ROOT: fixture, USER_HOME: home, CODEFLARE_NPM_TOOLS_DIR: tools, PI_NPM_DIR: agentNpm, CODEFLARE_CODING_AGENTS: 'pi', npm_config_cache: join(fixture, 'cache') });
    const npm = (args, cwd) => {
      const result = spawnSync('npm', args, { cwd, env, encoding: 'utf8', timeout: 60_000 });
      assert.equal(result.status, 0, result.stderr);
      return result;
    };
    try {
      mkdirSync(join(source, 'dist/utils'), { recursive: true }); mkdirSync(tools);
      // Host CI installs the pinned preseed with scripts disabled. Copy authentic
      // display and Codex provider assets so repairs preserve the qualified bytes.
      const qualifiedSdk = resolve(__dirname, '../../preseed/agents/pi/node_modules/@earendil-works/pi-coding-agent');
      const qualifiedAi = join(dirname(qualifiedSdk), 'pi-ai');
      const version = JSON.parse(readFileSync(join(qualifiedSdk, 'package.json'))).version;
      const { name: aiName, version: aiVersion } = JSON.parse(readFileSync(join(qualifiedAi, 'package.json')));
      mkdirSync(aiSource, { recursive: true });
      // Only name/version are admission prerequisites; omit upstream dependencies
      // so this minimal, real-byte repair fixture stays entirely offline.
      writeFileSync(join(aiSource, 'package.json'), JSON.stringify({ name: aiName, version: aiVersion }));
      const reviewedChunks = {
        '1.5.0': ['44DLKSKE', 'B54DADY4'],
        '1.5.2': ['VEJDBY3O', 'B54DADY4'],
        '1.7.0': ['Q6QBNASS', 'B54DADY4'],
        '1.8.0': ['F5RK6SS3', 'NM5HSETG'],
        '1.10.0': ['A6IMDCBN', 'QDGDHVR3'],
      };
      assert.ok(Object.hasOwn(reviewedChunks, version), 'qualified display admission contract');
      const [displayChunk, codexChunk] = reviewedChunks[version];
      writeFileSync(join(source, 'package.json'), JSON.stringify({ name: '@earendil-works/pi-coding-agent', version, type: 'module' }));
      const displayPaths = ['dist/modes/interactive/components/model-selector.js',
        'dist/modes/interactive/components/settings-selector.js', 'dist/modes/interactive/interactive-mode.js',
        `dist/bundle/chunks/chunk-${displayChunk}.js`, ...(['1.7.0', '1.8.0', '1.10.0'].includes(version) ? ['dist/core/agent-session.js'] : [])];
      displayPaths.push('dist/core/exec.js', 'dist/core/tools/bash.js', 'dist/core/tools/find.js', 'dist/core/tools/grep.js');
      const codexArtifacts = [
        [aiSource, 'dist/api/openai-codex-responses.js'],
        [source, `dist/bundle/chunks/openai-codex-responses-${codexChunk}.js`],
      ];
      for (const [from, to, paths] of [
        [qualifiedSdk, source, [...displayPaths, codexArtifacts[1][1]]],
        [qualifiedAi, aiSource, [codexArtifacts[0][1]]],
      ]) for (const path of paths) {
        mkdirSync(dirname(join(to, path)), { recursive: true });
        cpSync(join(from, path), join(to, path));
      }
      writeFileSync(join(source, 'dist/utils/photon.js'), 'export async function loadPhoton() { return { PhotonImage: class { get_bytes() { return new Uint8Array([1]); } free() {} } }; }');
      writeFileSync(join(source, 'dist/utils/image-process.js'), 'export async function processImage() { return { ok: true }; }');
      const packed = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--offline'], source).stdout)[0].filename;
      const tarball = join(source, packed);
      const aiPacked = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--offline'], aiSource).stdout)[0].filename;
      const dependencies = {
        '@earendil-works/pi-coding-agent': `file:${tarball}`,
        '@earendil-works/pi-ai': `file:${join(aiSource, aiPacked)}`,
      };
      // Host/config dependencies remain fixture-owned; guarded extensions use
      // their authentic archives, including unchanged metadata and source.
      for (const name of ['typebox', '@juicesharp/rpiv-config', '@earendil-works/pi-tui', '@juicesharp/rpiv-todo']) {
        const dir = join(fixture, name.replaceAll('/', '-'));
        mkdirSync(dir);
        writeFileSync(join(dir, 'package.json'), JSON.stringify({ name,
          version: name === '@juicesharp/rpiv-config' ? '2.15.0' : '1.3.27',
          ...(name === '@juicesharp/rpiv-todo'
            ? { dependencies: { typebox: dependencies.typebox } } : {}) }));
        const archive = JSON.parse(npm(['pack', '--json', '--ignore-scripts', '--offline'], dir).stdout)[0].filename;
        dependencies[name] = `file:${join(dir, archive)}`;
      }
      const advisorArchive = resolve(__dirname, '../__fixtures__/rpiv-advisor-2.15.0.tgz');
      assert.equal(createHash('sha256').update(readFileSync(advisorArchive)).digest('hex'),
        '3f5be9ad4e29d0efd70fff8c9d0cce9e127e2de0c264b0fd3b15579ef1715faf', 'reviewed npm archive integrity contract');
      dependencies['@juicesharp/rpiv-advisor'] = `file:${advisorArchive}`;
      const questionnaireArchive = resolve(__dirname, '../__fixtures__/rpiv-ask-user-question-2.12.0.tgz');
      assert.equal(createHash('sha256').update(readFileSync(questionnaireArchive)).digest('hex'),
        'f407893638f1893a3730444f467b4edc1924cf2d206ae584f7525e1e8ae860f6', 'reviewed npm archive integrity contract');
      dependencies['@juicesharp/rpiv-ask-user-question'] = `file:${questionnaireArchive}`;
      writeFileSync(join(tools, 'package.json'), JSON.stringify({ private: true, dependencies }));
      npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--offline'], tools);
      const installed = join(tools, 'node_modules/@earendil-works/pi-coding-agent');
      if (separateSdk) {
        mkdirSync(agentNpm, { recursive: true });
        cpSync(join(tools, 'package.json'), join(agentNpm, 'package.json'));
        // Generate this root's own lock: local tarball resolutions are relative
        // to the install root, so copying the shared lock would misresolve them.
        npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--offline'], agentNpm);
      }
      mkdirSync(agentDir, { recursive: true });
      const protectedFiles = new Map([
        [join(agentDir, 'auth.json'), '{"fixture":"retain credentials"}\n'],
        [join(agentDir, 'settings.json'), '{"defaultProvider":"codeflare-gateway","defaultModel":"opaque-native-id"}\n'],
        [join(agentDir, 'history.json'), '[{"provider":"codeflare-gateway","modelId":"opaque-native-id"}]\n'],
        [join(agentDir, 'models.json'), '{"providers":{"codeflare-gateway":{"models":[{"id":"opaque-native-id","name":"Native Route - fixture"}]}}}\n'],
      ]);
      for (const [path, bytes] of protectedFiles) writeFileSync(path, bytes);
      const assertProtected = () => {
        for (const [path, bytes] of protectedFiles) assert.equal(readFileSync(path, 'utf8'), bytes);
      };
      // The expected generated bytes are the existing strict patch's admission
      // contract, not a snapshot of entrypoint implementation or private calls.
      const originalDisplay = displayPaths.map(path => readFileSync(join(source, path), 'utf8'));
      const prepare = spawnSync(process.execPath, [join(scripts, 'patch-pi-tool-priority.mjs'), source], { encoding: 'utf8' });
      assert.equal(prepare.status, 0, prepare.stderr);
      const expectedDisplay = displayPaths.map(path => readFileSync(join(source, path), 'utf8'));
      assert.notDeepEqual(expectedDisplay, originalDisplay, 'locked archive must restore unprepared display admission bytes');
      const expectedCodex = codexArtifacts.map(([root, path]) => readFileSync(join(root, path)));
      const assertCodex = () => {
        for (const sdk of new Set([installed, agentSdk])) {
          const ai = join(dirname(sdk), 'pi-ai');
          assert.deepEqual([readFileSync(join(ai, codexArtifacts[0][1])), readFileSync(join(sdk, codexArtifacts[1][1]))],
            expectedCodex, 'qualified Codex providers must survive npm reinstallation in both SDKs');
          assert.equal(existsSync(join(sdk, '.codeflare-codex-prompt-cache-backport.json')), false);
          assert.equal(JSON.parse(readFileSync(join(sdk, 'package.json'))).version, version);
          assert.deepEqual(JSON.parse(readFileSync(join(ai, 'package.json'))), { name: aiName, version: aiVersion });
        }
        assertProtected();
      };
      const assertDisplay = () => {
        for (const sdk of new Set([installed, agentSdk])) {
          assert.deepEqual(displayPaths.map(path => readFileSync(join(sdk, path), 'utf8')), expectedDisplay,
            'qualified display and tool priority bytes must survive npm reinstallation in both SDKs');
        }
        assertProtected();
      };
      const processor = join(installed, 'dist/utils/image-process.js');
      const verify = () => spawnSync(process.execPath, [join(scripts, 'verify-pi-lockstep.mjs'), '--verify-runtime', join(installed, 'package.json')], { encoding: 'utf8' });
      const body = extractFunction('update_pi_and_codex_when_fast_start_disabled')
        .replaceAll('/opt/codeflare/scripts/coding-agent-selection.mjs', join(scripts, 'ci/coding-agent-selection.mjs'))
        .replaceAll('/opt/codeflare/scripts/prune-npm-platform-artifacts.mjs', join(scripts, 'ci/prune-npm-platform-artifacts.mjs'))
        .replaceAll('/opt/codeflare/scripts', scripts);
      // Suppress latest-version network updates; execute the production repair commands with real npm.
      const run = () => spawnSync('bash', ['-c', `${body}\npi() { echo fixture-pi; }\ncodex() { echo fixture-codex; }\nnpm() { if [ "$1" = view ]; then echo ${version}; elif [[ " $* " == *" --save-exact "* ]]; then return 0; else command npm "$@" --offline; fi; }\nFAST_CLI_START=false\nupdate_pi_and_codex_when_fast_start_disabled`], { env, encoding: 'utf8', timeout: 120_000 });
      rmSync(processor);
      assert.notEqual(verify().status, 0);
      const repaired = run(); assert.equal(repaired.status, 0, repaired.stdout + repaired.stderr);
      assert.equal(readFileSync(processor, 'utf8'), readFileSync(join(source, 'dist/utils/image-process.js'), 'utf8'));
      const healthy = verify(); assert.equal(healthy.status, 0, healthy.stderr);
      assert.match(repaired.stdout, /repairing Pi dependencies from the lockfile/);
      assertDisplay();
      assertCodex();
      // A second locked reinstall restores upstream display/provider bytes and
      // removes the owned receipt, including in the separate prewarm SDK tree.
      if (separateSdk) npm(['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--offline'], agentNpm);
      rmSync(processor);
      const reinstalled = run(); assert.equal(reinstalled.status, 0, reinstalled.stdout + reinstalled.stderr);
      assert.match(reinstalled.stdout, /repairing Pi dependencies from the lockfile/);
      assert.match(reinstalled.stdout, /Pi version after update/);
      assertDisplay();
      assertCodex();
      // Healthy repeat preparation must accept its own receipt without requiring
      // pristine upstream or another reinstall, and leave protected data intact.
      const repeated = run(); assert.equal(repeated.status, 0, repeated.stdout + repeated.stderr);
      assert.doesNotMatch(repeated.stdout, /repairing Pi dependencies from the lockfile/);
      assertDisplay();
      assertCodex();
      for (const sdk of new Set([installed, agentSdk])) {
        for (const damage of ['source bytes', 'bundle bytes', 'version']) {
          const path = join(sdk, damage === 'version' ? 'package.json' : damage === 'source bytes' ? displayPaths[0] : displayPaths[3]);
          const before = readFileSync(path, 'utf8');
          writeFileSync(path, damage === 'version' ? JSON.stringify({ ...JSON.parse(before), version: '1.5.1' }) : before + '\n// unexpected fixture drift\n');
          const refusedDisplay = run();
          assert.notEqual(refusedDisplay.status, 0);
          assert.match(refusedDisplay.stdout, /Pi native model display preparation failed/);
          assert.doesNotMatch(refusedDisplay.stdout, /Pi version after update/);
          assert.equal(readFileSync(path, 'utf8'), damage === 'version' ? JSON.stringify({ ...JSON.parse(before), version: '1.5.1' }) : before + '\n// unexpected fixture drift\n');
          assertProtected();
          writeFileSync(path, before);
        }
      }
      assertDisplay();
      for (const name of ['rpiv-advisor', 'rpiv-ask-user-question', 'rpiv-todo']) {
        const manifest = JSON.parse(readFileSync(join(agentNpm, 'node_modules/@juicesharp', name, 'package.json')));
        assert.equal(manifest.dependencies?.typebox, undefined);
        assert.equal(manifest.peerDependencies.typebox, '*');
      }
      // REQ-AGENT-220 AC5: supported repair must prepare the real questionnaire,
      // while unexpected source drift must remain an observable preparation error.
      const questionnaire = join(agentNpm, 'node_modules/@juicesharp/rpiv-ask-user-question/ask-user-question.ts');
      const prepared = readFileSync(questionnaire, 'utf8');
      writeFileSync(questionnaire, prepared + '\n// unexpected fixture drift\n');
      const refused = run();
      assert.notEqual(refused.status, 0);
      assert.match(refused.stdout, /RPIV questionnaire timeout preparation failed/);
      writeFileSync(questionnaire, prepared);
      rmSync(processor); rmSync(tarball);
      const failed = run(); assert.notEqual(failed.status, 0);
      assert.match(failed.stdout, /Pi dependency repair failed; the runtime is incomplete/);
      assert.doesNotMatch(failed.stdout, /Pi version after update/);
      assertProtected();
    } finally { rmSync(fixture, { recursive: true, force: true }); }
  });
  }

  it('REQ-AGENT-206: Fast Start OFF surfaces agent runtime update failures without updating extensions', () => {
    const script = `${extractFunction('update_pi_and_codex_when_fast_start_disabled')}\n` +
      `pi() { [ "$1" = "--version" ] && { echo 'pi 0.84.4'; return 0; }; return 7; }\n` +
      `codex() { echo 'codex-cli 0.150.1'; }\n` +
      `npm() { if [ "$1" = view ]; then case "$2" in @earendil-works/*) echo 0.85.1 ;; *) echo 0.151.0 ;; esac; return 0; fi; return 9; }\n` +
      'node() { return 0; }\n' +
      'FAST_CLI_START=false\n' +
      'update_pi_and_codex_when_fast_start_disabled || echo update-failed\n';
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8' });

    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /Pi package update/);
    assert.match(result.stdout, /ERROR: Pi runtime update failed/);
    assert.match(result.stdout, /ERROR: Codex runtime update failed/);
    assert.match(result.stdout, /update-failed/);
  });

  it('REQ-AGENT-206: version-read failures do not suppress either runtime update', () => {
    const script = `${extractFunction('update_pi_and_codex_when_fast_start_disabled')}\n` +
      `pi() { [ "$1" = "update" ] && return 0; return 7; }\n` +
      `codex() { return 8; }\n` +
      `npm() { if [ "$1" = view ]; then case "$2" in @earendil-works/*) echo 0.85.1 ;; *) echo 0.151.0 ;; esac; else printf 'runtime-update %s\\n' "$*"; fi; }\n` +
      'node() { return 0; }\n' +
      'FAST_CLI_START=false\n' +
      'update_pi_and_codex_when_fast_start_disabled || echo update-failed\n';
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8' });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Could not read Pi version before update/);
    assert.match(result.stdout, /Could not read Codex version before update/);
    assert.match(result.stdout, /runtime-update .*@earendil-works\/pi-coding-agent@0\.85\.1/);
    assert.match(result.stdout, /runtime-update .*@openai\/codex@0\.151\.0/);
    assert.match(result.stdout, /Could not read Pi version after update/);
    assert.match(result.stdout, /Could not read Codex version after update/);
    assert.match(result.stdout, /update-failed/);
  });

  it('REQ-AGENT-012: disabled Fast Start removes only Codeflare-managed settings suppressors', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'fast-start-settings-'));
    const managed = join(fixture, '.codex/version.json');
    mkdirSync(dirname(managed), { recursive: true });
    writeFileSync(managed, '{"dismissed_version":"999.0.0"}\n');

    const result = runFunction(
      'configure_fast_start_tool_settings',
      '',
      'configure_fast_start_tool_settings',
      { FAST_CLI_START: 'false', USER_HOME: fixture },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(managed), false);

    writeFileSync(managed, '{"dismissed_version":"operator-owned"}\n');
    const custom = runFunction(
      'configure_fast_start_tool_settings',
      '',
      'configure_fast_start_tool_settings',
      { FAST_CLI_START: 'false', USER_HOME: fixture },
    );
    assert.equal(custom.status, 0, custom.stderr);
    assert.equal(readFileSync(managed, 'utf8'), '{"dismissed_version":"operator-owned"}\n');
  });

  it('REQ-AGENT-160 AC1: keeps late Pi extension output writable outside disposable /tmp', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'pi-jiti-runtime-'));
    const runtimeTmp = join(fixture, 'run/codeflare/pi-tmp');
    const imageCache = join(fixture, 'opt/codeflare/jiti-cache');
    const disposableTmp = join(fixture, 'tmp');
    mkdirSync(imageCache, { recursive: true });
    mkdirSync(join(disposableTmp, 'jiti'), { recursive: true });

    const result = runFunction(
      'configure_pi_jiti_runtime_cache',
      '',
      'configure_pi_jiti_runtime_cache "$TEST_ISOLATION_ROOT"; rm -rf "$TEST_ISOLATION_ROOT/tmp"; printf compiled > "$TMPDIR/jiti/chunks-interactive-ui.test.mjs"; printf "%s" "$TMPDIR"',
      { CODEFLARE_RUNTIME_ROOT: join(fixture, 'run/codeflare'), TEST_ISOLATION_ROOT: fixture },
    );

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.endsWith(runtimeTmp), true);
    assert.equal(existsSync(disposableTmp), false);
    assert.equal(readlinkSync(join(runtimeTmp, 'jiti')), imageCache);
    assert.equal(readFileSync(join(imageCache, 'chunks-interactive-ui.test.mjs'), 'utf8'), 'compiled');
  });

  it('REQ-AGENT-001: Pi npm warm cache seeds dependencies without overwriting user package metadata', () => {
    const fixture = mkdtempSync(join(tmpdir(), 'pi-npm-warm-'));
    const preseed = join(fixture, 'preseed');
    const target = join(fixture, 'home/.pi/agent/npm');
    mkdirSync(join(preseed, 'node_modules/example-package'), { recursive: true });
    writeFileSync(join(preseed, 'package.json'), '{"name":"image-seed"}\n');
    writeFileSync(join(preseed, 'node_modules/example-package/package.json'), '{"name":"example-package"}\n');
    const env = { USER_HOME: join(fixture, 'home'), PI_NPM_PRESEED: preseed, PI_NPM_DIR: target };

    const first = runFunction('warm_pi_npm_dependencies',
      'configure_pi_packages_and_review_inventory() { :; }', 'warm_pi_npm_dependencies', env);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(readFileSync(join(target, 'package.json'), 'utf8'), '{"name":"image-seed"}\n');
    assert.equal(existsSync(join(target, 'node_modules/example-package/package.json')), true);

    writeFileSync(join(target, 'package.json'), '{"name":"user-owned"}\n');
    writeFileSync(join(preseed, 'package.json'), '{"name":"new-image-seed"}\n');
    const second = runFunction('warm_pi_npm_dependencies',
      'configure_pi_packages_and_review_inventory() { :; }', 'warm_pi_npm_dependencies', env);
    assert.equal(second.status, 0, second.stderr);
    assert.equal(readFileSync(join(target, 'package.json'), 'utf8'), '{"name":"user-owned"}\n');
  });
});


it('REQ-AGENT-001 AC5 / REQ-AGENT-209: real restored boot migrates packages while preserving user npm metadata and credential/history bytes', t => {
  const fixture = mkdtempSync(join(tmpdir(), 'pi-open-tui-restored-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const home = join(fixture, 'home'); const agentDir = join(home, '.pi/agent');
  const preseed = join(fixture, 'preseed'); const target = join(agentDir, 'npm');
  mkdirSync(join(preseed, 'node_modules/pi-open-tui'), { recursive: true });
  mkdirSync(target, { recursive: true });
  writeFileSync(join(preseed, 'package.json'), '{"image":"new"}\n');
  writeFileSync(join(preseed, 'package-lock.json'), '{"imageLock":"new"}\n');
  const preserved = new Map([
    [join(target, 'package.json'), '{"name":"user-owned","dependencies":{"user-package":"1.0.0"}}\n'],
    [join(target, 'package-lock.json'), '{"userLock":"retain bytes"}\n'],
    [join(agentDir, 'auth.json'), '{"fixture-auth":"retain"}\n'],
    [join(agentDir, 'history.json'), '["retain history"]\n'],
    [join(agentDir, 'usage.json'), '{"credential":"fixture-retain"}\n'],
  ]);
  for (const [path, bytes] of preserved) writeFileSync(path, bytes);
  const settingsPath = join(agentDir, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify({ packages: ['npm:@narumitw/pi-usage',
    { source: 'npm:pi-open-tui@0.1.0', extensions: [] }, 'npm:user-package@1.0.0'], customPreference: 'retain' }));
  const env = { USER_HOME: home, PI_SETTINGS_FILE: settingsPath, PI_NPM_PRESEED: preseed,
    PI_NPM_DIR: target, ADVISOR_CONFIG_FILE: join(home, 'advisor.json'), CODEFLARE_RUNTIME_ROOT: join(fixture, 'runtime') };
  const boot = () => runFunction('warm_pi_npm_dependencies', extractFunction('configure_pi_packages_and_review_inventory'),
    'warm_pi_npm_dependencies', env);
  const first = boot(); assert.equal(first.status, 0, first.stderr);
  const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
  assert.deepEqual(settings.packages.filter(entry => (typeof entry === 'string' ? entry : entry.source).startsWith('npm:pi-open-tui@')),
    [{ source: `npm:pi-open-tui@${JSON.parse(readFileSync(resolve(__dirname, '../../preseed/agents/pi/package.json'), 'utf8')).dependencies['pi-open-tui']}`, extensions: [] }]);
  assert.ok(!settings.packages.some(entry => /^npm:@narumitw\/pi-usage(?:@|$)/.test(typeof entry === 'string' ? entry : entry.source)));
  assert.ok(settings.packages.includes('npm:user-package@1.0.0')); assert.equal(settings.customPreference, 'retain');
  const before = readFileSync(settingsPath, 'utf8');
  const second = boot(); assert.equal(second.status, 0, second.stderr);
  assert.equal(readFileSync(settingsPath, 'utf8'), before);
  for (const [path, bytes] of preserved) assert.equal(readFileSync(path, 'utf8'), bytes);
  assert.equal(readlinkSync(join(target, 'node_modules')), join(preseed, 'node_modules'));
});
