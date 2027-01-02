/// <reference types="@cloudflare/vitest-plugin/types" />
import { capacityReceipt, capacitySourceUrl, diagnosticJson, diagnosticsBrowser, diagnosticTraversal,
  digest, discoverRetained, fixture, genericWire, openApplicationStep, sourceRead, start, withCollectedLargeLogs,
  writableApplication, type DiagnosticRecord, type DispatcherFixture } from './fixtures/dispatcher-production';
import { describe, expect, it, vi } from 'vitest';
import { setLogLevel } from '../../lib/logger';
import * as assessments from '../../operators/dispatcher-assessment';

const receipt = (operationId: string) => genericWire('receipt', { operationId });
const missing = { code: 'OPERATOR_CAPABILITY_DENIED', reason: 'receipt-unavailable', disposition: 'operation-local' };
const stale = { code: 'OPERATOR_CAPABILITY_DENIED', reason: 'execution-inactive', disposition: 'authority-denied' };
const privateData = /PRIVATE_|inline-secret|api\.github\.com|private transport failure|owner@example|private\.jwt/;

// Observe the actual structured pipeline output. A missing receipt never went through
// the same recorder as a failed tool; checking only the timeline misses the false alarm.
async function pipeline(f: DispatcherFixture, action: () => Promise<void>) {
  return withCollectedLargeLogs(true, async output => {
    setLogLevel('info');
    try { await action(); await f.drainBackground(); }
    finally { setLogLevel('silent'); }
    return output.flatMap(args => {
      if (typeof args[0] !== 'string') return [];
      try {
        const { module, data } = JSON.parse(args[0]);
        return module === 'operator-inference' && data?.activityId === f.activityId
          ? [data as { generation: number; stage: string; outcome: string; requestDigest?: string }] : [];
      } catch { return []; }
    });
  });
}

describe('REQ-OPERATOR-047/062/063/103: prior receipt probes are not failed attempts', () => {
  it('keeps an authorized metadata miss local, then charges and sends the original GET only once', () => fixture(async f => {
    await openApplicationStep(f);
    const id = 'pr-17-policy-0-bot';
    const path = '/v1/dispatcher/receipt';
    const requestDigest = await digest(JSON.stringify({ path, body: { operationId: id } }));
    const probe = await pipeline(f, async () => {
      const response = await f.capability.fetch(receipt(id));
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(missing);
    });
    expect(f.sent).toEqual([]);
    const get = diagnosticsBrowser(f);
    expect(await diagnosticJson(await get())).toMatchObject({ highWater: { operations: 0 },
      diagnosis: { firstFailure: null, failedId: null, unresolvedCount: 0 } });
    const url = 'https://api.github.com/users/example%5Bbot%5D';
    const original = await f.capability.fetch(sourceRead(id, url));
    expect(original.status).toBe(200);
    f.activity = f.restart();
    expect(await capacityReceipt(f, id)).toMatchObject({ operationCount: 1, phase: 'completed', method: 'GET' });
    expect(await (await f.capability.fetch(sourceRead(id, url))).text()).toBe(await original.text());
    const history = await diagnosticTraversal(get);
    expect(history.records.filter(row => row.outcome === 'failed')).toEqual([]);
    expect(f.sent.map(req => [req.method, req.url])).toEqual([['GET', url]]);

    // Positive control: an actual stale grant is still observable, and is
    // indistinguishable to the caller for an existing and a missing key.
    const denied = await pipeline(f, async () => {
      for (const key of [id, 'absent']) {
        const response = await f.staleCapability.fetch(receipt(key));
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual(stale);
      }
    });
    expect(denied).toContainEqual(expect.objectContaining({ stage: 'authority', outcome: 'denied' }));
    expect(JSON.stringify(denied)).not.toMatch(/pr-17|absent|inline-secret|api\.github/);
    expect(probe).not.toContainEqual(expect.objectContaining({ requestDigest, stage: 'authority', outcome: 'denied' }));
    expect(probe.filter(row => ['denied', 'failed'].includes(row.outcome))).toEqual([]);
  }, { repositoryOnly: true, loggingEnabled: true, operationLimit: 1 }));

  it('does not silently downgrade an invalid retained-source proof to an ordinary miss', () => fixture(async f => {
    await openApplicationStep(f);
    const operationId = 'PRIVATE_SOURCE';
    expect((await f.capability.fetch(sourceRead(operationId, capacitySourceUrl))).status).toBe(200);
    const original = await capacityReceipt(f, operationId);
    const rejected = await pipeline(f, async () => {
      const response = await f.capability.fetch(genericWire('receipt', { operationId, sourceResponse: {
        url: capacitySourceUrl, generation: 1, requestDigest: original.requestDigest, responseDigest: 'a'.repeat(64) } }));
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual(missing);
    });
    expect(rejected).toContainEqual(expect.objectContaining({ outcome: 'denied' }));
    expect(JSON.stringify(rejected)).not.toMatch(privateData);
    expect(await capacityReceipt(f, operationId)).toEqual(original);
    expect(f.sent.map(req => req.method)).toEqual(['GET']);
  }, { repositoryOnly: true, loggingEnabled: true }));
});

