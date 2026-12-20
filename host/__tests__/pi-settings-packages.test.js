// Runs the real embedded Node program from entrypoint.sh that assembles Pi's
// ~/.pi/agent/settings.json `packages` array, against fixture settings files.
// This is the "run the real thing" coverage (per tdd-discipline.md) for:
//   - context-mode being disabled at container boot while /ctx on remains a session opt-in,
//   - the managed extension packages, including Todo Loop, Open TUI, and Evaluate, being present in
//     `required` so they are
//     available WITH AND WITHOUT context-mode — toggling /ctx never removes them,
//   - advisor guidance being user-invoked only while preserving user model config.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readlinkSync, mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const entrypoint = readFileSync(resolve(__dirname, '../../entrypoint.sh'), 'utf8');

// Extract a `node - "$var" <<'NODE' ... NODE` heredoc body so it can run standalone.
function extractHeredoc(marker, label) {
  const start = entrypoint.indexOf(marker);
  if (start === -1) throw new Error(`${label} NODE heredoc not found`);
  const bodyStart = entrypoint.indexOf('\n', start) + 1;
  const end = entrypoint.indexOf('\nNODE', bodyStart);
  if (end === -1) throw new Error(`${label} NODE terminator not found`);
  return entrypoint.slice(bodyStart, end);
}

function extractAssembly() {
  return extractHeredoc(`node - "$pi_settings" <<'NODE'`, 'Pi settings packages assembly');
}

function extractAdvisorGuidanceMerge() {
  return extractHeredoc(`node - "$advisor_config" <<'NODE'`, 'advisor guidance merge');
}

function runHeredoc(body, filename, initialJson, times = 1, reviewAssets = false, sessionMode = 'default', hermesPersistence = '') {
  const dir = mkdtempSync(join(tmpdir(), 'pi-pkgs-'));
  const scriptPath = join(dir, 'script.cjs'); // .cjs: the program uses require()/argv
  const jsonPath = join(dir, filename);
  writeFileSync(scriptPath, body);
  writeFileSync(jsonPath, typeof initialJson === 'function' ? initialJson(dir) : initialJson);
  if (reviewAssets) {
    mkdirSync(join(dir, 'extensions'));
    for (const name of ['review-enforcement.ts', 'operator-review-remote.ts',
      'operator-review-selector.ts']) writeFileSync(join(dir, 'extensions', name), 'export default () => {}');
  }
  for (let index = 0; index < times; index++) {
    if (index === 1 && reviewAssets === 'curation-local-only') {
      rmSync(join(dir, 'extensions', 'operator-review-selector.ts'));
      rmSync(join(dir, 'extensions', 'operator-review-remote.ts'));
    }
    const result = spawnSync('node', [scriptPath, jsonPath], {
      encoding: 'utf-8', env: { ...process.env, SESSION_MODE: sessionMode, CODEFLARE_HERMES_PERSISTENCE: hermesPersistence },
    });
    if (result.status !== 0) throw new Error(`heredoc exited ${result.status}: ${result.stderr}`);
  }
  return JSON.parse(readFileSync(jsonPath, 'utf-8'));
}

function runAssembly(initialSettings, times = 1, reviewAssets = false, sessionMode = 'default') {
  return runHeredoc(extractAssembly(), 'settings.json', initialSettings, times, reviewAssets, sessionMode);
}

function runAdvisorGuidanceMerge(initialConfig) {
  return runHeredoc(extractAdvisorGuidanceMerge(), 'advisor.json', initialConfig);
}

const sourceOf = (entry) => (typeof entry === 'string' ? entry : entry && entry.source);
const piPackage = JSON.parse(readFileSync(resolve(__dirname, '../../preseed/agents/pi/package.json'), 'utf-8'));
// Derived from the preseed, never spelled out here. A bump that moves the preseed pin but
// misses entrypoint.sh leaves the container asking npm for a version the image never baked,
// and a hand-maintained literal in this file would agree with itself and pass anyway. Pi
// itself is the runtime the packages load into, not one of the managed packages.
const REQUIRED = Object.entries(piPackage.dependencies)
  .filter(([name]) => name !== '@earendil-works/pi-coding-agent')
  .map(([name, version]) => `npm:${name}@${version}`);

