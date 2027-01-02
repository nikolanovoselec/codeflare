/// <reference types="@cloudflare/vitest-plugin/types" />
import { describe, expect, it } from 'vitest';
import { projectDispatcherOperationEvidence } from '../../operators/dispatcher-runtime-diagnostics';
import { readActivityDiagnostics, type DiagnosticReadState } from '../../operators/dispatcher-diagnostics-read';
import { appendDiagnostic, diagnosticLoss, initializeDiagnostics, type EventObservation } from '../../operators/dispatcher-diagnostics-store';
import { captureError, hashDiagnostic, hostSource, eventSchema, type Correlation } from '../../operators/dispatcher-diagnostics-wire';

// External metadata storage only; production recording and public readback are real.
function metadataStorage() {
  const rows = new Map<string, unknown>();
  return {
    get: async (key: string) => structuredClone(rows.get(key)),
    list: async (options: { prefix?: string; startAfter?: string; limit?: number } = {}) => new Map(
      [...rows.keys()].sort().filter(key => (!options.prefix || key.startsWith(options.prefix))
        && (options.startAfter === undefined || key > options.startAfter)).slice(0, options.limit)
        .map(key => [key, structuredClone(rows.get(key))] as const)),
    put: async (key: string, value: unknown) => { rows.set(key, structuredClone(value)); },
    delete: async (key: string) => rows.delete(key),
  } as unknown as DurableObjectStorage;
}

describe('REQ-OPERATOR-084: current fence and earlier continued failures', () => {
  it.each([true, false])(
    'reports the current fence rather than a continued citation failure, optional fence event=%s', async retained => {
      const storage = metadataStorage();
      const binding = { generation: 1, artifactDigest: 'a'.repeat(64), inputDigest: 'b'.repeat(64) };
      await initializeDiagnostics(storage, binding);
      await appendDiagnostic(storage, binding, { timestamp: 10, owner: 'host', boundary: 'tool', outcome: 'failed',
        code: 'tool-failed', evidence: 'observed', origin: 'catching', correlation: {}, source: hostSource('tool'),
        error: { ...captureError(new Error('Citation rejected')), publicCode: 'citation-provenance' } });
      await appendDiagnostic(storage, binding, { timestamp: 20, owner: 'host', boundary: 'tool', outcome: 'completed',
        code: 'none', evidence: 'observed', origin: 'state-transition', correlation: {}, source: hostSource('tool') });
      if (retained) await appendDiagnostic(storage, binding, { timestamp: 30, owner: 'host', boundary: 'settlement', outcome: 'unknown',
        code: 'settlement-failed', evidence: 'observed', origin: 'state-transition', correlation: {}, source: hostSource('settlement') },
      { terminalGeneration: 1 });
      const state: DiagnosticReadState = { ownerKey: 'owner', activityId: 'causal-summary', binding, bindingValid: true,
        expectedIndex: true, logging: true, status: 'unknown', operations: 0,
        fence: { generation: 1, timestamp: 30, boundary: 'settlement', code: 'settlement-failed', uncertain: true } };
      const input = { storage, env: {}, ownerKey: 'owner', state: async () => state,
        projectOperation: async (): Promise<never> => { throw new Error('No operation in this metadata fixture'); } };

      const summary = await readActivityDiagnostics(input, { view: 'summary' });
      expect(summary).toMatchObject({ fence: state.fence, diagnosis: { state: 'observed-failure', executionStatus: 'unknown',
        code: 'settlement-failed', failedId: retained ? 'e-3' : null, nextCheck: 'inspect-failure' } });
      expect(summary).not.toHaveProperty('diagnosis.publicCode');
      expect(summary).not.toHaveProperty('diagnosis.continuedId');
      // Demoting an earlier cause must not delete or relabel its retained evidence.
      expect(await readActivityDiagnostics(input, { view: 'detail', recordId: 'e-1' })).toMatchObject({
        record: { id: 'e-1', boundary: 'tool', outcome: 'failed', error: { publicCode: 'citation-provenance' } },
      });
    });

  it('keeps an unknown effect visible after later work and an execution fence', async () => {
    const storage = metadataStorage();
    const binding = { generation: 1, artifactDigest: 'a'.repeat(64), inputDigest: 'b'.repeat(64) };
    await initializeDiagnostics(storage, binding);
    await appendDiagnostic(storage, binding, { timestamp: 10, owner: 'host', boundary: 'effect', outcome: 'unknown',
      code: 'effect-unknown', evidence: 'observed', origin: 'state-transition', correlation: {}, source: hostSource('effect') });
    await appendDiagnostic(storage, binding, { timestamp: 20, owner: 'host', boundary: 'tool', outcome: 'completed',
      code: 'none', evidence: 'observed', origin: 'state-transition', correlation: {}, source: hostSource('tool') });
    const state: DiagnosticReadState = { ownerKey: 'owner', activityId: 'causal-summary', binding, bindingValid: true,
      expectedIndex: true, logging: true, status: 'unknown', operations: 0,
      fence: { generation: 1, timestamp: 30, boundary: 'settlement', code: 'settlement-failed', uncertain: true } };
    const summary = await readActivityDiagnostics({ storage, env: {}, ownerKey: 'owner', state: async () => state,
      projectOperation: async (): Promise<never> => { throw new Error('No operation in this metadata fixture'); } }, { view: 'summary' });
    expect(summary).toMatchObject({ fence: state.fence, diagnosis: { state: 'observed-failure', code: 'settlement-failed',
      failedId: 'e-1', continuedId: 'e-2', nextCheck: 'inspect-failure' } });
  });
});