// Public SDK boundary only. Hold one admitted assessment pending while the real
// parent serves its declared tool. No model, generated agent or live child runs.
async function pendingTool(f: DispatcherFixture) {
  const deliveries: string[] = [];
  const observations: string[] = [];
  vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) => {
    deliveries.push(id);
    return { id, requestId, submissionId: 1 } as assessments.AssessmentReceipt;
  });
  vi.spyOn(assessments, 'readAssessment').mockImplementation(async (_, receipt) => {
    observations.push(receipt.id);
    return null;
  });
  vi.spyOn(assessments, 'abortAssessment').mockResolvedValue(undefined);
  const inputDigest = (await f.activity.getRuntimePlan())!.receipt.intentDigest;
  await start(f);
  expect(deliveries).toEqual([expect.any(String)]);
  expect(observations).toEqual(deliveries);
  const binding = { generation: 1, activityId: f.activityId, artifactDigest: f.artifactDigest,
    assessmentId: deliveries[0], inputDigest };
  return { deliveries, observations, read: () => f.activity.readAssessmentTool(binding, 'research', {}, 7, 'PRIVATE_CALL') };
}

const releaseUrl = `${capacitySourceUrl}/releases/tags/v1`;
const toolOptions = { repositoryOnly: true, managedProviderDefault: true, sourceResponseBytes: 65536,
  applicationPlan: async (body: Record<string, unknown>, api: Fetcher) => {
    if (body.kind === 'prepare') return { kind: 'dispatch', instructions: 'Assess release', message: 'Find changes',
      tools: [{ name: 'research', description: 'Read one release' }], checkpoint: null, context: null };
    if (body.kind !== 'tool') throw Error('Unexpected follow-up');
    const reply = await api.fetch(sourceRead('PRIVATE_RELEASE', releaseUrl, { method: 'GET' }));
    // The pinned client converts a TransportDenied into a content-free 403.
    // Neither this wrapper nor a child-provided message can classify the source.
    if (!reply.ok) return new Response('PRIVATE_FAKE_AUTH_ERROR', { status: 403 });
    const { status } = await reply.json<{ status: number }>();
    return { found: status === 200 };
  } };