describe('Pi settings.json packages assembly (entrypoint.sh)', () => {
  it('REQ-AGENT-223 AC6: inventory refuses invalid local settings without replacing them', t => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-pkgs-invalid-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'settings.json');
    for (const bytes of ['{"theme":"keep",', 'null', '[]', Buffer.from('{"theme":"\xff"}', 'latin1')]) {
      writeFileSync(path, bytes);
      const result = spawnSync(process.execPath, ['-', path], { input: extractAssembly(), encoding: 'utf8' });
      assert.equal(result.status, 1, result.stderr);
      assert.deepEqual(readFileSync(path), Buffer.from(bytes));
    }
  });

  it('REQ-AGENT-223 AC6: inventory creates only a genuinely absent settings file', t => {
    const dir = mkdtempSync(join(tmpdir(), 'pi-pkgs-absent-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 'settings.json');
    const run = () => spawnSync(process.execPath, ['-', path], { input: extractAssembly(), encoding: 'utf8' });
    assert.equal(run().status, 0);
    assert.ok(JSON.parse(readFileSync(path, 'utf8')).packages.length);
    rmSync(path);
    mkdirSync(path);
    writeFileSync(join(path, 'keep'), 'untouched');
    assert.equal(run().status, 1);
    assert.equal(readFileSync(join(path, 'keep'), 'utf8'), 'untouched');
    rmSync(path, { recursive: true });
    const missing = join(dir, 'missing');
    symlinkSync(missing, path);
    assert.equal(run().status, 1);
    assert.equal(readlinkSync(path), missing);
    assert.equal(existsSync(missing), false);
  });

  it('REQ-AGENT-076 AC1 / REQ-AGENT-133 AC1: fresh container assembles required packages with context-mode disabled', () => {
    const settings = runAssembly('{}');
    const sources = settings.packages.map(sourceOf);
    assert.ok(REQUIRED.length > 0, 'the derived required set must not be empty');
    for (const spec of REQUIRED) {
      assert.ok(sources.includes(spec), `assembled packages must include ${spec}`);
    }
    assert.deepEqual(settings.packages.filter((entry) => /^npm:context-mode(?:@|$)/.test(sourceOf(entry))),
      [{ source: 'npm:context-mode@2.2.17', extensions: [], skills: [] }]);
  });

  it('REQ-AGENT-076 AC1/AC2: next container boot restores the disabled default after /ctx on while preserving managed and unrelated settings', () => {
    const initial = JSON.stringify({
      theme: 'user-theme', defaultProvider: 'user-provider', defaultModel: 'user-model',
      customPreference: { keep: true },
      packages: [
        { source: 'npm:context-mode@2.2.17', extensions: [] },
        'npm:pi-goal-list-loop-audit@0.34.16',
        'npm:pi-caveman@1.0.8',
        'npm:some-user-package@1.0.0', // an unrelated package the user added
      ],
    });
    const settings = runAssembly(initial);
    const sources = settings.packages.map(sourceOf);
    const cm = settings.packages.find((e) => sourceOf(e) === 'npm:context-mode@2.2.17');
    assert.deepEqual(cm, { source: 'npm:context-mode@2.2.17', extensions: [], skills: [] });
    for (const key of ['theme', 'defaultProvider', 'defaultModel', 'customPreference']) {
      assert.deepEqual(settings[key], JSON.parse(initial)[key]);
    }
    // Managed packages are present regardless of context-mode's prior state.
    for (const spec of REQUIRED) assert.ok(sources.includes(spec), `must include ${spec}`);
    assert.ok(!sources.includes('npm:pi-goal-list-loop-audit@0.34.16'), 'retired glla package must be removed');
    assert.ok(!sources.includes('npm:pi-caveman@1.0.8'), 'retired response package must be removed');
    // The user's unrelated package is preserved (assembly merges, never wipes).
    assert.ok(sources.includes('npm:some-user-package@1.0.0'), 'unrelated existing packages must be preserved');
  });

  it('REQ-AGENT-111 / REQ-AGENT-293: loads stock Todo Loop and managed Goal once in both Pi modes', () => {
    for (const mode of ['default', 'advanced']) {
      const settings = runAssembly(JSON.stringify({ packages: [
        { source: 'npm:@narumitw/pi-goal@0.55.1', extensions: [] },
        './local-packages/pi-todo-loop', 'npm:user-addon@1.0.0',
      ] }), 2, false, mode);
      const sources = settings.packages.map(sourceOf);
      assert.deepEqual(sources.filter(source => source.includes('pi-todo-loop')), ['npm:@dumbmice/pi-todo-loop@0.4.2']);
      assert.deepEqual(settings.packages.filter(entry => /^npm:@narumitw\/pi-goal(?:@|$)/.test(sourceOf(entry))),
        ['npm:@narumitw/pi-goal@0.56.0']);
      assert.ok(sources.includes('npm:user-addon@1.0.0'));
    }
  });

  it('is idempotent: re-running over its own output yields the same package set (no duplicates)', () => {
    const once = runAssembly('{}');
    const twice = runAssembly(JSON.stringify(once));
    const dedupe = (s) => [...new Set(s.packages.map(sourceOf))].sort();
    assert.deepEqual(dedupe(twice), dedupe(once));
    assert.equal(twice.packages.length, new Set(twice.packages.map(sourceOf)).size, 'no duplicate package identities');
  });

  it('does not inject context-mode runtime defaults through settings.extensions', () => {
    const once = runAssembly(JSON.stringify({ extensions: ['user-ext.ts'] }), 1, true);
    const twice = runAssembly(JSON.stringify({ extensions: ['user-ext.ts'] }), 2, true);

    assert.deepEqual(runAssembly(JSON.stringify({ extensions: ['user-ext.ts'] })).extensions,
      ['user-ext.ts', '-builtin:mcp'], 'a local-only release retains local Review and disables duplicate native MCP');
    assert.deepEqual(runAssembly(JSON.stringify({ extensions: ['user-ext.ts'] }), 2,
      'curation-local-only').extensions, ['user-ext.ts', '-builtin:mcp'],
    'a restored local-only release removes obsolete managed exclusions in the same session home');
    for (const settings of [once, twice]) {
      assert.equal(settings.extensions[0], 'user-ext.ts');
      assert.equal(settings.extensions.length, 4, 'Review and native MCP exclusions must not accumulate');
      assert.equal(settings.extensions[1], '-builtin:mcp');
      assert.deepEqual(settings.extensions.slice(2).map(entry => entry.split('/').at(-1)),
        ['review-enforcement.ts', 'operator-review-remote.ts']);
      assert.ok(settings.extensions.slice(2).every(entry => entry.startsWith('-/')));
    }
  });

  it('REQ-AGENT-076: overrides advisor guidance as user-invoked only without clearing the selected model', () => {
    const config = runAdvisorGuidanceMerge(JSON.stringify({ modelKey: 'provider/model', effort: 'medium' }));
    assert.equal(config.modelKey, 'provider/model');
    assert.equal(config.effort, 'medium');
    assert.match(config.guidance.promptSnippet, /user-invoked only/i);
    assert.ok(config.guidance.promptGuidelines.some((line) => line.includes('Never call `advisor`, run `/advisor`, or suggest `/advisor` proactively')));
    assert.ok(config.guidance.promptGuidelines.every((line) => !line.includes('before substantive work')));
  });
});

