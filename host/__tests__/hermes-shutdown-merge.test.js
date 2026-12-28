import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import * as merge from '../src/hermes-shutdown-merge.ts';
const { runHermesShutdownMerge } = merge;
import { HermesInferenceError, runHermesShutdownInference } from '../src/hermes-shutdown-inference.ts';

const files = ['global/USER.md', 'global/MEMORY.md', 'global/failures.md', 'Projects/workspace/MEMORY.md'];
const [user, memory, failures, project] = files;
const delimiter = '\n§\n';
const budget = 20 * 60_000;
const metadata = (text, last = '2026-11-23') => `${text} <!-- created=2026-11-01, last=${last} -->`;
const all = (overrides = {}) => Object.fromEntries(files.map(file => [file, overrides[file] ?? '']));
const bytes = stores => Object.fromEntries(Object.entries(stores).map(([file, body]) => [file, Buffer.from(body)]));
const text = stores => Object.fromEntries(Object.entries(stores).map(([file, body]) => [file, Buffer.from(body).toString('utf8')]));
const source = n => ({ owner: 'fixture-bucket', sessionId: `hermes${n}fixture`, generation: 7,
  intent: `stop-${n}`, snapshotId: `saved-${n}` });

function fixture({ initial = all(), before, after } = {}) {
  const snapshots = new Map(), events = [];
  let masters = bytes(initial);
  const saved = (id, baseline, working) => snapshots.set(id.snapshotId, {
    id, baseline: baseline === null ? null : bytes(baseline), files: bytes(working),
  });
  const observe = event => { events.push(event); before?.(event); };
  const storage = {
    async loadSnapshot(id) {
      const snapshot = snapshots.get(id.snapshotId);
      if (!snapshot || !isDeepStrictEqual(id, snapshot.id)) throw new Error('no confirmed save for this source');
      return { baseline: snapshot.baseline && bytes(snapshot.baseline), files: bytes(snapshot.files) };
    },
    async readMaster(file) {
      const event = { op: 'read', file };
      observe(event);
      return after?.(event) ?? Buffer.from(masters[file]);
    },
    async writeMaster(file, body) {
      const event = { op: 'write', file };
      observe(event);
      masters[file] = Buffer.from(body);
      after?.(event);
    },
  };
  const visibleFiles = () => text(masters);
  const writes = () => events.filter(({ op }) => op === 'write');
  function run(id, infer, options = {}) {
    return runHermesShutdownMerge({ source: id, deadline: Date.now() + budget,
      signal: new AbortController().signal, storage, infer, ...options });
  }
  return { saved, run, visibleFiles, writes, events, install: stores => { masters = bytes(stores); } };
}

test('REQ-MEM-044: inference diagnostics classify failures without publishing masters', async () => {
  for (const [reason, error] of [
    ['failed', new Error('private test content')],
    ['rate-limited', new HermesInferenceError('rate-limited')],
  ]) {
    const f = fixture();
    const id = source(99);
    f.saved(id, all(), all({ [user]: 'A new fact' }));
    const diagnostics = [];
    const result = await f.run(id, () => { throw error; }, {
      onFailure: diagnostic => diagnostics.push(diagnostic),
    });
    assert.deepEqual(result, { status: 'pending' });
    assert.deepEqual(diagnostics, [{ stage: 'inference', reason }]);
    assert.deepEqual(f.writes(), []);
  }
});

const canary = work => () => bytes(work);
function assertPublished(f, result, id, expected) {
  assert.equal(result.status, 'merged');
  assert.deepEqual(f.visibleFiles(), expected);
  assert.deepEqual(result.receipt?.source, id, 'receipt must authorize only this exact saved snapshot');
}
function assertUnpublished(f, result, previous) {
  assert.notEqual(result.status, 'merged');
  assert.equal(result.receipt, undefined);
  assert.deepEqual(f.visibleFiles(), previous);
  assert.deepEqual(f.writes(), [], 'no master writes before validated output');
}

const inherited = 'Keep the calibration checksum.';
const oldFact = 'Report distances in miles.\nRetain the raw measurements.';
const correction = 'Report distances in kilometres.\nRetain the raw measurements.';
const original = all({ [user]: [metadata(oldFact), metadata(inherited)].join(delimiter), [memory]: 'Old lab notes.' });