describe('REQ-OPERATOR-081/082/084/229/231: original tool outcome at the owner boundary', () => {
  it('does not turn a committed read refusal into an uncertain effect if the warning sink throws', () => fixture(async f => {
    await openApplicationStep(f);
    f.throwTransport();
    const request = () => f.capability.fetch(sourceRead('PRIVATE_REFUSAL', releaseUrl));
    const broken = vi.spyOn(console, 'warn').mockImplementation(() => { throw Error('PRIVATE_WARNING'); });
    setLogLevel('warn');
    try {
      const original = await request();
      expect(original.status).toBe(422);
      expect(await original.json()).toEqual({ code: 'OPERATOR_SOURCE_UNAVAILABLE' });
    } finally { broken.mockRestore(); setLogLevel('silent'); }
    await f.drainBackground();
    f.activity = f.restart();
    expect((await request()).status).toBe(422);
    const get = diagnosticsBrowser(f);
    const { records } = await diagnosticTraversal(get);
    expect(records.filter(row => row.code === 'effect-unknown')).toEqual([]);
    expect(await diagnosticJson(await get())).toMatchObject({ diagnosis: { publicCode: 'source-transport',
      transportStatus: 422, unresolvedCount: 0 } });
    expect(f.sent.map(req => req.url)).toEqual([releaseUrl]);
  }, { repositoryOnly: true, loggingEnabled: true }));

  it.each([true, false])('a handled source 404 and exact task replay create no failure or second request, logging=%s', loggingEnabled =>
    fixture(async f => {
      f.release({ message: 'Not Found' }, 404);
      const tool = await pendingTool(f);
      expect(await tool.read()).toBe('{"found":false}');
      await f.drainBackground();
      f.activity = f.restart();
      f.throwTransport();
      expect(await tool.read()).toBe('{"found":false}');
      const get = diagnosticsBrowser(f);
      expect(await diagnosticJson(await get())).toMatchObject({ highWater: { operations: 1 }, diagnosis: {
        firstFailure: null, failedId: null, settlement: 'pending', unresolvedCount: 0 } });
      expect((await diagnosticTraversal(get)).records.filter(row => row.outcome === 'failed')).toEqual([]);
      expect(f.sent.map(req => req.url)).toEqual([releaseUrl]);
      expect(tool.observations).toEqual(tool.deliveries);
    }, { ...toolOptions, loggingEnabled }));

  it.each([true, false].flatMap(loggingEnabled => [
    { loggingEnabled, fault: 'fetch', publicCode: 'source-transport' },
    { loggingEnabled, fault: 'envelope', publicCode: 'source-incomplete' },
    { loggingEnabled, fault: 'reflection', publicCode: 'source-secret' },
  ]))('retains the $fault failure behind the child 403 once, with logging=$loggingEnabled',
    ({ loggingEnabled, fault, publicCode }) => fixture(async f => {
      const tool = await pendingTool(f);
      if (fault === 'fetch') f.throwTransport();
      else if (fault === 'reflection') f.release({ reflected: 'private.jwt' });
      else f.release('x'.repeat(65500)); // body fits; its encoded source envelope does not
      await expect(tool.read()).rejects.toThrow();
      await f.drainBackground();
      f.activity = f.restart();
      f.restoreTransport();
      f.release({ tag_name: 'v1' });
      await expect(tool.read()).rejects.toThrow(); // immutable original 422, not a fresh GET
      await f.drainBackground();
      f.activity = f.restart();
      await f.drainBackground();
      const get = diagnosticsBrowser(f);
      const before = await f.activity.listSchedules();
      const children = f.childSubmissions.length;
      const summary = await diagnosticJson<{ diagnosis: { failedId: string } }>(await get());
      const { records } = await diagnosticTraversal(get);
      const operations = records.filter(row => row.kind === 'operation');
      expect(operations).toMatchObject([{ operationKind: 'source-read', status: 'completed', ordinal: 0,
        association: 'verified', correlation: { taskId: 7, toolCallDigest: await digest(JSON.stringify(['PRIVATE_CALL', 'research'])) } }]);
      const [operation] = operations;
      const correlation = { ...operation.correlation, requestDigest: operation.requestDigest };
      const cause = { service: 'github', publicCode, transportStatus: 422, operationId: operation.id,
        timestamp: expect.any(Number), durationMs: expect.any(Number) };
      expect(operation).toMatchObject({ cause });
      expect.soft(summary).toMatchObject({ activityId: f.activityId, binding: { generation: 1 },
        capture: loggingEnabled ? 'enabled' : 'disabled', highWater: { operations: 1 }, diagnosis: {
          state: 'observed-failure', settlement: 'pending', unresolvedCount: 0, unresolvedEffects: [],
          firstFailure: { boundary: 'effect', correlation, cause, previousSuccess: { boundary: 'submission' } },
          publicCode, transportStatus: 422, failedId: loggingEnabled ? expect.stringMatching(/^e-/) : operation.id } });
      expect(summary).not.toHaveProperty('diagnosis.authFailure');
      const failed = records.filter(row => row.outcome === 'failed');
      if (loggingEnabled) {
        expect.soft(failed).toMatchObject([{ id: summary.diagnosis.failedId, origin: 'originating', boundary: 'effect',
          correlation, cause }]);
        expect.soft(records.filter(row => row.boundary === 'effect' && ['committed', 'completed'].includes(row.outcome!))).toEqual([]);
      } else expect(records.filter(row => row.kind === 'event')).toEqual([]);
      const evidenceId = loggingEnabled ? summary.diagnosis.failedId : operation.id;
      const route = `/diagnostics/v2/records/${evidenceId}`;
      const detail = await diagnosticJson<{ record: DiagnosticRecord }>(await get(route));
      expect.soft(detail.record).toMatchObject({ id: evidenceId, cause });
      expect(detail.record.cause).toEqual(operation.cause);
      if (loggingEnabled) expect(detail).toMatchObject({ capsule: { affectedOperations: [
        { operationDigest: operation.operationDigest, effect: 'read', status: 'completed' }],
        affectedOperationsOmitted: 0, uncertainty: 'none-observed' } });
      const exported = await diagnosticTraversal(get, '/diagnostics/v2/export');
      expect(exported.records).toEqual(records);
      for (const path of ['/diagnostics/v2', route, '/diagnostics/v2/history', '/diagnostics/v2/export']) {
        const foreign = await get(path, 'foreign@example.test');
        expect(foreign.status).toBe(404);
        expect(foreign.headers.get('cache-control')).toBe('no-store');
        expect(await foreign.text()).toBe(await (await get(path, 'foreign@example.test', 'GET', 'not-an-activity')).text());
      }
      expect(await diagnosticJson(await get())).toMatchObject({ diagnosis: summary.diagnosis });
      expect(JSON.stringify([summary, detail, records])).not.toMatch(privateData);
      expect(await f.activity.listSchedules()).toEqual(before);
      expect(f.childSubmissions).toHaveLength(children);
      expect(tool.observations).toEqual(tool.deliveries);
      expect(f.sent.map(req => [req.method, req.url])).toEqual([['GET', releaseUrl]]);
    }, { ...toolOptions, loggingEnabled }));
});

