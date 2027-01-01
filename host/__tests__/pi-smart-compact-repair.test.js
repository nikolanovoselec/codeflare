// Run the locked bundle in an isolated home with synthetic history and no provider I/O.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';

const installed = process.env.SMART_COMPACT_TEST_PACKAGE ?? fileURLToPath(
  new URL('../../preseed/agents/pi/node_modules/pi-smart-compact', import.meta.url));
const deps = process.env.SMART_COMPACT_TEST_DEPS ?? dirname(installed);
const memory = process.env.SMART_COMPACT_TEST_MEMORY ?? join(deps, 'codeflare-smart-memory');
const standalone = join(deps, 'pi-smart-memory');
const session = process.env.SMART_COMPACT_TEST_SESSION ?? join(deps, 'pi-smart-session');
const version = JSON.parse(readFileSync(
  new URL('../../preseed/agents/pi/package.json', import.meta.url), 'utf8')).dependencies['pi-smart-compact'];
const transform = fileURLToPath(new URL('../../scripts/patch-pi-smart-compact-repair.mjs', import.meta.url));
const prepare = (pkg, candidate = version) => spawnSync(process.execPath, [transform, candidate, pkg], { encoding: 'utf8' });

function copyBundle(t) {
  const temp = mkdtempSync(join(tmpdir(), 'smart-compact-fixture-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const pkg = join(temp, 'pi-smart-compact');
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  cpSync(join(installed, 'package.json'), join(pkg, 'package.json'));
  const entry = join(pkg, 'dist/index.js');
  cpSync(join(installed, 'dist/index.js'), entry);
  const legacy = join(temp, 'codeflare-smart-memory');
  mkdirSync(join(legacy, 'dist'), { recursive: true });
  for (const file of ['package.json', 'dist/index.js']) cpSync(join(memory, file), join(legacy, file));
  for (const [name, source] of [['pi-smart-session', session], ['pi-smart-memory', standalone]]) {
    const target = join(temp, name);
    mkdirSync(join(target, 'dist'), { recursive: true });
    for (const file of ['package.json', 'dist/extension.js']) cpSync(join(source, file), join(target, file));
  }
  return { temp, pkg, entry, legacy };
}

test('REQ-OPS-025: Smart Compact rejects incompatible candidates without writing', t => {
  const { temp, pkg, entry, legacy } = copyBundle(t);
  const original = readFileSync(entry, 'utf8');
  const unreviewed = prepare(pkg, '999.0.0');
  assert.notEqual(unreviewed.status, 0);
  assert.match(unreviewed.stderr, /FATAL: Unsupported Smart Compact candidate 999\.0\.0/);
  assert.equal(readFileSync(entry, 'utf8'), original);
  const manifestPath = join(pkg, 'package.json');
  const manifestText = readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestText);
  const originalBytes = readFileSync(entry);
  writeFileSync(join(pkg, 'dist/other.js'), 'export default () => {};\n');
  for (const extensions of [['./dist/other.js'], ['./dist/index.js', './dist/other.js']]) {
    manifest.pi.extensions = extensions;
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const wrongEntry = prepare(pkg);
    assert.notEqual(wrongEntry.status, 0);
    assert.match(wrongEntry.stderr, /FATAL: Smart Compact .* Pi entrypoint/);
    assert.deepEqual(readFileSync(entry), originalBytes);
  }
  writeFileSync(manifestPath, manifestText);
  const drift = `${original}\n// Unreviewed source change\n`;
  writeFileSync(entry, drift);
  const incompatible = prepare(pkg);
  assert.notEqual(incompatible.status, 0);
  assert.match(incompatible.stderr, /FATAL: Smart Compact .* source drift/);
  assert.equal(readFileSync(entry, 'utf8'), drift);
  writeFileSync(entry, originalBytes);
  for (const name of ['pi-smart-session', 'pi-smart-memory']) {
    const manifestPath = join(temp, name, 'package.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    for (const [candidate, diagnostic] of [
      [{ ...manifest, version: '999.0.0' }, `does not match ${name}@`],
      [{ ...manifest, pi: { extensions: [...manifest.pi.extensions, './other.js'] } }, `${name} Pi entrypoint`],
    ]) {
      writeFileSync(manifestPath, JSON.stringify(candidate));
      const rejected = prepare(pkg);
      assert.notEqual(rejected.status, 0, name);
      assert.ok(rejected.stderr.includes(diagnostic), rejected.stderr);
      assert.deepEqual(readFileSync(entry), originalBytes);
    }
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const path = join(temp, name, 'dist/extension.js');
    const bytes = readFileSync(path);
    writeFileSync(path, 'unreviewed');
    const rejected = prepare(pkg);
    assert.notEqual(rejected.status, 0, name);
    assert.match(rejected.stderr, new RegExp(`${name}.*source drift`));
    assert.deepEqual(readFileSync(entry), originalBytes);
    assert.equal(readFileSync(path, 'utf8'), 'unreviewed');
    writeFileSync(path, bytes);
  }
  writeFileSync(join(legacy, 'dist/index.js'), 'unreviewed');
  const rejected = prepare(pkg);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /memory.*source drift/i);
  assert.deepEqual(readFileSync(entry), originalBytes);
});