// AC1: these callbacks observe only the synthetic model request, not private diff calls.
describe('REQ-MEM-044 AC1: whole-entry deltas', () => {
  test('REQ-MEM-044: three stops use fresh masters and carry whole additions and corrections without deleting absent facts', async () => {
    const f = fixture({ initial: original });
    const lab = 'Run the calibration first.\nStore two calibration readings.';
    const lesson = 'Do not reuse failed calibration data.';
    const projectFact = 'Use the lab manifest for fixture paths.';
    const first = all({ ...original, [user]: [metadata(correction), metadata(inherited)].join(delimiter), [failures]: lesson });
    const second = all({ ...first, [memory]: [original[memory], lab].join(delimiter) });
    const third = all({ ...second, [project]: projectFact });
    const cases = [
      { working: all({ ...original, [user]: metadata(correction), [failures]: [lesson, lesson].join(delimiter) }),
        expectedDeltas: { [user]: [correction], [failures]: [lesson] }, masters: original, output: first },
      { working: all({ ...original, [memory]: [metadata(original[memory]), lab].join(delimiter) }),
        expectedDeltas: { [memory]: [lab] }, masters: first, output: second },
      { working: all({ ...original, [project]: projectFact }),
        expectedDeltas: { [project]: [projectFact] }, masters: second, output: third },
    ];
    for (const [index, { working, expectedDeltas, masters, output }] of cases.entries()) {
      const id = source(index + 1);
      f.saved(id, original, working);
      let request;
      const result = await f.run(id, input => { request = input; return bytes(output); });
      assert.deepEqual(request?.masters, masters, 'every queue head uses the latest fixed masters, not its original baseline');
      assert.deepEqual(Object.fromEntries(Object.entries(request?.changes ?? {}).filter(([, entries]) => entries.length)),
        expectedDeltas, 'pass complete materially new entries once, never inherited or missing entries');
      assertPublished(f, result, id, output);
    }
    assert.equal(f.writes().length, 12);
  });

  test('REQ-MEM-044: literal metadata examples and failure project scope survive the saved delta', async () => {
    const f = fixture();
    const id = source(1);
    const fact = 'Preserve <!-- created=example --> and the following instructions.';
    const scoped = scope => `Check units. <!-- created=2026-12-01, last=2026-12-02, project64=${scope} -->`;
    f.saved(id, all({ [memory]: metadata('Preserve'), [failures]: scoped('b2xk') }),
      all({ [memory]: metadata(fact), [failures]: scoped('bmV3') }));
    let delta;
    await f.run(id, ({ changes }) => { delta = changes; return bytes(all()); });
    assert.deepEqual(delta[memory], [fact]);
    assert.deepEqual(delta[failures], ['Check units. <!-- project64=bmV3 -->']);
  });

  test('REQ-MEM-044: a trailing literal comment alone is a material change, not a timestamp update', async () => {
    for (const fields of ['created=example, last=example', 'created=2026-02-30, last=2026-03-01', 'created=2026-01-01, last=example']) {
      const f = fixture();
      const id = source(1);
      const fact = `Example syntax: <!-- ${fields} -->`;
      const saved = all({ [memory]: fact });
      f.saved(id, all({ [memory]: 'Example syntax:' }), saved);
      let delta;
      const result = await f.run(id, ({ changes }) => { delta = changes; return bytes(saved); });
      assert.deepEqual(delta?.[memory], [fact]);
      assertPublished(f, result, id, saved);
    }
  });

  test('REQ-MEM-044: timestamp-only changes and removals alone skip inference and do not advance the masters', async () => {
    const f = fixture({ initial: original });
    let inferred = false;
    const id = source(1);
    f.saved(id, original, all({ ...original, [user]: metadata(oldFact, '2026-11-24') }));
    const result = await f.run(id, () => { inferred = true; return bytes(all()); });
    assert.equal(result.status, 'skipped');
    assert.equal(inferred, false);
    assertUnpublished(f, result, original);
  });

  test('REQ-MEM-044: no authorized model permits a verified no-op but not publication of additions', async () => {
    const f = fixture({ initial: original });
    let dispatched = false;
    const infer = ({ signal }) => runHermesShutdownInference({
      agentDir: '/unused', input: 'synthetic memory delta', allowPersonalPiProviders: false, signal,
      send: async () => { dispatched = true; return new Response(null, { status: 500 }); },
    });
    const unchanged = source(1), changed = source(2);
    f.saved(unchanged, original, original);
    f.saved(changed, original, all({ ...original, [failures]: 'A new fact.' }));
    assert.equal((await f.run(unchanged, infer)).status, 'skipped');
    const pending = await f.run(changed, infer);
    assert.equal(pending.status, 'pending');
    assertUnpublished(f, pending, original);
    assert.equal(dispatched, false);
  });

  test('REQ-MEM-044: an old store without a trustworthy baseline is preserved, not marked merged', async () => {
    const f = fixture({ initial: original });
    const id = source(1);
    f.saved(id, null, all({ [user]: 'A pre-baseline session fact.' }));
    let inferred = false;
    const result = await f.run(id, () => { inferred = true; return bytes(all()); });
    assert.equal(inferred, false);
    assertUnpublished(f, result, original);
  });
});

