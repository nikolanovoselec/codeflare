/// <reference types="@cloudflare/vitest-plugin/types" />
import { type DispatcherFixture, discoverRetained, digest, fixture, genericWire, openApplicationStep, start, writableApplication } from './fixtures/dispatcher-production';
import { describe, expect, it, vi } from 'vitest';
import { normalizeContext } from '@earendil-works/pi-ai';
import { readModelEvents } from '../../operators/dispatcher-model-stream';
import { OperatorActivity } from '../../operators/activity';
import { discoverDispatcherOwnerProfile } from '../../operators/dispatcher-owner-inference';
import { forwardDispatcherSdkHttp } from '../../operators/dispatcher-sdk-services';
import { setLogLevel } from '../../lib/logger';
import * as assessments from '../../operators/dispatcher-assessment';

// Exercise the real private authority/transport boundary, substituting only its external recipient.
async function managedHttp(input: Pick<Parameters<typeof forwardDispatcherSdkHttp>[0], 'generation' | 'plan' | 'env' | 'current' | 'raw' | 'archive'>,
  send: (request: Request) => Promise<Response>) {
  const identity = { source: 'managed' as const, provider: 'codeflare-gateway', model: 'approved', api: 'openai-completions', reasoningLevel: 'off' as const };
  const selection = { ...identity, routeId: identity.model, profileDigest: await digest(JSON.stringify(identity)) };
  return forwardDispatcherSdkHttp({ ...input, plan: { ...input.plan, configuredSelection: selection }, selection,
    operationId: `model-${'a'.repeat(64)}`, ownerScope: { email: 'owner@example.test', bucket: 'owner-bucket' },
    request: new Request('https://api.openai.com/v1/chat/completions', { method: 'POST', body: JSON.stringify({ model: 'approved' }) }),
    exports: { LlmInterceptor: () => ({ fetch: send }) as unknown as Fetcher } });
}

describe('fixture background promise ownership', () => {
  it('owns rejection immediately and drain preserves the identical failure', () => fixture(async f => {
    const original = new Error('Synthetic background failure');
    f.waitUntil(Promise.reject(original));
    // Exercise the gap before a caller drains, without intercepting unhandled errors.
    await new Promise(resolve => setTimeout(resolve, 0));
    await expect(f.drainBackground()).rejects.toBe(original);
    await expect(f.drainBackground()).resolves.toBeUndefined();
  }));

  it('drains work registered by background work and retains every failure', () => fixture(async f => {
    const first = new Error('Synthetic first background failure');
    const second = new Error('Synthetic nested background failure');
    f.waitUntil(Promise.resolve().then(() => {
      f.waitUntil(Promise.reject(second));
      throw first;
    }));
    await expect(f.drainBackground()).rejects.toMatchObject({
      name: 'AggregateError', errors: [first, second],
    });
    await expect(f.drainBackground()).resolves.toBeUndefined();
  }));

  it('teardown reports background failures that the caller did not drain', async () => {
    const original = new Error('Synthetic undrained background failure');
    await expect(fixture(async f => {
      f.waitUntil(Promise.reject(original));
      await new Promise(resolve => setTimeout(resolve, 0));
    })).rejects.toBe(original);
  });

  it.each([
    { callback: true, cancellation: false, background: false },
    { callback: false, cancellation: true, background: false },
    { callback: true, cancellation: true, background: false },
    { callback: true, cancellation: false, background: true },
    { callback: false, cancellation: true, background: true },
    { callback: true, cancellation: true, background: true },
  ])('teardown retains callback=$callback cancellation=$cancellation background=$background failures', async phases => {
    const callbackFailure = new Error('Synthetic callback failure');
    const cancellationFailure = new Error('Synthetic cancellation failure');
    const backgroundFailure = new Error('Synthetic background failure');
    const expected: Error[] = [];
    if (phases.callback) expected.push(callbackFailure);
    if (phases.cancellation) expected.push(cancellationFailure);
    if (phases.background) expected.push(backgroundFailure);
    const result = fixture(async f => {
      if (phases.cancellation) vi.spyOn(OperatorActivity.prototype, 'cancelDrive').mockRejectedValue(cancellationFailure);
      if (phases.background) f.waitUntil(Promise.reject(backgroundFailure));
      if (phases.callback) throw callbackFailure;
    });
    if (expected.length === 1) await expect(result).rejects.toBe(expected[0]);
    else await expect(result).rejects.toMatchObject({ name: 'AggregateError', errors: expected });
  });
});

