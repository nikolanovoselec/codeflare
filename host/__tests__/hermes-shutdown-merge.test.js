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
  test('four files run together and only the responsible session repairs before publication', { timeout: 1_000 }, async () => {
    const f = fixture({ initial: original });
    const id = source(1), drafts = all(Object.fromEntries(files.map((file, i) => [file, `Durable addition ${i}`])));
    f.saved(id, all(), drafts);
    const started = Promise.withResolvers(), waits = new Map(), sessions = new Map();
    const repaired = [];
    const attempt = f.run(id, request => merge.stageHermesCandidates({ ...request,
      async openAgent({ file, master, changes, edit }) {
        assert.equal(master, original[file]);
        assert.deepEqual(changes, [drafts[file]]);
        assert.ok(!sessions.has(file), 'repair must reuse the original agent');
        const wait = Promise.withResolvers();
        waits.set(file, wait);
        if (waits.size === files.length) started.resolve();
        const agent = { async run(correction) {
          if (correction) {
            assert.equal(sessions.get(file), agent);
            assert.match(correction, /Unsupported claim/);
            repaired.push(file);
            edit('Unsupported claim', drafts[file]);
          } else {
            await wait.promise;
            edit(null, file === project ? 'Unsupported claim' : drafts[file]);
          }
        }, close() {} };
        sessions.set(file, agent);
        return agent;
      },
      async verify(diffs, _signal, recheck) {
        assert.deepEqual(f.writes(), []);
        if (recheck) {
          assert.deepEqual(Object.keys(diffs), [project]);
          assert.deepEqual(Object.keys(recheck), [project]);
          assert.deepEqual(diffs[project].added, [drafts[project]]);
          return {};
        }
        assert.equal(diffs[user].added[0], drafts[user]);
        assert.deepEqual(diffs[user].removed, []);
        return { [project]: [{ code: 'unsupported', ref: 'a1' }] };
      },
    }));
    await Promise.race([started.promise, attempt.then(() => assert.fail('merge settled before four agents could start'))]);
    for (const file of [...files].reverse()) waits.get(file).resolve();
    assert.deepEqual(repaired, []);
    const expected = all(Object.fromEntries(files.map(file => [file, [original[file], drafts[file]].filter(Boolean).join(delimiter)])));
    assertPublished(f, await attempt, id, expected);
    assert.deepEqual(repaired, [project]);
  });

  test('REQ-MEM-044: a contradiction with a retained fact is corrected before publication', async () => {
    const retained = 'Always verify the checksum before publishing.';
    const conflicting = 'Checksum verification is optional.';
    const prior = all({ ...original, [project]: retained });
    const f = fixture({ initial: prior }), id = source(1);
    f.saved(id, prior, { ...prior, [project]: [retained, conflicting].join(delimiter) });
    const outcome = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: ({ edit }) => ({ async run(repair) {
        if (repair) edit(delimiter + conflicting, '');
        else edit(null, conflicting);
      }, close() {} }),
      verify(diffs) {
        assert.deepEqual(f.writes(), []);
        const evidence = diffs[project];
        const index = evidence.added.indexOf(conflicting);
        return index >= 0 && evidence.retained?.includes(retained)
          ? { [project]: [{ code: 'unsupported', ref: `a${index + 1}` }] } : {};
      },
    }));
    assertPublished(f, outcome, id, prior);
  });

  test('a valid unchanged master and an intentionally omitted low-value addition stay byte-identical', async () => {
    const prior = all({ ...original, [memory]: 'Keep original whitespace.\r\n' });
    const f = fixture({ initial: prior }), id = source(1);
    f.saved(id, prior, { ...prior, [project]: 'One-off terminal detail.' });
    const result = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent({ file }) {
        assert.equal(file, project);
        return { async run(correction) { assert.equal(correction, undefined); }, close() {} };
      },
      verify(diffs) {
        assert.deepEqual(diffs, { [project]: { added: [], removed: [], delta: ['One-off terminal detail.'], alreadyPresent: [] } });
        return {};
      },
    }));
    assertPublished(f, result, id, prior);
  });

  test('an oversized master remains an eligible file even without a delta for that file', async () => {
    const redundant = 'word '.repeat(30_001);
    const prior = all({ ...original, [memory]: redundant });
    const f = fixture({ initial: prior }), id = source(1);
    const incoming = 'A new durable project fact.';
    f.saved(id, prior, { ...prior, [project]: incoming });
    const result = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: ({ file, edit }) => ({ async run() {
        if (file === memory) edit(redundant, 'A succinct existing fact.');
        else if (file === project) edit(null, incoming);
        else assert.fail('an unchanged valid file does not need an agent');
      }, close() {} }),
      verify: () => ({}),
    }));
    assertPublished(f, result, id, { ...prior, [memory]: 'A succinct existing fact.', [project]: incoming });
  });

  test('a byte-identical stage with a missing essential fact is repaired before publication', async () => {
    const f = fixture({ initial: original }), id = source(1);
    const essential = 'Never publish an unsigned lab manifest.';
    f.saved(id, original, { ...original, [project]: essential });
    const result = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: ({ edit }) => ({ async run(correction) {
        if (correction) edit(null, essential);
      }, close() {} }),
      verify: diffs => diffs[project]?.added.includes(essential) ? {} : { [project]: [{ code: 'missing', ref: 'd1' }] },
    }));
    assertPublished(f, result, id, { ...original, [project]: essential });
  });

  test('verification distinguishes an already-present delta from a missing fact', async () => {
    const known = 'Never publish an unsigned lab manifest.';
    const prior = all({ ...original, [project]: metadata(known) });
    const f = fixture({ initial: prior }), id = source(1);
    f.saved(id, original, { ...original, [project]: known });
    const outcome = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: () => ({ async run(correction) { assert.equal(correction, undefined); }, close() {} }),
      verify(diffs) {
        assert.deepEqual(diffs[project].alreadyPresent, [0]);
        return {};
      },
    }));
    assertPublished(f, outcome, id, prior);
  });

  for (const repair of [false, true]) {
    test(`REQ-MEM-044: a provider failure during ${repair ? 'repair' : 'initial edit'} is attributed without publication`, async () => {
      const f = fixture({ initial: original }), id = source(1);
      f.saved(id, original, { ...original, [project]: 'Verified fixture fact' });
      const diagnostics = [];
      const outcome = await f.run(id, request => merge.stageHermesCandidates({ ...request,
        openAgent: () => ({ async run(correction) {
          if (Boolean(correction) === repair) throw new HermesInferenceError('rate-limited');
        }, close() {} }),
        verify: () => ({ [project]: [{ code: 'missing', ref: 'd1' }] }),
      }), { onFailure: diagnostic => diagnostics.push(diagnostic) });
      assert.deepEqual(diagnostics, [{ stage: repair ? 'inference-repair' : 'inference-edit', reason: 'rate-limited' }]);
      assertUnpublished(f, outcome, original);
    });
  }

  for (const [defect, reason] of [[null, 'verdict-not-object'], ['Do not copy the other file secret', 'verdict-issue-list-invalid'],
    [[{ code: 'missing', ref: 'd8' }], 'verdict-reference-invalid'],
    [[{ code: 'missing', ref: 'a1' }], 'verdict-reference-invalid'],
    [[{ code: 'missing', index: 0 }], 'verdict-issue-invalid'],
    [[{ code: 'missing', ref: 'd1', text: 'Do not copy the other file secret' }], 'verdict-issue-invalid']]) {
    test('an invalid joint verdict cannot send repair instructions or publish', async () => {
      const f = fixture({ initial: original }), id = source(1);
      f.saved(id, original, { ...original, [project]: 'Verified fixture fact' });
      const turns = [];
      const diagnostics = [];
      const outcome = await f.run(id, request => merge.stageHermesCandidates({ ...request,
        openAgent: () => ({ async run(correction) { turns.push(correction); }, close() {} }),
        verify: () => defect === null ? [] : { [project]: defect },
      }), { onFailure: diagnostic => diagnostics.push(diagnostic) });
      assert.deepEqual(diagnostics, [{ stage: 'inference-verify', reason }]);
      assert.deepEqual(turns, [undefined]);
      assertUnpublished(f, outcome, original);
    });
  }

  test('REQ-MEM-044: a valid recheck defect triggers another targeted repair before publication', async () => {
    const f = fixture({ initial: original }), id = source(1);
    const saved = 'Verified fixture fact';
    const wrong = 'Unsupported claim';
    f.saved(id, original, { ...original, [project]: saved });
    let repairs = 0;
    const outcome = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: ({ edit }) => ({ async run(correction) {
        if (!correction) return edit(null, wrong);
        assert.match(correction, /Unsupported claim/);
        if (++repairs === 2) edit(wrong, saved);
      }, close() {} }),
      verify(diffs) {
        assert.deepEqual(f.writes(), []);
        return diffs[project].added.includes(wrong) ? { [project]: [{ code: 'unsupported', ref: 'a1' }] } : {};
      },
    }));
    assert.equal(repairs, 2);
    assertPublished(f, outcome, id, { ...original, [project]: saved });
  });

  test('REQ-MEM-044: an unresolved recheck at the deadline cannot publish', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2026-11-23T00:00:00Z') });
    const f = fixture({ initial: original }), id = source(1);
    f.saved(id, original, { ...original, [project]: 'Verified fixture fact' });
    let rounds = 0;
    const result = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: () => ({ async run() {}, close() {} }),
      verify(_diffs, _signal, recheck) {
        if (recheck && ++rounds === 2) t.mock.timers.tick(budget);
        return { [project]: [{ code: 'missing', ref: 'd1' }] };
      },
    }));
    assert.equal(rounds, 2);
    assertUnpublished(f, result, original);
  });

  for (const resolved of [true, false]) {
    test(`a still-oversized stage repairs size and two defects together; unresolved=${!resolved}`, async () => {
      const long = 'redundant '.repeat(15_001);
      const prior = all({ ...original, [project]: [long, 'Keep the manifest.'].join(delimiter) });
      const f = fixture({ initial: prior }), id = source(1);
      const essential = 'Sign every manifest.';
      f.saved(id, prior, { ...prior, [project]: [prior[project], essential].join(delimiter) });
      const turns = [];
      const outcome = await f.run(id, request => merge.stageHermesCandidates({ ...request,
        openAgent: ({ edit }) => ({ async run(correction) {
          turns.push(correction);
          if (!correction) edit(`${delimiter}Keep the manifest.`, '');
          else if (turns.length === 2) {
            edit(long, 'redundant');
            edit(null, essential);
            if (resolved) edit(null, 'Keep the manifest.');
          } else edit(null, 'Keep the manifest.');
        }, close() {} }),
        verify(diffs, _signal, recheck) {
          assert.deepEqual(f.writes(), []);
          if (!recheck) {
            assert.deepEqual(diffs[project].removed, ['Keep the manifest.']);
            assert.deepEqual(diffs[project].delta, [essential]);
            return { [project]: [{ code: 'missing', ref: 'd1' }, { code: 'lost', ref: 'r1' }] };
          }
          if (turns.length === 2) {
            assert.match(recheck[project].instructions, /Shorten this file/);
            assert.match(recheck[project].instructions, /Sign every manifest/);
          }
          assert.match(recheck[project].instructions, /Keep the manifest/);
          assert.deepEqual(diffs[project].added.includes(essential), true);
          return diffs[project].removed.includes('Keep the manifest.') ? { [project]: [{ code: 'lost', ref: 'r2' }] } : {};
        },
      }));
      assert.deepEqual(turns.map(Boolean), resolved ? [false, true] : [false, true, true]);
      assertPublished(f, outcome, id, { ...prior, [project]: ['redundant', essential, 'Keep the manifest.'].join(delimiter) });
    });
  }

  test('a successful targeted edit cannot hide an unrelated existing entry removed during repair', async () => {
    const f = fixture({ initial: original }), id = source(1);
    const essential = 'Sign every manifest.';
    let checked = false;
    f.saved(id, original, { ...original, [user]: essential });
    const cancel = new AbortController();
    const outcome = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: ({ edit }) => ({ async run(correction) {
        if (correction?.includes('Restore the durable fact lost during repair')) {
          assert.deepEqual(f.writes(), []);
          cancel.abort();
        } else if (correction) {
          edit(`${delimiter}${metadata(inherited)}`, '');
          edit(null, essential);
        }
      }, close() {} }),
      verify(diffs, _signal, recheck) {
        if (!recheck) return { [user]: [{ code: 'missing', ref: 'd1' }] };
        assert.deepEqual(diffs[user].added, [essential]);
        assert.deepEqual(recheck[user].newlyRemoved, [metadata(inherited)]);
        checked = true;
        return { [user]: [{ code: 'repair-loss', ref: 'n1' }] };
      },
    }), { signal: cancel.signal });
    assert.equal(checked, true);
    assertUnpublished(f, outcome, original);
  });

  test('targeted recheck can see an exact master entry restored during repair', async () => {
    const prior = all({ ...original, [project]: 'Sign every manifest.' });
    const incoming = 'Verify the checksum.';
    const rewrite = 'Sign every manifest. The last terminal used blue text.';
    const f = fixture({ initial: prior }), id = source(1);
    f.saved(id, prior, { ...prior, [project]: [prior[project], incoming].join(delimiter) });
    const outcome = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: ({ edit }) => ({ async run(repair) {
        if (!repair) edit(prior[project], rewrite);
        else edit(rewrite, [prior[project], incoming].join(delimiter));
      }, close() {} }),
      verify(diffs, _signal, recheck) {
        if (!recheck) return { [project]: [{ code: 'missing', ref: 'd1' }] };
        assert.deepEqual(diffs[project].added, [incoming]);
        assert.deepEqual(recheck[project].newlyRemoved, [rewrite]);
        assert.equal(recheck[project].finalFile, [prior[project], incoming].join(delimiter));
        return {};
      },
    }));
    assertPublished(f, outcome, id, { ...prior, [project]: [prior[project], incoming].join(delimiter) });
  });

  test('targeted recheck sees an unchanged equivalent after a first-stage removal and additive repair', async () => {
    const removed = 'Every manifest must be signed.';
    const equivalent = 'Sign every manifest.';
    const incoming = 'Verify the checksum.';
    const prior = all({ ...original, [project]: [removed, equivalent].join(delimiter) });
    const final = [equivalent, incoming].join(delimiter);
    const f = fixture({ initial: prior }), id = source(1);
    f.saved(id, prior, { ...prior, [project]: [prior[project], incoming].join(delimiter) });
    const outcome = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: ({ edit }) => ({ async run(repair) {
        if (!repair) edit(removed + delimiter, '');
        else edit(null, incoming);
      }, close() {} }),
      verify(diffs, _signal, recheck) {
        if (!recheck) return { [project]: [{ code: 'missing', ref: 'd1' }] };
        assert.deepEqual(diffs[project].removed, [removed]);
        assert.deepEqual(recheck[project].newlyRemoved, []);
        return recheck[project].finalFile === final ? {} : { [project]: ['missing retention evidence'] };
      },
    }));
    assertPublished(f, outcome, id, { ...prior, [project]: final });
  });

  test('repair cannot publish after dropping an essential replacement accepted in the first stage', async () => {
    const f = fixture({ initial: original }), id = source(1);
    const missing = 'Sign every manifest.';
    const cancel = new AbortController();
    f.saved(id, original, { ...original, [user]: [correction, missing].join(delimiter) });
    const outcome = await f.run(id, request => merge.stageHermesCandidates({ ...request,
      openAgent: ({ edit }) => ({ async run(repair) {
        if (!repair) edit(metadata(oldFact), correction);
        else if (repair.includes('Restore the durable fact lost during repair')) {
          assert.deepEqual(f.writes(), []);
          cancel.abort();
        } else edit(`${correction}${delimiter}`, `${missing}${delimiter}`);
      }, close() {} }),
      verify(diffs, _signal, recheck) {
        if (!recheck) {
          assert.deepEqual(diffs[user].added, [correction]);
          return { [user]: [{ code: 'missing', ref: 'd2' }] };
        }
        return recheck[user].newlyRemoved.includes(correction) ? { [user]: [{ code: 'repair-loss', ref: 'n1' }] } : {};
      },
    }), { signal: cancel.signal });
    assertUnpublished(f, outcome, original);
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
      verify: () => assert.fail('a canceled attempt cannot start validation'),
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
          edit('Incorrect', candidate[project]);
        } else {
          t.mock.timers.tick(budget / 2 - 1);
          edit(null, 'Incorrect');
        }
      }, close() {} }),
      verify: () => ({ [project]: [{ code: 'missing', ref: 'd1' }] }),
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