describe('REQ-MEM-035 AC1: stock Hermes package delivery', () => {
  it('REQ-MEM-035: Advanced startup removes the obsolete managed Hermes exclusion without changing user settings', () => {
    let original;
    const settings = runAssembly(agentDir => {
      original = {
        extensions: [`-${join(agentDir, 'extensions/hermes-memory-runtime.ts')}`, 'owner-extension.ts'],
        packages: [{ source: 'npm:pi-hermes-memory@0.0.1', extensions: ['old.ts'] },
          { source: 'npm:owner-package@1.0.0', extensions: ['keep.ts'], skills: [] }],
        defaultProvider: 'owner-provider', defaultModel: 'owner-model', defaultThinkingLevel: 'high',
        theme: 'owner-theme', auth: { owner: { type: 'oauth', access: 'fixture-only' } },
        customPreference: { keep: ['one', 'two'] },
        memoryCapture: { enabled: false, interval: 37 },
        review: { enabled: false, provider: 'owner-review-provider' },
      };
      return JSON.stringify(original);
    }, 1, false, 'advanced');

    assert.deepEqual(settings.extensions, ['owner-extension.ts', '-builtin:mcp']);
    assert.deepEqual(settings.packages.filter(entry => /^npm:pi-hermes-memory(?:@|$)/.test(sourceOf(entry))),
      [{ source: `npm:pi-hermes-memory@${piPackage.dependencies['pi-hermes-memory']}`, extensions: [] }],
      'the native package stays filtered so only the managed foreground adapter loads');
    assert.deepEqual(settings.packages.find(entry => sourceOf(entry) === 'npm:owner-package@1.0.0'), original.packages[1]);
    for (const key of Object.keys(original).filter(key => !['extensions', 'packages'].includes(key))) {
      assert.deepEqual(settings[key], original[key], key);
    }
  });

  it('REQ-MEM-043: never loads the old bridge for a refused Hermes admission', () => {
    for (const disposition of ['legacy', 'deferred']) {
      let adapter;
      const settings = runHeredoc(extractAssembly(), 'settings.json', agentDir => {
        adapter = join(agentDir, 'extensions/hermes-memory-runtime.ts');
        return JSON.stringify({ extensions: ['owner-extension.ts', '/opt/codeflare/pi-web/hermes-legacy-foreground.ts'] });
      }, 2, false, 'advanced', disposition);
      assert.deepEqual(settings.extensions, ['owner-extension.ts', '-builtin:mcp', `-${adapter}`]);
    }
  });

  it('REQ-MEM-035: Advanced Hermes exclusion migration is idempotent across repeated startups', () => {
    const first = runAssembly(agentDir => JSON.stringify({
      extensions: [`-${join(agentDir, 'extensions/hermes-memory-runtime.ts')}`, 'owner-extension.ts'],
      defaultModel: 'owner-model',
    }), 1, false, 'advanced');
    assert.deepEqual(first.extensions, ['owner-extension.ts', '-builtin:mcp']);
    const repeated = runAssembly(JSON.stringify(first), 2, false, 'advanced');
    assert.deepEqual(repeated, first, 'later startups preserve the complete migrated settings');
  });

  it('REQ-MEM-035: default startup preserves the managed Hermes exclusion and user settings', () => {
    let original;
    const settings = runAssembly(agentDir => {
      original = {
        extensions: [`-${join(agentDir, 'extensions/hermes-memory-runtime.ts')}`, 'owner-extension.ts'],
        defaultProvider: 'owner-provider', defaultModel: 'owner-model',
        memoryCapture: { enabled: false }, review: { enabled: false },
      };
      return JSON.stringify(original);
    }, 2, false, 'default');
    assert.deepEqual(settings.extensions, [...original.extensions, '-builtin:mcp']);
    for (const key of ['defaultProvider', 'defaultModel', 'memoryCapture', 'review']) {
      assert.deepEqual(settings[key], original[key], key);
    }
    assert.deepEqual(settings.packages.filter(entry => /^npm:pi-hermes-memory(?:@|$)/.test(sourceOf(entry))),
      [{ source: `npm:pi-hermes-memory@${piPackage.dependencies['pi-hermes-memory']}`, extensions: [] }]);
  });

  it('REQ-MEM-035: Advanced startup removes only the exact managed absolute negative Hermes selector', () => {
    let preserved;
    const settings = runAssembly(agentDir => {
      const managed = join(agentDir, 'extensions/hermes-memory-runtime.ts');
      preserved = [
        managed, `+${managed}`, `!${managed}`,
        '-./extensions/hermes-memory-runtime.ts', '-extensions/hermes-memory-runtime.ts',
        `-${join(agentDir, 'extensions')}/*.ts`, `-${managed}*`, `-${managed}.backup`,
        `-${join(agentDir, 'other/extensions/hermes-memory-runtime.ts')}`,
        `-${join(agentDir, 'extensions')}/../extensions/hermes-memory-runtime.ts`,
        '-/another-agent/extensions/hermes-memory-runtime.ts', 'owner-extension.ts',
      ];
      return JSON.stringify({ extensions: [`-${managed}`, ...preserved, `-${managed}`] });
    }, 2, false, 'advanced');
    assert.deepEqual(settings.extensions, [...preserved, '-builtin:mcp'],
      'positive selectors, relative exclusions, globs, lookalikes and other agent homes remain unchanged');
  });

  it('registers exactly one pinned, adapter-owned Hermes package without changing unrelated settings', () => {
    const version = piPackage.dependencies['pi-hermes-memory'];
    assert.match(version ?? '', /^\d+\.\d+\.\d+$/, 'Hermes must be an exact image dependency');
    const input = { theme: 'personal', packages: ['npm:pi-hermes-memory',
      { source: 'npm:pi-hermes-memory@0.0.1', extensions: ['old.ts'] },
      'npm:personal-extension@1.2.3'] };
    const settings = runAssembly(JSON.stringify(input), 2);
    assert.deepEqual(settings.packages.filter(entry => /^npm:pi-hermes-memory(?:@|$)/.test(sourceOf(entry))),
      [{ source: `npm:pi-hermes-memory@${version}`, extensions: [] }]);
    assert.equal(settings.theme, input.theme);
    assert.ok(settings.packages.includes('npm:personal-extension@1.2.3'));
  });

  it('does not confuse another package with the managed Hermes identity', () => {
    const settings = runAssembly(JSON.stringify({ packages: ['npm:pi-hermes-memory-extra@1.0.0'] }));
    assert.ok(settings.packages.includes('npm:pi-hermes-memory-extra@1.0.0'));
    assert.equal(settings.packages.filter(entry => /^npm:pi-hermes-memory(?:@|$)/.test(sourceOf(entry))).length, 1);
  });
});

