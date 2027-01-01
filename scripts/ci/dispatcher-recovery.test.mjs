import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recoveryProbe } from '../../src/__tests__/operators/fixtures/recovery-probe.mjs';

for (const failure of ['journal.lookup', 'model.input']) {
  test(`REQ-OPERATOR-229: identify ${failure} even when the final marker is missing`, async () => {
    const events = [];
    const { step, settlement } = recoveryProbe('tool', 'resume', event => events.push(event));
    const cause = new Error('private-canary');
    await assert.rejects(async () => {
      await step('journal.lookup', () => { if (failure === 'journal.lookup') throw cause; });
      await step('model.input', async () => { throw cause; });
    }, error => error === cause);
    settlement({ status: 'unanswered', reason: 'model_error', detail: cause.message, data: { private: cause.message } });
    assert.deepEqual(events.filter(e => e.outcome === 'failed').map(e => e.stage), [failure]);
    assert.deepEqual(events.filter(e => e.outcome === 'ok').map(e => e.stage), failure === 'model.input' ? ['journal.lookup'] : []);
    assert.deepEqual(events.at(-1), { scenario: 'tool', phase: 'resume', stage: 'settlement', outcome: 'unanswered', reason: 'model_error' });
    assert.doesNotMatch(JSON.stringify(events), /private-canary/);
  });
}

test('tool JSON rejection survives a model_error wrapper without exposing tool output', () => {
  const events = [];
  const probe = recoveryProbe('tool', 'resume', event => events.push(event));
  probe.toolFailure([{ type: 'text', text: '<harness>\n[error] Value contains a symbol key and is not strict JSON\n</harness>' }]);
  probe.settlement({ status: 'unanswered', reason: 'model_error', detail: 'private-canary' });
  probe.toolFailure([{ type: 'text', text: 'private-canary' }]);
  assert.deepEqual(events.map(event => event.reason), ['non_json_symbol', 'model_error', 'unknown']);
  assert.doesNotMatch(JSON.stringify(events), /private-canary|<harness>/);
});

test('lost observation leaves a started step, not an invented settlement; unknown reasons stay private', async () => {
  const events = [];
  const { step, settlement } = recoveryProbe('model', 'resume', event => events.push(event));
  const pending = Promise.withResolvers();
  const operation = step('read', () => pending.promise);
  assert.deepEqual(events, [{ scenario: 'model', phase: 'resume', stage: 'read', outcome: 'started' }]);
  pending.resolve(42);
  assert.equal(await operation, 42);
  settlement({ status: 'unanswered', reason: 'interrupted' });
  assert.equal(events.at(-1).reason, 'interrupted');
  settlement({ status: 'unanswered', reason: 'private-canary' });
  assert.equal(events.at(-1).reason, 'unknown');
  assert.doesNotMatch(JSON.stringify(events), /private-canary/);
});

// The same byte stream crosses workerd RPC in the generated Worker probe. No
// SDK, model, credential, or server is needed to exercise its interruption edges.
import { modelEventResponse, readModelEvents } from '../../src/operators/dispatcher-model-stream.ts';

const message = { role: 'assistant', content: [{ type: 'text', text: 'Réponse ✓' }], stopReason: 'stop' };
const start = { type: 'start', partial: { ...message, content: [], stopReason: 'pending' } };
const done = { type: 'done', reason: 'stop', message };

for (const barrier of ['headers', 'body']) {
  test(`REQ-OPERATOR-222: cancel before private RPC ${barrier} arrive and retire late bytes`, async () => {
    const controller = new AbortController();
    const held = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const cancelled = Promise.withResolvers();
    const events = [];
    const response = new Response(new ReadableStream({ type: 'bytes',
      pull() { entered.resolve(); }, cancel() { cancelled.resolve(); } }));
    const result = readModelEvents(held.promise, event => events.push(event), controller.signal);
    if (barrier === 'body') { held.resolve(response); await entered.promise; }
    controller.abort();
    await assert.rejects(result, { name: 'AbortError' });
    if (barrier === 'headers') held.resolve(response);
    await cancelled.promise;
    assert.deepEqual(events, []);
  });
}