describe('REQ-MEM-044: staged file agents', () => {
  test('REQ-MEM-044: only the agent that produced malformed Markdown repairs it before publication', { timeout: 1_000 }, async () => {
    const f = fixture({ initial: original }), id = source(1);
    const drafts = all(Object.fromEntries(files.map((file, i) => [file, `Durable addition ${i}`])));
    const malformed = 'bad\n§\n§\nentry';
    f.saved(id, all(), drafts);
    const started = Promise.withResolvers(), waits = new Map(), repaired = [];
    const result = f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent({ file, master, changes, edit }) {
        assert.equal(master, original[file]);
        assert.deepEqual(changes, [drafts[file]]);
        assert.ok(!waits.has(file));
        const wait = Promise.withResolvers();
        waits.set(file, wait);
        if (waits.size === files.length) started.resolve();
        return { async run(correction) {
          if (correction) {
            assert.match(correction, /Invalid Hermes entry boundary/);
            assert.deepEqual(f.writes(), []);
            repaired.push(file);
            edit(malformed, drafts[file]);
          } else {
            await wait.promise;
            edit(null, file === project ? malformed : drafts[file]);
          }
        }, close() {} };
      },
    }));
    await Promise.race([started.promise, result.then(() => assert.fail('agents did not start concurrently'))]);
    for (const wait of waits.values()) wait.resolve();
    assertPublished(f, await result, id,
      all(Object.fromEntries(files.map(file => [file, [original[file], drafts[file]].filter(Boolean).join(delimiter)]))));
    assert.deepEqual(repaired, [project]);
  });

  test('REQ-MEM-044: an oversized file can be shortened across multiple repairs', async () => {
    const long = 'a'.repeat(160_000);
    const shorter = 'a'.repeat(155_000);
    const prior = all({ ...original, [project]: long });
    const f = fixture({ initial: prior }), id = source(1);
    f.saved(id, prior, { ...prior, [memory]: 'New fact' });
    let repairs = 0;
    const result = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: ({ file, edit }) => ({ async run(correction) {
        if (file === memory) {
          assert.equal(correction, undefined);
          edit(null, 'New fact');
          return;
        }
        if (!correction) return;
        assert.match(correction, /maximum size/);
        assert.deepEqual(f.writes(), []);
        if (++repairs === 1) edit(long, shorter);
        else edit(shorter, 'Shortened memory');
      }, close() {} }),
    }));
    assert.equal(repairs, 2);
    assertPublished(f, result, id, { ...prior, [project]: 'Shortened memory', [memory]: [prior[memory], 'New fact'].filter(Boolean).join(delimiter) });
  });

  test('REQ-MEM-044: structurally valid output may omit saved details without a repair', async () => {
    const f = fixture({ initial: original }), id = source(1);
    f.saved(id, original, { ...original, [project]: 'A one-off terminal detail' });
    const result = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: () => ({ async run(correction) { assert.equal(correction, undefined); }, close() {} }),
    }));
    assertPublished(f, result, id, original);
  });

  test('REQ-MEM-044: a repair inference failure leaves masters untouched', async () => {
    const f = fixture({ initial: original }), id = source(1);
    f.saved(id, original, { ...original, [project]: 'New fact' });
    const diagnostics = [];
    const result = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: ({ edit }) => ({ async run(correction) {
        if (correction) throw new HermesInferenceError('rate-limited');
        edit(null, 'bad\0entry');
      }, close() {} }),
    }), { onFailure: diagnostic => diagnostics.push(diagnostic) });
    assert.deepEqual(diagnostics, [{ stage: 'inference-repair', reason: 'rate-limited' }]);
    assertUnpublished(f, result, original);
  });

  test('cancellation during an agent turn revokes edits and prevents publication', { timeout: 1_000 }, async () => {
    const f = fixture({ initial: original }), id = source(1);
    const cancel = new AbortController(), started = Promise.withResolvers();
    f.saved(id, original, { ...original, [project]: 'Verified fixture fact' });
    const attempt = f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: ({ signal, edit }) => ({ async run() {
        const stopped = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        started.resolve(edit);
        await stopped;
      }, close() {} }),
    }), { signal: cancel.signal });
    const edit = await Promise.race([started.promise, attempt.then(() => assert.fail('merge settled before an agent could start'))]);
    cancel.abort();
    assert.throws(() => edit(null, 'Late output'));
    assertUnpublished(f, await attempt, original);
  });
});