describe('REQ-OPERATOR-081/082/083/084: child failure provenance', () => {
  it.each([true, false])('retains the child report separately from a completed read across restart, logging=%s', loggingEnabled =>
    fixture(async f => {
      const tool = await pendingTool(f);
      await expect(tool.read()).rejects.toThrow('Assessment read denied');
      await f.drainBackground();
      f.activity = f.restart();
      const get = diagnosticsBrowser(f);
      const summary = await diagnosticJson<{ diagnosis: { failedId: string | null } }>(await get());
      const childFailure = { reason: 'result-serialization', status: 422, durationMs: expect.any(Number) };
      expect(summary).toMatchObject({ capture: loggingEnabled ? 'enabled' : 'disabled', diagnosis: {
        code: 'tool-failed', childFailure, transportStatus: 422, unresolvedCount: 0,
        firstFailure: { boundary: 'tool', childFailure, correlation: { taskId: 7 },
          previousSuccess: { boundary: 'effect', correlation: { taskId: 7, logicalOrdinal: 0 } } } } });
      expect(summary).not.toHaveProperty('diagnosis.firstFailure.cause');
      expect(summary).not.toHaveProperty('diagnosis.transportReason');
      const { records } = await diagnosticTraversal(get);
      const operations = records.filter(row => row.kind === 'operation');
      expect(operations).toMatchObject([{ status: 'completed', operationKind: 'source-read' }]);
      expect(operations[0]).not.toHaveProperty('cause');
      const failures = records.filter(row => row.outcome === 'failed');
      if (loggingEnabled) {
        expect(failures).toMatchObject([{ id: summary.diagnosis.failedId, boundary: 'tool', origin: 'catching', childFailure }]);
        expect(failures[0].correlation).not.toHaveProperty('logicalOrdinal');
        const detail = await diagnosticJson(await get(`/diagnostics/v2/records/${summary.diagnosis.failedId}`));
        expect(detail).toMatchObject({ record: failures[0], capsule: { uncertainty: 'none-observed', affectedOperationsOmitted: 0,
          affectedOperations: [{ operationDigest: operations[0].operationDigest, effect: 'read', status: 'completed' }] } });
      } else {
        expect(summary.diagnosis.failedId).toBeNull();
        expect(records).toEqual(operations);
      }
      expect((await diagnosticTraversal(get, '/diagnostics/v2/export')).records).toEqual(records);
      expect(JSON.stringify([summary, records])).not.toMatch(privateData);
      expect(f.sent.map(req => req.url)).toEqual([releaseUrl]);
      expect(tool.observations).toEqual(tool.deliveries);
    }, { ...toolOptions, loggingEnabled, applicationPlan: async (body, api) => {
      if (body.kind !== 'tool') return toolOptions.applicationPlan(body, api);
      for (let i = 0; i < 2; i++) expect((await api.fetch(sourceRead('PRIVATE_READ', releaseUrl))).status).toBe(200);
      return new Response('PRIVATE_BODY', { status: 422, headers: { 'x-codeflare-dispatcher-failure': 'result-serialization' } });
    } }));

  it('does not borrow an earlier invocation or trust an incompatible child report', () => {
    let calls = 0;
    return fixture(async f => {
      const tool = await pendingTool(f);
      await tool.read();
      await expect(tool.read()).rejects.toThrow();
      await f.drainBackground();
      const get = diagnosticsBrowser(f);
      const { records } = await diagnosticTraversal(get);
      const failed = records.find(row => row.outcome === 'failed')!;
      expect(await diagnosticJson(await get(`/diagnostics/v2/records/${failed.id}`))).toMatchObject({
        record: { childFailure: { status: 503, reason: 'unclassified-response', durationMs: expect.any(Number) } },
        capsule: { uncertainty: 'none-observed', affectedOperations: [], affectedOperationsOmitted: 0 },
      });
      expect(failed).not.toHaveProperty('cause');
      expect(failed.error).not.toHaveProperty('transportReason');
      expect(f.sent.map(req => req.url)).toEqual([releaseUrl]);
    }, { ...toolOptions, loggingEnabled: true, applicationPlan: async (body, api) => {
      if (body.kind !== 'tool' || !calls++) return toolOptions.applicationPlan(body, api);
      return new Response('{"reason":"policy-denied","private":"PRIVATE_BODY"}', { status: 503,
        headers: { 'x-codeflare-dispatcher-failure': 'transport-denied' } });
    } });
  });

  it('keeps bounded same-call reads with explicit omissions, never a made-up failing read', () => fixture(async f => {
    const tool = await pendingTool(f);
    await expect(tool.read()).rejects.toThrow();
    await f.drainBackground();
    const get = diagnosticsBrowser(f);
    const { records } = await diagnosticTraversal(get);
    const failure = records.find(row => row.outcome === 'failed')!;
    const detail = await diagnosticJson(await get(`/diagnostics/v2/records/${failure.id}`));
    const expected = records.filter(row => row.kind === 'operation').sort((a, b) => Number(a.ordinal) - Number(b.ordinal))
      .slice(0, 8).map(row => ({ operationDigest: row.operationDigest, effect: 'read', status: 'completed' }));
    expect(expected).toHaveLength(8);
    expect(detail).toMatchObject({ record: { childFailure: { status: 422, reason: 'unclassified-response' } },
      capsule: { uncertainty: 'evidence-incomplete', affectedOperations: expected, affectedOperationsOmitted: 1 } });
    expect(f.sent).toHaveLength(9);
  }, { ...toolOptions, loggingEnabled: true, applicationPlan: async (body, api) => {
    if (body.kind !== 'tool') return toolOptions.applicationPlan(body, api);
    for (let i = 0; i < 9; i++) expect((await api.fetch(sourceRead(`PRIVATE_READ_${i}`, releaseUrl))).status).toBe(200);
    return new Response('PRIVATE_BODY', { status: 422, headers: { 'x-codeflare-dispatcher-failure': 'PRIVATE_REASON' } });
  } }));

  it.each([true, false])('retains an application-plan refusal through its outer fence, logging=%s', loggingEnabled =>
    fixture(async f => {
      await start(f);
      await f.drainBackground();
      f.activity = f.restart();
      const get = diagnosticsBrowser(f);
      const childFailure = { reason: 'type-error', status: 422, durationMs: expect.any(Number) };
      const result = await diagnosticJson(await get());
      expect(result).toMatchObject({ fence: { boundary: 'continuation', code: 'continuation-not-ready' },
        diagnosis: { firstFailure: { boundary: 'continuation', childFailure, step: { name: 'application-plan' } } } });
      const { records } = await diagnosticTraversal(get);
      expect(records.filter(row => row.outcome === 'failed')).toMatchObject(loggingEnabled
        ? [{ boundary: 'continuation', childFailure, step: { name: 'application-plan' } }] : []);
      expect(f.sent).toEqual([]);
    }, { ...toolOptions, loggingEnabled, applicationPlan: () => new Response('PRIVATE_BODY', { status: 422,
      headers: { 'x-codeflare-dispatcher-failure': 'type-error' } }) }));
});