describe('REQ-OPERATOR-052: admitted package-resource persistence', () => {
  it('retains exact admitted resource bytes across Activity reconstruction and refuses another artifact', () => fixture(async f => {
    const content = 'admitted package resource\n';
    const projection = { schemaVersion: 1 as const, artifactDigest: f.artifactDigest,
      files: [{ destination: 'review/config.md', content, size: new TextEncoder().encode(content).byteLength,
        sha256: await digest(content) }] };
    expect(await f.activity.getPackageResources()).toBeNull();
    await f.activity.savePackageResources(projection);
    const restored = f.restart();
    expect(await restored.getPackageResources()).toEqual(projection);
    await expect(restored.savePackageResources({ ...projection, artifactDigest: 'e'.repeat(64) }))
      .rejects.toThrow('Package resource digest mismatch');
    expect(await restored.getPackageResources()).toEqual(projection);
    const returned = (await restored.getPackageResources())!;
    returned.files[0].content = 'caller mutation';
    expect(await restored.getPackageResources()).toEqual(projection);
    expect(f.childSubmissions).toEqual([]);
    expect((await restored.getRuntimePlan())!.executionContext.artifactDigest).toBe(f.artifactDigest);
  }, { repositoryOnly: true }));
});

describe('REQ-OPERATOR-230: private application lifecycle', () => {
  const configuration = { repository: 'acme/updates', automatic: false };
  const input = { repository: 'other/project', cursor: 'batch-1' };
  const url = 'https://api.github.com/repos/acme/updates/issues/17/comments';
  const write = () => genericWire('source', { operationId: 'published', method: 'POST', url, body: '{"body":"Review"}' });
  const dispatch = { kind: 'dispatch', instructions: 'Assess this release', message: 'Find the changes', tools: [],
    checkpoint: { row: 1 }, context: { tag: 'release' } };
  const options = { ...writableApplication, applicationConfiguration: configuration, applicationInput: input,
    sourceResponseBytes: 131072, managedProviderDefault: true };

  it('cancels a never-driven admission idempotently without creating a runtime or scheduling work', () => fixture(async f => {
    const first = await f.activity.cancelDrive();
    expect(first).toMatchObject({ ok: true, state: { status: 'cancel-requested', generation: 1 } });
    const cold = f.restart();
    expect(await cold.cancelDrive()).toEqual(first);
    expect(await cold.getBrowserDetail()).toMatchObject({ cleanupStatus: 'stopped', cleanupEvidence: 'not-started', result: null });
    expect(await cold.beginDrive()).toMatchObject({ ok: false });
    expect(await cold.listSchedules()).toEqual([]);
    expect(f.childSubmissions).toEqual([]);
    expect(f.sent).toEqual([]);
  }, options));

  it.each(['missing', 'wrong submission', 'other reason'] as const)(
    'an abort acknowledgement with %s settlement cannot certify cleanup', fault => fixture(async f => {
      let withdrawn = false;
      vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) =>
        ({ id, requestId, submissionId: 1 }) as Awaited<ReturnType<typeof assessments.dispatchAssessment>>);
      vi.spyOn(assessments, 'abortAssessment').mockImplementation(async () => { withdrawn = true; });
      vi.spyOn(assessments, 'readAssessment').mockImplementation(async (_, receipt) => {
        if (!withdrawn || fault === 'missing') throw Error('Read interrupted');
        return { requestId: receipt.requestId, submissionId: (fault === 'wrong submission' ? 2 : 1) as typeof receipt.submissionId,
          status: 'unanswered', reason: fault === 'other reason' ? 'faulted' : 'aborted', text: '', data: {} };
      });
      expect(await start(f)).toMatchObject({ ok: true, state: { status: 'running' } });
      await f.activity.cancelDrive();
      expect(withdrawn).toBe(true);
      const cold = f.restart();
      await cold.reconcileDispatcherLease({ generation: 1 });
      expect(await cold.getBrowserDetail()).toMatchObject({ cleanupStatus: 'stopping', result: null, collectionStatus: 'unavailable' });
      expect(f.childSubmissions).toHaveLength(1);
      expect(f.sent).toEqual([]);
    }, { ...options, applicationPlan: () => dispatch }));

  it('yields pending assessments to the existing wake and settles only the original receipt', () => fixture(async f => {
    let admitted: assessments.AssessmentReceipt | undefined;
    let ready = false;
    vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) => {
      if (admitted) throw Error('Repeated submission');
      admitted = { id, requestId, submissionId: 7 } as assessments.AssessmentReceipt;
      return admitted;
    });
    vi.spyOn(assessments, 'readAssessment').mockImplementation(async (_, receipt) => {
      if (!admitted || receipt.id !== admitted.id || receipt.requestId !== admitted.requestId
        || receipt.submissionId !== admitted.submissionId) throw Error('Foreign receipt');
      if (!ready) return null;
      return { requestId: receipt.requestId, submissionId: receipt.submissionId, status: 'done' as const,
        text: '', data: { assessment: { proposal: 'Review' } } };
    });
    expect(await start(f)).toMatchObject({ ok: true, state: { status: 'running' } });
    const cold = f.restart();
    await cold.reconcileDispatcherLease({ generation: 1 });
    expect(await cold.getDispatcherDiagnostics(f.proof.ownerKey)).toMatchObject({ parent: {
      reconciliationInFlight: false, executionStatus: 'running', lease: { receiptPresent: true } } });
    expect(await cold.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' })).toMatchObject({ status: 200,
      value: { diagnosis: { settlement: 'pending', firstFailure: null, nextCheck: 'inspect-pending-handoff' } } });
    expect(await cold.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
    expect(await f.nextAlarm()).not.toBeNull();
    ready = true;
    await cold.reconcileDispatcherLease({ generation: 1 });
    expect(await cold.collectBrowserResult()).toMatchObject({ ok: true, detail: { result: { report: 'Review' } } });
    expect(f.sent).toEqual([]);
  }, { ...options, applicationPlan: body => {
    if (body.kind === 'prepare') return dispatch;
    if (body.kind !== 'settled') throw Error('Unexpected delivery');
    const settlement = body.settlement as { assessment: { proposal: string } };
    return { kind: 'complete', checkpoint: null, result: { report: settlement.assessment.proposal } };
  } }));

  it.each([false, true])('REQ-OPERATOR-007: a changed default fences a cold pending assessment (delegated=%s)', delegated =>
    fixture(async f => {
      vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) =>
        ({ id, requestId, submissionId: 1 }) as Awaited<ReturnType<typeof assessments.dispatchAssessment>>);
      vi.spyOn(assessments, 'readAssessment').mockImplementation(async () => { throw new Error('Pending observation'); });
      await start(f);
      const pinned = { source: 'managed', routeId: 'approved', reasoningLevel: null };
      expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'running', inferenceSelection: pinned });
      f.changeInferenceAuthority('route');
      const cold = f.restart();
      await cold.reconcileDispatcherLease({ generation: 1 });
      expect(await cold.getBrowserDetail()).toMatchObject({ executionStatus: 'unknown', inferenceSelection: pinned });
      expect(await cold.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
      expect(f.sent).toEqual([]);
      expect(f.childSubmissions).toHaveLength(1);
    }, { ...options, delegated, applicationPlan: () => dispatch }));

  it.each([false, true])('preserves the original grant and retires the previous step across a lost read (delegated=%s)', async delegated => {
    const received: Record<string, unknown>[] = [];
    const bindings: Fetcher[] = [];
    const statuses: number[] = [];
    const requests: string[] = [];
    const observations: unknown[] = [];
    const result = { report: 'Review posted' };
    await fixture(async f => {
      vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) => {
        requests.push(requestId);
        return { id, requestId, submissionId: 1 } as Awaited<ReturnType<typeof assessments.dispatchAssessment>>;
      });
      vi.spyOn(assessments, 'readAssessment').mockImplementation(async (_, receipt) => {
        observations.push(receipt);
        if (observations.length === 1) throw Error('Read interrupted');
        return { requestId: receipt.requestId, submissionId: receipt.submissionId, status: 'done' as const,
          text: '', data: { assessment: { proposal: 'Review' } } };
      });
      expect(await start(f)).toMatchObject({ ok: true, state: { generation: 1, status: 'running' } });
      expect(received).toHaveLength(1);
      expect(received[0]).toMatchObject({ kind: 'prepare', checkpoint: null, initialData: { configuration, input,
        activityId: f.activityId, generation: 1, settings: { sourceResponseBytes: 131072, githubApiOrigin: 'https://api.github.com' } } });
      expect(f.sent).toEqual([]);
      if (delegated) f.revokeSession();
      const restored = f.restart();
      expect(await restored.getBrowserDetail()).toMatchObject({ progress: 'Delivery 1', executionStatus: 'running', result: null });
      expect(await restored.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
      await restored.reconcileDispatcherLease({ generation: 2 });
      const passive = await restored.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
      expect(passive).toMatchObject({ status: 200, value: { sdkBinding: { status: 'available' }, diagnosis: {
        settlement: 'pending', nextCheck: 'inspect-pending-handoff', firstFailure: null } } });
      expect(observations).toHaveLength(1);
      await restored.reconcileDispatcherLease({ generation: 1 });
      expect(received).toHaveLength(2);
      expect(received[1]).toMatchObject({ kind: 'settled', checkpoint: dispatch.checkpoint, initialData: received[0].initialData,
        settlement: { status: 'answered', assessment: { proposal: 'Review' } }, evidence: [] });
      expect(JSON.stringify(received)).not.toMatch(/owner@example|private\.jwt|provider|submissionId|requestId|deliveryToken|OPERATOR_ADMITTED_TARGET/);
      expect(observations).toEqual([observations[0], observations[0]]);
      expect(requests).toHaveLength(1);
      expect(statuses).toEqual([403, 403, 200, 200]);
      for (const binding of bindings) expect((await binding.fetch(write())).status).toBe(403);
      expect(await restored.collectBrowserResult()).toMatchObject({ ok: true, detail: { result } });
      const cold = f.restart();
      await cold.reconcileDispatcherLease({ generation: 1 });
      expect(await cold.collectBrowserResult()).toMatchObject({ ok: true, detail: { result } });
      const final = await cold.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
      expect(final).toMatchObject({ status: 200, value: { diagnosis: { settlement: 'answered', executionStatus: 'completed' } } });
      expect(JSON.stringify([passive, final])).not.toContain(requests[0]);
      expect(observations).toHaveLength(2);
      expect(received).toHaveLength(2);
      expect(f.sent.map(req => [req.method, req.url])).toEqual([['POST', url]]);
      expect((await cold.listSchedules()).filter(row => row.callback === 'reconcileDispatcherLease')).toEqual([]);
    }, { ...options, delegated, applicationPlan: async (body, api) => {
      received.push(body); bindings.push(api);
      if (body.kind === 'prepare') {
        statuses.push((await api.fetch(write())).status);
        return dispatch;
      }
      statuses.push((await bindings[0].fetch(write())).status, (await api.fetch(write())).status, (await api.fetch(write())).status);
      return { kind: 'complete', checkpoint: null, result };
    } });
  });

  it.each(['denied', 'invalid-json', 'gap'] as const)(
    'REQ-OPERATOR-231: with logging off, a model_error cannot replace a %s tool handoff', async fault => {
      let calls = 0;
      await fixture(async f => {
        vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) =>
          ({ id, requestId, submissionId: 1 }) as Awaited<ReturnType<typeof assessments.dispatchAssessment>>);
        vi.spyOn(assessments, 'readAssessment').mockImplementation(async (intent, receipt) => {
          const { activityId, artifactDigest } = f;
          const { inputDigest } = intent.initialData as { inputDigest: string };
          const read = () => f.activity.readAssessmentTool({ activityId, artifactDigest, inputDigest, generation: 1,
            assessmentId: receipt.id }, 'research', {}, 7);
          expect(await read()).toBe('"PRIVATE_QUOTE"');
          if (fault === 'denied') await f.mutateEvidence(async storage => {
            for (const key of (await storage.list({ prefix: 'dispatcher:response:' })).keys()) await storage.delete(key);
          });
          if (fault !== 'gap') await expect(read()).rejects.toThrow();
          return { requestId: receipt.requestId, submissionId: receipt.submissionId, status: 'unanswered', reason: 'model_error',
            text: '', data: {} };
        });
        await start(f);
        const cold = f.restart();
        const snapshot = await cold.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
        expect(snapshot).toMatchObject({ status: 200, value: { capture: 'disabled', diagnosis: {
          settlement: 'model_error', firstFailure: fault === 'gap' ? { boundary: 'settlement', reason: 'model_error' } : {
            code: fault === 'denied' ? 'journal-read-denied' : 'tool-json-invalid', correlation: { taskId: 7 },
            previousSuccess: { boundary: 'effect', correlation: { logicalOrdinal: 0, taskId: 7 },
              ...(fault === 'invalid-json' ? { replayed: true } : {}) } },
          ...(fault === 'gap' ? { missingHandoff: { boundary: 'tool', correlation: { taskId: 7 } } } : {}) } } });
        expect(JSON.stringify(snapshot)).not.toMatch(/PRIVATE_|api.github.com/);
        expect(f.sent).toHaveLength(1);
        expect(calls).toBe(fault === 'gap' ? 1 : 2);
      }, { ...options, loggingEnabled: false, applicationPlan: async (body, api) => {
        if (body.kind === 'prepare') return { ...dispatch, tools: [{ name: 'research', description: 'Read one release' }] };
        if (body.kind !== 'tool') return { kind: 'complete', result: { rows: [] }, checkpoint: null };
        calls++;
        const reply = await api.fetch(genericWire('source', { operationId: 'PRIVATE_READ', url: 'https://api.github.com/repos/acme/updates' }));
        if (reply.status !== 200) throw new Error('PRIVATE_READ_DENIED');
        if (fault === 'invalid-json' && calls === 2) return new Response('PRIVATE_BAD_JSON');
        return 'PRIVATE_QUOTE';
      } });
    });

  it.each([[true, false], [false, false], [true, true], [false, true]] as const)(
    'REQ-OPERATOR-231: a replayed read and Pi rejection=%s precede the same model_error (logging %s)', (rejected, loggingEnabled) =>
    fixture(async f => {
      let sends = 0;
      vi.stubGlobal('fetch', async () => {
        sends++;
        if (sends > 1) return new Response('PRIVATE_UPSTREAM_REFUSAL', { status: 503 });
        const call = { index: 0, id: 'PRIVATE_CALL', type: 'function', function: { name: 'research', arguments: '{}' } };
        const delta = { role: 'assistant', tool_calls: [call] };
        return new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } });
      });
      vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) =>
        ({ id, requestId, submissionId: 1 }) as Awaited<ReturnType<typeof assessments.dispatchAssessment>>);
      vi.spyOn(assessments, 'readAssessment').mockImplementation(async (intent, receipt) => {
        const prompt = { role: 'user' as const, content: dispatch.message, timestamp: 1 };
        const model = { systemPrompt: dispatch.instructions, tools: [{ name: 'research', description: 'Read one release',
          parameters: { type: 'object' as const, properties: {} } }] };
        const first = await readModelEvents(f.activity.streamAssessmentModel(receipt.id,
          normalizeContext({ ...model, messages: [prompt] })), () => undefined);
        if (first.stopReason !== 'toolUse') throw new Error('Expected tool call');
        const { inputDigest } = intent.initialData as { inputDigest: string };
        const binding = { generation: 1, inputDigest, activityId: f.activityId, artifactDigest: f.artifactDigest, assessmentId: receipt.id };
        const read = () => f.activity.readAssessmentTool(binding, 'research', {}, 7, 'PRIVATE_CALL');
        await read();
        const quote = await read();
        const text = rejected ? '<harness>\n[error] Value contains a symbol key and is not strict JSON\n</harness>' : quote;
        const continuation = normalizeContext({ ...model, messages: [prompt, first, { role: 'toolResult', toolCallId: 'PRIVATE_CALL',
          toolName: 'research', content: [{ type: 'text', text }], isError: rejected, timestamp: 2 }] });
        await expect(readModelEvents(f.activity.streamAssessmentModel(receipt.id, continuation), () => undefined)).rejects.toThrow();
        return { requestId: receipt.requestId, submissionId: receipt.submissionId, status: 'unanswered', reason: 'model_error',
          text: '', data: {} };
      });
      const began = performance.now();
      await start(f);
      const executionMs = performance.now() - began;
      await f.drainBackground();
      const cold = f.restart();
      const firstFailure = { code: rejected ? 'tool-json-invalid' : 'stream-failed',
        previousSuccess: { boundary: rejected ? 'effect' : 'tool', replayed: true, correlation: { taskId: 7, logicalOrdinal: 1,
          submissionDigest: expect.stringMatching(/^[a-f0-9]{64}$/) } } };
      for (let i = 0; i < 2; i++) {
        const result = await cold.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
        expect(result).toMatchObject({ status: 200, value: { capture: loggingEnabled ? 'enabled' : 'disabled', diagnosis: { firstFailure,
          settlement: 'model_error', code: 'journal-unaccounted', unresolvedCount: 1, collection: 'unconfirmed',
          unresolvedEffects: [{ operationKind: 'host-inference', correlation: { logicalOrdinal: 2, hostAttemptIndex: 1,
            submissionDigest: expect.stringMatching(/^[a-f0-9]{64}$/) } }] } } });
        expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|symbol key|api.github.com/);
      }
      const snapshot = await cold.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
      if (snapshot.status !== 200) throw Error('Missing settlement evidence');
      expect(snapshot.value.rawCapture).toMatchObject(loggingEnabled ? { status: 'verified', pending: 0, unacknowledged: 0 }
        : { status: 'disabled', verified: null });
      if (loggingEnabled) {
        // Finishing already staged work must not reopen an interceptor grant.
        const admission = await cold.getAdmission();
        if (!admission?.receipt) throw Error('Missing original capture receipt');
        const binding = { activityId: f.activityId, generation: 1, ownerKey: f.proof.ownerKey,
          receiptDigest: await digest(JSON.stringify(admission.receipt)) };
        await expect(cold.retainDispatcherInferenceObservation(binding, 'late-observation', {}))
          .rejects.toThrow('Raw capture unavailable');
      }
      const records = (await discoverRetained(f)).flatMap(archive => archive.records);
      const responses = records.filter(record => record.stage === 'assessment-tool-response');
      expect(responses.map(record => record.value)).toEqual(loggingEnabled
        ? Array.from({ length: 2 }, () => ({ taskId: 7, result: JSON.stringify('PRIVATE_QUOTE') })) : []);
      console.info('Dispatcher tool replay and settlement', { loggingEnabled, rejected, executionMs, rawCapture: snapshot.value.rawCapture });
      expect(sends).toBe(2);
      expect(f.sent).toHaveLength(1);
      expect(f.childSubmissions).toHaveLength(3);
    }, { ...options, realInterceptors: true, loggingEnabled, applicationPlan: async (body, api) => {
      if (body.kind === 'prepare') return { ...dispatch, tools: [{ name: 'research', description: 'Read one release' }] };
      if (body.kind !== 'tool') throw new Error('Unresolved model send cannot be collected');
      const response = await api.fetch(genericWire('source', { operationId: 'research', url: 'https://api.github.com/repos/acme/updates' }));
      if (!response.ok) throw new Error('Unexpected read denial');
      return 'PRIVATE_QUOTE';
    } }));

  it.each(['interrupted', 'reset'] as const)('REQ-OPERATOR-231: preserves %s without inventing a failed row', reason => fixture(async f => {
    vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) =>
      ({ id, requestId, submissionId: 1 }) as Awaited<ReturnType<typeof assessments.dispatchAssessment>>);
    vi.spyOn(assessments, 'readAssessment').mockImplementation(async (_, receipt) => ({ requestId: receipt.requestId,
      submissionId: receipt.submissionId, status: 'unanswered', reason, text: '', data: {} }));
    await start(f);
    const cold = f.restart();
    expect(await cold.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' })).toMatchObject({ status: 200,
      value: { capture: 'disabled', diagnosis: { settlement: reason, collection: 'unconfirmed', executionStatus: 'unknown' } } });
    expect(await cold.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
    expect(f.childSubmissions).toHaveLength(1);
    expect(f.sent).toEqual([]);
  }, { ...options, loggingEnabled: false, applicationPlan: () => dispatch }));

  it.each([false, true])('REQ-OPERATOR-231: preserves a masked child refusal under the original policy, logging=%s', loggingEnabled =>
    fixture(async f => {
      await start(f);
      await f.drainBackground();
      const cold = f.restart();
      const metadata = await cold.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
      expect(metadata).toMatchObject({ status: 200, value: { diagnosis: { executionStatus: 'unknown',
        firstFailure: { boundary: 'continuation', code: 'continuation-not-ready', transportStatus: 409,
          step: { name: 'application-plan' }, previousSuccess: { boundary: 'delivery' } }, collection: 'unconfirmed' } } });
      expect(JSON.stringify(metadata)).not.toMatch(/PRIVATE_|model_error|operation-conflict/);
      expect(f.childSubmissions).toHaveLength(1);
      expect(f.sent).toEqual([]);
    }, { ...options, loggingEnabled, applicationPlan: () => new Response('PRIVATE_REFUSAL', { status: 409 }) }));

  it('retains the exact failed settlement separately when the journal prevents collection with logging off', () => fixture(async f => {
    vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) =>
      ({ id, requestId, submissionId: 1 }) as Awaited<ReturnType<typeof assessments.dispatchAssessment>>);
    vi.spyOn(assessments, 'readAssessment').mockImplementation(async (_, receipt) => {
      await f.mutateEvidence(async storage => {
        await storage.put({ 'dispatcher:journal': { generation: 1, count: 1, nextOrdinal: 1, unresolved: 1 },
          'dispatcher:operation:1:PRIVATE_READ': { generation: 1, phase: 'unknown', ordinal: 0, requestDigest: 'a'.repeat(64),
            request: { method: 'GET', url: 'https://PRIVATE_URL' } } });
      });
      return { requestId: receipt.requestId, submissionId: receipt.submissionId, status: 'unanswered', reason: 'model_error',
        text: '', data: {} };
    });
    await start(f);
    const cold = f.restart();
    const summary = await cold.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
    expect(summary).toMatchObject({ status: 200, value: { capture: 'disabled', diagnosis: {
      settlement: 'model_error', code: 'journal-unaccounted', collection: 'unconfirmed', unresolvedCount: 1 } } });
    expect(JSON.stringify(summary)).not.toContain('PRIVATE_');
    expect(await cold.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
    expect(f.sent).toEqual([]);
  }, { ...options, loggingEnabled: false, applicationPlan: () => dispatch }));

  it.each(['cancel', 'session', 'grant', 'revision', 'release', 'expiry'] as const)(
    'blocks the next private child after %s while fetching the pinned artifact', fault => fixture(async f => {
      f.afterBundleRead(async () => {
        if (fault === 'cancel') await f.activity.cancelDrive();
        if (fault === 'session') f.revokeSession();
        if (fault === 'grant') f.revokeGrant();
        if (fault === 'revision') f.changeInferenceAuthority('installation');
        if (fault === 'release') f.changeInferenceAuthority('digest');
        if (fault === 'expiry') f.expire();
      });
      await start(f);
      const cold = f.restart();
      await cold.reconcileDispatcherLease({ generation: 1 });
      expect(await cold.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
      expect(f.childSubmissions).toEqual([]);
      expect(f.sent).toEqual([]);
    }, options));

  it.each([
    { outcome: 'completed', durationMs: 17 }, { outcome: 'completed', durationMs: 0 }, { outcome: 'failed', durationMs: 23 },
  ])('REQ-OPERATOR-231: times $outcome collection ($durationMs ms) independently of the application plan', async ({ outcome, durationMs }) => {
    let planning: () => void;
    await fixture(async f => {
      const startTime = Date.now();
      f.setClock(startTime);
      planning = () => {
        f.setClock(startTime + 701);
        // Final reauthorization belongs to collecting the parsed decision, not to the child call.
        f.afterRegistryResolve(async () => { f.setClock(startTime + 701 + durationMs); });
      };
      await start(f);
      await f.drainBackground();
      const cold = f.restart();
      const summary = await cold.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
      expect(summary).toMatchObject({ status: 200, value: { diagnosis: {
        collection: outcome === 'completed' ? 'collected' : 'unconfirmed',
        stages: expect.arrayContaining([expect.objectContaining({ name: 'application-plan', durationMs: 701 }),
          expect.objectContaining({ name: 'collection', outcome, durationMs })]),
      } } });
      expect(await cold.getBrowserDetail()).toMatchObject(outcome === 'completed'
        ? { executionStatus: 'completed', result: { rows: [] }, collectionStatus: 'consumed' }
        : { executionStatus: 'unknown', result: null, collectionStatus: 'unavailable' });
      expect(f.childSubmissions).toHaveLength(1);
      expect(f.sent).toEqual([]);
    }, { ...options, loggingEnabled: true, applicationPlan: () => {
      planning();
      return { kind: 'complete', result: outcome === 'completed' ? { rows: [] } : 'not an object', checkpoint: null };
    } });
  });

  it.each([true, false])('collects an empty report once even when the optional logger fails (logging=%s)', loggingEnabled => fixture(async f => {
    for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => { throw Error('Logger unavailable'); });
    await start(f);
    const first = await f.activity.collectBrowserResult();
    expect(first).toMatchObject({ ok: true, detail: { result: { rows: [] }, attention: false,
      cleanupStatus: 'unknown', cleanupEvidence: 'shared-flue-no-release-ack' } });
    const cold = f.restart();
    await cold.reconcileDispatcherLease({ generation: 1 });
    expect(await cold.collectBrowserResult()).toEqual(first);
    expect(f.childSubmissions).toHaveLength(1);
    expect(f.sent).toEqual([]);
    expect(f.ownerPortRequests).toEqual([]);
  }, { ...options, loggingEnabled, applicationPlan: () => ({ kind: 'complete', result: { rows: [] }, checkpoint: null }) }));
});