// Exact package/version outputs are the managed Smart Compact delivery contract.
// Its provider-neutral configuration is exercised against real settings files in
// src/__tests__/lib/pi-smart-compact-config.test.ts.
describe('REQ-AGENT-222 AC1: managed Smart Compact package assembly', () => {
  it('REQ-AGENT-222 AC1: activate Smart Compact, Session and Memory exactly once', () => {
    const settings = runAssembly('{}');
    assert.deepEqual(settings.packages.filter(entry => /^npm:pi-smart-compact(?:@|$)/.test(sourceOf(entry))),
      ['npm:pi-smart-compact@11.1.0']);
    assert.deepEqual(settings.packages.filter(entry => /^npm:pi-smart-session(?:@|$)/.test(sourceOf(entry))),
      ['npm:pi-smart-session@0.1.1']);
    assert.equal(piPackage.dependencies['pi-smart-session'], '0.1.1');
    assert.deepEqual(settings.packages.filter(entry => /^npm:pi-smart-memory(?:@|$)/.test(sourceOf(entry))),
      ['npm:pi-smart-memory@0.1.1']);
    assert.equal(piPackage.dependencies['pi-smart-memory'], '0.1.1');
    assert.equal(piPackage.dependencies['pi-smart-compact'], '11.1.0', 'the baked package matches the startup pin');
  });

  for (const stale of ['npm:pi-smart-compact', 'npm:pi-smart-compact@9.0.0', 'npm:pi-smart-compact@10.9.0', 'npm:pi-smart-compact@11.0.0',
    { source: 'npm:pi-smart-compact@10.8.1', extensions: [], skills: [] }]) {
    it(`REQ-AGENT-222 AC1: restored ${JSON.stringify(stale)} converges once without changing user settings or similarly named packages`, () => {
      const user = { source: 'npm:user-extension@1.0.0', extensions: ['keep.ts'], userField: true };
      const initial = {
        packages: [stale, 'npm:pi-smart-compact@8.0.0',
          'npm:pi-smart-compact-extra@1.0.0', user],
        theme: 'user-theme', defaultProvider: 'user-provider', defaultModel: 'user-model',
        auth: { 'user-provider': { type: 'oauth', access: 'fixture-only' } },
        smartCompact: { mode: 'fast', autoTrigger: false },
        customPreference: { keep: ['one', 'two'] }, extensions: ['user-extension.ts'],
      };
      const first = runAssembly(JSON.stringify(initial));
      const second = runAssembly(JSON.stringify(first));
      assert.deepEqual(first.packages.filter(entry => /^npm:pi-smart-compact(?:@|$)/.test(sourceOf(entry))),
        ['npm:pi-smart-compact@11.1.0']);
      assert.deepEqual(second, first, 'repeat startup neither duplicates the package nor changes settings');
      assert.deepEqual(first.packages.find(entry => sourceOf(entry) === user.source), user);
      assert.ok(first.packages.includes('npm:pi-smart-compact-extra@1.0.0'));
      for (const key of ['theme', 'defaultProvider', 'defaultModel', 'auth', 'smartCompact', 'customPreference']) {
        assert.deepEqual(first[key], initial[key]);
      }
      assert.deepEqual(first.extensions, ['user-extension.ts', '-builtin:mcp']);
      for (const required of REQUIRED) assert.ok(first.packages.some(entry => sourceOf(entry) === required), required);
    });
  }
});