test('REQ-OPERATOR-222: a private Pi stream publishes the terminal event only after commit', async () => {
  const events = [];
  const commit = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const records = async function* () { yield start; yield done; };
  const response = modelEventResponse(records(), new AbortController().signal,
    wire => { entered.resolve(JSON.parse(wire)); return commit.promise; }, async () => assert.fail('Unexpected refusal'), []);
  const result = readModelEvents(response, event => events.push(event));
  assert.deepEqual(await entered.promise, done);
  assert.deepEqual(events, [start]);
  commit.resolve();
  assert.deepEqual(await result, message);
  assert.deepEqual(events, [start, done]);
});

test('REQ-OPERATOR-047: private Pi bytes grow linearly and live partials follow interleaved deltas', async t => {
  const measure = async count => {
    const text = { type: 'text', text: '' };
    const reasoning = { type: 'thinking', thinking: '' };
    const partial = structuredClone(start.partial);
    const piece = 'é😀'.repeat(12);
    const records = async function* () {
      yield { type: 'start', partial };
      partial.content.push(reasoning);
      yield { type: 'thinking_start', contentIndex: 0, partial };
      partial.content.push(text);
      yield { type: 'text_start', contentIndex: 1, partial };
      for (let i = 0; i < count; i++) {
        reasoning.thinking += 'why';
        yield { type: 'thinking_delta', contentIndex: 0, delta: 'why', partial };
        text.text += piece;
        yield { type: 'text_delta', contentIndex: 1, delta: piece, partial };
      }
      reasoning.thinkingSignature = 'signed';
      yield { type: 'thinking_end', contentIndex: 0, content: reasoning.thinking, partial };
      text.textSignature = 'reference';
      yield { type: 'text_end', contentIndex: 1, content: text.text, partial };
      yield { type: 'done', reason: 'stop', message: { ...partial, stopReason: 'stop', usage: { output: count } } };
    };
    let committed;
    const response = modelEventResponse(records(), new AbortController().signal,
      async wire => { committed = JSON.parse(wire); }, async () => assert.fail('Unexpected refusal'), []);
    const bytes = await response.arrayBuffer();
    let deltas = 0;
    const result = await readModelEvents(new Response(bytes), event => {
      if (event.type === 'text_delta') {
        deltas++;
        assert.equal(event.partial.content[0].thinking, 'why'.repeat(deltas));
        assert.equal(event.partial.content[1].text, piece.repeat(deltas));
      }
      if (event.type === 'text_end') assert.deepEqual(event.partial.content, [reasoning, text]);
    });
    assert.equal(deltas, count);
    assert.deepEqual(result, committed.message);
    assert.deepEqual(result.content, [reasoning, text]);
    assert.equal(result.usage.output, count);
    return bytes.byteLength;
  };
  const small = await measure(64);
  const large = await measure(256);
  t.diagnostic(`Four times as many deltas: ${small} → ${large} RPC bytes`);
  assert.ok(large <= small * 4.1);
});

test('REQ-OPERATOR-047: a queued tool start never sends arguments ahead of their deltas', () =>
  checkQueuedToolStart(['{"query":"one', ' two', '"}'], { arguments: { query: 'one two' } }));

test('REQ-OPERATOR-047: a queued tool argument error appears only at tool end and settlement', () =>
  checkQueuedToolStart(['[', ']'], { arguments: {}, argumentsError: 'Tool arguments must be a JSON object\n\nReceived arguments:\n[]' }));

