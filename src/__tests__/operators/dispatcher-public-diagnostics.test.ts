import { describe, expect, it, vi } from 'vitest';
import { receiptCorrelation } from '../../operators/dispatcher-public-diagnostics';
import { hashDiagnostic } from '../../operators/dispatcher-diagnostics-wire';
import { fixture, openApplicationStep, diagnosticsBrowser, diagnosticTraversal, denyDiagnosticWrites, genericWire } from './fixtures/dispatcher-production';

describe('REQ-OPERATOR-080/081: parent-owned assessment evidence', () => {
  it('separates delayed assessment outcomes even when both instances issued submission 1', () => {
    const first = { id: 'PRIVATE_FIRST', requestId: 'PRIVATE_A', submissionId: 1 };
    const next = { id: 'PRIVATE_NEXT', requestId: 'PRIVATE_B', submissionId: 1 };
    const events = [next, first].map(receipt => receiptCorrelation(structuredClone(receipt), receipt));
    expect(events).toMatchObject([{ rootDigest: hashDiagnostic(next.id) }, { rootDigest: hashDiagnostic(first.id) }]);
    expect(events[0].submissionDigest).not.toEqual(events[1].submissionDigest);
    expect(JSON.stringify(events)).not.toContain('PRIVATE_');
    for (const crossed of [{ ...first, id: next.id }, { ...first, requestId: next.requestId }, { ...first, submissionId: 2 }]) {
      expect(() => receiptCorrelation(crossed, first)).toThrow(/binding/);
    }
  });

  it.each(['prompt', 'args', 'result', 'sql', 'attemptId', 'batchSequence', 'source'])(
    'rejects child %s observations without affecting the original activity', field => fixture(async f => {
      await openApplicationStep(f);
      const before = await f.activity.getBrowserDetail();
      const response = await f.capability.fetch(genericWire('diagnostic/runtime', { [field]: 'PRIVATE_VALUE' }));
      expect(response.status).toBe(403);
      expect(await f.activity.getBrowserDetail()).toEqual(before);
      expect(JSON.stringify(await diagnosticTraversal(diagnosticsBrowser(f)))).not.toContain('PRIVATE_VALUE');
      expect(f.sent).toEqual([]);
    }, { repositoryOnly: true, loggingEnabled: true }));

  it.each([false, true])('passive diagnosis preserves the original operation and owner after reconstruction, logging=%s', loggingEnabled =>
    fixture(async f => {
      await openApplicationStep(f);
      f.setCurrentLogging(!loggingEnabled);
      const read = genericWire('source', { operationId: 'PRIVATE_READ', url: 'https://api.github.com/repos/owner/repo' });
      expect((await f.capability.fetch(read)).status).toBe(200);
      await f.drainBackground();
      const restored = f.restart();
      const before = await restored.getBrowserDetail();
      const schedules = await restored.listSchedules();
      const deadline = (await restored.getRuntimePlan())!.deadline;
      expect(await restored.getDispatcherDiagnostics('e'.repeat(64))).toBeNull();
      for (const view of ['summary', 'history', 'export'] as const) {
        expect(await restored.getDispatcherDiagnosticsV2('e'.repeat(64), { view })).toMatchObject({ status: 404 });
        const result = await restored.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view });
        expect(result).toMatchObject({ status: 200, value: { highWater: { operations: 1 } } });
        expect(JSON.stringify(result)).not.toMatch(/PRIVATE_READ|api.github.com|private\.jwt/);
      }
      const metadata = await restored.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
      expect(metadata).toMatchObject({ status: 200, value: { rawCapture: loggingEnabled
        ? { status: 'verified', pending: 0, unacknowledged: 0, verified: expect.any(Number) }
        : { status: 'disabled', verified: null } } });
      expect(await restored.getBrowserDetail()).toEqual(before);
      expect((await restored.getRuntimePlan())!.deadline).toBe(deadline);
      expect(await restored.listSchedules()).toEqual(schedules);
      expect(f.childSubmissions).toEqual([]);
      expect(f.sent).toHaveLength(1);
    }, { repositoryOnly: true, loggingEnabled }));

  it('an unacknowledged archive stays visible after successful capture and a cold owner read', () => fixture(async f => {
    await openApplicationStep(f);
    const request = (operationId: string) => f.capability.fetch(genericWire('source', {
      operationId, url: 'https://api.github.com/repos/owner/repo' }));
    await f.mutateEvidence(async storage => {
      const get = storage.get.bind(storage);
      // Only acknowledgement readback fails. Leave the protected request,
      // durable writes, and Activity authentication completely undisturbed.
      const missing = vi.spyOn(storage, 'get').mockImplementation((async (key: string) => {
        if (typeof key === 'string' && key.startsWith('operator-raw:v1:') && key.endsWith('/receipt')) return undefined;
        return get(key);
      }) as typeof storage.get);
      try {
        expect((await request('first')).status).toBe(200);
        await f.drainBackground();
      } finally { missing.mockRestore(); }
    });
    const capture = async (activity = f.activity) => {
      const summary = await activity.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
      if (summary.status !== 200) throw new Error('Missing capture summary');
      return summary.value.rawCapture as { verified: number; unacknowledged: number };
    };
    const failed = await capture();
    expect(failed).toMatchObject({ status: 'unacknowledged', pending: 0, verified: 0, missing: null });
    expect(failed.unacknowledged).toBeGreaterThan(0);
    f.activity = f.restart();
    expect(await capture()).toEqual(failed);
    await f.drainBackground();
    expect(await capture()).toEqual(failed); // passive reads cannot drive recovery
    expect((await request('second')).status).toBe(200);
    await f.drainBackground();
    const restored = await capture(f.restart());
    expect(restored).toMatchObject({ status: 'unacknowledged', pending: 0, unacknowledged: failed.unacknowledged });
    expect(restored.verified).toBeGreaterThan(failed.unacknowledged);
    expect(f.sent).toHaveLength(2);
  }, { repositoryOnly: true, loggingEnabled: true }));

  it('recorder refusal cannot grant a retry or replace the original response', () => fixture(async f => {
    await openApplicationStep(f);
    await denyDiagnosticWrites(f);
    try {
      const read = () => f.capability.fetch(genericWire('source', { operationId: 'one', url: 'https://api.github.com/repos/owner/repo' }));
      const result = await read();
      expect(result.status).toBe(200);
      expect(await (await read()).text()).toEqual(await result.text());
      expect(f.sent).toHaveLength(1);
      expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
    } finally { vi.restoreAllMocks(); }
  }, { repositoryOnly: true, loggingEnabled: true }));
});
