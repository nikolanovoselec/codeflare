// Regression test for the enterprise-mode Pi models.json build in entrypoint.sh.
//
// Bug (prod-down on every enterprise container): the models-array jq used
// `--arg def ... $def`, but `def` is a RESERVED jq keyword (function
// definition), so jq rejects `$def` with a compile error. Because the jq runs
// in an UNGUARDED command-substitution under `set -euo pipefail`, the failure
// aborted entrypoint.sh -> PID 1 exited -> the container crash-looped. Only
// enterprise was hit because the whole block is gated on ENTERPRISE_MODE=active.
//
// container-env-llm.test.ts already covers the WORKER fanning the route vars,
// but nothing ran the entrypoint jq against a real jq binary. This test does
// ("run the real thing" per tdd-discipline): extract the models.json build
// block and execute it with jq + `set -euo pipefail`, against the real
// configured catalog shape. Revert the fix (def back) and this test fails.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, readlinkSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { enterpriseStartup, authorizedRoutes, nativeHandle, nativeLevels, siblingProvider, extractEnterpriseBlock, extractPiCleanup, systemTrustIsolation } from '../__fixtures__/enterprise-pi-startup.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const entrypoint = readFileSync(resolve(__dirname, '../../entrypoint.sh'), 'utf8');

// Extract the models.json build block (PI_MODELS_ARRAY + PI_PROVIDER_CONFIG +
// the models.json write) by its stable comment markers.
function extractModelsBlock() {
  const start = entrypoint.indexOf('# models.json: codeflare-gateway provider with ONE model per catalog route.');
  if (start === -1) throw new Error('models.json block start marker not found in entrypoint.sh');
  const end = entrypoint.indexOf('# --- Pi configuration end ---', start);
  if (end === -1) throw new Error('models.json block end marker not found in entrypoint.sh');
  return entrypoint.slice(start, end);
}

function extractEmptyCatalogBody() {
  const startMarker = '    if [ "$ENTERPRISE_CATALOG_COUNT" = "0" ]; then\n';
  const start = entrypoint.indexOf(startMarker);
  if (start === -1) throw new Error('empty catalog branch not found');
  const end = entrypoint.indexOf('    elif [ "$ENTERPRISE_CATALOG_COUNT" -gt 0 ]; then', start);
  if (end === -1) throw new Error('empty catalog branch end not found');
  return entrypoint.slice(start + startMarker.length, end);
}

// Settings assertions use the same staged publication as model assertions.
function runSettingsBlock(defaultRoute, reasoning, existingSettings) {
  const result = runBlock(JSON.stringify([defaultRoute]), defaultRoute, undefined, undefined, reasoning, '{}', existingSettings);
  return { code: result.code, stderr: result.stderr, settings: result.settings };
}