// Fresh synthetic runs. The parent supplies retained facts, never a precomputed diagnosis.
// Proposed additive v2 fields are exercised through the existing recorder and owner reader.
const first = { rootDigest: hashDiagnostic('PRIVATE_UID_A'), submissionDigest: hashDiagnostic('PRIVATE_SUB_A'),
  deliveryDigest: hashDiagnostic('PRIVATE_DELIVERY_A'), logicalOrdinal: 3, hostAttemptIndex: 1 };
const later = { ...first, rootDigest: hashDiagnostic('PRIVATE_UID_B'), submissionDigest: hashDiagnostic('PRIVATE_SUB_B'),
  deliveryDigest: hashDiagnostic('PRIVATE_DELIVERY_B') };
async function newRun(logging = true) {
  const storage = metadataStorage();
  const binding = { generation: 1, artifactDigest: 'a'.repeat(64), inputDigest: 'b'.repeat(64) };
  await initializeDiagnostics(storage, binding);
  const state: DiagnosticReadState = { activityId: 'controlled-run', ownerKey: 'PRIVATE_OWNER', binding, bindingValid: true,
    expectedIndex: true, logging, status: 'running', operations: 0, publicSdkVersion: '3.0.0-beta.4',
    rootDigest: first.rootDigest, submissionDigest: first.submissionDigest };
  const input = { storage, env: { ENCRYPTION_KEY: btoa('k'.repeat(32)) }, ownerKey: state.ownerKey!, state: async () => state,
    projectOperation: async (): Promise<never> => { throw new Error('No journal rows in the event fixture'); } };
  let timestamp = 0;
  const record = (boundary: EventObservation['boundary'], outcome: EventObservation['outcome'], code: EventObservation['code'],
    correlation: Correlation = first, extra: Partial<EventObservation> = {}) => appendDiagnostic(storage, binding, {
    owner: 'host', timestamp: ++timestamp, boundary, outcome, code, correlation, evidence: 'observed', origin: 'state-transition',
    source: hostSource(boundary), ...extra,
  });
  return { storage, binding, input, state, record, summary: () => readActivityDiagnostics(input, { view: 'summary' }) };
}

