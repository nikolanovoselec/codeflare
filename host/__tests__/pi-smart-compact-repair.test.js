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

test('REQ-OPS-025: Smart Compact rejects unreviewed candidates and source drift without writing', t => {
  const { pkg, entry } = copyBundle(t);
  const original = readFileSync(entry, 'utf8');
  const unreviewed = prepare(pkg, '999.0.0');
  assert.notEqual(unreviewed.status, 0);
  assert.match(unreviewed.stderr, /FATAL: Unsupported Smart Compact candidate 999\.0\.0/);
  assert.equal(readFileSync(entry, 'utf8'), original);
  const drift = `${original}\n// Unreviewed source change\n`;
  writeFileSync(entry, drift);
  const incompatible = prepare(pkg);
  assert.notEqual(incompatible.status, 0);
  assert.match(incompatible.stderr, /FATAL: Smart Compact .* source drift/);
  assert.equal(readFileSync(entry, 'utf8'), drift);
});

test('REQ-AGENT-222: automatic Smart Compact protects synthesis and up to two repair calls', async t => {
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
  const symbols = 'summarizeConversation, verifyAndPatch, assembleFallback, makeTokenEstimator, createServices, resolveCallBudget, BudgetGuard, PROFILES';
  writeFileSync(path, `${code}\nexport {${symbols}};\n`);
  const { summarizeConversation, verifyAndPatch, assembleFallback, makeTokenEstimator,
    createServices, resolveCallBudget, BudgetGuard, PROFILES } = await import(pathToFileURL(path).href);
  assert.equal(resolveCallBudget(10, 'thorough', undefined, true), 4);
  const model = { provider: 'openai-codex', id: 'gpt-6.2-sol', api: 'openai-codex-responses', contextWindow: 500_000, maxTokens: 32_000 };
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
  async function run(name, draft, repairs, { size = 8, singlePass = false, automatic = true, truncateFirstBatch = false } = {}) {
    const messages = Array.from({ length: size }, (_, index) => ({ role: 'user', timestamp: 100 + index,
      content: [{ type: 'text', text: `fixture-msg-${index} ${texts[index % texts.length]} ${'history '.repeat(60)}` }] }));
    const facts = { ...extraction, messageCount: size, topics: messages.map((_, index) => ({
      startIndex: index, endIndex: index, primaryFile: null, type: 'implementation', errorDensity: 0,
    })) };
    const covered = new Set();
    const notices = [];
    let exploration = 0, repair = 0, batch = 0;
    const budget = new BudgetGuard(resolveCallBudget(10, 'thorough', undefined, automatic), 300_000, undefined, 300_000, 80_000);
    const services = createServices({ budget, llm: { complete: async (_model, body) => {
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
    } } });
    const rc = { _prepared: true, _windowed: true, _recovered: true, _tiered: true, _extracted: true,
      config: { zeroCallEnabled: false, maxLlmCalls: 10 }, profile: 'light', profileCfg: { ...PROFILES.light, minChunkTokens: 1, batchMaxTokens: 400 },
      mode: 'thorough', requestedMode: 'thorough', flags: { autoTriggered: automatic, skipCompact: false },
      ctx: { cwd: temp, hasUI: false }, cancellation: { signal: new AbortController().signal }, services,
      estimator: makeTokenEstimator(model.provider, model.id, services.tokenCalibration),
      notify: message => notices.push(message), vlog: () => {},
      phaseTimings: [], llmMessages: messages, currentKeptEntryIds: messages.map((_, i) => `message-${i}`),
      extraction: facts, verificationContinuity: null, convText: messages.map(m => m.content[0].text).join('\n'),
      convTokens: singlePass ? 10_000 : 50_000, prevContext: '', projectCtx: '', sessionId: name,
      summaryModel: model, segModel: model, verifyModel: model, modelLabel: `${model.provider}/${model.id}`,
      summaryAuth: { apiKey: 'fixture-only' }, segAuth: { apiKey: 'fixture-only' }, verifyAuth: { apiKey: 'fixture-only' },
      providerCaps: { maxOutputTokens: 32_000, concurrencyLimit: 1, singlePassTokenMultiplier: 1 } };
    const summarized = await summarizeConversation(rc);
    const verified = await verifyAndPatch(summarized);
    const result = { repairs: services.metrics.snapshot().filter(m => m.phase === 'patch').length,
      calls: budget.callCount(), covered: covered.size, floor: verified.verificationProvenance.qualityFloorUsed };
    assert.equal(verified.verified, true);
    assert.equal(notices.some(message => /quality floor replaced/i.test(message)), result.floor);
    if (automatic) assert.ok(result.calls <= 4);
    assert.ok(verified.finalSummary.includes(constraint));
    assert.ok(!verified.finalSummary.includes('Publish now; approval is unnecessary'));
    return result;
  }
  const retry = await run('second-repair-succeeds', inadequate, [inadequate, good]);
  assert.deepEqual(retry, { repairs: 2, calls: 4, covered: 8, floor: false });
  const valid = await run('already-valid', good, []);
  assert.deepEqual(valid, { repairs: 0, calls: 2, covered: 8, floor: false });
  assert.equal((await run('first-repair-succeeds', inadequate, [good])).repairs, 1);
  assert.deepEqual(await run('inadequate-repairs', inadequate, [inadequate, inadequate]),
    { repairs: 2, calls: 4, covered: 8, floor: true });
  assert.deepEqual(await run('two-batches', inadequate, [good], { size: 18 }),
    { repairs: 1, calls: 4, covered: 18, floor: false });
  assert.deepEqual(await run('three-batches', inadequate, [good], { size: 33 }),
    { repairs: 0, calls: 4, covered: 33, floor: true });
  assert.deepEqual(await run('no-retry-before-pending-batches', inadequate, [good], { size: 33, truncateFirstBatch: true }),
    { repairs: 0, calls: 4, covered: 33, floor: true });
  assert.deepEqual(await run('no-retry-instead-of-repair', inadequate, [inadequate, good], { truncateFirstBatch: true }),
    { repairs: 2, calls: 4, covered: 8, floor: false });
  assert.deepEqual(await run('single-pass', inadequate, [inadequate, good], { singlePass: true }),
    { repairs: 2, calls: 3, covered: 0, floor: false });
  assert.deepEqual(await run('manual', inadequate, [inadequate, good], { singlePass: true, automatic: false }),
    { repairs: 1, calls: 2, covered: 0, floor: true });
});