// Run the extracted block with the given catalog and return { code, modelsJson }.
function runBlock(catalogJson, defaultRoute, contextWindowsJson, reasoningLevelsJson, defaultReasoning = 'off', displayNamesJson = '{}', existingSettings, promptCacheTargetsJson = '[]') {
  const block = extractModelsBlock();
  const fixtureCatalog = JSON.parse(catalogJson);
  const fixtureRoutes = fixtureCatalog.length > 0 ? fixtureCatalog : [defaultRoute];
  const effectiveReasoningLevels = reasoningLevelsJson ?? JSON.stringify(Object.fromEntries(
    fixtureRoutes.map((route) => [route, ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']]),
  ));
  const dir = mkdtempSync(join(tmpdir(), 'ent-pi-models-'));
  const agentDir = join(dir, '.pi/agent');
  mkdirSync(agentDir, { recursive: true });
  const modelsPath = join(agentDir, 'models.json');
  const settingsPath = join(agentDir, 'settings.json');
  if (existingSettings !== undefined) writeFileSync(settingsPath, existingSettings);
  const script = [
    'set -euo pipefail',
    `ENTERPRISE_ROUTE_CATALOG='${catalogJson}'`,
    `ENTERPRISE_DEFAULT_ROUTE='${defaultRoute}'`,
    `ENTERPRISE_DEFAULT_REASONING='${defaultReasoning}'`,
    ...(contextWindowsJson !== undefined ? [`ENTERPRISE_ROUTE_CONTEXT_WINDOWS='${contextWindowsJson}'`] : []),
    `ENTERPRISE_ROUTE_REASONING_LEVELS='${effectiveReasoningLevels}'`,
    `ENTERPRISE_MODEL_DISPLAY_NAMES='${displayNamesJson}'`,
    `ENTERPRISE_PROMPT_CACHE_TARGETS='${promptCacheTargetsJson}'`,
    "ENTERPRISE_PLACEHOLDER_TOKEN='codeflare-enterprise'",
    "PI_GATEWAY_BASE_URL='https://api.openai.com/v1'",
    `PI_MODELS_JSON='${modelsPath}'`,
    `PI_SETTINGS_JSON='${settingsPath}'`,
    `USER_HOME='${dir}'`,
    extractPiCleanup(entrypoint),
    block,
    // The production block deliberately keeps the container alive and leaves Pi
    // unpinned on invalid input. For this focused helper, surface that guarded jq
    // failure as a non-zero status so failure assertions do not fall through to
    // reading a models.json that was intentionally never written.
    'test "${PI_GATEWAY_CONFIG_OK:-0}" = "1"',
  ].join('\n');
  const res = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
  let modelsJson = null;
  if (res.status === 0 && existsSync(modelsPath)) modelsJson = JSON.parse(readFileSync(modelsPath, 'utf8'));
  return { code: res.status, stderr: res.stderr, modelsJson, settings: res.status === 0 ? JSON.parse(readFileSync(settingsPath, 'utf8')) : null };
}

describe('REQ-ENTERPRISE-058: complete enterprise Pi startup publication', () => {
  it('removes exact stale Gateway scope entries when the authorized catalog changes', t => {
    const retained = [' Codeflare-Gateway / \uFEFFBEDROCK_OPUS:high ', `codeflare-gateway/${nativeHandle}`,
      'codeflare-gateway/*', 'openai/example', 'unrelated-provider/unrelated:low'];
    const saved = { theme: 'dark', enabledModels: ['\uFEFF codeflare-gateway / Development:high ', ...retained,
      'codeflare-gateway/cf-native-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:medium'] };
    for (const options of [{}, { personalProviders: true, piDefaultSource: 'managed' },
      { personalProviders: true, piDefaultSource: 'pi-native' }]) {
      const fixture = enterpriseStartup({ ...options, settings: saved });
      t.after(fixture.cleanup);
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      assert.deepEqual(fixture.readModels().providers['codeflare-gateway'].models.map(model => model.id), authorizedRoutes);
      assert.deepEqual(fixture.readSettings().enabledModels, retained);
      assert.equal(fixture.readSettings().theme, 'dark');
    }
  });

  it('automatically scopes every authorized Gateway route alongside existing personal selections', t => {
    for (const options of [{}, { personalProviders: true, piDefaultSource: 'managed' },
      { personalProviders: true, piDefaultSource: 'pi-native' }]) {
      for (const enabledModels of [['openai/example'], ['codeflare-gateway/Development']]) {
        const fixture = enterpriseStartup({ ...options, settings: { enabledModels } });
        t.after(fixture.cleanup);
        assert.equal(fixture.result.status, 0, fixture.result.stderr);
        assert.deepEqual(fixture.readSettings().enabledModels, [
          ...enabledModels.filter(model => model === 'openai/example'),
          ...authorizedRoutes.map(id => `codeflare-gateway/${id}`),
        ]);
      }
    }
  });

  it('preserves the restored scope when managed startup extension publication fails', t => {
    const settings = { defaultProvider: 'openai', defaultModel: 'example',
      enabledModels: ['openai/example', 'codeflare-gateway/Development:high'] };
    const fixture = enterpriseStartup({ personalProviders: true, settings,
      shellSetup: 'ln() { case "${*: -1}" in */codeflare-enterprise-startup.ts) return 1;; esac; command ln "$@"; }' });
    t.after(fixture.cleanup);
    assert.equal(fixture.result.status, 0, fixture.result.stderr);
    assert.match(fixture.result.stdout, /managed Pi routes unavailable/);
    assert.deepEqual(fixture.readSettings(), settings);
    assert.equal(fixture.readModels().providers['codeflare-gateway'], undefined);
    assert.equal(existsSync(join(fixture.home, 'enterprise-pi-startup.json')), false);
  });

  it('does not narrow an unscoped model picker to Gateway routes', t => {
    for (const settings of [{}, { enabledModels: [] }]) {
      const fixture = enterpriseStartup({ personalProviders: true, settings });
      t.after(fixture.cleanup);
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      assert.deepEqual(fixture.readSettings(), settings);
    }
  });

  it('preserves the restored scope when the nonempty catalog destination is a directory', t => {
    const settings = { enabledModels: ['codeflare-gateway/Development:high'] };
    const fixture = enterpriseStartup({ settings, shellSetup: 'rm "$USER_HOME/.pi/agent/models.json"; mkdir "$USER_HOME/.pi/agent/models.json"' });
    t.after(fixture.cleanup);
    assert.equal(fixture.result.status, 0, fixture.result.stderr);
    assert.doesNotMatch(fixture.result.stdout, /Pi configuration applied/);
    assert.deepEqual(fixture.readSettings(), settings);
  });

  it('preserves scope and malformed multi-document models on nonempty and empty publication', t => {
    const saved = '{"providers":{}} {"providers":{}}';
    const settings = { enabledModels: ['codeflare-gateway/Development:high'] };
    for (const empty of [false, true]) {
      const fixture = enterpriseStartup({ settings, shellSetup: `printf '%s' '${saved}' > "$USER_HOME/.pi/agent/models.json"` +
        (empty ? "\nENTERPRISE_ROUTE_CATALOG='[]'; ENTERPRISE_DEFAULT_ROUTE=''" : '') });
      t.after(fixture.cleanup);
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      assert.doesNotMatch(fixture.result.stdout, /Pi configuration applied/);
      assert.equal(readFileSync(fixture.modelsPath, 'utf8'), saved);
      assert.deepEqual(fixture.readSettings(), settings);
    }
  });

  it('does not normalize an invalid restored catalog or report successful empty cleanup', t => {
    const saved = '{"providers":{},"personal":NaN}';
    const settings = { enabledModels: ['codeflare-gateway/Development:high'] };
    for (const empty of [false, true]) {
      const fixture = enterpriseStartup({ settings, shellSetup: `printf '%s' '${saved}' > "$USER_HOME/.pi/agent/models.json"` +
        (empty ? "\nENTERPRISE_ROUTE_CATALOG='[]'; ENTERPRISE_DEFAULT_ROUTE=''" : '') });
      t.after(fixture.cleanup);
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      assert.equal(readFileSync(fixture.modelsPath, 'utf8'), saved);
      assert.deepEqual(fixture.readSettings(), settings);
      assert.doesNotMatch(fixture.result.stdout, /Pi configuration applied|authoritative empty model catalog applied/);
      if (empty) assert.match(fixture.result.stdout, /WARNING: authoritative empty Pi catalog cleanup incomplete/);
    }
  });

  it('rejects malformed staged output from a valid restored Pi catalog', t => {
    const saved = '{"providers":{"codeflare-gateway":{"models":[{"id":"Development"}]}}}';
    const settings = { enabledModels: ['codeflare-gateway/Development:high'] };
    for (const empty of [false, true]) {
      const shellSetup = `
        printf '%s' '${saved}' > "$USER_HOME/.pi/agent/models.json"
        jq() {
          case "\${*: -1}" in
            *'$cfg.providers["codeflare-gateway"]'|'del(.providers["codeflare-gateway"])')
              command jq "$@" && printf '%s\\n' '{}' ;;
            *) command jq "$@" ;;
          esac
        }
        ${empty ? "ENTERPRISE_ROUTE_CATALOG='[]'; ENTERPRISE_DEFAULT_ROUTE=''" : ''}
      `;
      const fixture = enterpriseStartup({ settings, shellSetup });
      t.after(fixture.cleanup);
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      assert.equal(readFileSync(fixture.modelsPath, 'utf8'), saved);
      assert.deepEqual(fixture.readSettings(), settings);
      assert.doesNotMatch(fixture.result.stdout, /Pi configuration applied|authoritative empty model catalog applied/);
    }
  });

  it('reports incomplete empty cleanup when only the saved Pi settings are invalid', t => {
    const settingsBytes = '{"enabledModels":["codeflare-gateway/Development:high"]} {}';
    const fixture = enterpriseStartup({ settingsBytes, shellSetup: "ENTERPRISE_ROUTE_CATALOG='[]'; ENTERPRISE_DEFAULT_ROUTE=''" });
    t.after(fixture.cleanup);
    assert.equal(fixture.result.status, 0, fixture.result.stderr);
    assert.deepEqual(fixture.readModels().providers, { 'unrelated-provider': siblingProvider });
    assert.equal(readFileSync(fixture.settingsPath, 'utf8'), settingsBytes);
    assert.match(fixture.result.stdout, /WARNING: authoritative empty Pi catalog cleanup incomplete/);
    assert.doesNotMatch(fixture.result.stdout, /authoritative empty model catalog applied/);
  });

  it('REQ-AGENT-223 AC6: Enterprise startup and fallback cleanup preserve malformed local settings', t => {
    for (const settingsBytes of ['{"defaultProvider":"codeflare-gateway"} {}', '  \n', '{"theme": NaN}', Buffer.from('{"theme":"\xff"}', 'latin1')]) {
      for (const options of [{}, { personalProviders: true, piDefaultSource: 'pi-native' }, { levels: { bedrock_opus: [] } }]) {
        const fixture = enterpriseStartup({ ...options, settingsBytes });
        t.after(fixture.cleanup);
        assert.equal(fixture.result.status, 0, fixture.result.stderr);
        assert.deepEqual(readFileSync(fixture.settingsPath), Buffer.from(settingsBytes));
        assert.doesNotMatch(fixture.result.stdout, /Pi configuration applied/);
      }
    }
  });

  it('REQ-AGENT-223 AC6: Enterprise startup preserves a dangling local settings link', t => {
    const fixture = enterpriseStartup({ settingsLink: 'not-created.json' });
    t.after(fixture.cleanup);
    assert.equal(fixture.result.status, 0, fixture.result.stderr);
    assert.equal(readlinkSync(fixture.settingsPath), 'not-created.json');
    assert.equal(existsSync(join(fixture.agentDir, 'not-created.json')), false);
    assert.doesNotMatch(fixture.result.stdout, /Pi configuration applied/);
  });

  it('rejects a settings directory that replaces the regular file after staging', t => {
    const fixture = enterpriseStartup({ shellSetup: `
      mv() {
        if [[ "\${*: -2:1}" == "$USER_HOME/.pi/agent/models.json."* && "\${*: -1}" == "$USER_HOME/.pi/agent/models.json" && -f "$USER_HOME/.pi/agent/settings.json" ]]; then
          command mv "$USER_HOME/.pi/agent/settings.json" "$USER_HOME/.pi/agent/settings.saved"
          mkdir "$USER_HOME/.pi/agent/settings.json"
        fi
        command mv "$@"
      }
    ` });
    t.after(fixture.cleanup);
    assert.equal(fixture.result.status, 0, fixture.result.stderr);
    assert.deepEqual(readdirSync(fixture.settingsPath), []);
    assert.equal(JSON.parse(readFileSync(join(fixture.agentDir, 'settings.saved'), 'utf8')).theme, 'dark');
    assert.deepEqual(fixture.readModels().providers, { 'unrelated-provider': siblingProvider });
    assert.doesNotMatch(fixture.result.stdout, /Pi configuration applied/);
  });

  it('REQ-AGENT-223 AC6: Enterprise publication preserves a settings file that appears after staging', t => {
    const bytes = '{ "defaultProvider": "codeflare-gateway", "theme": "keep" }';
    const beforeOccupiedCheck = `
      function [ {
        if [[ "$1" == -e && "$2" == "$USER_HOME/.pi/agent/settings.json" ]] && ! builtin [ -e "$2" ]; then
          printf '%s' '${bytes}' > "$2"
        fi
        builtin [ "$@"
      }
    `;
    const beforeModelsPublish = `
      mv() {
        if [[ "\${*: -2:1}" == "$USER_HOME/.pi/agent/models.json."* && "\${*: -1}" == "$USER_HOME/.pi/agent/models.json" && ! -e "$USER_HOME/.pi/agent/settings.json" ]]; then
          printf '%s' '${bytes}' > "$USER_HOME/.pi/agent/settings.json"
        fi
        command mv "$@"
      }
    `;
    for (const shellSetup of [beforeOccupiedCheck, beforeModelsPublish]) {
      const fixture = enterpriseStartup({ settings: null, shellSetup });
      t.after(fixture.cleanup);
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      assert.equal(readFileSync(fixture.settingsPath, 'utf8'), bytes);
      assert.deepEqual(fixture.readModels().providers, { 'unrelated-provider': siblingProvider });
      assert.doesNotMatch(fixture.result.stdout, /Pi configuration applied/);
    }
  });

  for (const reasoning of [undefined, '']) {
    it(`REQ-ENTERPRISE-058: replaces stale models with prefixed route names and unchanged IDs (${reasoning === undefined ? 'missing' : 'empty'} effort)`, (t) => {
      const fixture = enterpriseStartup({ reasoning });
      t.after(fixture.cleanup);
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      const models = fixture.readModels();
      const gateway = models.providers['codeflare-gateway'];
      assert.deepEqual(gateway.models.map(({ id }) => id), authorizedRoutes);
      assert.deepEqual(models.providers['unrelated-provider'], siblingProvider);
      assert.deepEqual(gateway.models[0], {
        id: 'bedrock_opus', name: 'Dynamic Route - bedrock_opus', reasoning: true,
        thinkingLevelMap: Object.fromEntries(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((level) => [level, level])),
        compat: { supportsReasoningEffort: false }, input: ['text', 'image'], contextWindow: 1048576, maxTokens: 16384,
      });
      assert.equal(gateway.models[1].id, nativeHandle);
      assert.equal(gateway.models[1].name, 'Native Route - bedrock-opus-5');
      assert.deepEqual(gateway.models[1].thinkingLevelMap, Object.fromEntries(nativeLevels.map((level) => [level, level])));
      assert.deepEqual(fixture.readSettings(), { defaultProvider: 'codeflare-gateway', defaultModel: 'bedrock_opus', theme: 'dark' });
      assert.doesNotMatch(fixture.result.stdout, /could not build Pi enterprise gateway config/);
    });
  }

  for (const [name, options] of [
    ['malformed authoritative capabilities', { reasoning: '', levels: { bedrock_opus: [], [nativeHandle]: ['invalid-level'] } }],
    ['missing native capabilities', { reasoning: '', levels: { bedrock_opus: [] } }],
  ]) {
    it(`removes stale managed state without false success after ${name}`, (t) => {
      const fixture = enterpriseStartup(options);
      t.after(fixture.cleanup);
      assert.equal(fixture.result.status, 0, 'a configuration failure must not crash the container');
      assert.deepEqual(fixture.readModels(), { providers: { 'unrelated-provider': siblingProvider } });
      assert.deepEqual(fixture.readSettings(), { theme: 'dark' });
      assert.doesNotMatch(fixture.result.stdout, /Pi pinned to/);
    });
  }
});

describe('entrypoint enterprise Pi settings.json thinking-level passthrough (REQ-ENTERPRISE-005)', () => {
  it('writes the wizard reasoning grade verbatim as defaultThinkingLevel, preserving other keys', () => {
    const existing = JSON.stringify({ packages: ['some-extension'], defaultThinkingLevel: 'off' });
    const { code, stderr, settings } = runSettingsBlock('development', 'xhigh', existing);
    assert.equal(code, 0, `settings merge exited non-zero: ${stderr}`);
    // Verbatim passthrough: Pi's new enum tokens (minimal/xhigh/max) must reach
    // settings.json untouched — the Worker/wizard never reinterpret the grade.
    assert.equal(settings.defaultThinkingLevel, 'xhigh');
    assert.equal(settings.defaultModel, 'development');
    assert.equal(settings.defaultProvider, 'codeflare-gateway');
    assert.deepEqual(settings.packages, ['some-extension']);
  });

  it('creates settings.json with the grade when none exists', () => {
    const { code, stderr, settings } = runSettingsBlock('prod', 'max', undefined);
    assert.equal(code, 0, `settings merge exited non-zero: ${stderr}`);
    assert.equal(settings.defaultThinkingLevel, 'max');
  });
});

describe('entrypoint enterprise Pi models.json build (REQ-ENTERPRISE-005 / REQ-ENTERPRISE-032)', () => {
  it('REQ-ENTERPRISE-083: enables Pi checkpoints only for the authorized native Runtime handle', () => {
    const catalog = ['bedrock_opus', nativeHandle];
    const levels = { bedrock_opus: [], [nativeHandle]: ['off', 'medium', 'high'] };
    const result = runBlock(JSON.stringify(catalog), 'bedrock_opus', undefined, JSON.stringify(levels), '', '{}', undefined, JSON.stringify([nativeHandle]));
    assert.equal(result.code, 0, result.stderr);
    const provider = result.modelsJson.providers['codeflare-gateway'];
    assert.equal(provider.compat.cacheControlFormat, undefined, 'no provider-wide Anthropic behavior');
    assert.equal(provider.models[0].compat.cacheControlFormat, undefined, 'Dynamic contract is unchanged');
    assert.equal(provider.models[1].compat.cacheControlFormat, 'anthropic');
    assert.equal(provider.models[1].compat.supportsLongCacheRetention, false);
    assert.deepEqual(provider.models.map(m => m.id), catalog);
    const legacy = runBlock(JSON.stringify(catalog), 'bedrock_opus', undefined, JSON.stringify(levels), '');
    assert.equal(legacy.modelsJson.providers['codeflare-gateway'].models[1].compat, undefined, 'old startup snapshots do not opt in');
  });

  it('REQ-ENTERPRISE-083: rejects malformed cache-capability publication through guarded startup', () => {
    for (const value of ['null', '{}', '[false]', '["bedrock_opus"]', JSON.stringify([nativeHandle, nativeHandle])]) {
      const result = runBlock(JSON.stringify([nativeHandle]), nativeHandle, undefined, undefined, 'off', '{}', undefined, value);
      assert.notEqual(result.code, 0);
      assert.equal(result.modelsJson, null);
    }
  });

  it('REQ-ENTERPRISE-032 AC1: builds models.json with one model per catalog route under set -euo pipefail', () => {
    const catalog = ['general_usage', 'development', 'code_review', 'documentation'];
    const { code, stderr, modelsJson } = runBlock(JSON.stringify(catalog), 'general_usage');
    assert.equal(code, 0, `entrypoint enterprise block exited non-zero: ${stderr}`);
    const provider = modelsJson.providers['codeflare-gateway'];
    assert.equal(provider.baseUrl, 'https://api.openai.com/v1');
    assert.equal(provider.api, 'openai-completions');
    const models = provider.models;
    assert.equal(models.length, catalog.length);
    assert.deepEqual(models.map((m) => m.id), catalog);
    for (const m of models) {
      assert.equal(m.reasoning, true);
      // With no per-route window configured, each model defaults to 256000
      // (DEFAULT_ROUTE_CONTEXT_WINDOW), not Pi's built-in 128k. Drop the contextWindow
      // field or its default and this fails.
      assert.equal(m.contextWindow, 256000);
    }
  });

  it('REQ-ENTERPRISE-032 AC1: declares developer-role messages unsupported for dynamic routes', () => {
    const { code, stderr, modelsJson } = runBlock('["development"]', 'development');
    assert.equal(code, 0, `entrypoint block exited non-zero: ${stderr}`);
    assert.deepEqual(modelsJson.providers['codeflare-gateway'].compat, {
      supportsDeveloperRole: false,
      supportsReasoningEffort: true,
    });
  });

  it('REQ-ENTERPRISE-032 AC1: emits each route profile supported-level map without removing allowed routes', () => {
    const catalog = ['general_usage', 'development'];
    const levels = {
      general_usage: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
      development: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    };
    const { code, stderr, modelsJson } = runBlock(JSON.stringify(catalog), 'general_usage', undefined, JSON.stringify(levels));
    assert.equal(code, 0, `entrypoint block exited non-zero: ${stderr}`);
    const models = modelsJson.providers['codeflare-gateway'].models;
    assert.deepEqual(models.map((model) => model.id), catalog);
    assert.deepEqual(models[0].thinkingLevelMap, {
      off: 'off', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
    });
    assert.deepEqual(models[1].thinkingLevelMap, {
      off: null, minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
    });
    assert.equal(models[0].maxTokens, 16384);
    assert.equal(models[1].maxTokens, 16384);
  });

  it('REQ-ENTERPRISE-058: emits honest Pi metadata for a provider-default native model', () => {
    const handle = 'cf-native-11111111-1111-4111-8111-111111111111';
    const { code, stderr, modelsJson } = runBlock(
      JSON.stringify([handle]), handle, JSON.stringify({ [handle]: 200000 }), JSON.stringify({ [handle]: [] }), '', JSON.stringify({ [handle]: 'Claude Sonnet' }),
    );
    assert.equal(code, 0, `entrypoint block exited non-zero: ${stderr}`);
    const provider = modelsJson.providers['codeflare-gateway'];
    const native = provider.models[0];
    assert.deepEqual(native, {
      id: handle, name: 'Native Route - Claude Sonnet', reasoning: true, compat: { supportsReasoningEffort: false },
      thinkingLevelMap: Object.fromEntries(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map((level) => [level, level])),
      input: ['text', 'image'], contextWindow: 200000, maxTokens: 16384,
    });
    assert.equal(native.compat.supportsReasoningEffort, false);
  });

  it('REQ-ENTERPRISE-032 AC3: fails closed when any allowed route lacks supported levels', () => {
    const { code } = runBlock('["general_usage","development"]', 'general_usage', undefined, JSON.stringify({
      general_usage: ['off', 'medium'],
    }));
    assert.notEqual(code, 0);
  });

  it('REQ-ENTERPRISE-032 AC3: fails closed when the startup reasoning is unsupported by its route', () => {
    const { code } = runBlock('["development"]', 'development', undefined, JSON.stringify({
      development: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
    }), 'off');
    assert.notEqual(code, 0);
  });

  it('REQ-ENTERPRISE-005 AC5: outer Enterprise gate skips Pi provider config when mode is unset', () => {
    const dir = mkdtempSync(join(tmpdir(), 'non-ent-pi-models-'));
    const modelsPath = join(dir, '.pi/agent/models.json');
    const script = ['set -euo pipefail', `USER_HOME='${dir}'`, extractEnterpriseBlock(entrypoint)].join('\n');
    const res = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    });
    assert.equal(res.status, 0, `inactive Enterprise block exited non-zero: ${res.stderr}`);
    assert.equal(existsSync(modelsPath), false, 'outer Enterprise gate wrote Pi provider config while mode was unset');
  });

  it('applies the per-route context window from ENTERPRISE_ROUTE_CONTEXT_WINDOWS, default 256000 for unlisted routes', () => {
    // REQ-ENTERPRISE-012: admin-configured per-route windows (e.g. a 1M-context BYOK
    // route) win; a route with no entry falls back to the 256000 default. Revert to a
    // hardcoded single window and the per-route value fails.
    const catalog = ['general_usage', 'development'];
    const windows = { general_usage: 1048576 };
    const { code, stderr, modelsJson } = runBlock(JSON.stringify(catalog), 'general_usage', JSON.stringify(windows));
    assert.equal(code, 0, `entrypoint block exited non-zero: ${stderr}`);
    const byId = Object.fromEntries(
      modelsJson.providers['codeflare-gateway'].models.map((m) => [m.id, m.contextWindow]),
    );
    assert.equal(byId.general_usage, 1048576, 'configured route uses its window');
    assert.equal(byId.development, 256000, 'unlisted route falls back to the default');
  });

  it('clears Pi auth.json to {} in enterprise so the model picker is routes-only', () => {
    const fixture = enterpriseStartup({ auth: { 'openai-codex': { type: 'oauth', access: 'synthetic-seeded', expires: 9999999999999 } } });
    try {
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      assert.deepEqual(JSON.parse(readFileSync(join(fixture.agentDir, 'auth.json'), 'utf8')), {});
    } finally { fixture.cleanup(); }
  });

  it('REQ-ENTERPRISE-058: authoritative empty enterprise catalog removes managed Pi and Copilot configuration', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ent-pi-empty-'));
    const agentDir = join(dir, '.pi/agent');
    const script = [
      'set -euo pipefail', `USER_HOME='${dir}'`, 'mkdir -p "$USER_HOME/.pi/agent"',
      `printf '%s' '{"providers":{"codeflare-gateway":{"models":[]},"other":{"models":[]}}}' > "$USER_HOME/.pi/agent/models.json"`,
      `printf '%s' '{"defaultProvider":"codeflare-gateway","defaultModel":"stale","defaultThinkingLevel":"high","packages":["keep"],"enabledModels":["codeflare-gateway/Development","openai/example"]}' > "$USER_HOME/.pi/agent/settings.json"`,
      `printf '%s\\n' '# enterprise-copilot-byok' 'export COPILOT_MODEL="stale"' '# end-enterprise-copilot-byok' 'keep-me' > "$USER_HOME/.bashrc"`,
      extractPiCleanup(entrypoint),
      extractEmptyCatalogBody(),
    ].join('\n');
    const res = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
    assert.equal(res.status, 0, `empty catalog branch exited non-zero: ${res.stderr}`);
    const models = JSON.parse(readFileSync(join(agentDir, 'models.json'), 'utf8'));
    const settings = JSON.parse(readFileSync(join(agentDir, 'settings.json'), 'utf8'));
    assert.equal('codeflare-gateway' in models.providers, false);
    assert.ok(models.providers.other);
    assert.deepEqual(settings, { packages: ['keep'], enabledModels: ['openai/example'] });
    assert.equal(readFileSync(join(dir, '.bashrc'), 'utf8'), 'keep-me\n');
  });

  it('preserves the restored scope when authoritative empty catalog cleanup cannot publish', t => {
    const dir = mkdtempSync(join(tmpdir(), 'ent-pi-empty-failure-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const agentDir = join(dir, '.pi/agent');
    mkdirSync(agentDir, { recursive: true });
    const models = { providers: { 'codeflare-gateway': { models: [{ id: 'Development' }] } } };
    const scope = ['codeflare-gateway/Development:high', 'openai/example'];
    writeFileSync(join(agentDir, 'models.json'), JSON.stringify(models));
    writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ enabledModels: scope }));
    const script = ['set -euo pipefail', `USER_HOME='${dir}'`,
      'mv() { if [[ "${*: -1}" == */models.json ]]; then return 1; fi; command mv "$@"; }',
      extractPiCleanup(entrypoint), extractEmptyCatalogBody()].join('\n');
    const res = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(JSON.parse(readFileSync(join(agentDir, 'models.json'), 'utf8')), models);
    assert.deepEqual(JSON.parse(readFileSync(join(agentDir, 'settings.json'), 'utf8')).enabledModels, scope);
  });

  it('REQ-ENTERPRISE-058 AC3: malformed raw catalog without a default fails before cleanup and leaves restored state untouched', (t) => {
    const home = mkdtempSync(join(tmpdir(), 'ent-pi-malformed-'));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const agentDir = join(home, '.pi/agent');
    mkdirSync(agentDir, { recursive: true });
    const files = {
      [join(agentDir, 'models.json')]: JSON.stringify({ providers: { 'codeflare-gateway': { models: [{ id: 'stale' }] }, other: siblingProvider } }),
      [join(agentDir, 'settings.json')]: JSON.stringify({ defaultProvider: 'codeflare-gateway', defaultModel: 'stale', theme: 'dark' }),
      [join(home, '.bashrc')]: '# enterprise-copilot-byok\nexport COPILOT_MODEL="stale"\n# end-enterprise-copilot-byok\nkeep-me\n',
    };
    for (const [path, text] of Object.entries(files)) writeFileSync(path, text);
    const result = spawnSync('bash', ['-c', `set -euo pipefail\n${systemTrustIsolation}\n${extractEnterpriseBlock(entrypoint)}`], {
      encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, USER_HOME: home, CODEFLARE_RUNTIME_ROOT: home,
        ENTERPRISE_MODE: 'active', ENTERPRISE_ROUTE_CATALOG: '{malformed' },
    });
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.stdout, /Pi pinned to|authoritative empty model catalog applied/);
    for (const [path, text] of Object.entries(files)) assert.equal(readFileSync(path, 'utf8'), text);
  });

  it('keeps the inner model builder nonempty when invoked independently', () => {
    const { code, modelsJson } = runBlock('[]', 'codeflare');
    assert.equal(code, 0);
    const models = modelsJson.providers['codeflare-gateway'].models;
    assert.equal(models.length, 1);
    assert.equal(models[0].id, 'codeflare');
  });


  for (const [scenario, label, expectedName] of [
    ['user label', '  AWS Bedrock - Opus 5  ', 'Native Route - AWS Bedrock - Opus 5'],
    ['empty-label fallback', '', `Native Route - ${nativeHandle}`],
    ['whitespace-label fallback', ' \t ', `Native Route - ${nativeHandle}`],
  ]) {
    it(`REQ-ENTERPRISE-082: publishes a native ${scenario} without changing its handle`, () => {
      const result = runBlock(JSON.stringify([nativeHandle]), nativeHandle, undefined, undefined, 'off',
        JSON.stringify({ [nativeHandle]: label }));
      assert.equal(result.code, 0, result.stderr);
      const model = result.modelsJson.providers['codeflare-gateway'].models[0];
      assert.equal(model.name, expectedName);
      assert.equal(model.id, nativeHandle);
      assert.equal(result.settings.defaultModel, nativeHandle);
    });
  }

  it('REQ-ENTERPRISE-082: publishes a Dynamic route name without changing its identity', () => {
    // The Worker publishes display-map entries only for resolved Native targets.
    const result = runBlock('["development"]', 'development', undefined, undefined, 'off', '{}');
    assert.equal(result.code, 0, result.stderr);
    const model = result.modelsJson.providers['codeflare-gateway'].models[0];
    assert.equal(model.name, 'Dynamic Route - development');
    assert.equal(model.id, 'development');
    assert.equal(result.settings.defaultModel, 'development');
  });

  it('REQ-ENTERPRISE-082: an unowned native-shaped Dynamic route retains its published kind and identity', () => {
    const result = runBlock(JSON.stringify([nativeHandle]), nativeHandle, undefined, undefined, 'off', '{}');
    assert.equal(result.code, 0, result.stderr);
    const model = result.modelsJson.providers['codeflare-gateway'].models[0];
    assert.equal(model.name, `Dynamic Route - ${nativeHandle}`);
    assert.equal(model.id, nativeHandle);
    assert.equal(result.settings.defaultModel, nativeHandle);
  });
});