// Resolve the pinned bundle's private test seams only on a temporary copy.
async function fixture(t, settings = {}) {
  const { temp, pkg, entry, legacy } = copyBundle(t);
  const agent = join(temp, '.pi/agent');
  mkdirSync(agent, { recursive: true });
  for (const [key, value] of Object.entries({ HOME: temp, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', XDG_CACHE_HOME: join(temp, 'cache') })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  writeFileSync(join(agent, 'settings.json'), JSON.stringify({ smartCompact: {
    mode: 'auto', toolLoading: 'lazy', memoryBackend: 'local', contextGraphEnabled: true, requireApproval: false,
    maxLlmCalls: 10, autoTriggerTimeoutMs: 300000, ...settings,
  } }));
  symlinkSync(deps, join(temp, 'node_modules'), 'dir');
  const prepared = prepare(pkg);
  assert.equal(prepared.status, 0, prepared.stderr);
  const path = join(pkg, 'dist/probe.mjs');
  writeFileSync(path, `${readFileSync(entry, 'utf8')}\nexport { ne as loadConfig, em as createServices, Gf as prepareRun,
    ah as resolveCredentials, ih as runBlockEngine, Lc as trackedComplete, Lp as notifySummaryFallback };\n`);
  const compact = await import(pathToFileURL(path).href);
  return { compact, temp, legacy };
}