describe('REQ-AGENT-222 AC1: restored local Smart Compact registration migration', () => {
  for (const shape of ['relative', 'absolute', 'filtered-relative', 'filtered-absolute']) {
    it(`REQ-AGENT-222 AC1: ${shape} legacy registration converges to one managed package before discovery`, () => {
      let original;
      const settings = runAssembly(agentDir => {
        const source = shape.includes('absolute')
          ? join(agentDir, 'packages/pi-smart-compact-10.6.2')
          : './packages/pi-smart-compact-10.6.2';
        original = {
          packages: [shape.startsWith('filtered') ? { source, extensions: ['dist/index.js'] } : source,
            'npm:pi-smart-compact@10.9.0', 'npm:pi-smart-compact-extra@1.0.0',
            './custom/pi-smart-compact-10.6.2', './packages/pi-smart-compact-10.6.2-extra'],
          smartCompact: { mode: 'fast', autoTrigger: false },
          semanticCompact: { futureOption: false }, theme: 'keep-theme',
          customPreference: { keep: true }, extensions: ['user-extension.ts'],
        };
        return JSON.stringify(original);
      });
      expectSingleManagedPackage(settings, original);
      assert.deepEqual(runAssembly(JSON.stringify(settings)), settings);
    });
  }

  function expectSingleManagedPackage(settings, original) {
    const sources = settings.packages.map(sourceOf);
    assert.equal(sources.includes(sourceOf(original.packages[0])), false, 'the duplicate local registration is removed');
    assert.deepEqual(settings.packages.filter(entry => /^npm:pi-smart-compact(?:@|$)/.test(sourceOf(entry))),
      ['npm:pi-smart-compact@11.1.0']);
    for (const source of original.packages.slice(2)) assert.ok(sources.includes(source), source);
    for (const spec of REQUIRED) assert.ok(sources.includes(spec), spec);
    for (const key of ['smartCompact', 'semanticCompact', 'theme', 'customPreference']) {
      assert.deepEqual(settings[key], original[key]);
    }
    assert.deepEqual(settings.extensions, ['user-extension.ts', '-builtin:mcp']);
  }
});