describe('REQ-OPERATOR-063: comprehensive pipeline diagnostic contract', () => {
  const marker = 'PRIVATE_PIPELINE_CONTENT';
  const wire = (operationId = 'PRIVATE_PIPELINE_OPERATION') => genericWire('source', {
    operationId, url: 'https://api.github.com/repos/another/service',
  });
  const capture = async (run: (events: Array<Record<string, unknown>>) => Promise<void>, broken = false) => {
    const events: Array<Record<string, unknown>> = [];
    const spies = ['log', 'warn', 'error'].map(method => vi.spyOn(console, method as 'log').mockImplementation(value => {
      if (broken) throw new Error(marker);
      try {
        const event = JSON.parse(String(value));
        if (event.module === 'operator-inference') events.push(event.data);
      } catch { /* Capture only the intentional structured pipeline wire. */ }
    }));
    setLogLevel('info');
    try { await run(events); }
    finally { setLogLevel('silent'); spies.forEach(spy => spy.mockRestore()); }
  };
  const privateWire = (events: Array<Record<string, unknown>>) => {
    const text = JSON.stringify(events);
    for (const value of [marker, 'PRIVATE_PIPELINE_OPERATION', 'PRIVATE_PIPELINE_RESPONSE', 'private.jwt', 'parent-only', 'owner@example.test', 'https://']) {
      expect(text).not.toContain(value);
    }
  };

  it('correlates payload conflict without altering original cache or authority', () => fixture(async f => {
    await openApplicationStep(f);
    await capture(async events => {
      const first = await f.capability.fetch(wire());
      const original = await first.text();
      const conflict = await f.capability.fetch(genericWire('source', { operationId: 'PRIVATE_PIPELINE_OPERATION', url: `https://api.github.com/repos/another/${marker}` }));
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({ code: 'OPERATOR_OPERATION_CONFLICT' });
      expect(await (await f.capability.fetch(wire())).text()).toBe(original);
      expect(events).toContainEqual(expect.objectContaining({ stage: 'journal', outcome: 'conflict', activityId: f.activityId, generation: 1 }));
      privateWire(events);
    });
  }));

  it.each(['budget', 'authority'] as const)('traces %s denial without protected I/O or lifecycle repair', name => fixture(async f => {
    await openApplicationStep(f);
    if (name === 'budget') expect((await f.capability.fetch(wire('consume-only-slot'))).status).toBe(200);
    else f.revoke();
    const before = await f.activity.getBrowserDetail();
    const issued = f.sent.map(request => ({ method: request.method, url: request.url }));
    await capture(async events => {
      const denied = await f.capability.fetch(wire());
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ code: 'OPERATOR_CAPABILITY_DENIED' });
      expect(f.sent.map(request => ({ method: request.method, url: request.url }))).toEqual(issued);
      expect((await f.activity.getBrowserDetail())!.executionStatus).toBe(before!.executionStatus);
      expect(events).toContainEqual(expect.objectContaining({ outcome: 'denied', activityId: f.activityId, generation: 1 }));
      privateWire(events);
    });
  }, { operationLimit: 1 }));

  it('logging outage preserves exact cache bytes and original capacity', () => fixture(async f => {
    await openApplicationStep(f);
    await capture(async () => {
      const first = await f.capability.fetch(wire());
      expect(first.status).toBe(200);
      const body = await first.text();
      f.restart();
      expect(await (await f.capability.fetch(wire())).text()).toBe(body);
      expect((await f.activity.getBrowserDetail())!.executionStatus).toBe('running');
    }, true);
  }));
});