describe('REQ-OPERATOR-081/082/231: tool refused without a journal reservation', () => {
  it.each([true, false])('keeps an exact parent operation conflict ahead of the child transport wrapper, logging=%s', loggingEnabled =>
    fixture(async f => {
      const tool = await pendingTool(f);
      await expect(tool.read()).rejects.toThrow();
      await f.drainBackground();
      f.activity = f.restart();
      const get = diagnosticsBrowser(f);
      const summary = await diagnosticJson(await get());
      expect(summary).toMatchObject({ highWater: { operations: 1 }, diagnosis: { transportStatus: 409,
        transportReason: 'operation-conflict', transportDisposition: 'operation-local', unresolvedCount: 0,
        firstFailure: { boundary: 'effect', correlation: { taskId: 7 }, previousSuccess: { boundary: 'effect' } } } });
      expect(summary).not.toHaveProperty('diagnosis.childFailure');
      const { records } = await diagnosticTraversal(get);
      expect(records.filter(row => row.outcome === 'failed')).toMatchObject(loggingEnabled ? [{
        boundary: 'effect', error: { transportStatus: 409, transportReason: 'operation-conflict' } }] : []);
      expect(f.sent.map(req => req.url)).toEqual([releaseUrl]);
    }, { ...toolOptions, loggingEnabled, applicationPlan: async (body, api) => {
      if (body.kind !== 'tool') return toolOptions.applicationPlan(body, api);
      expect((await api.fetch(sourceRead('PRIVATE_READ', releaseUrl))).status).toBe(200);
      expect((await api.fetch(sourceRead('PRIVATE_READ', capacitySourceUrl))).status).toBe(409);
      return new Response(null, { status: 403, headers: { 'x-codeflare-dispatcher-failure': 'transport-denied' } });
    } }));

  it.each([true, false])('keeps the operation limit distinct from a login failure, logging=%s', loggingEnabled =>
    fixture(async f => {
      const tool = await pendingTool(f);
      await expect(tool.read()).rejects.toThrow();
      await f.drainBackground();
      f.activity = f.restart();
      const get = diagnosticsBrowser(f);
      const summary = await diagnosticJson(await get());
      expect(summary).toMatchObject({ highWater: { operations: 1 }, diagnosis: { code: 'capacity-exhausted',
        firstFailure: { boundary: 'admission', code: 'capacity-exhausted', correlation: { taskId: 7 },
          previousSuccess: { boundary: 'effect', correlation: { logicalOrdinal: 0 } } },
        transportReason: 'operation-limit', transportDisposition: 'authority-denied', transportStatus: 403 } });
      expect(summary).not.toHaveProperty('diagnosis.authFailure');
      const { records } = await diagnosticTraversal(get);
      expect(records.filter(row => row.outcome === 'failed')).toMatchObject(loggingEnabled ? [{ code: 'capacity-exhausted' }] : []);
      expect(f.sent.map(req => req.url)).toEqual([capacitySourceUrl]);
    }, { ...toolOptions, loggingEnabled, operationLimit: 1, applicationPlan: async (body, api) => {
      if (body.kind === 'tool') expect((await api.fetch(sourceRead('PRIVATE_ALLOWED', capacitySourceUrl))).status).toBe(200);
      return toolOptions.applicationPlan(body, api);
    } }));

  it.each([true, false].flatMap(loggingEnabled => [true, false].map(policy => ({ loggingEnabled, policy }))))(
    'distinguishes a host refusal from a child 403, policy=$policy, logging=$loggingEnabled', ({ loggingEnabled, policy }) =>
      fixture(async f => {
        const tool = await pendingTool(f);
        await expect(tool.read()).rejects.toThrow();
        await f.drainBackground();
        f.activity = f.restart();
        const get = diagnosticsBrowser(f);
        const summary = await diagnosticJson(await get());
        const expected = policy ? { boundary: 'admission', code: 'authority-denied' } : { boundary: 'tool', code: 'tool-failed' };
        expect(summary).toMatchObject({ highWater: { operations: 0 }, diagnosis: { state: 'observed-failure',
          firstFailure: { ...expected, correlation: { taskId: 7 }, transportStatus: 403 }, transportStatus: 403,
          ...(policy ? { transportReason: 'policy-denied', transportDisposition: 'operation-local' } : {}) } });
        expect(summary).not.toHaveProperty('diagnosis.authFailure');
        expect(summary).not.toHaveProperty('diagnosis.firstFailure.cause');
        if (!policy) expect(summary).not.toHaveProperty('diagnosis.transportReason');
        const { records } = await diagnosticTraversal(get);
        expect(records.filter(row => row.outcome === 'failed')).toMatchObject(loggingEnabled ? [expected] : []);
        expect(JSON.stringify([summary, records])).not.toMatch(privateData);
        expect(f.sent).toEqual([]);
      }, { ...toolOptions, loggingEnabled, applicationPlan: async (body, api) => {
        if (body.kind !== 'tool') return toolOptions.applicationPlan(body, api);
        if (policy) {
          const denied = await api.fetch(sourceRead('PRIVATE_REFUSED', 'https://api.github.com/user'));
          expect(await denied.json()).toMatchObject({ reason: 'policy-denied', disposition: 'operation-local' });
        }
        return new Response('PRIVATE_FAKE_AUTH_ERROR', { status: 403 });
      } }));
});

