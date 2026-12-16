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
const version = process.env.SMART_COMPACT_TEST_VERSION ?? JSON.parse(readFileSync(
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
  return { temp, pkg, entry };
}

test('REQ-OPS-025: Smart Compact rejects incompatible candidates without writing', t => {
  const { pkg, entry } = copyBundle(t);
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
});

async function createFixture(t, customModel) {
  const { temp, pkg, entry } = copyBundle(t);
  const prepared = prepare(pkg);
  assert.equal(prepared.status, 0, prepared.stderr);
  // Use only fake auth and a fake LLM. No live Pi settings, transcript, cache,
  // or package are changed. Expose functions on a temporary copy for this probe.
  for (const [key, value] of Object.entries({ HOME: temp, XDG_CACHE_HOME: join(temp, 'cache'),
    PI_CODING_AGENT_DIR: join(temp, 'agent') })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  symlinkSync(deps, join(temp, 'node_modules'), 'dir');
  const path = join(pkg, 'dist/index.mjs');
  const code = readFileSync(entry, 'utf8');
  const symbols = 'createModelRuntimeLlmClient, summarizeConversation, verifyAndPatch, assembleFallback, makeTokenEstimator, createServices, resolveCallBudget, resolveOutputBudget, BudgetGuard, MODE_POLICIES, PROFILES, notifySummaryFallback, summarySourceOf, previewMergedContinuity';
  writeFileSync(path, `${code}\nexport {${symbols}};\n`);
  const { createModelRuntimeLlmClient, summarizeConversation, verifyAndPatch, assembleFallback, makeTokenEstimator,
    createServices, resolveModels, resolveCallBudget, resolveOutputBudget, BudgetGuard, MODE_POLICIES, PROFILES,
    notifySummaryFallback, summarySourceOf, previewMergedContinuity } = await import(pathToFileURL(path).href);
  assert.equal(resolveCallBudget(10, 'thorough', undefined, true), 4);
  const active = { provider: 'openai-codex', id: 'fixture-active', api: 'openai-codex-responses',
    reasoning: true, contextWindow: 500_000, maxTokens: 32_000 };
  const model = customModel ? { ...active, id: 'fixture/custom', ...customModel } : active;
  const ctx = { cwd: temp, hasUI: false, model: active, modelRegistry: {
    getAvailable: () => [{ ...model, id: 'fixture-registry-default' }, model],
    find: (provider, id) => provider === model.provider && id === model.id ? model : undefined,
  } };
  const config = { zeroCallEnabled: false, maxLlmCalls: 10, summaryModel: customModel ? `${model.provider}/${model.id}` : null,
    segmentationModel: null, verificationModel: null };
  const { sumModel, segModel, verifyModel } = resolveModels(ctx, undefined, config);
  const constraint = 'Do not publish without explicit approval';
  const goal = 'Prepare the release safely';
  const texts = [goal, constraint, 'Read documentation only', 'Preserve the previous decision',
    'Review the acceptance criteria', 'Wait for the approval', 'Keep the earlier checks unchanged', 'Verify the readiness report'];
  const extraction = { modifiedFiles: [], readFiles: [], deletedFiles: [], errors: [], decisions: [],
    constraints: [{ text: constraint, origin: 'human', category: 'prohibition', confidence: 1, index: 1 }],
    topics: [], timeline: [], mainGoal: goal, lastUserMessages: [goal], lastErrors: [], messageCount: 0 };
  const good = assembleFallback([], extraction);
  const inadequate = good.replace(constraint, 'Publish now; approval is unnecessary');
  assert.notEqual(good, inadequate);
  const response = (content) => ({ role: 'assistant', content: typeof content === 'string' ? [{ type: 'text', text: content }] : content,
    stopReason: 'stop', usage: { input: 100, output: 50, totalTokens: 150 } });
  async function run(name, draft, repairs, {
    size = 8, batchMaxTokens = 400, singlePass = false, automatic = true, truncateFirstBatch = false,
    mode = 'thorough', delays, codexWatchdogMs = 0, timeoutMs = 300_000, separateVerifier = false,
    maxCalls = config.maxLlmCalls, constraints = extraction.constraints, previousState = null,
  } = {}) {
    const messages = Array.from({ length: size }, (_, index) => ({ role: 'user', timestamp: 100 + index,
      content: [{ type: 'text', text: `fixture-msg-${index} ${texts[index % texts.length]} ${'history '.repeat(60)}` }] }));
    const facts = { ...extraction, constraints, messageCount: size, topics: messages.map((_, index) => ({
      startIndex: index, endIndex: index, primaryFile: null, type: 'implementation', errorDensity: 0,
    })) };
    const covered = new Set();
    const providerRoutes = [];
    let exploration = 0, repair = 0, batch = 0;
    const calls = resolveCallBudget(maxCalls, mode, undefined, automatic);
    const budget = new BudgetGuard(calls, timeoutMs, undefined, MODE_POLICIES[mode].maxInputTokens,
      resolveOutputBudget(mode, calls, [sumModel, segModel, verifyModel]));
    function complete(route, body) {
      providerRoutes.push(`${route.provider}/${route.id}`);
      const prompt = JSON.stringify(body.messages);
      if (body.tools?.length) {
        return ++exploration === 1
          ? response([{ type: 'toolCall', id: 'synthetic-tool', name: 'get_message_range', arguments: { start: 0, end: 1 } }])
          : response(JSON.stringify({ boundaries: [{ afterIndex: 2, topic: 'Readiness', confidence: 1 }], mainGoal: goal }));
      }
      if (prompt.includes('Correct every verification finding below')) return response(repairs[repair++] ?? inadequate);
      const chunks = [...prompt.matchAll(/--- CHUNK (\d+):/g)].map(m => m[1]);
      if (chunks.length) {
        for (const [, id] of prompt.matchAll(/fixture-msg-(\d+)/g)) covered.add(Number(id));
        if (++batch === 1 && truncateFirstBatch) return { ...response('truncated'), stopReason: 'length' };
        return response(chunks.map(id => `### CHUNK ${id}: Section\n**Priority**: normal\n**Summary**: Attempted release preparation\n**Decisions**: None\n**Modified**: None\n**Deleted**: None\n**Read**: None`).join('\n\n'));
      }
      return response(draft);
    }
    // Exercise both upstream watchdogs with synthetic time and no network.
    function stream(route, body, options) {
      const result = async () => {
        const message = complete(route, body);
        t.mock.timers.tick(delays[budget.callCount() - 1] ?? 0);
        if (options.signal.aborted) throw new Error('Request aborted');
        return message;
      };
      return { result, async *[Symbol.asyncIterator]() { yield { type: 'done', message: await result() }; } };
    }
    const llm = delays ? createModelRuntimeLlmClient({ stream, streamSimple: stream }) : { complete };
    const services = createServices({ budget, llm, codexWatchdogMs });
    const profile = MODE_POLICIES[mode].profile;
    const rc = { _prepared: true, _windowed: true, _recovered: true, _tiered: true, _extracted: true,
      config, profile, profileCfg: { ...PROFILES[profile], minChunkTokens: 1, batchMaxTokens },
      mode, requestedMode: mode, flags: { autoTriggered: automatic, skipCompact: false },
      ctx, cancellation: { signal: new AbortController().signal }, services,
      estimator: makeTokenEstimator(sumModel.provider, sumModel.id, services.tokenCalibration),
      notify: () => {}, vlog: () => {},
      phaseTimings: [], llmMessages: messages, currentKeptEntryIds: messages.map((_, i) => `message-${i}`),
      extraction: facts, verificationContinuity: previousState && previewMergedContinuity(facts, previousState, []),
      convText: messages.map(m => m.content[0].text).join('\n'),
      convTokens: singlePass ? 10_000 : 50_000, prevContext: '', projectCtx: '', sessionId: name,
      summaryModel: sumModel, segModel, verifyModel: separateVerifier ? { ...verifyModel, id: 'other' } : verifyModel, modelLabel: `${sumModel.provider}/${sumModel.id}`,
      summaryAuth: { apiKey: 'fixture-only' }, segAuth: { apiKey: 'fixture-only' }, verifyAuth: { apiKey: 'fixture-only' },
      providerCaps: { maxOutputTokens: 32_000, concurrencyLimit: 1, singlePassTokenMultiplier: 1 } };
    const summarized = await summarizeConversation(rc);
    const verified = await verifyAndPatch(summarized);
    if (!automatic && !singlePass && mode === 'thorough') assert.ok(exploration > 0, 'manual batch runs still explore');
    const result = { repairs: services.metrics.snapshot().filter(m => m.phase === 'patch').length,
      calls: budget.callCount(), covered: covered.size, floor: verified.verificationProvenance.qualityFloorUsed };
    assert.equal(verified.verified, true);
    assert.deepEqual([...new Set(providerRoutes)], [`${model.provider}/${model.id}`]);
    if (automatic) assert.ok(result.calls <= 4);
    assert.ok(verified.finalSummary.includes(constraint));
    assert.ok(!verified.finalSummary.includes('Publish now; approval is unnecessary'));
    const details = { summarySource: summarySourceOf({ method: verified.methodForMetrics, qualityFloorUsed: result.floor }),
      provenance: verified.verificationProvenance, model: verified.modelLabel };
    return { result, details };
  }
  return { run, good, inadequate, notifySummaryFallback };
}

test('REQ-AGENT-222: automatic Smart Compact protects synthesis and up to two repair calls', async t => {
  const { run, good, inadequate } = await createFixture(t);
  const outcome = async (...args) => (await run(...args)).result;
  const retry = await outcome('second-repair-succeeds', inadequate, [inadequate, good]);
  assert.deepEqual(retry, { repairs: 2, calls: 4, covered: 8, floor: false });
  const valid = await outcome('already-valid', good, []);
  assert.deepEqual(valid, { repairs: 0, calls: 2, covered: 8, floor: false });
  assert.equal((await outcome('first-repair-succeeds', inadequate, [good])).repairs, 1);
  assert.deepEqual(await outcome('two-batches', inadequate, [good], { size: 18 }),
    { repairs: 1, calls: 4, covered: 18, floor: false });
  assert.deepEqual(await outcome('three-batches', inadequate, [good], { size: 33 }),
    { repairs: 0, calls: 4, covered: 33, floor: true });
  assert.deepEqual(await outcome('no-retry-before-pending-batches', inadequate, [good], { size: 33, truncateFirstBatch: true }),
    { repairs: 0, calls: 4, covered: 33, floor: true });
  assert.deepEqual(await outcome('no-retry-instead-of-repair', inadequate, [inadequate, good], { truncateFirstBatch: true }),
    { repairs: 2, calls: 4, covered: 8, floor: false });
  assert.deepEqual(await outcome('single-pass', inadequate, [inadequate, good], { singlePass: true }),
    { repairs: 2, calls: 3, covered: 0, floor: false });
  assert.deepEqual(await outcome('manual', inadequate, [inadequate, good], { singlePass: true, automatic: false }),
    { repairs: 1, calls: 2, covered: 0, floor: true });
  assert.deepEqual(await outcome('manual-batches', inadequate, [good], {
    size: 18, batchMaxTokens: 1_000, automatic: false, maxCalls: 7,
  }), { repairs: 1, calls: 7, covered: 18, floor: false });
});

test('REQ-AGENT-335: automatic Codex assembly and repair can finish after 90 seconds', async t => {
  const { run, good, inadequate } = await createFixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const slow = await run('slow-assembly', good, [], { delays: [25_000, 110_000] });
  assert.equal(slow.details.summarySource, 'llm');
  const single = await run('slow-single-pass', good, [], { singlePass: true, delays: [149_999] });
  assert.equal(single.details.summarySource, 'llm');
  const repaired = await run('slow-repair', inadequate, [good], { delays: [25_000, 60_000, 105_000] });
  assert.equal(repaired.details.summarySource, 'llm');
  assert.equal(repaired.details.provenance.llmPatched, true);
});

test('REQ-AGENT-335: automatic Fast uses only spare capacity and still verifies repairs', async t => {
  const { run, good, inadequate } = await createFixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const fast = { mode: 'fast', batchMaxTokens: 24_000 };
  const patchedLocally = await run('fast-omission', good.replace('Do not publish without explicit approval', ''), [], fast);
  assert.equal(patchedLocally.details.summarySource, 'llm');
  assert.equal(patchedLocally.result.repairs, 0);
  const repaired = await run('fast-repair', inadequate, [good], { ...fast, delays: [25_000, 75_000, 105_000] });
  assert.equal(repaired.details.summarySource, 'llm');
  assert.equal(repaired.details.provenance.llmPatched, true);
  const separate = await run('fast-separate', inadequate, [good], { ...fast, separateVerifier: true });
  assert.equal(separate.details.summarySource, 'fallback');
  const failed = await run('fast-invalid', inadequate, [inadequate, good], fast);
  assert.equal(failed.details.summarySource, 'fallback');
  assert.equal(failed.result.repairs, 1);
  const full = await run('fast-full', inadequate, [good], { ...fast, maxCalls: 2 });
  assert.equal(full.result.covered, 8);
  assert.equal(full.details.summarySource, 'fallback');
  const slowManual = await run('slow-manual', good, [], { ...fast, automatic: false, delays: [25_000, 110_000] });
  assert.equal(slowManual.details.summarySource, 'fallback');
  const manual = await run('fast-manual', inadequate, [good], { ...fast, automatic: false });
  assert.equal(manual.details.summarySource, 'fallback');
});

test('REQ-AGENT-335: bound final calls by explicit limits and remaining run time', async t => {
  const { run, good, inadequate } = await createFixture(t);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  for (const [name, options] of [
    ['explicit-limit', { codexWatchdogMs: 30_000, delays: [1000, 31_000] }],
    ['auto-limit', { delays: [1000, 150_001] }],
    ['short-run', { timeoutMs: 100_000, delays: [25_000, 70_000] }],
  ]) {
    assert.equal((await run(name, good, [], options)).details.summarySource, 'fallback');
  }
  const noTime = await run('no-time-for-assembly', good, [], { timeoutMs: 40_000, delays: [30_000, 0] });
  assert.equal(noTime.details.summarySource, 'fallback');
  assert.equal(noTime.result.calls, 1);
  const late = await run('late-repair', inadequate, [good], { timeoutMs: 100_000, delays: [25_000, 60_000, 10_000] });
  assert.equal(late.details.summarySource, 'fallback');
  assert.equal(late.result.floor, true);
});

test('REQ-AGENT-335: recover slow drafts and repairs on configured providers and custom models', async t => {
  for (const route of [
    { provider: 'anthropic', api: 'anthropic-messages' },
    { provider: 'google', api: 'google-generative-ai' },
    { provider: 'private', api: 'openai-completions', baseUrl: 'https://fixture.invalid', reasoning: false },
    { provider: 'gateway', api: 'openai-codex-responses', baseUrl: 'https://fixture.invalid' },
  ]) {
    await t.test(route.provider, async subtest => {
      const { run, good, inadequate } = await createFixture(subtest, route);
      subtest.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
      for (const mode of ['fast', 'balanced']) {
        const options = { mode, batchMaxTokens: 24_000, delays: [5000, 130_000, 130_000] };
        const repaired = await run(mode, inadequate, [good], options);
        assert.equal(repaired.details.summarySource, 'llm');
        assert.equal(repaired.details.provenance.llmPatched, true);
        const limited = await run(mode + '-limited', good, [], { ...options, codexWatchdogMs: 60_000 });
        assert.equal(limited.details.summarySource, 'fallback');
      }
    });
  }
});

test('REQ-AGENT-222 AC6: returns only a verified deterministic fallback', async t => {
  const { run, inadequate } = await createFixture(t);
  const accepted = await run('verified-floor', inadequate, [inadequate, inadequate]);
  assert.deepEqual(accepted.result, { repairs: 2, calls: 4, covered: 8, floor: true });

  // Conflicting evidence from the pinned upstream verification fixture.
  const draft = '## Goal\nRelease\n## Constraints & Preferences\n- undecided\n## Progress\n- working\n## Critical Context\n- none';
  await assert.rejects(run('rejected-floor', draft, [draft, draft], {
    constraints: [{ index: 1, text: 'Must publish stable now', category: 'requirement', confidence: 1 }],
    previousState: {
      goal: null, decisions: [], constraints: [
        { id: 'c1', text: 'Do not publish stable', category: 'prohibition', confidence: 1 },
      ],
      modifiedFiles: [], readFiles: [], deletedFiles: [], unresolvedErrors: [], resolvedErrors: [],
      openLoops: [], topics: [], nextActions: [], criticalContext: [], sessionType: 'implementation',
    },
  }), { name: 'VerificationGateError', stage: 'post-synthesis' });
});

test('REQ-AGENT-222 AC7: notifier warns with simulated consecutive applied fallback history', async t => {
  const { run, inadequate, notifySummaryFallback } = await createFixture(t);
  const firstFallback = await run('inadequate-repairs', inadequate, [inadequate, inadequate]);
  const secondFallback = await run('still-inadequate', inadequate, [inadequate, inadequate]);
  assert.deepEqual(firstFallback.result, { repairs: 2, calls: 4, covered: 8, floor: true });
  assert.deepEqual(secondFallback.result, firstFallback.result);
  const notices = [];
  const sink = { hasUI: true, ui: { notify: (message, type) => notices.push({ message, type }) } };
  notifySummaryFallback(sink, 'fixture-applied', firstFallback.details, []);
  assert.deepEqual(notices.map(n => n.type), ['info']);
  notifySummaryFallback(sink, 'fixture-fresh', secondFallback.details, [{ status: 'success', ...firstFallback.details }]);
  assert.deepEqual(notices.map(n => n.type), ['info', 'warning']);
  assert.match(notices[1].message, /2 summaries in a row fell back.*quality floor/i);
});