describe('protected raw parent execution evidence', () => {
  const options = { managedProviderDefault: false, repositoryOnly: true, managedInference: true };
  const inputFor = async (f: DispatcherFixture) => ({ generation: 1, plan: (await f.activity.getRuntimePlan())!,
    env: f.environment, current: () => f.activity.operatorGenerationCurrent(1), waitUntil: f.waitUntil });

  it('REQ-OPERATOR-003/007/047: the trusted model transport never opens a running Host session', () => fixture(async f => {
    const input = await inputFor(f);
    const calls: string[] = [];
    const { response } = await managedHttp({ ...input, current: async () => true }, async request => {
      calls.push(request.url);
      return new Response('original model response');
    });
    expect(await response.text()).toBe('original model response');
    expect(calls).toEqual(['https://api.openai.com/v1/chat/completions']);
    expect(f.ownerPortRequests).toEqual([]);
    expect(f.childSubmissions).toEqual([]);
  }, options));

  it.each(['revoked', 'deadline', 'changed route', 'changed digest', 'cancelled'] as const)(
    'REQ-OPERATOR-007: profile discovery refuses %s without fallback or changes to admitted work', fault => fixture(async f => {
      const input = { ...await inputFor(f), current: async () => true };
      const before = structuredClone(input.plan.receipt);
      const { selection } = await discoverDispatcherOwnerProfile(input);
      const controller = new AbortController();
      if (fault === 'revoked') f.revokeSession();
      if (fault === 'cancelled') controller.abort();
      if (fault === 'changed route') f.changeInferenceAuthority('route');
      if (fault === 'deadline') input.plan.deadline = Date.now();
      await expect(discoverDispatcherOwnerProfile({ ...input, signal: controller.signal }, fault === 'changed digest'
        ? { ...selection, profileDigest: 'a'.repeat(64) } : selection)).rejects.toThrow();
      expect(input.plan.receipt).toEqual(before);
      expect(f.childSubmissions).toEqual([]);
      expect(f.ownerPortRequests).toEqual([]);
      expect(f.sent).toEqual([]);
    }, options));

  it.each(['forward', 'body-read', 'status'] as const)(
    'REQ-OPERATOR-078/082: transport preserves the original %s failure without sending via a Host', fault => fixture(async f => {
      const original = new Error('ORIGINAL_OWNER_FAILURE', { cause: new Error('ORIGINAL_OWNER_CAUSE') });
      const input = { ...await inputFor(f), current: async () => true };
      const work = managedHttp(input, async () => {
        if (fault === 'forward') throw original;
        if (fault === 'status') return new Response('ORIGINAL_UPSTREAM_BODY_é🦊', { status: 503 });
        return new Response(new ReadableStream<Uint8Array>({ start(controller) { controller.error(original); } }));
      });
      if (fault === 'forward') await expect(work).rejects.toBe(original);
      else {
        const { response } = await work;
        if (fault === 'body-read') await expect(response.text()).rejects.toBe(original);
        else {
          expect(response.status).toBe(503);
          expect(await response.text()).toBe('ORIGINAL_UPSTREAM_BODY_é🦊');
        }
      }
      expect(f.ownerPortRequests).toEqual([]);
      expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
    }, options));

  it('REQ-OPERATOR-007/048: private profile retains the original selection digest without giving it to the application', () => fixture(async f => {
    const plan = (await f.activity.getRuntimePlan())!;
    const input = { generation: 1, plan, env: f.environment, current: async () => true };
    const { selection } = await discoverDispatcherOwnerProfile(input);
    const selected = { source: 'managed', provider: 'codeflare-gateway', model: 'approved', api: 'openai-completions', reasoningLevel: 'off' };
    expect(selection).toEqual({ ...selected, routeId: 'approved', profileDigest: await digest(JSON.stringify(selected)) });
    f.activity = f.restart();
    const cold = (await f.activity.getRuntimePlan())!;
    expect((await discoverDispatcherOwnerProfile({ ...input, plan: cold }, selection)).selection).toEqual(selection);
    expect(f.childSubmissions).toEqual([]);
    expect(f.ownerPortRequests).toEqual([]);
    expect(f.sent).toEqual([]);
  }, { managedProviderDefault: false, repositoryOnly: true, managedInference: true }));

  it('REQ-OPERATOR-091: missing archive capability cannot replace a managed reply or its original failure', () => fixture(async f => {
    const observations: string[] = [];
    const input = { ...await inputFor(f), current: async () => true,
      raw: { activityId: f.activityId, generation: 1, loggingEnabled: true,
        privateArchive: (stage: string) => { observations.push(stage); } },
      archive: async () => { throw Error('PRIVATE_ARCHIVE_FAILURE'); } };
    const original = Error('ORIGINAL_TRANSPORT_FAILURE');
    const { response } = await managedHttp(input, async () => new Response('ORIGINAL_REPLY'));
    expect(await response.text()).toBe('ORIGINAL_REPLY');
    await expect(managedHttp(input, async () => { throw original; })).rejects.toBe(original);
    expect(observations).toEqual(['interceptor-archive-unavailable', 'interceptor-archive-unavailable']);
  }, options));

  it('REQ-OPERATOR-090/082: throwing raw console cannot change configured-owner response bytes or replace the original transport failure', () =>
    fixture(async f => {
      const original = new Error('ORIGINAL_TRANSPORT_FAILURE_WITH_CONSOLE_DOWN');
      const input = { generation: 1, plan: (await f.activity.getRuntimePlan())!, env: f.environment, current: async () => true };
      for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => { throw new Error('OPTIONAL_CONSOLE_DOWN'); });
      const { response } = await managedHttp(input, async () => new Response('FULL_ORIGINAL_RESPONSE_é🦊'));
      expect(await response.text()).toBe('FULL_ORIGINAL_RESPONSE_é🦊');
      await expect(managedHttp(input, async () => { throw original; })).rejects.toBe(original);
      expect(f.ownerPortRequests).toEqual([]);
    }, { managedProviderDefault: false, repositoryOnly: true, managedInference: true }));
});