// Exact source/filter and removed-identity outputs are intentional startup
// migration contracts; native UI behavior belongs to upstream and terminal acceptance.
describe('REQ-AGENT-056 / REQ-AGENT-209: Open TUI adoption and managed Usage retirement', () => {
  const expected = { source: `npm:pi-open-tui@${piPackage.dependencies['pi-open-tui']}`, extensions: [] };
  it('REQ-AGENT-221: startup keeps only the Pi header without changing model scope', () => {
    const enabledModels = ['openai/example'];
    assert.equal(runAssembly('{}').quietStartup, 'header');
    const restored = runAssembly(JSON.stringify({ quietStartup: false, enabledModels }));
    assert.equal(restored.quietStartup, 'header');
    assert.deepEqual(restored.enabledModels, enabledModels);
  });

  it('REQ-AGENT-056: fresh startup supplies exactly the reviewed adapter-owned package filter', () => {
    const settings = runAssembly('{}');
    assert.deepEqual(settings.packages.filter(entry => /^npm:pi-open-tui(?:@|$)/.test(sourceOf(entry))), [expected]);
    assert.ok(!settings.packages.some(entry => /^npm:@narumitw\/pi-usage(?:@|$)/.test(sourceOf(entry))));
    assert.match(piPackage.dependencies['pi-open-tui'], /^\d+\.\d+\.\d+$/); // Intentional exact release pin.
    assert.equal(piPackage.dependencies['@narumitw/pi-usage'], undefined);
  });

  for (const stale of ['npm:pi-open-tui', 'npm:pi-open-tui@0.2.0', 'npm:pi-open-tui@0.4.8',
    { source: 'npm:pi-open-tui@0.4.10', extensions: ['extensions/open-tui/index.ts'], skills: [] }]) {
    it(`REQ-AGENT-209 AC1/AC2 / REQ-AGENT-056: restored ${JSON.stringify(stale)} converges without deleting similarly named user packages`, () => {
      const user = { source: 'npm:user-extension@1.0.0', extensions: ['keep.ts'], userField: true };
      const initial = {
        packages: [stale, 'npm:pi-open-tui@0.1.0', 'npm:@narumitw/pi-usage',
          'npm:@narumitw/pi-usage@0.61.1', 'npm:@narumitw/pi-usage@0.60.0',
          { source: 'npm:@narumitw/pi-usage', extensions: [] },
          { source: 'npm:@narumitw/pi-usage@0.61.1', extensions: ['dist/index.ts'] },
          { source: 'npm:@narumitw/pi-usage@0.60.0' },
          'npm:@narumitw/pi-usage-extra@1.0.0', 'npm:pi-open-tui-extra@1.0.0', user],
        defaultModel: 'opaque-user-route', defaultThinkingLevel: 'off',
        customPreference: { keep: ['one', 'two'] }, extensions: ['user-extension.ts'],
      };
      const first = runAssembly(JSON.stringify(initial));
      const second = runAssembly(JSON.stringify(first));
      assert.deepEqual(second, first, 'complete settings migration is idempotent');
      assert.deepEqual(first.packages.filter(entry => /^npm:pi-open-tui(?:@|$)/.test(sourceOf(entry))), [expected]);
      assert.ok(!first.packages.some(entry => /^npm:@narumitw\/pi-usage(?:@|$)/.test(sourceOf(entry))));
      assert.ok(first.packages.includes('npm:@narumitw/pi-usage-extra@1.0.0'));
      assert.ok(first.packages.includes('npm:pi-open-tui-extra@1.0.0'));
      assert.deepEqual(first.packages.find(entry => sourceOf(entry) === user.source), user);
      for (const key of ['defaultModel', 'defaultThinkingLevel', 'customPreference']) assert.deepEqual(first[key], initial[key]);
      assert.deepEqual(first.extensions, ['user-extension.ts', '-builtin:mcp']);
      assert.deepEqual(first.packages.find(entry => /^npm:context-mode@/.test(sourceOf(entry))),
        { source: 'npm:context-mode@2.2.17', extensions: [], skills: [] });
      for (const required of REQUIRED) assert.ok(first.packages.some(entry => sourceOf(entry) === required), required);
    });
  }
});