test('REQ-AGENT-222 AC1: offline Pi loads one owner for each Smart tool on startup and reload', async t => {
  const { temp } = await fixture(t);
  const agentDir = join(temp, '.pi/agent');
  mkdirSync(join(agentDir, 'npm'));
  symlinkSync(temp, join(agentDir, 'npm/node_modules'), 'dir');
  const sdk = await import(pathToFileURL(join(deps, '@earendil-works/pi-coding-agent/dist/index.js')).href);
  const packages = ['pi-smart-compact', 'pi-smart-session', 'pi-smart-memory'].map(name => {
    const manifest = JSON.parse(readFileSync(join(temp, name, 'package.json'), 'utf8'));
    return `npm:${name}@${manifest.version}`;
  });
  const settingsManager = sdk.SettingsManager.inMemory({ packages, cacheWarming: 'off' });
  const loader = new sdk.DefaultResourceLoader({ cwd: temp, agentDir, settingsManager,
    noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
  });
  await loader.reload();
  const sessionManager = sdk.SessionManager.inMemory(temp);
  const { session: runtime } = await sdk.createAgentSession({ cwd: temp, agentDir, settingsManager,
    resourceLoader: loader, sessionManager, noTools: 'builtin' });
  t.after(() => runtime.dispose());
  const failures = [];
  await runtime.bindExtensions({ mode: 'print', onError: error => failures.push(error) });
  // Read a saved anchor through the Session owner. Only Compact can compare its linked Blocks.
  const root = sessionManager.appendMessage({ role: 'user', content: 'Start', timestamp: 1 });
  const block = { v: 1, gen: 1, seq: 1, goal: null, cover: { from: root, to: root }, entries: [] };
  const base = sessionManager.appendCompaction('First summary', root, 1000, { engine: 'block/1', block });
  const anchor = sessionManager.appendCustomMessageEntry('smart-context-anchor', 'First', false, {
    anchor: { name: 'First', summary: 'First summary', targetId: base, synthetic: true },
  });
  for (const phase of ['startup', 'reload']) {
    // Pi releases the preceding generation's event subscriptions before rediscovery.
    if (phase === 'reload') await runtime.reload();
    const { errors, extensions } = loader.getExtensions();
    assert.deepEqual([...errors, ...failures], [], phase);
    for (const name of ['smart_compact', 'smart_tools', 'smart_context', 'smart_navigation', 'smart_recall', 'smart_save_memory']) {
      assert.equal(extensions.filter(extension => extension.tools.has(name)).length, 1, `${phase}: ${name}`);
    }
    const runner = runtime.extensionRunner;
    const invoke = (name, args) => runner.getToolDefinition(name).execute('inspect', args, undefined, undefined, runner.createContext());
    await invoke('smart_tools', { action: 'load', group: 'navigation' });
    const view = await invoke('smart_navigation', { action: 'view', target: 'latest-compaction', include_delta: true });
    const text = view.content[0].text;
    const record = JSON.parse(text.slice(text.indexOf('\n') + 1));
    assert.equal(record.id, anchor);
    assert.equal(record.historical, true);
    assert.equal(record.newer_events_available, phase === 'reload');
    if (phase === 'startup') {
      assert.equal(record.delta, 'unknown');
      sessionManager.appendCompaction('Next summary', root, 1000, { engine: 'block/1', blockBaseEntryId: base,
        block: { ...block, gen: 2, seq: 2, entries: [{ id: 'i1', kind: 'issue', text: 'Follow up',
          status: 'open', origin: 'user', gen: 2, born: 2, ev: [root] }] } });
    } else {
      assert.equal(record.delta.added, 1);
    }
  }
});

const good = JSON.stringify({ goal: { text: 'Prepare the release safely' }, next: ['Verify readiness'], ops: [] });
const invalid = 'not a reducer record';
const codex = { provider: 'openai-codex', api: 'openai-codex-responses', reasoning: true };
const guard = 'Do not publish without approval';