describe('REQ-OPERATOR-047/062/081/095: one uncertain write is one incident', () => {
  it.each([true, false])('distinguishes a blocked sibling, exact resolution and a new open write, logging=%s', loggingEnabled =>
    fixture(async f => {
      await openApplicationStep(f, true);
      const url = `${capacitySourceUrl}/issues/17/comments`;
      const write = (operationId: string) => f.capability.fetch(genericWire('source', {
        operationId, url, method: 'POST', body: JSON.stringify({ body: operationId }) }));
      const get = diagnosticsBrowser(f);
      const summary = async () => diagnosticJson(await get());
      const first = 'PRIVATE_FIRST', second = 'PRIVATE_SECOND';
      const firstId = `o-1-${await digest(first)}`, secondId = `o-1-${await digest(second)}`;
      f.loseResponse();
      for (const id of [first, first, second]) {
        const refusal = await write(id);
        expect(refusal.status).toBe(409);
        expect(await refusal.json()).toMatchObject({ reason: 'effect-uncertain', disposition: 'effect-uncertain' });
      }
      f.restoreTransport();
      const original = await capacityReceipt(f, first);
      expect(original).toMatchObject({ phase: 'unknown', operationCount: 1 });
      expect(await summary()).toMatchObject({ diagnosis: { state: 'observed-failure', unresolvedCount: 1,
        unresolvedEffects: [{ id: firstId, operationKind: 'source-mutation' }] } });
      const events = (await diagnosticTraversal(get)).records.filter(row => row.code === 'effect-unknown');
      // A refused replay and a never-reserved sibling are not two additional effects.
      expect.soft(events).toMatchObject(loggingEnabled ? [{ correlation: { logicalOrdinal: 0,
        requestDigest: original.requestDigest }, error: { transportStatus: 409, transportReason: 'effect-uncertain',
          transportDisposition: 'effect-uncertain' } }] : []);
      if (loggingEnabled) expect(await diagnosticJson(await get(`/diagnostics/v2/records/${events[0].id}`))).toMatchObject({
        capsule: { uncertainty: 'prior-effect-uncertain', affectedOperations: [
          { operationDigest: await digest(first), effect: 'write', status: 'unknown' }] } });
      const readback = 'PRIVATE_READBACK';
      expect((await f.capability.fetch(sourceRead(readback, url))).status).toBe(200);
      const proof = await capacityReceipt(f, readback);
      const resolution = { operationId: first, requestDigest: original.requestDigest,
        readbacks: [{ operationId: readback, requestDigest: proof.requestDigest, responseDigest: proof.responseDigest }] };
      expect((await f.capability.fetch(genericWire('resolve', resolution))).status).toBe(200);
      await f.drainBackground();
      f.activity = f.restart();
      expect((await f.capability.fetch(genericWire('resolve', resolution))).status).toBe(200);
      const recoveries = (await diagnosticTraversal(get)).records.filter(row => row.outcome === 'recovered');
      expect(recoveries).toMatchObject(loggingEnabled ? [{ boundary: 'effect', correlation: { logicalOrdinal: 0,
        requestDigest: original.requestDigest } }] : []);
      expect.soft(await summary()).toMatchObject({ highWater: { operations: 2 }, diagnosis: { state: 'recovered-failure',
        firstFailure: { disposition: 'recovered', correlation: { logicalOrdinal: 0 } }, unresolvedCount: 0, unresolvedEffects: [] } });
      f.loseResponse();
      expect((await write(second)).status).toBe(409);
      await f.drainBackground();
      f.activity = f.restart();
      const active = await summary();
      expect.soft(active).toMatchObject({ highWater: { operations: 3 }, diagnosis: { state: 'observed-failure',
        code: 'effect-unknown', failedId: loggingEnabled ? expect.stringMatching(/^e-/) : secondId,
        nextCheck: 'inspect-failure', firstFailure: { disposition: 'recovered' },
        unresolvedCount: 1, unresolvedEffects: [{ id: secondId, operationKind: 'source-mutation', correlation: { logicalOrdinal: 2 } }] } });
      expect(await summary()).toMatchObject({ diagnosis: expect.objectContaining({ unresolvedCount: 1 }) });
      expect(f.sent.map(req => req.method)).toEqual(['POST', 'GET', 'POST']);
      expect(await f.readRemoteComments()).toMatchObject([{ body: first }, { body: second }]);
    }, { ...writableApplication, loggingEnabled, receiptFixture: true }));
});