async function checkQueuedToolStart(fragments, outcome) {
  const identity = { type: 'toolCall', id: 'call', name: 'read_release', namespace: 'research', thoughtSignature: 'signed' };
  const toolCall = { ...identity, ...outcome };
  // The provider finished before RPC pulled the first event. All queued events
  // reference the same live partial, including the final arguments or error.
  const partial = { ...message, content: [toolCall], stopReason: 'toolUse' };
  const expected = structuredClone(partial);
  async function* queued() {
    yield { type: 'start', partial };
    yield { type: 'toolcall_start', contentIndex: 0, partial };
    for (const delta of fragments) yield { type: 'toolcall_delta', contentIndex: 0, partial, delta };
    yield { type: 'toolcall_end', contentIndex: 0, partial, toolCall };
    yield { type: 'done', reason: 'toolUse', message: partial };
  }
  const response = modelEventResponse(queued(), new AbortController().signal,
    async () => {}, async () => assert.fail('Unexpected refusal'), []);
  const frames = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(frames[0].partial.content, []);
  assert.deepEqual(frames[1], { type: 'toolcall_start', contentIndex: 0, block: { ...identity, arguments: {} } });
  assert.deepEqual(frames.slice(2, -2), fragments.map(delta => ({ type: 'toolcall_delta', contentIndex: 0, delta })));
  assert.deepEqual(frames.at(-2).toolCall, expected.content[0]);
  assert.deepEqual(frames.at(-1).message, expected);
}

for (const kind of ['text', 'thinking', 'toolcall']) {
  test(`REQ-OPERATOR-047: block a credential spanning ${kind} fragments before the last fragment crosses RPC`, async () => {
    const partial = structuredClone(start.partial);
    const block = kind === 'toolcall' ? { type: 'toolCall', id: 'tool', name: 'read', arguments: {} } : { type: kind, [kind]: '' };
    const records = async function* () {
      yield { type: 'start', partial };
      partial.content.push(block);
      yield { type: `${kind}_start`, contentIndex: 0, partial };
      const fragments = kind === 'toolcall' ? ['{"query":"private-', 'c\\u00', '61n', 'ary"}'] : ['private-', 'pri', 'vate-', 'can', 'ary'];
      for (const delta of fragments) {
        if (kind !== 'toolcall') block[kind] += delta;
        yield { type: `${kind}_delta`, contentIndex: 0, delta, partial };
      }
      yield done;
    };
    let committed = false;
    const response = modelEventResponse(records(), new AbortController().signal,
      async () => { committed = true; }, async () => {}, ['private-canary']);
    const reader = response.body.getReader();
    let delivered = '';
    await assert.rejects(async () => {
      for (;;) {
        const row = await reader.read();
        if (row.done) break;
        delivered += JSON.parse(new TextDecoder().decode(row.value)).delta ?? '';
      }
    }, /Protected generation failed/);
    assert.equal(delivered, kind === 'toolcall' ? '{"query":"private-c\\u0061n' : 'private-private-can');
    assert.equal(committed, false);
  });
}

for (const fault of ['truncated', 'commit rejected', 'deadline', 'provider error']) {
  test(`REQ-OPERATOR-222: no private Pi settlement on ${fault}`, async () => {
    const events = [];
    const failures = [];
    const controller = new AbortController();
    const records = async function* () {
      yield start;
      if (fault === 'truncated') return;
      if (fault === 'provider error') throw new Error('PRIVATE_provider_body');
      if (fault === 'deadline') { controller.abort(); await new Promise(() => {}); }
      yield done;
    };
    const response = modelEventResponse(records(), controller.signal,
      async () => { throw new Error('PRIVATE_storage_error'); }, async cancelled => { failures.push(cancelled); }, []);
    await assert.rejects(readModelEvents(response, event => events.push(event)), /^Error: Protected generation failed$/);
    assert.deepEqual(events, [start]);
    assert.deepEqual(failures, [fault === 'deadline']);
  });
}

test('REQ-OPERATOR-222: private RPC survives split UTF-8 but treats EOF before done as failure', async () => {
  const chunks = new TextEncoder().encode(`${JSON.stringify(start)}\n${JSON.stringify(done)}\n`);
  const response = new Response(new ReadableStream({ type: 'bytes', start(controller) {
    for (const byte of chunks) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } }));
  const events = [];
  assert.deepEqual(await readModelEvents(response, event => events.push(event)), message);
  assert.deepEqual(events, [start, done]);
  await assert.rejects(readModelEvents(new Response(`${JSON.stringify(start)}\n`), () => {}), /Missing model settlement/);
});