// Feed the real Block engine, route selector, budget guard and provider watchdogs.
// Time advances in the disposable provider only; no auth or network traffic.
async function runner(t, settings) {
  const { compact } = await fixture(t, settings);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const active = { ...codex, id: 'active', contextWindow: 500_000, maxTokens: 32_000 };
  return async function run({ route, mode = 'balanced', automatic = true, skipCompact = false, delays = [],
    outputs = [good], timeoutMs = 300_000, perCallMs, maxCalls, prepareMs = 0, alternate, target = 40_000,
    mapped = false, firstMapMs = 0, stopReason = 'stop', abort = false, routes = [], mapAvailable = true } = {}) {
    const config = compact.loadConfig();
    const model = route ? { ...active, reasoning: false, id: 'fixture/custom', ...route } : active;
    if (route) config.summaryModel = `${model.provider}/${model.id}`;
    if (alternate) config.segmentationModel = 'alternate/mapper';
    const credentialRoutes = new Set();
    const ctx = { model: active, modelRegistry: {
      getAvailable: () => [active, model],
      getApiKeyAndHeaders: async selected => {
        credentialRoutes.add(`${selected.provider}/${selected.id}`);
        if (selected.provider === 'alternate' && !mapAvailable) return { ok: false };
        return { ok: true, apiKey: 'fixture' };
      },
      find: (provider, id) => provider === 'alternate' ? { ...model, provider, id }
        : provider === model.provider && id === model.id ? model : undefined,
    } };
    const { sumModel, segModel } = compact.resolveModels(ctx, undefined, config);
    const controller = new AbortController();
    let index = 0;
    function stream(selected, body, options) {
      const result = async () => {
        const map = !body.systemPrompt?.includes('NOTES') && !JSON.stringify(body.messages).includes('NOTES') && mapped;
        routes.push(`${selected.provider}/${selected.id}`);
        const n = map ? -1 : index++;
        const text = map ? '{"done":["audit complete"]}' : outputs[n] ?? invalid;
        t.mock.timers.tick(map ? firstMapMs : delays[n] ?? 0);
        if (map) firstMapMs = 0;
        if (abort) controller.abort();
        if (options.signal.aborted) throw new Error('Request aborted');
        return { role: 'assistant', content: [{ type: 'text', text }], stopReason: n === 0 ? stopReason : 'stop',
          usage: { input: 100, output: 50, totalTokens: 150 } };
      };
      return { result, async *[Symbol.asyncIterator]() { yield { type: 'done', message: await result() }; } };
    }
    const services = compact.createServices({ modelRuntime: { stream, streamSimple: stream } });
    const messages = Array.from({ length: mapped ? 12 : 2 }, (_, n) => ({ role: 'user', timestamp: 100 + n,
      content: [{ type: 'text', text: n === 0 ? guard : `Task ${n}: ${'release evidence '.repeat(mapped ? 130 : 2)}` }] }));
    const branch = messages.map((message, n) => ({ id: `m${n}`, type: 'message', message }));
    const rc = { services, ctx, config, timeoutMs, maxLlmCalls: maxCalls, mode,
      profile: { fast: 'aggressive', balanced: 'balanced', thorough: 'light' }[mode],
      summaryModel: sumModel, segModel, modelLabel: `${sumModel.provider}/${sumModel.id}`,
      notify: () => {}, flags: { autoTriggered: automatic, skipCompact }, cancellation: { controller, signal: controller.signal } };
    await compact.prepareRun(rc);
    Object.assign(rc, { stage: 'extracted', branch, llmMessages: messages, toCompact: branch,
      currentKeptEntryIds: branch.map(entry => entry.id), prevContext: '', loopOverrides: [],
      continuityScope: { projectId: 'fixture', sessionId: 'test' }, totalTokens: 50_000, runId: 'fixture',
      compactionPlan: { fixedContextTokens: 0, retainedTokens: 1000, summaryBudgetTokens: 3000, targetAfterTokens: target } });
    const scrub = services.scrubber.scrubValue.bind(services.scrubber);
    services.scrubber.scrubValue = value => {
      if (value.messages && prepareMs) { t.mock.timers.tick(prepareMs); prepareMs = 0; }
      return scrub(value);
    };
    try {
      // The pinned runner authorizes the summary first. The Block engine
      // decides whether to request map access, reusing same-route credentials.
      await compact.resolveCredentials(rc, 'summary');
      const result = await compact.runBlockEngine(rc, {
        summaryModel: sumModel, mapModel: segModel, signal: controller.signal,
        maxMaps: Math.max(1, services.budget.remainingCalls() - 1), budgetTokens: 3000,
        batchMaxTokens: mapped ? 1000 : 24000, singlePassMaxTokens: mapped ? 0 : 30000,
        navigationEnabled: true, anchors: [], focus: null, userNote: null,
        allowRung2: async () => services.budget.remainingCalls() >= 1,
        resolveMap: async () => {
          try { await compact.resolveCredentials(rc, 'map'); return true; }
          catch { controller.signal.throwIfAborted(); return false; }
        },
        complete: (selected, body, opts) => compact.trackedComplete(opts.phase, selected, body,
          perCallMs === undefined ? opts : { ...opts, codexWatchdogMs: perCallMs }, services),
      });
      return { ...result.rc.details, summary: result.rc.finalSummary, routes, credentialRoutes, counters: result.counters,
        metrics: services.metrics.snapshot(), remainingCalls: services.budget.remainingCalls(),
        inputTokens: services.budget.inputTokenCount(), outputTokens: services.budget.outputTokenCount() };
    } finally { clearTimeout(rc.cancellation.timeoutId); }
  };
}