describe('REQ-OPERATOR-081/083/084: passive diagnosis of a new run', () => {
  it.each(['continued', 'recovered', 'unrelated'] as const)(
    'keeps the first failure and preceding success outside the recent window when later work is %s', async disposition => {
      const { record, state, summary, input, storage } = await newRun();
      await record('delivery', 'accepted', 'none');
      await record('model', 'failed', 'stream-failed', first, { origin: 'originating', error: captureError(new Error('PRIVATE_STREAM')) });
      const successor = disposition === 'unrelated' ? later : first;
      if (disposition === 'recovered') await record('model', 'recovered', 'none', first);
      await record('tool', 'completed', 'none', successor);
      await record('tool', 'failed', 'tool-failed', successor);
      for (let i = 0; i < 40; i++) await record('tool', 'completed', 'none', successor);
      await record('settlement', 'completed', 'none', successor);
      if (disposition === 'unrelated') Object.assign(state, { rootDigest: later.rootDigest, submissionDigest: later.submissionDigest });
      state.status = 'unknown';
      state.fence = { generation: 1, timestamp: 100, boundary: 'release', code: 'cleanup-failed', uncertain: false };
      const diagnosis = { firstFailure: { id: 'e-2', boundary: 'model', code: 'stream-failed', generation: 1,
        correlation: first, previousSuccess: { id: 'e-1', boundary: 'delivery' }, disposition }, code: 'cleanup-failed' };
      const before = await storage.list();
      for (const view of ['summary', 'history', 'export', 'detail'] as const) {
        expect(await readActivityDiagnostics({ ...input, ownerKey: 'other' }, { view, recordId: 'e-2' })).toBeNull();
      }
      expect(await summary()).toMatchObject({ diagnosis, sdkBinding: { rootDigest: successor.rootDigest } });
      for (const view of ['history', 'export'] as const) {
        const page = await readActivityDiagnostics(input, { view });
        expect(page).toMatchObject({ pageStatus: 'more', nextCursor: expect.any(String) });
        const end = await readActivityDiagnostics(input, { view, cursor: String(page!.nextCursor) });
        expect(end).toMatchObject({ pageStatus: 'complete', highWater: page!.highWater });
        expect(JSON.stringify([page, end])).not.toContain('PRIVATE_');
      }
      expect(await readActivityDiagnostics(input, { view: 'detail', recordId: 'e-2' })).toMatchObject({
        record: { correlation: first, code: 'stream-failed' },
      });
      expect(await summary()).toMatchObject({ diagnosis });
      expect(await storage.list()).toEqual(before);
    });

  it('keeps a reported child failure ahead of its settlement wrapper, but not a later independent incident', async () => {
    const { record, summary } = await newRun();
    const childFailure = { reason: 'syntax-error', status: 422, durationMs: 21 } as const;
    await record('tool', 'failed', 'tool-failed', { rootDigest: first.rootDigest, submissionDigest: first.submissionDigest,
      deliveryDigest: first.deliveryDigest, taskId: 7 }, { origin: 'catching', childFailure,
      error: { ...captureError(new Error('PRIVATE_WRAPPER')), transportStatus: 422 } });
    await record('settlement', 'failed', 'settlement-failed');
    expect(await summary()).toMatchObject({ diagnosis: { code: 'tool-failed', childFailure, failedId: 'e-1',
      firstFailure: { id: 'e-1', childFailure } } });
    await record('model', 'completed', 'none', later);
    await record('settlement', 'failed', 'settlement-failed', later);
    const result = await summary();
    expect(result).toMatchObject({ diagnosis: { code: 'settlement-failed', failedId: 'e-4', firstFailure: { id: 'e-1', childFailure } } });
    expect(result).not.toHaveProperty('diagnosis.childFailure');
  });

  it('distinguishes known, incomplete and uncertain affected operations independently of archive verification', async () => {
    const { storage, binding, state, input, summary } = await newRun();
    state.rawCapture = { verified: 2077, pending: 0, unacknowledged: 0, missing: 0 };
    const read = { operationDigest: hashDiagnostic('PRIVATE_OP'), effect: 'read', status: 'completed' } as const;
    const cases: Array<[NonNullable<Parameters<typeof appendDiagnostic>[3]>, string]> = [
      [{ affectedOperations: [read], affectedOperationsOmitted: 0 }, 'none-observed'],
      [{ affectedOperations: [read], affectedOperationsOmitted: 1 }, 'evidence-incomplete'],
      [{ terminalGeneration: 1, affectedOperations: [], affectedOperationsOmitted: 0 }, 'evidence-incomplete'],
      [{ affectedOperations: [read] }, 'evidence-incomplete'],
      [{ affectedOperations: [{ ...read, effect: 'write', status: 'unknown' }], affectedOperationsOmitted: 0 }, 'prior-effect-uncertain'],
      [{ affectedOperations: [{ ...read, status: 'unavailable' }], affectedOperationsOmitted: 0 }, 'evidence-incomplete'],
      [{}, 'evidence-incomplete'],
    ];
    for (const [index, [options, expected]] of cases.entries()) {
      await appendDiagnostic(storage, binding, { timestamp: index, owner: 'host', boundary: 'tool', outcome: 'failed',
        code: 'tool-failed', evidence: 'observed', origin: 'catching', correlation: first, source: hostSource('tool') }, options);
      expect(await readActivityDiagnostics(input, { view: 'detail', recordId: `e-${index + 1}` })).toMatchObject({
        capsule: { uncertainty: expected } });
    }
    expect(await summary()).toMatchObject({ rawCapture: { status: 'verified', verified: 2077 } });
  });

  it('orders separately timed credential, policy, network and parsing stages without inventing time from event spacing', async () => {
    const { record, summary } = await newRun();
    const origin = { ...first, requestDigest: hashDiagnostic('PRIVATE_UPSTREAM') };
    const phases = [['credential-read', 12], ['policy-check', 6], ['network', 95], ['parse', 2]] as const;
    for (const [name, durationMs] of phases) {
      const observation = { timestamp: 100, step: { name, durationMs } };
      await record('model', 'completed', 'none', origin, observation);
    }
    expect(await summary()).toMatchObject({ diagnosis: { stages: phases.map(([name, durationMs]) => ({
      name, durationMs, outcome: 'completed', correlation: origin,
    })) } });
  });

  it('keeps a write unresolved across unrelated success and a later fence', async () => {
    const { state, record, summary } = await newRun();
    await record('effect', 'unknown', 'effect-unknown');
    await record('effect', 'completed', 'none', later);
    state.fence = { generation: 1, timestamp: 4, boundary: 'settlement', code: 'settlement-failed', uncertain: true };
    state.status = 'unknown';
    expect(await summary()).toMatchObject({ diagnosis: { code: 'settlement-failed',
      unresolvedEffects: [{ id: 'e-1', correlation: first }], nextCheck: 'inspect-failure' } });
  });

  it('REQ-OPERATOR-231: distinguishes an RPC tool JSON rejection from a paid model failure with capture off', async () => {
    const { state, summary, storage } = await newRun(false);
    // The durable read completed. The private RPC result then failed Pi's JSON contract.
    // A later wrapper is not the first failure. The original source is not part of this diagnostic.
    const correlation = { ...first, submissionDigest: hashDiagnostic('1'), taskId: 7 };
    Object.assign(state, { status: 'failed', publicSdkVersion: undefined,
      functionalFailure: { boundary: 'tool', code: 'tool-json-invalid', generation: 1, correlation,
        previousSuccess: { boundary: 'effect', correlation } } });
    state.fence = { generation: 1, timestamp: 3, boundary: 'settlement', code: 'settlement-failed', uncertain: false };
    const before = await storage.list();
    const result = await summary();
    expect(result).toMatchObject({ capture: 'disabled', diagnosis: { code: 'settlement-failed',
      firstFailure: { boundary: 'tool', code: 'tool-json-invalid', correlation,
        previousSuccess: { boundary: 'effect', correlation } } } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_');
    expect(await summary()).toMatchObject({ diagnosis: result!.diagnosis });
    expect(await storage.list()).toEqual(before);
  });

  it('shows a functional authentication rejection with capture off and no optional records', async () => {
    const { state, summary, input } = await newRun(false);
    const authFailure = { code: 'PI_LOGIN_REQUIRED', provider: 'groq', reason: 'rejected' };
    Object.assign(state, { authFailure, status: 'failed' });
    state.fence = { generation: 1, timestamp: 1, boundary: 'model', code: 'provider-failed', uncertain: false };
    expect(await summary()).toMatchObject({ capture: 'disabled', rawCapture: { status: 'disabled' },
      diagnosis: { executionStatus: 'failed', authFailure, nextCheck: 'inspect-provider-login' } });
    expect(await readActivityDiagnostics(input, { view: 'export' })).toMatchObject({ records: [], highWater: { events: 0 } });
  });

  it('keeps a missing handoff and a truncated metadata gap independent of protected delivery', async () => {
    const { state, storage, binding, record, summary, input } = await newRun();
    await record('submission', 'accepted', 'none');
    await record('delivery', 'unknown', 'unclassified', first, { evidence: 'unavailable',
      error: captureError(new Error('PRIVATE_MISSING_TAIL'.repeat(500))) });
    await diagnosticLoss(storage, binding, 'oversized');
    await diagnosticLoss(storage, binding, 'sdk-import-incomplete');
    state.status = 'unknown';
    const gap = { health: { gaps: expect.arrayContaining(['oversized-record', 'error-truncated', 'sdk-import-incomplete']) },
      diagnosis: { state: 'evidence-incomplete', firstFailure: null, lastConfirmedId: 'e-1',
        missingHandoff: { id: 'e-2', boundary: 'delivery' } } };
    expect(await summary()).toMatchObject({ ...gap, rawCapture: { status: 'unavailable', verified: null, missing: null } });
    Object.assign(state, { rawCapture: { verified: 2, pending: 1, unacknowledged: 1, missing: null } });
    expect(await summary()).toMatchObject({ ...gap, rawCapture: { verified: 2, pending: 1, unacknowledged: 1, missing: null } });
    expect(await readActivityDiagnostics(input, { view: 'export' })).toMatchObject({ pageStatus: 'complete', retainedStatus: 'loss' });
    Object.assign(state, { rawCapture: { verified: 4, pending: 0, unacknowledged: 0, missing: null } });
    expect(await summary()).toMatchObject({ ...gap, rawCapture: { verified: 4, missing: null } });
  });
});

// Independent, parent-held platform observations. A timestamp, a child error or an
// event's own claimed request identity alone is not the expected execution binding.
const execution = { activityId: 'controlled-run', generation: 1, serviceDigest: hashDiagnostic('PRIVATE_SERVICE'),
  revisionDigest: hashDiagnostic('PRIVATE_REVISION'), traceDigest: hashDiagnostic('PRIVATE_TRACE') };
const memory = { ...execution, timestamp: 10, actor: 'OperatorActivity', outcome: 'exceededMemory' };

describe('REQ-OPERATOR-084: resource attribution and November failure patterns', () => {
  it('attributes the reset to OperatorActivity without treating the failed SDK observation or pending read as settlement', async () => {
    const { state, record, storage, binding, summary, input } = await newRun();
    await record('delivery', 'accepted', 'none');
    // E1/E2: the caller first reports a tool error, then a later inference wrapper.
    // Synthetic caller observations are data, not a reinstated SDK callback.
    for (const [boundary, code, publicSdk, error] of [
      ['tool', 'tool-failed', { kind: 'event', eventType: 'tool', eventIndex: 1971, errorPresent: true }, 'PRIVATE_PROPAGATED_ISOLATE_RESET'],
      ['settlement', 'settlement-failed', { kind: 'event', eventType: 'submission_settled', eventIndex: 1982, outcome: 'failed' },
        'PRIVATE_CONFIGURED_INFERENCE_UNAVAILABLE'],
    ] as const) {
      await appendDiagnostic(storage, binding, { owner: 'sdk', timestamp: 12, boundary, outcome: 'failed', code, publicSdk,
        evidence: 'observed', origin: 'catching', correlation: first, error: captureError(new Error(error)),
        source: { package: '@flue/runtime', baseVersion: state.publicSdkVersion!, boundary, patchSetDigest: null, status: 'partial', frames: [] } });
    }
    // E4/E7: a parent read for that very receipt is still pending. The matched
    // platform outcome identifies an actor, not the allocation that exhausted it.
    Object.assign(state, { platform: { target: { ...execution, eventId: 'e-2' }, events: [memory] },
      observation: { rootDigest: first.rootDigest, submissionDigest: first.submissionDigest,
        status: 'pending', httpStatus: 202, reason: 'observation-timeout' } });
    const result = await summary();
    expect(result).toMatchObject({ diagnosis: { firstFailure: { id: 'e-2', boundary: 'tool',
      previousSuccess: { id: 'e-1' } }, platform: { status: 'matched', eventId: 'e-2', actor: 'OperatorActivity',
      outcome: 'exceededMemory' }, settlement: 'pending', nextCheck: 'inspect-pending-handoff', executionStatus: 'running' } });
    expect(result).not.toHaveProperty('diagnosis.platform.allocation');
    const exported = await readActivityDiagnostics(input, { view: 'export' });
    expect(exported).toMatchObject({ records: [expect.objectContaining({ id: 'e-1' }),
      expect.objectContaining({ publicSdk: expect.objectContaining({ eventIndex: 1971 }) }),
      expect.objectContaining({ publicSdk: expect.objectContaining({ eventIndex: 1982, outcome: 'failed' }) })] });
    expect(JSON.stringify([result, exported])).not.toContain('PRIVATE_');
  });

  it('separates a successful settings read and parse from the final guard timeout and aggregate elapsed time', async () => {
    const { record, summary, state } = await newRun();
    // E3/E8: before-r2 is also used by the final guard *after* parsing. No
    // measured guard duration or causal edge to the earlier reset exists.
    await record('tool', 'failed', 'tool-failed');
    const settings = { ...first, logicalOrdinal: 4, requestDigest: hashDiagnostic('PRIVATE_SETTINGS_REQUEST') };
    const step = (name: 'settings-read' | 'settings-parse' | 'settings-final-guard', extra = {}) => ({ origin: 'originating' as const, step: { name, ...extra } });
    await record('model', 'completed', 'none', settings, step('settings-read'));
    await record('model', 'completed', 'none', settings, step('settings-parse'));
    await record('model', 'failed', 'provider-failed', settings, {
      ...step('settings-final-guard', { reason: 'local-timeout', elapsedMs: 30_810, boundary: 'before-r2' }),
      error: { ...captureError(new Error('PRIVATE_STORAGE_UNAVAILABLE')), transportStatus: 403 },
    });
    await record('settlement', 'failed', 'settlement-failed', settings, { origin: 'catching' });
    Object.assign(state, { platform: { target: { ...execution, eventId: 'e-1' }, events: [memory] } });
    const result = await summary();
    expect(result).toMatchObject({ diagnosis: { firstFailure: { id: 'e-1' }, platform: { eventId: 'e-1', actor: 'OperatorActivity' },
      failedId: 'e-4', transportStatus: 403, stages: expect.arrayContaining([
        expect.objectContaining({ id: 'e-2', name: 'settings-read', outcome: 'completed' }),
        expect.objectContaining({ id: 'e-3', name: 'settings-parse', outcome: 'completed' }),
        expect.objectContaining({ id: 'e-4', name: 'settings-final-guard', outcome: 'failed', reason: 'local-timeout',
          elapsedMs: 30_810, durationMs: null, causeId: null }),
      ]) } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_');
  });

  it.each([['Worker', 'exceededCpu'], ['child-isolate', 'reset']] as const)(
    'matches a request-bound %s resource outcome without a trace', async (actor, outcome) => {
      const { state, record, summary } = await newRun();
      await record('delivery', 'unknown', 'platform-evidence-required');
      const { traceDigest: _trace, ...base } = execution;
      const request = { ...base, requestDigest: hashDiagnostic('PRIVATE_REQUEST') };
      Object.assign(state, { platform: { target: { ...request, eventId: 'e-1' }, events: [{ ...request, timestamp: 1, actor, outcome }] } });
      expect(await summary()).toMatchObject({ diagnosis: { platform: { status: 'matched', eventId: 'e-1', actor, outcome } } });
    });

  it.each([
    ['missing', []], ['timestamp-only', [{ timestamp: 10, actor: memory.actor, outcome: memory.outcome }]],
    ['revision-mismatch', [{ ...memory, revisionDigest: 'e'.repeat(64) }]],
    ['service-mismatch', [{ ...memory, serviceDigest: 'e'.repeat(64) }]],
    ['execution-mismatch', [{ ...memory, activityId: 'another-run' }]],
    ['execution-mismatch', [{ ...memory, generation: 2 }]],
    ['trace-mismatch', [{ ...memory, traceDigest: 'e'.repeat(64) }]],
    ['conflicting', [memory, { ...memory, actor: 'Worker', outcome: 'exceededCpu' }]],
  ] as const)('reports a specific platform gap for %s evidence, never a guessed crash %#', async (gap, events) => {
    const { state, record, summary } = await newRun();
    await record('delivery', 'unknown', 'platform-evidence-required', first, { timestamp: 10 });
    state.status = 'unknown';
    Object.assign(state, { platform: { target: { ...execution, eventId: 'e-1' }, events } });
    const result = await summary();
    expect(result).toMatchObject({ diagnosis: { state: 'evidence-incomplete', nextCheck: 'inspect-platform-events',
      platform: { status: 'unavailable', gap } } });
    expect(JSON.stringify(result)).not.toMatch(/OperatorActivity|exceededMemory|exceededCpu|PRIVATE_/);
  });

  it.each([
    ['grant-check', 'admission', 'authority-denied', 403],
    ['application-plan', 'continuation', 'continuation-not-ready', 409],
  ] as const)('preserves the original %s refusal behind a generic wrapper', async (name, boundary, code, transportStatus) => {
    const { record, summary } = await newRun();
    const refusal = { origin: 'originating' as const, step: { name },
      error: { ...captureError(new Error('PRIVATE_APPLICATION_DECISION_UNAVAILABLE')), transportStatus } };
    await record(boundary, 'failed', code, first, refusal);
    await record('settlement', 'failed', 'settlement-failed', first, { origin: 'catching' });
    const result = await summary();
    expect(result).toMatchObject({ diagnosis: { firstFailure: { id: 'e-1', boundary, code }, failedId: 'e-1', transportStatus,
      stages: expect.arrayContaining([expect.objectContaining({ id: 'e-1', name, outcome: 'failed' })]) } });
    expect(result).not.toHaveProperty('diagnosis.authFailure');
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|operation-conflict|sourceResponseBytes/);
  });
});

describe('REQ-OPERATOR-081/082/083: private-safe current parent operation evidence', () => {
  it.each([
    [{ sdkHttp: { phase: 'ready', attempts: 0, permitId: 'PRIVATE_PERMIT', ownerScope: { email: 'PRIVATE_EMAIL' } } }, 'sdk-model-http'],
    [{ request: { method: 'GET', url: 'https://PRIVATE_URL' } }, 'source-read'],
    [{ request: { method: 'POST', url: 'https://PRIVATE_URL' } }, 'source-mutation'],
    [{ inference: { version: 1 } }, 'host-inference'],
    [{}, 'unknown'],
    [{ sdkHttp: { phase: 'sending', attempts: 0 } }, 'unknown'],
    [{ sdkHttp: { phase: 'not-sent', attempts: 1 } }, 'unknown'],
    [{ sdkHttp: { phase: 'ready', attempts: 0 }, request: { method: 'PUT' } }, 'unknown'],
  ] as const)('projects only validated class from retained metadata %j', (record, operationKind) => {
    const evidence = projectDispatcherOperationEvidence(record);
    expect(evidence.operationKind).toBe(operationKind);
    expect(evidence.terminalOutcome).toBeNull();
    expect(JSON.stringify(evidence)).not.toMatch(/PRIVATE_|https:|permitId|ownerScope|selection|deliveryToken/);
  });

  it('reports the original model disposition without disclosing its locator, profile or history', () => {
    const model = { assessmentId: `PRIVATE_OWNER.${'a'.repeat(64)}`, profileDigest: 'b'.repeat(64), delivery: 'PRIVATE_TOKEN', turn: 1 };
    const unsent = { model, phase: 'completed', terminalOutcome: 'not-sent' };
    expect(projectDispatcherOperationEvidence(unsent)).toEqual({ operationKind: 'host-inference', sdkHttp: null, terminalOutcome: 'not-sent' });
    expect(projectDispatcherOperationEvidence({ model, phase: 'unknown' })).toEqual({ operationKind: 'host-inference', sdkHttp: null, terminalOutcome: null });
    for (const invalid of [{ ...unsent, responseDigest: 'c'.repeat(64) }, { ...unsent, request: { method: 'GET' } },
      { ...unsent, phase: 'reserved' }, { ...unsent, model: { ...model, turn: -1 } }]) {
      expect(projectDispatcherOperationEvidence(invalid)).toEqual({ operationKind: 'unknown', sdkHttp: null, terminalOutcome: null });
    }
  });

  it('refuses arbitrary getters and inaccessible Proxy metadata without executing error access', () => {
    let executed = false;
    const getter = Object.defineProperty({}, 'sdkHttp', { get() { executed = true; throw new Error('PRIVATE_GETTER'); } });
    const nested = { sdkHttp: Object.defineProperty({}, 'phase', { get() { executed = true; throw new Error('PRIVATE_GETTER'); } }) };
    const proxy = new Proxy({}, { getOwnPropertyDescriptor() { throw new Error('PRIVATE_PROXY'); } });
    for (const record of [getter, nested, proxy]) expect(projectDispatcherOperationEvidence(record)).toEqual({
      operationKind: 'unknown', sdkHttp: null, terminalOutcome: null });
    expect(executed).toBe(false);
    const error = Object.defineProperty(new Error('Known safe message'), 'stack', { get() { executed = true; return 'PRIVATE_STACK'; } });
    expect(captureError(error)).toMatchObject({ messageDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
      stackDigest: null, loss: ['unsafe-error-access'] });
    expect(executed).toBe(false);
  });

  it('rejects contradictory child failure reports and keeps old status-only events readable', () => {
    const event = { kind: 'event', id: 'e-1', sequence: 1, generation: 1, timestamp: 1, owner: 'host', boundary: 'tool',
      outcome: 'failed', code: 'tool-failed', origin: 'catching', evidence: 'observed', source: hostSource('tool'),
      correlation: { taskId: 7 }, error: { ...captureError(new Error('PRIVATE_WRAPPER')), transportStatus: 422 } };
    expect(eventSchema.parse(event)).toEqual(event);
    const childFailure = { status: 422, reason: 'handler-error', durationMs: 0 };
    expect(eventSchema.parse({ ...event, childFailure })).toEqual({ ...event, childFailure });
    for (const invalid of [{ owner: 'sdk' }, { origin: 'originating' }, { code: 'authority-denied' }, { outcome: 'completed' },
      { correlation: { taskId: 7, logicalOrdinal: 0 } }, { childFailure: { ...childFailure, reason: 'policy-denied' } },
      { childFailure: { ...childFailure, status: 403 } },
      { childFailure: { ...childFailure, body: 'PRIVATE' } }, { childFailure: { ...childFailure, durationMs: -1 } }]) {
      expect(eventSchema.safeParse({ ...event, childFailure, ...invalid }).success).toBe(false);
    }
  });

  it('child SDK envelopes cannot assert Root journal refusal classification', () => {
    const envelope = { kind: 'event', id: 'e-1', sequence: 1, generation: 1, timestamp: 1, owner: 'sdk',
      boundary: 'settlement', outcome: 'failed', code: 'settlement-failed', origin: 'originating', evidence: 'observed',
      source: hostSource('settlement'), correlation: {} };
    expect(eventSchema.safeParse(envelope).success).toBe(true);
    const cause = { service: 'github', publicCode: 'source-incomplete', operationId: `o-1-${'a'.repeat(64)}`,
      timestamp: 1, durationMs: 8, transportStatus: 422 };
    const source = { ...envelope, boundary: 'effect', source: hostSource('effect'), code: 'tool-failed',
      origin: 'originating', correlation: { logicalOrdinal: 0, requestDigest: 'a'.repeat(64) }, cause };
    expect(eventSchema.safeParse(source).success).toBe(false);
    expect(eventSchema.safeParse({ ...source, owner: 'host' }).success).toBe(true);
    for (const invalid of [{ service: 'PRIVATE_SERVICE' }, { url: 'https://PRIVATE_URL' }, { publicCode: 'PRIVATE_CODE' },
      { operationId: `o-2-${'a'.repeat(64)}` }, { operationId: 'PRIVATE_KEY' }, { transportStatus: 403 }]) {
      expect(eventSchema.safeParse({ ...source, owner: 'host', cause: { ...cause, ...invalid } }).success).toBe(false);
    }
    expect(eventSchema.safeParse({ ...envelope, code: 'journal-unaccounted' }).success).toBe(false);
    expect(eventSchema.safeParse({ ...envelope, error: { ...captureError(new Error('PRIVATE_CHILD')),
      publicCode: 'journal-unaccounted', journal: { gate: 'final-binding', unresolved: 0, inspectedUnresolved: 0,
        phase: 'single', phaseIndex: null } } }).success).toBe(false);
  });
});