import { assessmentOutcome, verifiedDeliveries } from '../../src/operators/dispatcher-result.ts';
import { createHash } from 'node:crypto';
const digest = value => createHash('sha256').update(value).digest('hex');
const receipt = { id: `run.${digest('instance')}`, requestId: 'original', submissionId: 1 };
const unanswered = { requestId: receipt.requestId, submissionId: 1, status: 'unanswered', reason: 'model_error',
  text: '', data: {}, detail: 'PRIVATE_FAILURE' };
const answered = { requestId: receipt.requestId, submissionId: 1, status: 'done', text: 'Not evidence',
  data: { assessment: { quote: '✓' } } };

test('REQ-OPERATOR-230: only a structured proposal or a definite failure crosses settlement', () => {
  assert.deepEqual(assessmentOutcome(receipt, answered, 15), { status: 'answered', assessment: { quote: '✓' } });
  assert.throws(() => assessmentOutcome(receipt, answered, 14));
  for (const reason of ['model_error', 'faulted']) {
    assert.deepEqual(assessmentOutcome(receipt, { ...unanswered, reason }, 100), { status: 'failed', reason });
  }
});

for (const [label, patch] of Object.entries({ 'foreign request': { requestId: 'wrong' }, 'foreign number': { submissionId: 2 },
  'legacy number': { submissionId: '1' }, 'invented progress': { data: { assessment: {} } }, 'invented text': { text: 'private' },
  queued: { status: 'queued' }, aborted: { reason: 'aborted' }, reset: { reason: 'reset' }, interrupted: { reason: 'interrupted' },
  'unknown reason': { reason: 'PRIVATE' }, 'contradictory status': { status: 'done' } })) {
  test(`REQ-OPERATOR-230: ${label} cannot advance an application`, () => {
    assert.throws(() => assessmentOutcome(receipt, { ...unanswered, ...patch }, 100), /Unconfirmed assessment/);
  });
}

test('REQ-OPERATOR-230: a done reply cannot supply arrays, multiple parts, or missing proposals', () => {
  for (const data of [{}, { assessment: [{}] }, { assessment: null }, { assessment: {}, extra: true }]) {
    assert.throws(() => assessmentOutcome(receipt, { ...answered, data }, 100));
  }
});

test('REQ-OPERATOR-230: contradictory or malformed done replies never grant application writes', () => {
  for (const patch of [{ text: 17 }, { detail: 'PRIVATE' }, { reason: 'aborted' }]) {
    assert.throws(() => assessmentOutcome(receipt, { ...answered, ...patch }, 100), /Unconfirmed assessment/);
  }
});

test('REQ-OPERATOR-230: a proposal cannot become different business data by JSON coercion', () => {
  for (const value of [Infinity, NaN, undefined, [undefined], { decision: -Infinity }]) {
    assert.throws(() => assessmentOutcome(receipt, { ...answered, data: { assessment: { value } } }, 1024));
  }
});

const scope = { activityId: 'run', generation: 1, ownerKey: digest('owner'), artifactDigest: digest('package'), inputDigest: digest('input') };
const noWrites = { steps: new Set(), current: digest('fourth'), pending: false };
const completed = [1, 2, 3].map(ordinal => ({ ...scope, receipt: { ...receipt, id: `run.${digest(`instance-${ordinal}`)}`,
  requestId: `delivery-${ordinal}` }, delivery: { digest: digest(`delivery-${ordinal}`), ordinal },
  terminalAt: Date.now() - 1, outcome: 'completed', noExternalWrites: true }));

test('REQ-OPERATOR-230: assessment order and repeated submission numbers cannot hide a failure', () => {
  for (const position of [0, 1, 2]) {
    const proofs = structuredClone(completed);
    proofs[position].outcome = 'failed';
    proofs[position].reason = 'faulted';
    const result = verifiedDeliveries(scope, 3, proofs.reverse(), noWrites);
    assert.equal(result.attention, true);
    assert.equal(result.assessments.get(digest('delivery-1')), completed[0].receipt.id);
  }
  assert.equal(verifiedDeliveries(scope, 3, completed, noWrites).attention, false);
  assert.equal(verifiedDeliveries(scope, 0, [], noWrites).attention, false);
});