test('REQ-AGENT-335: slow Block reduction and repair across providers and custom models', async t => {
  const run = await runner(t);
  for (const route of [codex, { provider: 'anthropic', api: 'anthropic-messages' },
    { provider: 'google', api: 'google-generative-ai' },
    { provider: 'private', api: 'openai-completions', baseUrl: 'https://fixture.invalid' },
    { provider: 'gateway', api: 'openai-codex-responses', baseUrl: 'https://fixture.invalid' }]) {
    const direct = await run({ route, delays: [149_999] });
    assert.equal(direct.engineRung, 1, route.provider);
    assert.match(direct.summary, /Verify readiness/);
    const repaired = await run({ route, outputs: [invalid, good], delays: [130_000, 130_000] });
    assert.equal(repaired.engineRung, 2);
    assert.equal(repaired.summarySource, 'llm');
    assert.deepEqual(repaired.routes, Array(2).fill(`${route.provider}/fixture/custom`));
  }
});

test('REQ-AGENT-335 AC2: honor stored limits on automatic and manual reductions and maps', async t => {
  await t.test('manual and map defaults remain provider-derived', async sub => {
    const run = await runner(sub);
    assert.equal((await run({ automatic: false, delays: [110_000] })).summarySource, 'fallback');
    assert.equal((await run({ mapped: true, firstMapMs: 110_000 })).counters.mapFallbacks, 1);
  });
  await t.test('a shorter limit bounds each reducer', async sub => {
    const run = await runner(sub, { codexMaxCallMs: 30_000 });
    for (const automatic of [true, false]) {
      assert.equal((await run({ automatic, delays: [30_001] })).summarySource, 'fallback');
      assert.equal((await run({ automatic, delays: [29_999] })).summarySource, 'llm');
    }
  });
  await t.test('a longer limit lets manual summaries finish', async sub => {
    const run = await runner(sub, { codexMaxCallMs: 120_000 });
    assert.equal((await run({ automatic: false, delays: [110_000] })).summarySource, 'llm');
  });
  await t.test('maps honor the stored limit instead of either reducer default', async sub => {
    const run = await runner(sub, { codexMaxCallMs: 120_000 });
    assert.equal((await run({ mapped: true, firstMapMs: 110_000 })).counters.mapFallbacks, 0);
    assert.equal((await run({ mapped: true, firstMapMs: 120_001 })).counters.mapFallbacks, 1);
  });
});

test('REQ-AGENT-335 AC2: per-call limits override shorter and longer stored timeouts', async t => {
  const run = await runner(t, { codexMaxCallMs: 60_000 });
  // Both limits fit within the run budget, even with the automatic fallback reserve.
  for (const perCallMs of [30_000, 120_000]) {
    for (const automatic of [true, false]) {
      assert.equal((await run({ automatic, perCallMs, delays: [perCallMs - 1] })).summarySource, 'llm');
      assert.equal((await run({ automatic, perCallMs, delays: [perCallMs + 1] })).summarySource, 'fallback');
    }
    assert.equal((await run({ mapped: true, perCallMs, firstMapMs: perCallMs - 1 })).counters.mapFallbacks, 0);
    assert.equal((await run({ mapped: true, perCallMs, firstMapMs: perCallMs + 1 })).counters.mapFallbacks, 1);
  }
});