describe('REQ-MEM-044 AC2: validated fixed master transfer', () => {
  test('accepts the exact file limit and verifies all four fixed masters before granting a receipt', async () => {
    const id = source(1), f = fixture({ initial: original });
    const working = all({ ...original, [project]: 'Use the lab manifest.' });
    f.saved(id, original, working);
    const atLimit = '🧪'.repeat(75_000);
    const output = { ...working, [project]: atLimit };
    const result = await f.run(id, canary(output));
    assertPublished(f, result, id, output);
    assert.deepEqual(f.writes().map(event => event.file), files);
    const lastWrite = f.events.lastIndexOf(f.writes().at(-1));
    assert.deepEqual(f.events.slice(lastWrite + 1).map(e => e.file), files);
  });

  for (const invalid of [Buffer.from([0x61, 0xc3, 0x28]), `first${delimiter}${delimiter}last`]) {
    test('invalid Markdown is rejected before any master write', async () => {
      const id = source(1), f = fixture({ initial: original });
      f.saved(id, original, all({ ...original, [project]: 'New fact.' }));
      assertUnpublished(f, await f.run(id, canary({ ...original, [project]: invalid })), original);
    });
  }

  for (const fault of ['partial upload', 'corrupted readback', 'lost acknowledgement']) {
    test(`REQ-MEM-044: ${fault} never authorizes a merged receipt`, async () => {
      let writes = 0;
      const f = fixture({ initial: original, before: e => {
        if (e.op === 'write' && ++writes === 2 && fault === 'partial upload') throw new Error('write failed');
      }, after: e => {
        if (e.op === 'write' && writes === 1 && fault === 'lost acknowledgement') throw new Error('response lost');
        if (writes === 4 && e.op === 'read' && e.file === project && fault === 'corrupted readback') return Buffer.from('wrong');
      } });
      const id = source(1), output = all({ ...original, [user]: 'New preference.', [project]: 'New fact.' });
      f.saved(id, original, output);
      assert.deepEqual(await f.run(id, canary(output)), { status: 'pending' });
      assert.equal(f.visibleFiles()[user], output[user], 'an accepted write is not rolled back');
      assert.equal(f.writes().length, fault === 'partial upload' ? 2 : fault === 'lost acknowledgement' ? 1 : 4);
    });
  }
});