test('REQ-OPERATOR-211: a write belongs to the consumed assessment, not to the next dispatch', () => {
  const proofs = structuredClone(completed);
  proofs[0].noExternalWrites = false;
  const writes = { steps: new Set([proofs[1].delivery.digest]), current: digest('fourth'), pending: false };
  assert.doesNotThrow(() => verifiedDeliveries(scope, 3, [...proofs].reverse(), writes));
  for (const step of [proofs[0].delivery.digest, proofs[2].delivery.digest, writes.current, digest('foreign')]) {
    assert.throws(() => verifiedDeliveries(scope, 3, proofs, { ...writes, steps: new Set([step]) }));
  }
  assert.throws(() => verifiedDeliveries(scope, 3, completed, writes));
  assert.throws(() => verifiedDeliveries(scope, 3, proofs, { ...writes, steps: new Set() }));
  const pending = { ...writes, steps: new Set([...writes.steps, writes.current]), pending: true };
  assert.doesNotThrow(() => verifiedDeliveries(scope, 3, proofs, pending));
  proofs[2].outcome = 'failed'; proofs[2].reason = 'faulted';
  assert.throws(() => verifiedDeliveries(scope, 3, proofs, pending));
});

test('REQ-OPERATOR-230: missing, duplicate and foreign deliveries cannot complete a report', () => {
  for (const patch of [{ outcome: 'failed' }, { reason: 'model_error' }, { terminalAt: 0 },
    { delivery: { ...completed[0].delivery, ordinal: 1.5 } }, { receipt: { ...completed[0].receipt, submissionId: 0 } },
    { receipt: { ...completed[0].receipt, requestId: 'crossed' } }, { generation: 2 }, { activityId: 'foreign' }, { ownerKey: digest('other') }, { artifactDigest: digest('other') },
    { inputDigest: digest('other') }, { delivery: completed[1].delivery }, { receipt: completed[1].receipt },
    { receipt: { ...completed[0].receipt, requestId: completed[2].receipt.requestId } },
    { receipt: { ...completed[0].receipt, id: 'foreign.' + digest('foreign') } }, { terminalAt: Date.now() + 60000 }]) {
    assert.throws(() => verifiedDeliveries(scope, 3, [{ ...completed[0], ...patch }, ...completed.slice(1)], noWrites));
  }
  assert.throws(() => verifiedDeliveries(scope, 3, completed.slice(1), noWrites));
  assert.throws(() => verifiedDeliveries(scope, 2, completed, noWrites));
});

import { explainHandoffs, matchPlatformEvidence } from '../../src/operators/dispatcher-diagnosis.ts';

const platformScope = { activityId: 'run', generation: 1, serviceDigest: 'a'.repeat(64), revisionDigest: 'b'.repeat(64),
  traceDigest: 'c'.repeat(64) };
const resource = { ...platformScope, actor: 'OperatorActivity', outcome: 'exceededMemory', timestamp: 100 };
const attempt = { rootDigest: 'a'.repeat(64), deliveryDigest: 'd'.repeat(64), submissionDigest: 'e'.repeat(64), logicalOrdinal: 5, taskId: 7 };
const handoff = (n, boundary, outcome, correlation = attempt, code = 'none') => ({ id: `e-${n}`, sequence: n,
  generation: 1, timestamp: 100, boundary, outcome, correlation, code, origin: 'state-transition', evidence: 'observed' });

test('REQ-OPERATOR-231: the same task and ordinal on a different receipt cannot recover a failed handoff', () => {
  const records = [handoff(1, 'effect', 'committed'), handoff(2, 'tool', 'failed', attempt, 'tool-failed')];
  const next = handoff(60, 'tool', 'completed', { ...attempt, rootDigest: 'f'.repeat(64) });
  const exact = handoff(3, 'tool', 'recovered');
  for (const change of [{ rootDigest: 'f'.repeat(64) }, { deliveryDigest: undefined }, { taskId: 8 }, { submissionDigest: undefined }]) {
    const result = explainHandoffs([...records, { ...exact, correlation: { ...attempt, ...change } }, next]);
    assert.equal(result.firstFailure.previousSuccess.id, 'e-1');
    assert.equal(result.firstFailure.disposition, 'unrelated');
  }
  assert.equal(explainHandoffs([...records, exact, next]).firstFailure.disposition, 'recovered');
  assert.equal(explainHandoffs([...records, handoff(4, 'tool', 'completed')]).firstFailure.disposition, 'continued');
});