test('REQ-AGENT-335 AC4: reserve fallback time after preparation and charge only dispatched calls', async t => {
  const run = await runner(t);
  assert.equal((await run({ delays: [150_001] })).summarySource, 'fallback');
  assert.equal((await run({ timeoutMs: 40_000, prepareMs: 29_900, delays: [99] })).engineRung, 1);
  const dispatched = await run({ timeoutMs: 40_000, prepareMs: 29_900, delays: [101], maxCalls: 1 });
  assert.equal(dispatched.summarySource, 'fallback');
  assert.equal(dispatched.remainingCalls, 0);
  assert.deepEqual(dispatched.metrics.map(call => call.success), [false]);
  for (const prepareMs of [30_000, 30_001]) {
    const late = await run({ timeoutMs: 40_000, prepareMs, maxCalls: 1 });
    assert.deepEqual(late.routes, []);
    assert.equal(late.summarySource, 'fallback');
    assert.equal(late.llmCalls, 0);
    assert.deepEqual(late.metrics, []);
    assert.equal(late.remainingCalls, 1);
    assert.equal(late.inputTokens, 0);
    assert.equal(late.outputTokens, 0);
  }
  const lateRepair = await run({ timeoutMs: 40_000, outputs: [invalid, good], delays: [29_900, 101] });
  assert.equal(lateRepair.summarySource, 'fallback');
});

test('REQ-AGENT-335: repair only rejected drafts with spare capacity and preserve alternative routes', async t => {
  const run = await runner(t);
  for (const mode of ['fast', 'balanced']) {
    const outputs = [invalid, good];
    const repaired = await run({ mode, outputs });
    assert.equal(repaired.engineRung, 2);
    assert.deepEqual(repaired.credentialRoutes, new Set(['openai-codex/active']));
    assert.equal((await run({ mode, stopReason: 'length', outputs: [good, good] })).engineRung, 2);
    assert.equal((await run({ mode, outputs: [invalid, invalid, good] })).engineRung, 3);
    assert.equal((await run({ mode, outputs, maxCalls: 1 })).engineRung, 3);
    assert.equal((await run({ mode, outputs, automatic: false })).engineRung, 3);
    assert.equal((await run({ mode, outputs, skipCompact: true })).engineRung, 3);
    const alternate = await run({ mode, outputs, alternate: true });
    assert.deepEqual(alternate.routes, ['openai-codex/active', 'alternate/mapper']);
    assert.deepEqual(alternate.credentialRoutes, new Set(alternate.routes));
    assert.equal(alternate.summarySource, 'llm');
    const routes = [];
    await assert.rejects(run({ mode, outputs, abort: true, routes }), { name: 'AbortError' });
    assert.deepEqual(routes, ['openai-codex/active']);
  }
});

test('REQ-AGENT-335 AC3: respect map credentials and never stack repairs on the alternate route', async t => {
  const run = await runner(t);
  const direct = await run({ alternate: true, mapAvailable: false });
  assert.equal(direct.engineRung, 1);
  assert.deepEqual(direct.credentialRoutes, new Set(['openai-codex/active']));

  const options = { mode: 'thorough', alternate: true, outputs: [invalid, invalid, good] };
  const denied = await run({ ...options, mapAvailable: false });
  assert.deepEqual(denied.credentialRoutes, new Set(['openai-codex/active', 'alternate/mapper']));
  assert.deepEqual(denied.routes, ['openai-codex/active']);
  assert.equal(denied.summarySource, 'fallback');
  const alternate = await run(options);
  assert.deepEqual(alternate.routes, ['openai-codex/active', 'alternate/mapper']);
  assert.equal(alternate.summarySource, 'fallback');
  const timeout = await run({ mode: 'thorough', delays: [150_001] });
  assert.deepEqual(timeout.routes, ['openai-codex/active']);
  assert.equal(timeout.summarySource, 'fallback');
});

test('REQ-AGENT-222 AC5: Thorough preserves maps and bounds same-model recovery', async t => {
  const run = await runner(t);
  const recovered = await run({ mode: 'thorough', outputs: [invalid, invalid, good] });
  assert.equal(recovered.engineRung, 2);
  assert.equal(recovered.counters.parseFailures, 2);
  assert.equal((await run({ mode: 'thorough', outputs: [invalid, invalid, invalid, good] })).engineRung, 3);
  const mapped = await run({ mapped: true, mode: 'thorough', delays: [149_999] });
  assert.equal(mapped.summarySource, 'llm');
  assert.match(mapped.summary, /Verify readiness/);
  const full = await run({ mapped: true, mode: 'thorough', outputs: [invalid, good] });
  assert.equal(full.counters.mapCalls, 3);
  assert.equal(full.counters.mapFallbacks, 0);
  assert.equal(full.engineRung, 3);
  assert.equal(full.llmCalls, 4);
  assert.equal(full.routes.length, 4);
});