describe('REQ-MEM-044 AC3: fixed deadline and cancellation', () => {
  test('REQ-MEM-044: input loading, inference, and repair share the original 20-minute budget', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2026-11-23T00:00:00Z') });
    const deadline = Date.now() + budget;
    const f = fixture({ initial: original, before: e => {
      if (e.op === 'read' && e.file === user) t.mock.timers.tick(budget / 2);
    } });
    const id = source(1), candidate = all({ ...original, [project]: 'Use the lab manifest.' });
    f.saved(id, original, candidate);
    let repairStartedAt;
    const result = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: ({ edit }) => ({ async run(correction) {
        if (correction) {
          repairStartedAt = Date.now();
          t.mock.timers.tick(1);
          edit('Incorrect\0', candidate[project]);
        } else {
          t.mock.timers.tick(budget / 2 - 1);
          edit(null, 'Incorrect\0');
        }
      }, close() {} }),
    }), { deadline });
    assert.equal(repairStartedAt, deadline - 1);
    assertUnpublished(f, result, original);
  });

  for (const reason of ['expiry', 'Kill']) {
    test(`REQ-MEM-044: ${reason} during upload fences further writes and grants no receipt`, async t => {
      t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2026-11-23T00:00:00Z') });
      const controller = new AbortController();
      const f = fixture({ initial: original, after: e => {
        if (e.op === 'write' && e.file === user) {
          if (reason === 'Kill') controller.abort();
          else t.mock.timers.tick(budget);
        }
      } });
      const id = source(1), candidate = all({ ...original, [user]: 'New preference.', [project]: 'New fact.' });
      f.saved(id, original, candidate);
      assert.deepEqual(await f.run(id, canary(candidate), { signal: controller.signal }), { status: 'pending' });
      assert.deepEqual(f.writes().map(e => e.file), [user]);
      assert.equal(f.visibleFiles()[user], candidate[user]);
    });
  }

  test('REQ-MEM-044: Kill aborts in-flight inference without waiting for a candidate or writing masters', { timeout: 1_000 }, async () => {
    const controller = new AbortController();
    const f = fixture({ initial: original });
    const id = source(1), candidate = all({ ...original, [project]: 'New fact.' });
    f.saved(id, original, candidate);
    const started = Promise.withResolvers(), model = Promise.withResolvers();
    const attempt = f.run(id, ({ signal }) => { started.resolve(signal); return model.promise; }, { signal: controller.signal });
    const signal = await started.promise;
    controller.abort();
    try {
      assertUnpublished(f, await attempt, original);
      assert.equal(signal.aborted, true);
    } finally { model.resolve(bytes(candidate)); }
  });

  // The retry test covers the worker in AC4; startup/terminal fencing and reseed in AC5 belong to integration.
  test('REQ-MEM-044: a headless worker retry uses the same saved change and current masters after an earlier failure', async () => {
    let unavailable = true;
    const f = fixture({ initial: original, before: e => {
      if (unavailable && e.op === 'write') throw new Error('R2 temporarily unavailable');
    } });
    const id = source(1), working = all({ ...original, [project]: 'Use the lab manifest.' });
    f.saved(id, original, working);
    assert.deepEqual(await f.run(id, canary(working)), { status: 'pending' });
    assert.deepEqual(f.visibleFiles(), original);
    unavailable = false;
    const newer = all({ ...original, [failures]: 'A different session recorded this lesson.' });
    f.install(newer);
    const output = all({ ...newer, [project]: working[project] });
    let modelInput;
    const retry = await f.run(id, input => { modelInput = input; return bytes(output); });
    assert.deepEqual(modelInput?.changes[project], [working[project]]);
    assert.deepEqual(modelInput?.masters, newer);
    assertPublished(f, retry, id, output);

    for (const mismatch of [{ generation: id.generation + 1 }, { intent: 'new-stop' }, { snapshotId: 'different-save' }]) {
      let inferredFromStale = false;
      const stale = await f.run({ ...id, ...mismatch }, () => { inferredFromStale = true; return bytes(all()); });
      assert.equal(inferredFromStale, false, 'a mismatched save must not be passed to inference');
      assert.notEqual(stale.status, 'merged');
      assert.equal(stale.receipt, undefined, 'the earlier receipt does not settle a different save, generation, or intent');
    }
    assert.deepEqual(f.visibleFiles(), output);
    assert.equal(f.writes().length, 5);
  });
});