describe('REQ-ENTERPRISE-088: personal Pi startup authority', () => {
  const auth = { anthropic: { type: 'api_key', key: 'synthetic-personal-key' },
    'openai-codex': { type: 'oauth', access: 'synthetic-access', refresh: 'synthetic-refresh', expires: 9999999999999 } };
  it('REQ-ENTERPRISE-088 AC4: permitted startup preserves owner authentication and sanctioned models', () => {
    const fixture = enterpriseStartup({ personalProviders: true, auth });
    try {
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      assert.deepEqual(JSON.parse(readFileSync(join(fixture.agentDir, 'auth.json'), 'utf8')), auth);
      assert.deepEqual(fixture.readModels().providers['codeflare-gateway'].models.map(model => model.id), authorizedRoutes);
      assert.equal(fixture.readSettings().defaultProvider, 'codeflare-gateway');
    } finally { fixture.cleanup(); }
  });
  it('REQ-ENTERPRISE-088 AC4: missing false and malformed hints clear personal authentication', () => {
    for (const personalProviders of [undefined, false, 'yes', '1']) {
      const fixture = enterpriseStartup({ personalProviders, auth });
      try {
        assert.equal(fixture.result.status, 0, fixture.result.stderr);
        assert.deepEqual(JSON.parse(readFileSync(join(fixture.agentDir, 'auth.json'), 'utf8')), {});
      } finally { fixture.cleanup(); }
    }
  });
});