// Exact package identity and settings preservation are the managed migration contract.
for (const mode of ['default', 'advanced']) {
  describe(`REQ-AGENT-224: managed Fast/Ultrafast startup (${mode})`, () => {
    const expected = 'npm:@calesennett/pi-codex-fast@0.1.16';
    it('REQ-AGENT-224: fresh startup registers the pinned extension once', () => {
      const settings = runAssembly('{}', 2, false, mode);
      assert.deepEqual(settings.packages.filter(entry => sourceOf(entry).startsWith('npm:@calesennett/pi-codex-fast@')), [expected]);
      assert.equal(settings['pi-codex-fast'], undefined, 'startup does not enable a mode for the owner');
    });

    for (const shape of ['relative', 'absolute', 'filtered-relative', 'filtered-absolute']) {
      it(`REQ-AGENT-224: recovery registration converges without changing user state (${shape})`, () => {
        let original;
        let recoveryFile;
        let registrations;
        const custom = ['./custom/pi-codex-fast-0.1.13', './packages/pi-codex-fast-0.1.13-extra', './packages/pi-codex-fast-0.1.16-extra'];
        const settings = runAssembly(agentDir => {
          const recovery = join(agentDir, 'packages/pi-codex-fast-0.1.13');
          mkdirSync(recovery, { recursive: true });
          recoveryFile = join(recovery, 'owner-note.txt');
          writeFileSync(recoveryFile, 'preserve recovery files');
          registrations = ['0.1.13', '0.1.16'].map(version => {
            const path = `packages/pi-codex-fast-${version}`;
            const source = shape.includes('absolute') ? join(agentDir, path) : `./${path}`;
            return shape.startsWith('filtered') ? { source, extensions: [] } : source;
          });
          original = {
            packages: [...registrations, 'npm:@calesennett/pi-codex-fast@0.1.14', expected, ...custom],
            'pi-codex-fast': { mode: 'ultrafast' },
            defaultProvider: 'owner-provider', defaultModel: 'owner-model',
            auth: { owner: { type: 'oauth', access: 'fixture-only' } },
            customPreference: { keep: true }, extensions: ['owner-extension.ts'],
          };
          return JSON.stringify(original);
        }, 2, false, mode);
        try {
          assert.deepEqual(settings.packages.filter(entry => sourceOf(entry).startsWith('npm:@calesennett/pi-codex-fast@')), [expected]);
          for (const registration of registrations) {
            assert.ok(!settings.packages.some(entry => sourceOf(entry) === sourceOf(registration)), sourceOf(registration));
          }
          for (const path of custom) assert.ok(settings.packages.includes(path));
          for (const key of ['pi-codex-fast', 'defaultProvider', 'defaultModel', 'auth', 'customPreference']) assert.deepEqual(settings[key], original[key]);
          assert.deepEqual(settings.extensions, ['owner-extension.ts', '-builtin:mcp']);
          assert.equal(readFileSync(recoveryFile, 'utf8'), 'preserve recovery files');
        } finally { rmSync(dirname(dirname(dirname(recoveryFile))), { recursive: true, force: true }); }
      });
    }
  });
}