describe('REQ-OPERATOR-081/231: observation loss is not assessment failure', () => {
  it.each([true, false])('closes a lost status read only on the same receipt, logging=%s', loggingEnabled =>
    fixture(async f => {
      const deliveries: string[] = [];
      const reads: assessments.AssessmentReceipt[] = [];
      vi.spyOn(assessments, 'dispatchAssessment').mockImplementation(async ({ id, requestId }) => {
        deliveries.push(id);
        return { id, requestId, submissionId: 7 } as assessments.AssessmentReceipt;
      });
      vi.spyOn(assessments, 'readAssessment').mockImplementation(async (_, receipt) => {
        reads.push(receipt);
        if (reads.length === 1) throw Error('PRIVATE_LOST_STATUS');
        if (reads.length === 2) return null;
        return { requestId: receipt.requestId, submissionId: receipt.submissionId, status: 'done' as const,
          text: '', data: { assessment: { proposal: 'Review' } } };
      });
      await start(f);
      await f.drainBackground();
      f.activity = f.restart();
      const get = diagnosticsBrowser(f);
      const lost = await diagnosticJson(await get());
      expect(lost).toMatchObject({ diagnosis: { state: 'evidence-incomplete', settlement: 'pending',
        code: 'continuation-not-ready', missingHandoff: { boundary: 'settlement', correlation: {
          submissionDigest: expect.stringMatching(/^[a-f0-9]{64}$/) } }, firstFailure: null, failedId: null,
        nextCheck: 'inspect-pending-handoff' } });
      expect(reads).toHaveLength(1);
      await f.activity.reconcileDispatcherLease({ generation: 1 });
      const pending = await diagnosticJson(await get());
      expect(pending).toMatchObject({ diagnosis: { settlement: 'pending', code: 'none', firstFailure: null } });
      expect(pending).not.toHaveProperty('diagnosis.missingHandoff');
      await f.activity.reconcileDispatcherLease({ generation: 1 });
      f.activity = f.restart();
      const finished = await diagnosticJson(await get());
      expect(finished).toMatchObject({ diagnosis: { executionStatus: 'completed', settlement: 'answered',
        collection: 'collected', code: 'none', firstFailure: null } });
      expect(finished).not.toHaveProperty('diagnosis.missingHandoff');
      expect(deliveries).toEqual([reads[0].id]);
      expect(reads).toEqual([reads[0], reads[0], reads[0]]);
      expect(f.sent).toEqual([]);
    }, { ...toolOptions, loggingEnabled, applicationPlan: (body, api) => body.kind === 'settled'
      ? { kind: 'complete', checkpoint: null, result: { report: 'Review' } } : toolOptions.applicationPlan(body, api) }));
});