test('REQ-AGENT-222 AC6: carry user evidence through fallback and reject insufficient savings', async t => {
  const run = await runner(t);
  const fallback = await run({ outputs: [invalid] });
  assert.equal(fallback.summarySource, 'fallback');
  assert.match(fallback.summary, /Do not publish without approval/);
  assert.doesNotMatch(fallback.summary, /not a reducer record/);
  await assert.rejects(run({ outputs: [invalid], target: 1 }), { name: 'YieldGateError' });
});

test('REQ-AGENT-222 AC7: notifier warns with simulated consecutive applied fallback history', async t => {
  const { compact } = await fixture(t);
  const receipts = [];
  const pi = { appendEntry: (_kind, receipt) => receipts.push(receipt) };
  const details = { summarySource: 'fallback', model: 'private/fixture', generationFallbacks: ['reducer output invalid'] };
  compact.notifySummaryFallback(pi, { hasUI: true }, 'fixture', details, []);
  compact.notifySummaryFallback(pi, { hasUI: true }, 'fixture', details, []);
  assert.deepEqual(receipts.map(r => r.level), ['info', 'warning']);
  assert.match(receipts[1].text, /2 summaries in a row fell back.*reducer output invalid/);
});

test('REQ-AGENT-336: retain local project memory and session navigation without a second compactor', async t => {
  const { compact, temp, legacy } = await fixture(t);
  const { configureSmartCompact } = await import('../../preseed/agents/pi/extensions/00-smart-compact-config.ts');
  assert.ok(configureSmartCompact(join(temp, '.pi/agent'), true));
  const prior = join(temp, 'prior-tools.mjs');
  writeFileSync(prior, `${readFileSync(join(legacy, 'dist/index.js'), 'utf8')}\nexport { registerContextTools };`);
  const tools = new Map(), commands = new Set(), listeners = new Map();
  const issues = [];
  let active;
  const pi = {
    events: { on: (key, fn) => { listeners.set(key, [...(listeners.get(key) ?? []), fn]); return () => {}; },
      emit: (key, data) => listeners.get(key)?.forEach(fn => fn(data)) },
    registerTool(tool) { assert.ok(!tools.has(tool.name), tool.name); tools.set(tool.name, tool); },
    registerCommand(name) { assert.ok(!commands.has(name)); commands.add(name); },
    getActiveTools: () => active ?? [...tools.keys()], setActiveTools: names => { active = names; },
    getAllTools: () => [...tools.values()],
    on() {},
    registerMessageRenderer() {}, registerShortcut() {}, registerFlag() {},
  };
  pi.events.on('smart-compact.issue', issue => issues.push(issue.message));
  const entries = [{ id: 'm1', type: 'custom_message', customType: 'smart-context-anchor',
    details: { anchor: { name: 'Previous checkpoint', summary: 'Work in progress', targetId: 'm1' } } }];
  for (const name of ['first', 'second']) mkdirSync(join(temp, name));
  const ctx = { hasUI: false, cwd: join(temp, 'first'), sessionManager: {
    getSessionId: () => 'saved', getBranch: () => entries, getEntries: () => entries,
  } };
  const invoke = (name, args, context = ctx) => tools.get(name).execute('test', args, undefined, undefined, context);
  (await import(pathToFileURL(prior).href)).registerContextTools(pi);
  const save = await invoke('smart_save_memory', { kind: 'decision', content: 'Keep the marigold index local' });
  assert.match(save.content[0].text, /local:/);
  tools.clear();
  compact.default(pi);
  assert.ok(!tools.has('smart_recall') && !tools.has('smart_save_memory'));
  for (const name of ['pi-smart-session', 'pi-smart-memory']) {
    (await import(pathToFileURL(join(temp, name, 'dist/extension.js')).href)).default(pi);
  }
  assert.ok(commands.has('smart-compact'));
  for (const name of ['smart_navigation', 'smart_context', 'smart_tools', 'smart_save_memory', 'smart_recall']) assert.ok(tools.has(name), name);
  assert.ok(commands.has('smart-session'));
  const config = compact.loadConfig();
  assert.equal(config.memoryBackend, 'local');
  assert.equal(config.memoryConfigError, undefined);
  await invoke('smart_tools', { action: 'unload', group: 'memory' });
  assert.ok(!active.includes('smart_recall'));
  await invoke('smart_tools', { action: 'load', group: 'memory' });
  await invoke('smart_tools', { action: 'load', group: 'navigation' });
  assert.match((await invoke('smart_navigation', { action: 'view' })).content[0].text, /Previous checkpoint/);
  const checkpoint = await invoke('smart_navigation', { action: 'view', target: 'm1' });
  assert.match(checkpoint.content[0].text, /Work in progress/);
  assert.deepEqual(issues, [], 'all three extensions accept the managed local memory profile');
  const recall = { query: 'marigold' };
  assert.match((await invoke('smart_recall', recall)).content[0].text, /marigold index local/);
  assert.doesNotMatch((await invoke('smart_recall', recall, { ...ctx, cwd: join(temp, 'second') })).content[0].text, /marigold index local/);
  assert.match((await invoke('smart_save_memory', { kind: 'decision', content: 'Keep the jasmine record' })).content[0].text, /local:/);
  assert.match((await invoke('smart_recall', { query: 'jasmine' })).content[0].text, /jasmine record/);

  const request = {};
  pi.events.emit('smart-compact.extensions.v1', request);
  const { memory: store } = request.links;
  const handoff = store.recall(ctx);
  assert.match(await handoff('marigold'), /marigold index local/);
  assert.equal((await store.readiness(config)).ready, true);
  assert.match(store.destination(config).dbPath, /context-graph\.sqlite$/);
  const path = join(temp, '.pi/agent/settings.json');
  const original = readFileSync(path, 'utf8');
  const settings = JSON.parse(original);
  for (const backend of ['hindsigth', 'hindsight', 'mnemopi', null]) {
    settings.smartCompact.memoryBackend = backend;
    writeFileSync(path, backend === null ? '{' : JSON.stringify(settings));
    const paused = compact.loadConfig();
    assert.ok(paused.memoryConfigError);
    assert.equal((await store.readiness(paused)).ready, false);
    assert.match((await invoke('smart_recall', recall)).content[0].text, /not read.*settings/);
    assert.match(await handoff('marigold'), /not read.*settings/);
    for (const operation of [{ kind: 'decision', content: 'Unwanted hyacinth' }, { status: 'resolved', ref: save.details.ref }]) {
      assert.match((await invoke('smart_save_memory', operation)).content[0].text, /not changed.*settings/);
    }
  }
  settings.smartCompact.memoryBackend = 'local';
  settings.smartCompact.contextGraphEnabled = false;
  writeFileSync(path, JSON.stringify(settings));
  assert.match(await handoff('marigold'), /disabled/);
  assert.match((await invoke('smart_save_memory', { kind: 'decision', content: 'Unwanted hyacinth' })).content[0].text, /disabled/);
  writeFileSync(path, original);
  assert.match(await handoff('marigold'), /marigold index local/);
  assert.doesNotMatch((await invoke('smart_recall', { query: 'hyacinth' })).content[0].text, /Unwanted hyacinth/);
  assert.match((await invoke('smart_save_memory', { status: 'resolved', ref: save.details.ref })).content[0].text, /Resolved local/);
  assert.doesNotMatch(await handoff('marigold'), /marigold index local/);
  symlinkSync(temp, join(temp, 'home-alias'), 'dir');
  const home = { ...ctx, cwd: join(temp, 'home-alias') };
  assert.match((await invoke('smart_save_memory', { kind: 'decision', content: 'Not a project' }, home)).content[0].text, /project directory/);
  assert.match((await invoke('smart_recall', recall, home)).content[0].text, /project directory/);
});