test('REQ-OPERATOR-231: a caller timeout neither settles the assessment nor measures its final guard', () => {
  const result = explainHandoffs([handoff(1, 'model', 'completed'),
    { ...handoff(2, 'model', 'failed', attempt, 'provider-failed'), origin: 'originating',
      step: { name: 'settings-final-guard', elapsedMs: 30810, reason: 'local-timeout' } },
    { ...handoff(3, 'settlement', 'failed', attempt, 'settlement-failed'), origin: 'catching' }]);
  assert.equal(result.failure.id, 'e-2');
  assert.equal(result.stages[0].durationMs, null);
  assert.equal(result.stages[0].elapsedMs, 30810);
  assert.equal(result.stages[0].causeId, null);
});

test('REQ-OPERATOR-231: platform origin requires the same execution, service, revision, request or trace and no conflict', () => {
  const match = events => matchPlatformEvidence('run', 1, 'e-2', { target: { ...platformScope, eventId: 'e-2' }, events });
  assert.deepEqual(match([resource]), { status: 'matched', eventId: 'e-2', actor: 'OperatorActivity', outcome: 'exceededMemory' });
  for (const [gap, rows] of [['missing', []], ['timestamp-only', [{ timestamp: 100 }]],
    ['revision-mismatch', [{ ...resource, revisionDigest: 'c'.repeat(64) }]],
    ['trace-mismatch', [{ ...resource, traceDigest: 'f'.repeat(64) }]],
    ['conflicting', [resource, { ...resource, actor: 'Worker' }]],
    ['execution-mismatch', [{ ...resource, generation: 2 }]]]) {
    assert.deepEqual(match(rows), { status: 'unavailable', gap });
  }
});

import { measuredStep, safeBackgroundReport } from '../../src/operators/dispatcher-diagnosis.ts';

test('REQ-OPERATOR-231: diagnostic consumers cannot replace failures or expose nested report fields', async () => {
  const error = new Error('PRIVATE_PARENT', { cause: new Error('PRIVATE_VENDOR') });
  const reports = [];
  const report = { kind: 'task_error', error, task: { id: 'PRIVATE_TASK' } };
  const observe = value => { reports.push(value); throw error; };
  safeBackgroundReport(report, observe);
  safeBackgroundReport({ ...report, kind: 'PRIVATE_CODE' }, observe);
  let accessed = false;
  safeBackgroundReport(Object.defineProperty({}, 'kind', { get() { accessed = true; throw error; } }), observe);
  assert.equal(accessed, false);
  assert.deepEqual(reports, ['task_error', 'unclassified', 'unclassified']);
  const stages = [];
  const observeStage = (step, outcome) => { stages.push({ ...step, outcome }); throw new Error('PRIVATE_RECORDER'); };
  assert.equal(await measuredStep(observeStage, 'settings-read', async () => 'PRIVATE_SETTINGS'), 'PRIVATE_SETTINGS');
  await assert.rejects(measuredStep(observeStage, 'settings-final-guard', async () => { throw error; }), cause => cause === error);
  assert.deepEqual(stages.map(s => [s.name, s.outcome]), [['settings-read', 'completed'], ['settings-final-guard', 'failed']]);
  assert.doesNotMatch(JSON.stringify({ stages, reports }), /PRIVATE/);
});