describe('REQ-OPERATOR-083/091/213/231: independent capture and retained metadata', () => {
  it('distinguishes an absent counter from measured zero and counts only independently verified original archives', () => fixture(async f => {
    await openApplicationStep(f);
    const get = diagnosticsBrowser(f);
    expect(await diagnosticJson(await get())).toMatchObject({ rawCapture: { status: 'unavailable',
      pending: null, unacknowledged: null, verified: null, missing: null } });
    const response = await f.capability.fetch(sourceRead('PRIVATE_ORIGINAL', capacitySourceUrl));
    expect(response.status).toBe(200);
    await f.drainBackground();
    f.activity = f.restart();
    await f.drainBackground();
    const archives = await discoverRetained(f);
    expect(archives.length).toBeGreaterThan(0);
    expect(archives.every(row => row.status === 'complete' && row.receipt?.termination === 'complete')).toBe(true);
    expect(new Set(archives.map(row => row.receipt!.captureId)).size).toBe(archives.length);
    // Lose the optional timeline index, not the protected archive or execution journal.
    await f.mutateEvidence(async storage => { await storage.delete('dispatcher:diagnostics:index'); });
    const snapshot = await diagnosticJson(await get());
    expect(snapshot).toMatchObject({ capture: 'unavailable', health: { status: 'unavailable' },
      retention: { evictedRoutine: null, droppedFailure: null }, highWater: { operations: 1, events: null } });
    expect((await get('/diagnostics/v2/export')).status).toBe(503);
    expect(await discoverRetained(f)).toEqual(archives);
    expect(f.sent.map(req => req.url)).toEqual([capacitySourceUrl]);
    expect(snapshot).toMatchObject({ rawCapture: { status: 'verified', verified: archives.length,
      pending: 0, unacknowledged: 0, missing: 0 } });
  }, { repositoryOnly: true, loggingEnabled: true }));
});