describe('REQ-ENTERPRISE-089: authorized saved Pi defaults', () => {
  function selectedNativeStartupModel(fixture) {
    const root = process.env.OPERATOR_INFERENCE_TEST_SDK_ROOT ?? '/opt/codeflare/npm-tools/node_modules/@earendil-works/pi-coding-agent';
    const launch = spawnSync(process.execPath, [join(root, 'dist/cli.js'), '--offline', '--mode', 'rpc', '--no-session', '--no-extensions'], {
      cwd: fixture.home, env: { PATH: process.env.PATH, HOME: fixture.home }, encoding: 'utf8', timeout: 8000,
      input: '{"type":"get_state"}\n',
    });
    assert.equal(launch.status, 0, launch.stderr);
    const response = launch.stdout.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line))
      .find(row => row.type === 'response' && row.command === 'get_state');
    assert.ok(response?.data?.model);
    return [response.data.model.provider, response.data.model.id];
  }

  it('starts on the saved native model after migrating a retired-only Gateway scope', t => {
    const fixture = enterpriseStartup({ personalProviders: true, piDefaultSource: 'pi-native',
      settings: { defaultProvider: 'unrelated-provider', defaultModel: 'unrelated',
        enabledModels: ['codeflare-gateway/Development:high'] } });
    t.after(fixture.cleanup);
    assert.equal(fixture.result.status, 0, fixture.result.stderr);
    assert.deepEqual(selectedNativeStartupModel(fixture), ['unrelated-provider', 'unrelated']);
  });

  it('does not pin a fuzzy native neighbor when the saved native model is unavailable', t => {
    const saved = { defaultProvider: 'unrelated-provider', defaultModel: 'unrelat' };
    const create = settings => {
      const fixture = enterpriseStartup({ personalProviders: true, piDefaultSource: 'pi-native', settings });
      t.after(fixture.cleanup);
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      return fixture;
    };
    const baseline = create(saved);
    const migrated = create({ ...saved, enabledModels: ['codeflare-gateway/Development:high'] });
    assert.deepEqual(selectedNativeStartupModel(migrated), selectedNativeStartupModel(baseline));
    assert.equal(migrated.readSettings().enabledModels, undefined);
  });

  it('removes a previous Gateway startup pin when permitted native becomes the default', t => {
    const auth = { openai: { type: 'api_key', key: 'native-owner-fixture' } };
    const personal = { 'openai/gpt-6.1-sol': 'high' };
    const fixture = enterpriseStartup({ personalProviders: true, piDefaultSource: 'pi-native', auth,
      settings: { defaultProvider: 'codeflare-gateway', defaultModel: 'development', defaultThinkingLevel: 'off',
        modelThinkingLevels: personal, theme: 'dark' } });
    t.after(fixture.cleanup);
    assert.equal(fixture.result.status, 0, fixture.result.stderr);
    assert.deepEqual(fixture.readSettings(), { modelThinkingLevels: personal, theme: 'dark' });
    assert.deepEqual(JSON.parse(readFileSync(join(fixture.agentDir, 'auth.json'), 'utf8')), auth);
    assert.deepEqual(fixture.readModels().providers['codeflare-gateway'].models.map(model => model.id), authorizedRoutes);
  });

  it('does not create a Gateway startup pin when permitted native has no saved settings', t => {
    const fixture = enterpriseStartup({ personalProviders: true, piDefaultSource: 'pi-native', settings: null });
    t.after(fixture.cleanup);
    assert.equal(fixture.result.status, 0, fixture.result.stderr);
    assert.deepEqual(fixture.readSettings(), {});
    assert.deepEqual(fixture.readModels().providers['codeflare-gateway'].models.map(model => model.id), authorizedRoutes);
  });

  it('preserves the saved personal provider model and High when native is the permitted startup default', t => {
    const saved = { defaultProvider: 'openai-codex', defaultModel: 'gpt-6.1-sol', defaultThinkingLevel: 'high',
      modelThinkingLevels: { 'openai-codex/gpt-6.1-sol': 'high' }, theme: 'dark' };
    const fixture = enterpriseStartup({ personalProviders: true, piDefaultSource: 'pi-native', settings: saved });
    t.after(fixture.cleanup);
    assert.equal(fixture.result.status, 0, fixture.result.stderr);
    assert.deepEqual(fixture.readSettings(), saved);
    assert.deepEqual(fixture.readModels().providers['codeflare-gateway'].models.map(model => model.id), authorizedRoutes);
    assert.deepEqual(fixture.readModels().providers['unrelated-provider'], siblingProvider);
  });

  it('REQ-AGENT-223: managed Enterprise launch selects Gateway without replacing the restored owner defaults', async t => {
    const saved = { defaultProvider: 'openai-codex', defaultModel: 'gpt-6.1-sol', defaultThinkingLevel: 'high', theme: 'dark' };
    const fixture = enterpriseStartup({ personalProviders: true, piDefaultSource: 'managed', reasoning: 'medium',
      settings: saved, levels: { bedrock_opus: ['medium', 'high'], [nativeHandle]: nativeLevels } });
    t.after(fixture.cleanup);
    assert.equal(fixture.result.status, 0, fixture.result.stderr);
    assert.deepEqual(fixture.readSettings(), saved);
    const extension = join(fixture.agentDir, 'extensions/codeflare-enterprise-startup.ts');
    let boundPath;
    assert.equal(readlinkSync(extension), '/opt/codeflare/pi-web/enterprise-pi-startup.ts');
    rmSync(extension);
    const { registerBoundPiStartup } = await import('../../image/pi-web/enterprise-pi-startup.ts');
    assert.equal(JSON.parse(readFileSync(join(fixture.home, 'enterprise-pi-startup.json'), 'utf8')).defaultModel, 'bedrock_opus');
    const root = process.env.OPERATOR_INFERENCE_TEST_SDK_ROOT ?? '/opt/codeflare/npm-tools/node_modules/@earendil-works/pi-coding-agent';
    const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import(pathToFileURL(join(root, 'dist/index.js')).href);
    const settingsManager = SettingsManager.create(fixture.home, fixture.agentDir);
    const resourceLoaderFor = () => new DefaultResourceLoader({ cwd: fixture.home, agentDir: fixture.agentDir, settingsManager,
      noSkills: true, noPromptTemplates: true, noThemes: true, extensionFactories: [pi => registerBoundPiStartup(pi,
        ctx => !!boundPath && ctx.sessionManager.getSessionFile() === boundPath)] });
    const modelRuntime = await ModelRuntime.create({ authPath: join(fixture.agentDir, 'auth.json'), modelsPath: fixture.modelsPath,
      modelsStorePath: join(fixture.agentDir, 'models-store.json'), allowModelNetwork: false });
    assert.ok(modelRuntime.getModel('codeflare-gateway', 'bedrock_opus'));
    assert.ok(modelRuntime.hasConfiguredAuth('codeflare-gateway'));
    const { createClassicPiSeed } = await import('../../image/pi-web/classic-session-state.mjs');
    const seed = createClassicPiSeed(fixture.home, join(fixture.home, 'sessions'), true);
    const emptyFile = seed.path;
    boundPath = emptyFile;
    mkdirSync(dirname(emptyFile), { recursive: true });
    writeFileSync(emptyFile, seed.bytes);
    const restored = SessionManager.open(emptyFile);
    assert.equal(restored.getSessionId(), seed.id);
    assert.equal(restored.getHeader().cwd, fixture.home);
    assert.deepEqual(restored.getBranch().map(entry => entry.customType), ['codeflare:implicit-chat-start']);
    const options = { cwd: fixture.home, agentDir: fixture.agentDir, modelRuntime, settingsManager, tools: [] };
    const start = async extra => {
      const resourceLoader = resourceLoaderFor();
      await resourceLoader.reload();
      return createAgentSession({ ...options, resourceLoader, ...extra });
    };
    const { session } = await start({ sessionManager: SessionManager.open(emptyFile) });
    const prior = process.env.CODEFLARE_RUNTIME_ROOT;
    const priorWeb = process.env.CODEFLARE_PI_WEB_DAEMON;
    try {
      process.env.CODEFLARE_RUNTIME_ROOT = fixture.home;
      process.env.CODEFLARE_PI_WEB_DAEMON = '1';
      const messages = [];
      await session.bindExtensions({ mode: 'rpc', onError: error => messages.push(error),
        uiContext: { notify: message => messages.push(message) } });
      assert.deepEqual(messages, []);
      assert.equal(session.model?.provider, 'codeflare-gateway');
      assert.equal(session.model?.id, 'bedrock_opus');
      assert.equal(session.thinkingLevel, 'medium');
      assert.deepEqual(fixture.readSettings(), saved);
      const authorized = modelRuntime.getModel('codeflare-gateway', nativeHandle);
      const terminal = SessionManager.open(emptyFile);
      terminal.appendModelChange('codeflare-gateway', nativeHandle);
      terminal.appendThinkingLevelChange('xhigh');
      const reopenedEmpty = await start({ sessionManager: SessionManager.open(emptyFile) });
      try {
        await reopenedEmpty.session.bindExtensions({ mode: 'rpc' });
        assert.equal(reopenedEmpty.session.model?.id, nativeHandle);
        assert.equal(reopenedEmpty.session.thinkingLevel, 'xhigh');
        assert.equal(reopenedEmpty.session.messages.length, 0);
      } finally { reopenedEmpty.session.dispose(); }

      rmSync(join(fixture.home, 'enterprise-pi-startup.json'));
      const noHint = SessionManager.create(fixture.home, join(fixture.home, 'sessions'));
      noHint.appendModelChange('codeflare-gateway', nativeHandle);
      noHint.appendThinkingLevelChange('high');
      const noHintFile = noHint.getSessionFile();
      writeFileSync(noHintFile, [noHint.getHeader(), ...noHint.getEntries()].map(entry => JSON.stringify(entry)).join('\n') + '\n');
      boundPath = noHintFile;
      const reopen = async () => {
        const { session } = await start({ sessionManager: SessionManager.open(noHintFile) });
        await session.bindExtensions({ mode: 'rpc', onError: error => messages.push(error), uiContext: { notify: message => messages.push(message) } });
        return session;
      };
      const plain = await reopen();
      try {
        assert.equal(plain.model?.id, nativeHandle);
        assert.equal(plain.thinkingLevel, 'high');
        assert.deepEqual(messages, []);
      } finally { plain.dispose(); }
      settingsManager.setDefaultThinkingLevel('medium');
      await settingsManager.flush();
      const restoredPreferences = fixture.readSettings();
      const old = SessionManager.open(noHintFile);
      old.appendCustomEntry('codeflare:managed-start-applied'); // Older payload-free marker.
      old.appendModelChange('codeflare-gateway', 'removed-route');
      const automatic = await reopen();
      automatic.dispose();
      assert.deepEqual(messages.splice(0), ['Saved Pi model unavailable']);
      const unavailable = await reopen();
      try {
        assert.deepEqual(messages.splice(0), ['Saved Pi model unavailable']);
        assert.equal(unavailable.model?.id, 'bedrock_opus');
        assert.equal(unavailable.thinkingLevel, 'medium');
        await unavailable.setModel(unavailable.model);
      } finally { unavailable.dispose(); }
      const replacement = await reopen();
      try {
        assert.equal(replacement.model?.id, 'bedrock_opus');
        assert.equal(replacement.thinkingLevel, 'medium');
        assert.deepEqual(messages, []);
      } finally { replacement.dispose(); }
      const hintPath = join(fixture.home, 'enterprise-pi-startup.json');
      const openBound = async () => {
        const { session: bound } = await start({ sessionManager: SessionManager.open(boundPath) });
        await bound.bindExtensions({ mode: 'rpc', uiContext: { notify: message => messages.push(message) } });
        return bound;
      };
      for (const replace of [false, true]) {
        const failedHint = SessionManager.create(fixture.home, join(fixture.home, 'sessions'));
        failedHint.appendCustomEntry('codeflare:implicit-chat-start');
        boundPath = failedHint.getSessionFile();
        writeFileSync(boundPath, [failedHint.getHeader(), ...failedHint.getEntries()].map(entry => JSON.stringify(entry)).join('\n') + '\n');
        writeFileSync(hintPath, JSON.stringify({ defaultModel: 'removed-route' }));
        const unselected = await openBound();
        try {
          assert.deepEqual(messages.splice(0), ['Managed Pi startup model unavailable']);
          if (replace) {
            await unselected.setModel(authorized);
            unselected.setThinkingLevel('xhigh');
          }
        } finally { unselected.dispose(); }
        if (!replace) {
          rmSync(hintPath);
          (await openBound()).dispose();
          writeFileSync(hintPath, JSON.stringify({ defaultModel: nativeHandle, defaultThinkingLevel: 'xhigh' }));
        }
        const recovered = await openBound();
        try {
          assert.equal(recovered.model?.id, nativeHandle);
          assert.equal(recovered.thinkingLevel, 'xhigh');
          assert.deepEqual(messages, []);
        } finally { recovered.dispose(); }
      }
      const missingHint = SessionManager.create(fixture.home, join(fixture.home, 'sessions'));
      missingHint.appendCustomEntry('codeflare:implicit-chat-start');
      boundPath = missingHint.getSessionFile();
      writeFileSync(boundPath, [missingHint.getHeader(), ...missingHint.getEntries()].map(entry => JSON.stringify(entry)).join('\n') + '\n');
      rmSync(hintPath);
      (await openBound()).dispose();
      assert.deepEqual(messages, []);
      writeFileSync(hintPath, JSON.stringify({ defaultModel: nativeHandle, defaultThinkingLevel: 'xhigh' }));
      const restoredHint = await openBound();
      try {
        assert.equal(restoredHint.model?.id, nativeHandle);
        assert.equal(restoredHint.thinkingLevel, 'xhigh');
      } finally { restoredHint.dispose(); }
      const explicit = await start({ model: authorized, thinkingLevel: 'high',
        sessionManager: SessionManager.inMemory(fixture.home) });
      try {
        await explicit.session.bindExtensions({ mode: 'rpc' });
        assert.equal(explicit.session.model?.id, nativeHandle);
        assert.equal(explicit.session.thinkingLevel, 'high');
      } finally { explicit.session.dispose(); }
      const priorConversation = SessionManager.create(fixture.home, join(fixture.home, 'sessions'));
      priorConversation.appendCustomEntry('codeflare:implicit-chat-start');
      priorConversation.appendThinkingLevelChange('medium');
      priorConversation.appendCustomMessageEntry('fixture', 'Saved fixture context', false);
      priorConversation.appendModelChange('codeflare-gateway', nativeHandle);
      priorConversation.appendThinkingLevelChange('xhigh');
      boundPath = priorConversation.getSessionFile();
      writeFileSync(boundPath, [priorConversation.getHeader(), ...priorConversation.getEntries()].map(entry => JSON.stringify(entry)).join('\n') + '\n');
      writeFileSync(join(fixture.home, 'enterprise-pi-startup.json'), JSON.stringify({ defaultModel: 'bedrock_opus', defaultThinkingLevel: 'medium' }));
      const resumed = await start({
        sessionManager: SessionManager.open(priorConversation.getSessionFile()) });
      try {
        await resumed.session.bindExtensions({ mode: 'rpc' });
        assert.equal(resumed.session.model?.id, nativeHandle);
        assert.equal(resumed.session.thinkingLevel, 'xhigh');
      } finally { resumed.session.dispose(); }
      assert.deepEqual(fixture.readSettings(), restoredPreferences);
    } finally {
      session.dispose();
      if (prior === undefined) delete process.env.CODEFLARE_RUNTIME_ROOT;
      else process.env.CODEFLARE_RUNTIME_ROOT = prior;
      if (priorWeb === undefined) delete process.env.CODEFLARE_PI_WEB_DAEMON;
      else process.env.CODEFLARE_PI_WEB_DAEMON = priorWeb;
    }
  });

  for (const [personalProviders, piDefaultSource] of [
    [false, 'pi-native'], [undefined, 'pi-native'],
  ]) {
    it(`retains managed startup defaults without both human permission and native source (${personalProviders}/${piDefaultSource})`, t => {
      const fixture = enterpriseStartup({ personalProviders, piDefaultSource, reasoning: 'medium',
        levels: { bedrock_opus: ['medium'], [nativeHandle]: nativeLevels }, settings: {
        defaultProvider: 'openai-codex', defaultModel: 'gpt-6.1-sol', defaultThinkingLevel: 'high', theme: 'dark',
      } });
      t.after(fixture.cleanup);
      assert.equal(fixture.result.status, 0, fixture.result.stderr);
      assert.deepEqual(fixture.readSettings(), { defaultProvider: 'codeflare-gateway', defaultModel: 'bedrock_opus',
        defaultThinkingLevel: 'medium', theme: 'dark' });
      assert.deepEqual(fixture.readModels().providers['codeflare-gateway'].models.map(model => model.id), authorizedRoutes);
    });
  }
});