test('REQ-OPERATOR-231: a missing read after admission is a gap, not an observed settlement failure', () => {
  const admitted = handoff(1, 'submission', 'accepted');
  const gap = handoff(2, 'settlement', 'unknown', attempt, 'continuation-not-ready');
  const result = explainHandoffs([admitted, gap, handoff(3, 'model', 'completed')]);
  assert.equal(result.confirmed.id, admitted.id);
  assert.equal(result.missing.id, gap.id);
  assert.equal(result.firstFailure, undefined);
  assert.equal(explainHandoffs([handoff(1, 'submission', 'unknown', attempt, 'submission-failed')]).missing?.boundary, 'submission');
});

test('REQ-OPERATOR-231: a wrapper and a later unrelated operation cannot move the original failure', () => {
  const scope = { ...attempt, requestDigest: 'a'.repeat(64) };
  const read = handoff(1, 'effect', 'committed', scope);
  const failure = handoff(2, 'tool', 'failed', scope, 'tool-json-invalid');
  const result = explainHandoffs([read, failure, { ...handoff(3, 'settlement', 'failed', attempt, 'settlement-failed'), origin: 'catching' },
    handoff(4, 'tool', 'completed', { ...scope, taskId: 8, logicalOrdinal: 6 })]);
  assert.equal(result.firstFailure.previousSuccess.id, 'e-1');
  assert.equal(result.firstFailure.disposition, 'unrelated');
  assert.equal(result.failure.id, 'e-2');
});


test('REQ-OPERATOR-231: only the bound single Pi tool error identifies a strict JSON rejection', async () => {
  const { piToolHandoff } = await import('../../src/operators/dispatcher-diagnosis.ts');
  const call = { type: 'toolCall', id: 'one', name: 'research' };
  const result = { role: 'toolResult', toolCallId: 'one', toolName: 'research', isError: true,
    content: [{ type: 'text', text: '<harness>\n[error] Value contains a symbol key and is not strict JSON\n</harness>' }] };
  const last = { boundary: 'effect', correlation: { ...attempt, toolCallDigest: digest(JSON.stringify(['one', 'research'])),
    responseDigest: 'f'.repeat(64) }, replayed: true };
  const inspect = (scope, prev, calls, replies) => piToolHandoff(scope, prev, calls, replies);
  assert.equal(inspect(attempt, last, [call], [result]), 'tool-json-invalid');
  assert.equal(inspect(attempt, last, [call], [{ ...result, isError: false }]), 'accepted');
  assert.equal(inspect(attempt, last, [call], [{ ...result, content: [{ type: 'text', text: 'PRIVATE' }] }]), undefined);
  for (const bad of [{ rootDigest: 'b'.repeat(64) }, { submissionDigest: 'c'.repeat(64) }, { deliveryDigest: undefined }]) {
    assert.equal(inspect({ ...attempt, ...bad }, last, [call], [result]), undefined);
  }
  for (const bad of [{ toolName: 'other' }, { toolCallId: 'other' }, { role: 'user' }]) {
    assert.equal(inspect(attempt, last, [call], [{ ...result, ...bad }]), undefined);
  }
  // A consistent-looking result from a different call is still not this journal read.
  assert.equal(inspect(attempt, last, [{ ...call, id: 'other' }], [{ ...result, toolCallId: 'other' }]), undefined);
  assert.equal(inspect(attempt, last, [{ ...call, name: 'other' }], [{ ...result, toolName: 'other' }]), undefined);
  assert.equal(inspect(attempt, last, [call, call], [result]), undefined);
  assert.equal(inspect(attempt, last, [call], []), undefined);
  assert.equal(inspect(attempt, undefined, [call], [result]), undefined);
});


test('REQ-OPERATOR-231: a missing handoff keeps the actual predecessor even after another assessment', () => {
  const before = handoff(1, 'effect', 'committed');
  const gap = handoff(2, 'settlement', 'unknown', attempt, 'continuation-not-ready');
  const unrelated = handoff(3, 'model', 'completed', { ...attempt, rootDigest: digest('another') });
  const { missingHandoff } = explainHandoffs([before, gap, unrelated]);
  assert.equal(missingHandoff.previousSuccess.id, before.id);
  assert.equal(missingHandoff.previousSuccess.correlation.taskId, attempt.taskId);
  assert.equal(missingHandoff.id, gap.id);
});