it('REQ-AGENT-069 / REQ-AGENT-217: restored managed MCP registrations converge to one replacement owner', () => {
  const custom = { source: 'npm:owner-mcp-tools@1.0.0', extensions: ['keep.ts'], ownerSetting: true };
  const initial = {
    packages: ['npm:pi-mcp-adapter', 'npm:pi-mcp-adapter@7.0.1',
      { source: 'npm:pi-mcp-adapter@5.2.0', extensions: ['index.ts'], skills: [] },
      'npm:pi-mcp-extension@1.0.0', { source: 'npm:pi-mcp-extension@1.12.1', extensions: [] },
      'npm:pi-mcp-adapter-extra@1.0.0', './custom/pi-mcp-adapter', custom],
    extensions: ['builtin:mcp', '+builtin:mcp', '-builtin:mcp', 'owner-mcp-extension.ts'],
    auth: { provider: 'opaque-restored-value' }, customPreference: { keep: true },
  };
  const first = runAssembly(JSON.stringify(initial));
  const second = runAssembly(JSON.stringify(first));
  assert.deepEqual(second, first, 'restored package ownership remains idempotent');
  assert.deepEqual(first.packages.filter(entry => /^npm:pi-mcp-adapter(?:@|$)/.test(sourceOf(entry))),
    [`npm:pi-mcp-adapter@${piPackage.dependencies['pi-mcp-adapter']}`]);
  assert.ok(!first.packages.some(entry => /^npm:pi-mcp-extension(?:@|$)/.test(sourceOf(entry))));
  assert.deepEqual(first.extensions, ['owner-mcp-extension.ts', '-builtin:mcp']);
  assert.ok(first.packages.includes('npm:pi-mcp-adapter-extra@1.0.0'));
  assert.ok(first.packages.includes('./custom/pi-mcp-adapter'));
  assert.deepEqual(first.packages.find(entry => sourceOf(entry) === custom.source), custom);
  assert.deepEqual(first.auth, initial.auth);
  assert.deepEqual(first.customPreference, initial.customPreference);
});

it('REQ-AGENT-281: startup retires the exact bundled Pi Web MCP Manager registration', () => {
  const bundled = '/opt/codeflare/pi-web/node_modules/@jmfederico/pi-web/dist/pi-packages/mcp-manager';
  const custom = { source: './tools/mcp-manager', extensions: ['keep.ts'] };
  for (const registration of [bundled, { source: bundled, extensions: ['index.ts'] }]) {
    const similarPath = `${bundled}@custom`;
    const settings = runAssembly(JSON.stringify({ packages: [registration, custom, similarPath] }), 2);
    assert.ok(!settings.packages.some(entry => sourceOf(entry) === bundled));
    assert.ok(settings.packages.includes(similarPath));
    assert.deepEqual(settings.packages.find(entry => sourceOf(entry) === custom.source), custom);
    assert.deepEqual(settings.packages.map(sourceOf).filter(source => /^npm:pi-mcp-adapter(?:@|$)/.test(source)),
      [`npm:pi-mcp-adapter@${piPackage.dependencies['pi-mcp-adapter']}`]);
  }
});

for (const form of ['absolute', 'relative']) {
  it(`REQ-AGENT-217: startup retires duplicated managed stock runtime aliases (${form})`, () => {
    const settings = runAssembly(directory => {
      const root = form === 'absolute' ? directory + '/' : './';
      return JSON.stringify({ packages: [
        'npm:pi-mcp-extension@1.12.1',
        root + 'local-mcp-runtime/npm/node_modules/pi-mcp-extension',
        { source: root + 'npm/node_modules/pi-mcp-extension/src/index.ts' },
        root + 'npm/node_modules/pi-mcp-adapter',
        'npm:owner-mcp-extension@1.0.0',
      ], extensions: [
        root + 'local-mcp-runtime/npm/node_modules/pi-mcp-extension/src/index.ts',
        '+' + root + 'npm/node_modules/pi-mcp-extension/src/index.ts',
        'owner-extension.ts',
      ], customPreference: true });
    });
    assert.deepEqual(settings.packages.map(sourceOf).filter(source => /pi-mcp-(?:adapter|extension)/.test(source)),
      [`npm:pi-mcp-adapter@${piPackage.dependencies['pi-mcp-adapter']}`]);
    assert.ok(settings.packages.includes('npm:owner-mcp-extension@1.0.0'));
    assert.deepEqual(settings.extensions, ['owner-extension.ts', '-builtin:mcp']);
    assert.equal(settings.customPreference, true);
  });
}
