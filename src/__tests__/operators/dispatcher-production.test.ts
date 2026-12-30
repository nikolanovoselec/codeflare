/// <reference types="@cloudflare/vitest-plugin/types" />
import { type DiagnosticPage, type DiagnosticRecord, type DispatcherFixture, type FixtureDiagnosticIndex,
  capacitySourceUrl as sourceUrl, capacityReceipt as receipt, fillCapacityReads as fillReads, denyDiagnosticWrites,
  diagnosticIndexKey, diagnosticJson, diagnosticReport, diagnosticSummary, diagnosticTraversal, diagnosticsBrowser,
  digest, fixture, genericWire, writableApplication, invalidPreparationRefusal, maximalDiagnosticEvent, openApplicationStep,
  preparationFailures, read, remoteMutations, seedDiagnosticSnapshot, sourceRead } from './fixtures/dispatcher-production';
import { describe, expect, it, vi } from 'vitest';
import { OperatorActivity } from '../../operators/activity';
import { authorizeDispatcherPlan, parseDispatcherOperation, readDispatcherBody } from '../../operators/operator-runtime-capability';
import { captureError } from '../../operators/dispatcher-diagnostics-wire';
import { openOperatorSecret, sealOperatorSecret } from '../../operators/protected-secrets';
import { setLogLevel } from '../../lib/logger';
import * as access from '../../lib/access';
import { pendingRecipient, within } from '../helpers/pending-recipient';

describe('REQ-OPERATOR-047/063: unavailable authority projection', () => {
  it.each(['entry', 'capability'] as const)(
    '%s authority outage retains unavailable evidence and the existing refusal without effects', stage => fixture(async f => {
      await openApplicationStep(f);
      let unavailable = stage === 'entry';
      const identity = vi.spyOn(access, 'observeOperatorAccessIdentity').mockImplementation(async human => unavailable
        ? { status: 'unavailable' as const } : { status: 'current' as const, groups: [...(human.groups ?? [])] });
      const body = JSON.stringify({ operationId: 'unavailable-authority', method: 'GET',
        url: 'https://api.github.com/repos/another/service' });
      const request = new Request('https://operator.internal/v1/dispatcher/source', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        // A loss of identity evidence while reading the body occurs after entry authorization.
        body: stage === 'entry' ? body : new ReadableStream<Uint8Array>({ pull(controller) {
          unavailable = true;
          controller.enqueue(new TextEncoder().encode(body)); controller.close();
        } }, { highWaterMark: 0 }),
      });
      try {
        const response = await f.capability.fetch(request);
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ code: 'OPERATOR_CAPABILITY_DENIED',
          reason: 'authority-unverified', disposition: 'authority-denied' });
        expect(f.sent).toEqual([]);
        expect((await f.activity.getBrowserDetail())?.result).toBeNull();
        await f.drainBackground();
      } finally { identity.mockRestore(); }
      const summary = await diagnosticSummary(f);
      expect(summary.diagnosis.code).toBe('platform-evidence-required');
      expect(summary.health.gaps).not.toContain('recorder-unavailable');
      const { records } = await diagnosticTraversal(diagnosticsBrowser(f));
      const failures = records.filter(record => record.kind === 'event' && record.boundary === 'admission'
        && record.outcome === 'failed');
      expect(failures).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'platform-evidence-required',
        preparation: expect.objectContaining({ step: 'capability' }) })]));
      expect(failures).not.toEqual(expect.arrayContaining([expect.objectContaining({ code: 'authority-denied' })]));
    }, { repositoryOnly: true, loggingEnabled: true }));
});

// Legacy refusal assertions below preserve code/status compatibility and their related
// effect/lifecycle outcomes; additive reason/disposition are asserted exactly here.
// Strict successes/receipts/resolutions remain exact. The private producer's
// prior-effect no-attempt parser is tested there; this host does not emit it.
// The parent grants only declared operations. A caller never gets a delivery credential.
describe('REQ-OPERATOR-047: closed protected refusal contract', () => {
  const sourceUrl = 'https://api.github.com/repos/another/service';
  const source = (operationId: string) => genericWire('source', { operationId, url: sourceUrl });
  const refusal = async (response: Response, status: number, code: string, reason: string, disposition: string) => {
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ code, reason, disposition });
  };

  it.each([
    { name: 'invalid JSON', request: () => new Request('https://operator.internal/v1/dispatcher/source', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' }) },
    { name: 'forged authority', request: () => genericWire('source', { operationId: 'forged', url: sourceUrl, owner: 'another-user' }) },
    { name: 'child principal', request: () => genericWire('source', { operationId: 'forged', url: sourceUrl, principal: 'another-user' }) },
    { name: 'child bucket', request: () => genericWire('source', { operationId: 'forged', url: sourceUrl, bucket: 'foreign-bucket' }) },
    { name: 'child policy', request: () => genericWire('source', { operationId: 'forged', url: sourceUrl, policy: { capabilities: ['fetch', 'inference', 'storage'] } }) },
    { name: 'GET with body', request: () => genericWire('source', { operationId: 'get-body', url: sourceUrl, method: 'GET', body: '{}' }) },
    { name: 'unsupported protected route', request: () => genericWire('unsupported', { operationId: 'wrong-route' }) },
  ])('REQ-OPERATOR-047: malformed $name is operation-local and permits a corrected authorized source', ({ request }) => fixture(async f => {
    await openApplicationStep(f);
    const originalContext = await f.activity.getExecutionContext();
    const originalAdmission = await f.activity.getAdmission();
    expect(originalContext).toMatchObject({ principal: 'operator', owner: { subject: 'owner' }, artifactDigest: f.artifactDigest });
    expect(originalAdmission).toMatchObject({ phase: 'queued', receipt: { activityId: f.activityId } });
    await refusal(await f.capability.fetch(request()), 403, 'OPERATOR_CAPABILITY_DENIED',
      new URL(request().url).pathname.endsWith('/unsupported') ? 'policy-denied' : 'request-invalid', 'operation-local');
    expect(f.sent).toEqual([]);
    expect(await f.activity.getExecutionContext()).toEqual(originalContext);
    expect(await f.activity.getAdmission()).toEqual(originalAdmission);
    await refusal(await f.capability.fetch(genericWire('receipt', { operationId: 'forged' })), 403,
      'OPERATOR_CAPABILITY_DENIED', 'receipt-unavailable', 'operation-local');
    expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'running', result: null });
    const corrected = await f.capability.fetch(source('corrected-source'));
    expect(corrected.status).toBe(200);
    expect(await corrected.json()).toMatchObject({ url: sourceUrl, status: 200,
      body: expect.stringContaining('"number":17') });
    const receipt = await f.capability.fetch(genericWire('receipt', { operationId: 'corrected-source' }));
    expect(receipt.status).toBe(200);
    expect(await receipt.json()).toMatchObject({ phase: 'completed', operationCount: 1 });
  }, { repositoryOnly: true }));

  it('REQ-OPERATOR-047: configured fetch refusal is policy-local and never grants the refused effect', () => fixture(async f => {
    await openApplicationStep(f);
    await refusal(await f.capability.fetch(source('policy-refused')), 403,
      'OPERATOR_CAPABILITY_DENIED', 'policy-denied', 'operation-local');
    expect(f.sent).toEqual([]);
    const permitted = await f.capability.fetch(genericWire('inference', { operationId: 'permitted-inference',
      input: { messages: [{ role: 'user', content: 'Bounded authorized task' }] } }));
    expect(permitted.status).toBe(403); // Only the fixed Flue provider can spend inference.
    expect(f.sent).toEqual([]);
    expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'running', result: null });
  }, { repositoryOnly: true, capabilities: ['inference'] }));

  it.each(['stale', 'cancelled', 'expired'] as const)(
    'REQ-OPERATOR-048: %s execution refuses protected work with authority disposition and no effects', fault => fixture(async f => {
      await openApplicationStep(f);
      if (fault === 'cancelled') await f.activity.cancelDrive();
      if (fault === 'expired') f.expire();
      const caller = fault === 'stale' ? f.staleCapability : f.capability;
      await refusal(await caller.fetch(source('inactive-source')), 403,
        'OPERATOR_CAPABILITY_DENIED', 'execution-inactive', 'authority-denied');
      expect(f.sent).toEqual([]);
      expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
    }, { repositoryOnly: true }));

  it('REQ-OPERATOR-047: unverified live session is authority-denied rather than a malformed request', () => fixture(async f => {
    await openApplicationStep(f);
    f.revokeSession();
    await refusal(await f.capability.fetch(source('unverified-session')), 403,
      'OPERATOR_CAPABILITY_DENIED', 'authority-unverified', 'authority-denied');
    expect(f.sent).toEqual([]);
    expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
  }, { repositoryOnly: true }));

  it('REQ-OPERATOR-062: missing own receipt is operation-local while stale receipt callers learn no operation state', () => fixture(async f => {
    await openApplicationStep(f);
    await refusal(await f.capability.fetch(genericWire('receipt', { operationId: 'absent-operation' })), 403,
      'OPERATOR_CAPABILITY_DENIED', 'receipt-unavailable', 'operation-local');
    expect(f.sent).toEqual([]);
    expect((await f.capability.fetch(source('receipt-control'))).status).toBe(200);
    const observed = await f.capability.fetch(genericWire('receipt', { operationId: 'receipt-control' }));
    expect(observed.status).toBe(200);
    expect(await observed.json()).toMatchObject({ operationId: 'receipt-control', phase: 'completed', operationCount: 1 });
    const staleBodies = [];
    for (const operationId of ['receipt-control', 'absent-operation']) {
      const denied = await f.staleCapability.fetch(genericWire('receipt', { operationId }));
      expect(denied.status).toBe(403);
      staleBodies.push(await denied.json());
    }
    expect(staleBodies).toEqual(Array.from({ length: 2 }, () => ({ code: 'OPERATOR_CAPABILITY_DENIED',
      reason: 'execution-inactive', disposition: 'authority-denied' })));
  }, { repositoryOnly: true }));

  it('REQ-OPERATOR-047: immutable argument conflict is operation-local and cannot replace the original receipt', () => fixture(async f => {
    await openApplicationStep(f);
    const original = await f.capability.fetch(source('immutable-read'));
    expect(original.status).toBe(200);
    const envelope = await original.json();
    const effects = [...f.sent];
    await refusal(await f.capability.fetch(genericWire('source', { operationId: 'immutable-read', url: `${sourceUrl}/pulls/17` })),
      409, 'OPERATOR_OPERATION_CONFLICT', 'operation-conflict', 'operation-local');
    const cached = await f.capability.fetch(source('immutable-read'));
    expect(cached.status).toBe(200);
    expect(await cached.json()).toEqual(envelope);
    expect(f.sent).toEqual(effects);
    expect((await f.capability.fetch(source('independent-read'))).status).toBe(200);
  }, { repositoryOnly: true }));

  it('REQ-OPERATOR-047: exhausted shared operation capacity remains authority-denied while exact receipts stay readable', () => fixture(async f => {
    await openApplicationStep(f);
    expect((await f.capability.fetch(source('last-slot'))).status).toBe(200);
    const effects = [...f.sent];
    await refusal(await f.capability.fetch(source('over-capacity')), 403,
      'OPERATOR_CAPABILITY_DENIED', 'operation-limit', 'authority-denied');
    const receipt = await f.capability.fetch(genericWire('receipt', { operationId: 'last-slot' }));
    expect(receipt.status).toBe(200);
    expect(await receipt.json()).toMatchObject({ phase: 'completed', operationCount: 1, operationLimit: 1 });
    expect(f.sent).toEqual(effects);
  }, { repositoryOnly: true, operationLimit: 1 }));

  it('REQ-OPERATOR-062: uncertain actual mutation keeps its original ID unknown and forbids blind replay', () => fixture(async f => {
    await openApplicationStep(f, true);
    const mutation = { operationId: 'unknown-original', method: 'POST', url: `${sourceUrl}/issues/17/comments`,
      body: '{"body":"Original uncertain judgment"}' };
    f.loseResponse();
    await refusal(await f.capability.fetch(genericWire('source', mutation)), 409,
      'OPERATOR_OPERATION_UNKNOWN', 'effect-uncertain', 'effect-uncertain');
    f.restoreTransport();
    await refusal(await f.capability.fetch(genericWire('source', mutation)), 409,
      'OPERATOR_OPERATION_UNKNOWN', 'effect-uncertain', 'effect-uncertain');
    const original = await f.capability.fetch(genericWire('receipt', { operationId: mutation.operationId }));
    expect(original.status).toBe(200);
    expect(await original.json()).toMatchObject({ operationId: mutation.operationId, phase: 'unknown', method: 'POST', operationCount: 1 });
    const readback = await f.capability.fetch(genericWire('source', { operationId: 'unknown-readback', url: mutation.url }));
    expect(readback.status).toBe(200);
    expect(JSON.parse((await readback.json() as { body: string }).body)).toEqual([
      { id: 91, body: 'Original uncertain judgment', user: { id: 42 } },
    ]);
    expect(await f.readRemoteComments()).toEqual([{ id: 91, body: 'Original uncertain judgment', user: { id: 42 } }]);
    expect(f.sent.filter(request => request.method === 'POST').map(request => request.url)).toEqual([mutation.url]);
    expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
  }, writableApplication));

});

// REQ-OPERATOR-103: Dispatcher operation accounting.
describe('REQ-OPERATOR-063: reservation denial private wire', () => {
  const fillJournal = (f: DispatcherFixture) => fillReads(f, 128);
  const readSlot = (operationId: string) => genericWire('source', { operationId, url: sourceUrl });
  // Source preparation checks the live lease after Registry resolution. Cancel
  // during its subsequent policy lookup so the reservation observes the race.
  const cancelBeforeReservation = (f: DispatcherFixture, cancelled: () => Promise<void>) => {
    const get = f.environment.KV.get.bind(f.environment.KV);
    Object.assign(f.environment.KV, { get: async (key: string) => {
      if (key === 'setup:mcp_portals') {
        Object.assign(f.environment.KV, { get });
        await f.activity.cancelDrive();
        await cancelled();
      }
      return get(key);
    } });
  };
  const reservationEvents = (events: string[]) => events.map(value => JSON.parse(value) as {
    module: string; data: Record<string, unknown>;
  }).filter(value => value.module === 'dispatcher-settlement' && value.data?.stage === 'reservation').map(value => value.data);

  it.each(['source'] as const)(
    'REQ-OPERATOR-063: reservation diagnostic wire reports operation-limit for %s without child content', resource => fixture(async f => {
      await openApplicationStep(f);
      await fillJournal(f);
      const before = await f.activity.getBrowserDetail();
      const outbound = [...f.sent];
      const events: string[] = [];
      setLogLevel('warn');
      const spy = vi.spyOn(console, 'warn').mockImplementation(value => { events.push(String(value)); });
      try {
        const operationId = 'PRIVATE_RESERVATION_OPERATION';
        const response = await f.capability.fetch(readSlot(operationId));
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: 'OPERATOR_CAPABILITY_DENIED' });
        // Intentional private diagnostic wire: reason is the actual transaction branch, not an inferred SDK failure.
        expect(reservationEvents(events)).toEqual([{ stage: 'reservation', reason: 'operation-limit',
          activityId: f.activityId, generation: 1, resource, deadline: 'current', status: 403,
          operationCount: 128, operationLimit: 128 }]);
        expect(events.join('')).not.toContain('PRIVATE_RESERVATION');
        expect(await receipt(f, 'capacity-read-0')).toMatchObject({ operationCount: 128, operationLimit: 128 });
        expect((await f.capability.fetch(genericWire('receipt', { operationId }))).status).toBe(403);
        expect(f.sent).toEqual(outbound);
        expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'running', result: before!.result,
          cleanupStatus: before!.cleanupStatus, collectionStatus: before!.collectionStatus });
      } finally { spy.mockRestore(); setLogLevel('silent'); }
    }, { repositoryOnly: true, operationLimit: 128 }));

  it.each([3, 129])('REQ-OPERATOR-047: admitted %i-operation budget denies fresh work at its exact boundary', operationLimit => fixture(async f => {
    await openApplicationStep(f);
    await fillReads(f, operationLimit);
    expect(await receipt(f, 'capacity-read-0')).toMatchObject({ operationCount: operationLimit, operationLimit });
    expect((await f.capability.fetch(readSlot('over-configured-budget'))).status).toBe(403);
    expect((await f.capability.fetch(genericWire('source', { operationId: 'capacity-read-0', url: sourceUrl }))).status).toBe(200);
    expect(await receipt(f, 'capacity-read-0')).toMatchObject({ operationCount: operationLimit, operationLimit });
    f.expire();
    expect((await f.capability.fetch(genericWire('receipt', { operationId: 'capacity-read-0' }))).status).toBe(403);
  }, { repositoryOnly: true, operationLimit }));

  it('REQ-OPERATOR-063: configured budget exhaustion reports actual count and limit without lifecycle changes', () => fixture(async f => {
    await openApplicationStep(f); await fillReads(f, 3);
    const before = await f.activity.getBrowserDetail();
    const events: string[] = [];
    setLogLevel('warn');
    const spy = vi.spyOn(console, 'warn').mockImplementation(value => { events.push(String(value)); });
    try {
      expect((await f.capability.fetch(readSlot('configured-budget-denied'))).status).toBe(403);
      expect(reservationEvents(events)).toEqual([{ stage: 'reservation', reason: 'operation-limit',
        activityId: f.activityId, generation: 1, resource: 'source', deadline: 'current', status: 403,
        operationCount: 3, operationLimit: 3 }]);
      expect(await f.activity.getBrowserDetail()).toEqual(before);
    } finally { spy.mockRestore(); setLogLevel('silent'); }
  }, { repositoryOnly: true, operationLimit: 3 }));

  it('REQ-OPERATOR-047: full Dispatcher journal preserves receipts cached retries conflicts and unknown-mutation resolution', () => fixture(async f => {
    await openApplicationStep(f, true);
    await fillReads(f, 125);
    const comments = `${sourceUrl}/issues/17/comments`;
    const completed = { operationId: 'capacity-comment', method: 'POST', url: comments, body: '{"body":"completed judgment"}' };
    const unknown = { ...completed, operationId: 'capacity-unknown', body: '{"body":"uncertain judgment"}' };
    const posted = await f.capability.fetch(genericWire('source', completed));
    expect(posted.status).toBe(200);
    const postedBody = await posted.json();
    f.loseResponse();
    expect(await (await f.capability.fetch(genericWire('source', unknown))).json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN' });
    f.restoreTransport();
    const observed = await f.capability.fetch(genericWire('source', { operationId: 'capacity-readback', url: comments }));
    expect(observed.status).toBe(200);
    expect(JSON.parse((await observed.json() as { body: string }).body)).toEqual(expect.arrayContaining([
      expect.objectContaining({ body: 'completed judgment' }), expect.objectContaining({ body: 'uncertain judgment' }),
    ]));
    const original = await receipt(f, unknown.operationId);
    const readback = await receipt(f, 'capacity-readback');
    expect(original).toMatchObject({ operationCount: 128, operationLimit: 128, phase: 'unknown' });
    const outbound = [...f.sent];
    expect(await (await f.capability.fetch(genericWire('source', completed))).json()).toEqual(postedBody);
    expect((await f.capability.fetch(genericWire('source', { operationId: 'capacity-read-0', url: sourceUrl }))).status).toBe(200);
    const conflict = await f.capability.fetch(genericWire('source', { ...completed, body: '{"body":"changed judgment"}' }));
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'OPERATOR_OPERATION_CONFLICT' });
    const uncertain = await f.capability.fetch(genericWire('source', unknown));
    expect(uncertain.status).toBe(409);
    expect(await uncertain.json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN' });
    const resolution = { operationId: unknown.operationId, requestDigest: original.requestDigest,
      readbacks: [{ operationId: 'capacity-readback', requestDigest: readback.requestDigest, responseDigest: readback.responseDigest }] };
    for (let repeat = 0; repeat < 2; repeat++) {
      const resolved = await f.capability.fetch(genericWire('resolve', resolution));
      expect(resolved.status).toBe(200);
      expect(await resolved.json()).toEqual({ resolved: true, operationId: unknown.operationId, requestDigest: original.requestDigest });
    }
    expect(await receipt(f, unknown.operationId)).toMatchObject({ operationCount: 128, operationLimit: 128, phase: 'completed' });
    expect(f.sent).toEqual(outbound);
    const denied = await f.capability.fetch(readSlot('new-at-capacity'));
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: 'OPERATOR_CAPABILITY_DENIED' });
  }, { ...writableApplication, operationLimit: 128 }));

  it('REQ-OPERATOR-063: reservation diagnostic wire reports lease-mismatch after concurrent cancellation without protected I/O', () => fixture(async f => {
    await openApplicationStep(f);
    let cancelled: Awaited<ReturnType<OperatorActivity['getBrowserDetail']>> = null;
    let alarm: number | null | undefined;
    cancelBeforeReservation(f, async () => { cancelled = await f.activity.getBrowserDetail(); alarm = await f.nextAlarm(); });
    const events: string[] = [];
    setLogLevel('warn');
    const spy = vi.spyOn(console, 'warn').mockImplementation(value => { events.push(String(value)); });
    try {
      const response = await f.capability.fetch(readSlot('PRIVATE_LEASE_OPERATION'));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'OPERATOR_CAPABILITY_DENIED' });
      expect(reservationEvents(events)).toEqual([{ stage: 'reservation', reason: 'lease-mismatch',
        activityId: f.activityId, generation: 1, resource: 'source', deadline: 'current', status: 403 }]);
      expect(events.join('')).not.toContain('PRIVATE_');
      expect(f.sent).toEqual([]);
      expect(cancelled).toBeDefined();
      expect(await f.activity.getBrowserDetail()).toEqual(cancelled);
      expect(await f.nextAlarm()).toBe(alarm);
      expect((await f.capability.fetch(readSlot('old-capability'))).status).toBe(403);
    } finally { spy.mockRestore(); setLogLevel('silent'); }
  }, { repositoryOnly: true, operationLimit: 128 }));

  it.each(['operation-limit', 'lease-mismatch'] as const)(
    'REQ-OPERATOR-063: owner reservation logging outage preserves %s denial lifecycle and original authority', reason => fixture(async f => {
      await openApplicationStep(f);
      let baseline = await f.activity.getBrowserDetail();
      let alarm = await f.nextAlarm();
      if (reason === 'operation-limit') { await fillJournal(f); baseline = await f.activity.getBrowserDetail(); }
      else cancelBeforeReservation(f, async () => { baseline = await f.activity.getBrowserDetail(); alarm = await f.nextAlarm(); });
      const outbound = [...f.sent];
      setLogLevel('warn');
      const spy = vi.spyOn(console, 'warn').mockImplementation(() => { throw new Error('PRIVATE_LOGGING_OUTAGE'); });
      try {
        const response = await f.capability.fetch(readSlot('outage-denied'));
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: 'OPERATOR_CAPABILITY_DENIED' });
        expect(f.sent).toEqual(outbound);
        expect(await f.activity.getBrowserDetail()).toEqual(baseline);
        expect(await f.nextAlarm()).toBe(alarm);
        spy.mockImplementation(() => {});
        if (reason === 'operation-limit') {
          expect(await receipt(f, 'capacity-read-0')).toMatchObject({ operationCount: 128, operationLimit: 128 });
          expect((await f.capability.fetch(genericWire('source', { operationId: 'capacity-read-0', url: sourceUrl }))).status).toBe(200);
        }
        expect((await f.capability.fetch(readSlot('still-denied'))).status).toBe(403);
        f.expire();
        expect((await f.capability.fetch(readSlot('expired-original-authority'))).status).toBe(403);
        expect(f.sent).toEqual(outbound);
      } finally { spy.mockRestore(); setLogLevel('silent'); }
    }, { repositoryOnly: true, operationLimit: 128 }));
});

// REQ-OPERATOR-103: Dispatcher operation accounting.
describe('REQ-OPERATOR-047: generic Activity mutation receipts and resolution', () => {
  it('rejects write host substitution, GET bodies, identity fields and aborted requests', () => fixture(async f => {
    await openApplicationStep(f, true);
    for (const body of [
      { operationId: 'wrong-host', method: 'POST', url: 'https://api.github.com/repos/another/service/issues/17/comments', body: '{}' },
      { operationId: 'wrong-body', method: 'GET', url: 'https://github.enterprise.test/repos/another/service', body: '{}' },
      { operationId: 'credential-selector', url: 'https://github.enterprise.test/user', headers: { authorization: 'forged' } },
    ]) expect((await f.capability.fetch(genericWire('source', body))).status).toBe(403);
    const controller = new AbortController(); controller.abort();
    expect((await f.capability.fetch(new Request(genericWire('source', { operationId: 'cancelled-mutation', method: 'POST',
      url: 'https://github.enterprise.test/repos/another/service/issues/17/comments', body: '{}' }), { signal: controller.signal }))).status).toBe(403);
    expect(f.sent).toEqual([]);
  }, { ...applicationOptions, githubApiHost: 'github.enterprise.test' }));
  it('forwards exact configured-API PUT bytes once without a domain preflight', () => fixture(async f => {
    await startApplication(f);
    const mutation = { operationId: 'merge-cas', method: 'PUT',
      url: 'https://github.enterprise.test/repos/another/service/pulls/17/merge', body: '{"sha":"expected-head"}' };
    const first = await f.capability.fetch(genericWire('source', mutation));
    expect(first.status).toBe(200);
    const original = await first.text();
    const cached = await f.capability.fetch(genericWire('source', mutation));
    expect(cached.status).toBe(200);
    expect(await cached.text()).toBe(original);
    expect(f.sent.map(request => ({ url: request.url, method: request.method }))).toEqual([
      { url: mutation.url, method: 'PUT' },
    ]);
    expect(await f.sent[0].json()).toEqual({ sha: 'expected-head' });
  }, { ...applicationOptions, githubApiHost: 'github.enterprise.test' }));
  it('projects actual journal consumption on receipts without charging cached receipt observations', async () => fixture(async f => {
    await openApplicationStep(f);
    const source = { operationId: 'budget-read', url: 'https://api.github.com/repos/another/service' };
    expect((await f.capability.fetch(genericWire('source', source))).status).toBe(200);
    const first = await (await f.capability.fetch(genericWire('receipt', { operationId: source.operationId }))).json() as { operationCount: number; operationLimit: number };
    expect(first.operationLimit).toBe(1024);
    expect(first.operationCount).toBeGreaterThanOrEqual(1);
    expect((await f.capability.fetch(genericWire('source', { ...source, operationId: 'budget-read-next' }))).status).toBe(200);
    const next = await (await f.capability.fetch(genericWire('receipt', { operationId: source.operationId }))).json() as { operationCount: number };
    expect(next.operationCount).toBe(first.operationCount + 1);
    expect(await (await f.capability.fetch(genericWire('receipt', { operationId: source.operationId }))).json()).toEqual(next);
  }, { repositoryOnly: true }));
  it('keeps missing or ambiguous package readback unknown and fences revoked installation', async () => {
    for (const evidence of [[], [{ id: 1 }, { id: 2 }]]) await fixture(async f => {
      await openApplicationStep(f, true);
      const mutation = { operationId: 'ambiguous-comment', method: 'POST',
        url: 'https://api.github.com/repos/another/service/issues/17/comments', body: '{"body":"judgment"}' };
      f.loseResponse();
      expect((await f.capability.fetch(genericWire('source', mutation))).status).toBe(409);
      f.restoreTransport(); f.genericReadback(evidence);
      const readback = await (await f.capability.fetch(genericWire('source', { operationId: 'ambiguous-read', url: mutation.url }))).json() as { body: string };
      expect(JSON.parse(readback.body)).toEqual(evidence);
      // No unique package-validated domain receipt exists: do not call resolve.
      expect((await f.capability.fetch(genericWire('receipt', { operationId: mutation.operationId }))).status).toBe(200);
      expect(await (await f.capability.fetch(genericWire('source', mutation))).json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN' });
      f.revoke();
      expect((await f.capability.fetch(genericWire('source', mutation))).status).toBe(403);
      expect(f.sent.filter(value => value.method === 'POST')).toHaveLength(1);
    }, writableApplication);
  });
  it('never repeats an uncertain mutation; permits readback and immutable resolution', async () => {
    await fixture(async f => {
      await openApplicationStep(f, true);
      const mutation = { operationId: 'comment-once', method: 'POST', url: 'https://api.github.com/repos/another/service/issues/17/comments', body: '{"body":"judgment"}' };
      f.loseResponse();
      expect(await (await f.capability.fetch(genericWire('source', mutation))).json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN' });
      expect(await (await f.capability.fetch(genericWire('source', mutation))).json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN' });
      expect(f.sent.filter(request => request.method === 'POST')).toHaveLength(1);
      expect(await (await f.capability.fetch(genericWire('source', { ...mutation, body: '{"body":"changed"}' }))).json()).toMatchObject({ code: 'OPERATOR_OPERATION_CONFLICT' });
      const original = await (await f.capability.fetch(genericWire('receipt', { operationId: mutation.operationId }))).json() as { requestDigest: string };
      const unresolved = { operationId: mutation.operationId, requestDigest: original.requestDigest, readbacks: [] };
      expect((await f.capability.fetch(genericWire('resolve', unresolved))).status).toBe(403);
      const absent = { operationId: 'missing', requestDigest: 'a'.repeat(64), responseDigest: 'b'.repeat(64) };
      expect(await (await f.capability.fetch(genericWire('resolve', { ...unresolved, readbacks: [absent] }))).json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN' });
      f.restoreTransport();
      const readback = { operationId: 'read-comment', url: mutation.url };
      const evidence = await (await f.capability.fetch(genericWire('source', readback))).json() as { body: string };
      // Package code validates the remote actor/target/text before asking the generic parent to seal references.
      expect(JSON.parse(evidence.body)).toEqual([{ id: 91, body: 'judgment', user: { id: 42 } }]);
      const reference = await (await f.capability.fetch(genericWire('receipt', { operationId: readback.operationId }))).json() as { operationId: string; requestDigest: string; responseDigest: string };
      const resolution = { ...unresolved, readbacks: [{ operationId: reference.operationId,
        requestDigest: reference.requestDigest, responseDigest: reference.responseDigest }] };
      expect(await (await f.capability.fetch(genericWire('resolve', { ...resolution, readbacks: [resolution.readbacks[0], resolution.readbacks[0]] }))).json()).toMatchObject({ code: 'OPERATOR_CAPABILITY_DENIED' });
      expect(await (await f.capability.fetch(genericWire('resolve', resolution))).json()).toEqual({ resolved: true, operationId: mutation.operationId, requestDigest: original.requestDigest });
      expect(await (await f.capability.fetch(genericWire('resolve', resolution))).json()).toEqual({ resolved: true, operationId: mutation.operationId, requestDigest: original.requestDigest });
      expect(f.sent.filter(request => request.method === 'POST')).toHaveLength(1);
      f.revokeSession();
      expect((await f.capability.fetch(genericWire('resolve', resolution))).status).toBe(403);
    }, writableApplication);
  });
});

// Bounded host operations only; these do not execute or recreate any retired SDK workload.
describe('REQ-OPERATOR-047: real host transport cancellation', () => {
  it.each([false, true])(
    'REQ-OPERATOR-047: AC2 composed source cancellation cannot commit late bytes (ignores abort=%s); REQ-OPERATOR-048 AC5',
    async ignoreAbort => {
      const recipient = pendingRecipient(ignoreAbort);
      await fixture(async f => {
        await openApplicationStep(f); const original = await f.activity.getBrowserDetail();
        const submissions = await Promise.all(f.childSubmissions.map(request => request.clone().text()));
        const controller = new AbortController();
        const result = f.capability.fetch(new Request(genericWire('source', { operationId: 'owned-cancelled-source',
          url: 'https://evidence.example.test/guide' }), { signal: controller.signal }));
        try {
          const forwarded = await within(recipient.entered, 'composed EGRESS recipient entry');
          expect(forwarded.url).toBe('https://evidence.example.test/guide'); expect(forwarded.redirect).toBe('manual');
          expect(forwarded.headers.has('authorization')).toBe(false);
          await f.activity.cancelDrive(); controller.abort();
          if (!ignoreAbort) await expect.poll(recipient.aborted, { timeout: 300 }).toBe(true);
          recipient.release(new Response('late-source-evidence'));
          expect((await within(result, 'fenced source response')).status).not.toBe(200);
          const restarted = f.restart(); await f.drainBackground(); await restarted.reconcileDispatcherLease();
          expect(await restarted.getBrowserDetail()).toMatchObject({ activityId: original?.activityId,
            executionStatus: 'cancel-requested', result: null });
          expect(await restarted.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
          const retained = await restarted.getDispatcherDiagnostics(f.proof.ownerKey);
          expect(retained?.parent.operations.records).toEqual(expect.arrayContaining([expect.objectContaining({
            operationDigest: await digest('owned-cancelled-source'), status: 'unknown',
          })]));
          expect(retained?.parent.operations.records.map(row => row.status)).not.toContain('completed');
          expect(JSON.stringify(retained)).not.toContain('late-source-evidence');
          expect((await f.capability.fetch(genericWire('source', { operationId: 'no-replacement', url: forwarded.url }))).status).toBe(403);
          expect(await Promise.all(f.childSubmissions.map(request => request.clone().text()))).toEqual(submissions);
          expect(recipient.activeUrls).toEqual([forwarded.url]);
        } finally {
          controller.abort(); recipient.release(); await within(result, 'composed source cleanup').catch(() => undefined);
        }
      }, { repositoryOnly: true, realInterceptors: true, sourceTransport: recipient.fetch });
    });

  it('REQ-OPERATOR-047: AC2 composed source effective timeout cancels EGRESS without renewing authority', async () => {
    const recipient = pendingRecipient();
    await fixture(async f => {
      await openApplicationStep(f); const before = await f.activity.getDispatcherDiagnostics(f.proof.ownerKey);
      const result = f.capability.fetch(genericWire('source', { operationId: 'bounded-source-timeout', url: 'https://evidence.example.test/pending' }));
      try {
        await within(recipient.entered, 'timeout source recipient entry');
        await expect.poll(recipient.aborted, { timeout: 500 }).toBe(true);
        expect((await within(result, 'source timeout refusal')).status).not.toBe(200);
        expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
        const after = await f.activity.getDispatcherDiagnostics(f.proof.ownerKey);
        expect(before?.parent.lease).toMatchObject({ generation: 1 });
        expect(after?.parent.lease).toMatchObject({ generation: before!.parent.lease!.generation,
          artifactDigest: before!.parent.lease!.artifactDigest, inputDigest: before!.parent.lease!.inputDigest,
          expiresAt: before!.parent.lease!.expiresAt });
      } finally { recipient.release(); await within(result, 'source timeout cleanup').catch(() => undefined); }
    }, { repositoryOnly: true, realInterceptors: true, sourceTransport: recipient.fetch, capacityPolicy: { sourceTimeoutMs: 25 } });
  });
});

describe('REQ-OPERATOR-063: retained host preparation cause', () => {
  const byteLimit = 512;
  const sourceUrl = 'https://api.github.com/repos/another/service';
  const corrected = (id: string) => genericWire('source', { operationId: id, url: sourceUrl });
  const receipt = async (f: DispatcherFixture, id: string) => {
    const response = await f.capability.fetch(genericWire('receipt', { operationId: id })); expect(response.status).toBe(200);
    return response.json();
  };
  const options = { repositoryOnly: true, inferenceRequestBytes: byteLimit, capacityPolicy: { dispatcherRequestBytes: byteLimit } };

  it.each([{ route: 'source', crossing: 1 }, { route: 'source', crossing: 3 }])(
    'REQ-OPERATOR-063: AC6 $route overflow by $crossing bytes retains originating bounds and unchanged request-invalid refusal',
    ({ route, crossing }) => fixture(async f => {
      await openApplicationStep(f);
      expect((await f.capability.fetch(corrected('overflow-budget-anchor'))).status).toBe(200);
      const body = { operationId: 'bounded-request', url: `${sourceUrl}?label=é` };
      const encoded = new TextEncoder().encode(JSON.stringify(body));
      const exact = new Uint8Array(byteLimit); exact.set(encoded); exact.fill(32, encoded.byteLength);
      const exactResponse = await f.capability.fetch(new Request('https://operator.internal/v1/dispatcher/' + route,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: exact }));
      expect(exactResponse.status).toBe(200); const originalBytes = await exactResponse.text();
      expect(await receipt(f, 'overflow-budget-anchor')).toMatchObject({ operationCount: 2, phase: 'completed' });
      let cancelled = false; let finish!: () => void;
      const overflow = new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(exact); controller.enqueue(new TextEncoder().encode(crossing === 1 ? ' ' : ' é'));
        // Deliberately unfinished remainder: overflow must not wait to determine total length.
        finish = () => { try { controller.close(); } catch { /* Already cancelled by the reader. */ } };
      }, cancel() { cancelled = true; } });
      const rejected = f.capability.fetch(new Request('https://operator.internal/v1/dispatcher/' + route,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: overflow }));
      try { await invalidPreparationRefusal(await within(rejected, 'overflow refusal before EOF')); }
      finally { finish(); await within(rejected, 'overflow cleanup').catch(() => undefined); }
      expect(cancelled).toBe(true);
      const failure = (await preparationFailures(f)).at(-1);
      // Intentional retained owner diagnostic contract, coupled to the unchanged refusal/receipt outcome.
      expect(failure).toMatchObject({ owner: 'host', boundary: 'tool', code: 'tool-failed', origin: 'originating',
        preparation: { step: 'parse', failureClass: 'body-limit', route, byteLimit, observedBytesLowerBound: byteLimit + crossing },
        error: { transportStatus: 403, transportReason: 'request-invalid', transportDisposition: 'operation-local' } });
      expect(failure?.preparation).not.toHaveProperty('resource');
      expect(failure?.correlation).toEqual({ deliveryDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
      expect(JSON.stringify(failure)).not.toMatch(/bounded-request|label=|api\.github|private\.jwt|owner@example|Dispatcher body exceeds limit/);
      expect(await receipt(f, 'overflow-budget-anchor')).toMatchObject({ operationCount: 2, phase: 'completed' });
      const repeated = await f.capability.fetch(new Request('https://operator.internal/v1/dispatcher/' + route,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: exact }));
      expect(repeated.status).toBe(200); expect(await repeated.text()).toBe(originalBytes);
      expect(await receipt(f, 'overflow-budget-anchor')).toMatchObject({ operationCount: 2 });
      expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'running', result: null });
      expect((await f.capability.fetch(corrected('corrected-after-overflow'))).status).toBe(200);
      expect(await receipt(f, 'corrected-after-overflow')).toMatchObject({ operationCount: 3 });
    }, options));

  it.each([
    { name: 'invalid JSON', route: 'source', failureClass: 'invalid-json', request: () => new Request('https://operator.internal/v1/dispatcher/source',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"PRIVATE_PROMPT":' }) },
    { name: 'invalid wire', route: 'source', failureClass: 'invalid-wire', request: () => genericWire('source', { operationId: 'PRIVATE_OPERATION', input: { messages: [] } }) },
    { name: 'unsupported method', route: 'source', failureClass: 'request-denied', request: () => new Request('https://operator.internal/v1/dispatcher/source') },
    { name: 'unsupported content type', route: 'source', failureClass: 'request-denied', request: () => new Request('https://operator.internal/v1/dispatcher/source',
      { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'PRIVATE_BODY' }) },
    { name: 'missing body', route: 'source', failureClass: 'request-denied', request: () => new Request('https://operator.internal/v1/dispatcher/source',
      { method: 'POST', headers: { 'content-type': 'application/json' } }) },
    { name: 'invalid UTF8', route: 'source', failureClass: 'request-denied', request: () => new Request('https://operator.internal/v1/dispatcher/source',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: new Uint8Array([0xc3, 0x28]) }) },
  ])('REQ-OPERATOR-063: AC1/6 $name preparse refusal retains only closed parent-owned context', ({ request, route, failureClass }) => fixture(async f => {
    await openApplicationStep(f);
    await invalidPreparationRefusal(await f.capability.fetch(request()));
    const failure = (await preparationFailures(f)).at(-1);
    expect(failure).toMatchObject({ owner: 'host', generation: 1, code: 'tool-failed', preparation: { step: 'parse', failureClass, route },
      error: { transportStatus: 403, transportReason: 'request-invalid', transportDisposition: 'operation-local' } });
    expect(failure?.preparation).toEqual({ step: 'parse', failureClass, route });
    expect(failure?.correlation).toEqual({ deliveryDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(JSON.stringify(failure)).not.toMatch(/PRIVATE_|private\.jwt|inline-secret|owner@example|https?:/);
    expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'running', result: null });
    expect((await f.capability.fetch(corrected('corrected-after-preparse'))).status).toBe(200);
    expect(await receipt(f, 'corrected-after-preparse')).toMatchObject({ operationCount: 1 });
    expect(await f.readRemoteComments()).toEqual([]);
  }, options));

  it('a gated preparation cannot attribute its old parse failure to the successor application delivery', () => fixture(async f => {
    await openApplicationStep(f);
    // Change the trusted delivery while the parent is consuming the rejected body.
    let changed = false;
    const body = new ReadableStream<Uint8Array>({ async pull(controller) {
      await f.mutateEvidence(async storage => {
        const lease = (await storage.get<{ application: { delivery: { token: string } } }>('dispatcher:lease'))!;
        lease.application.delivery.token = 'PRIVATE_NEXT_DELIVERY';
        await storage.put('dispatcher:lease', lease);
        changed = true;
      });
      controller.enqueue(new TextEncoder().encode('{')); controller.close();
    } }, { highWaterMark: 0 });
    const request = new Request('https://operator.internal/v1/dispatcher/source', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body });
    await invalidPreparationRefusal(await f.capability.fetch(request));
    expect(changed).toBe(true);
    const failure = (await preparationFailures(f)).at(-1);
    expect(failure).toMatchObject({ generation: 1, preparation: { step: 'parse', failureClass: 'invalid-json' } });
    expect(failure?.correlation).toEqual({});
    expect((await f.capability.fetch(corrected('stale'))).status).toBe(403);
    expect(f.sent).toEqual([]);
  }, options));

  it('REQ-OPERATOR-078: AC1 validated capability refusal keeps canonical request digest without inventing SDK attempt', () => fixture(async f => {
    await openApplicationStep(f);
    const body = { operationId: 'capability-refusal', url: 'https://api.github.com/user' };
    const response = await f.capability.fetch(genericWire('source', body));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ code: 'OPERATOR_CAPABILITY_DENIED', reason: 'policy-denied', disposition: 'operation-local' });
    const failure = (await preparationFailures(f)).at(-1);
    expect(failure).toMatchObject({ code: 'authority-denied', preparation: { step: 'capability', failureClass: 'authority-denied', route: 'source' },
      error: { transportStatus: 403, transportReason: 'policy-denied', transportDisposition: 'operation-local' } });
    expect(failure?.correlation).toEqual({ deliveryDigest: expect.stringMatching(/^[a-f0-9]{64}$/), requestDigest: await digest(JSON.stringify({ path: '/v1/dispatcher/source', body })) });
    expect(JSON.stringify(failure)).not.toMatch(/PRIVATE_|capability-refusal|private\.jwt/);
    expect((await f.capability.fetch(corrected('permitted-after-capability'))).status).toBe(200);
    expect(await receipt(f, 'permitted-after-capability')).toMatchObject({ operationCount: 1 });
  }, { ...options, capabilities: ['fetch'] }));

  it('REQ-OPERATOR-083: AC2/4/5/7 preparation cause survives reconstruction in passive owner history detail and export', () => fixture(async f => {
    await openApplicationStep(f); await invalidPreparationRefusal(await f.capability.fetch(genericWire('source', { input: { messages: [] } })));
    const failure = (await preparationFailures(f)).at(-1)!;
    expect(failure).toMatchObject({ preparation: { step: 'parse', route: 'source', failureClass: 'invalid-wire' } });
    const restarted = f.restart(); await f.drainBackground();
    const before = await restarted.getBrowserDetail();
    const submissions = await Promise.all(f.childSubmissions.map(request => request.clone().text()));
    const oldWire = await restarted.getDispatcherDiagnostics(f.proof.ownerKey);
    const get = diagnosticsBrowser(f);
    const history = await diagnosticTraversal(get);
    expect(history.records.find(record => record.id === failure.id)).toEqual(failure);
    const detail = await diagnosticJson<{ record: DiagnosticRecord; capsule: { eventId: string } }>(await get(`/diagnostics/v2/records/${failure.id}`));
    expect(detail.record).toEqual(failure); expect(detail.capsule.eventId).toBe(failure.id);
    const exported = await diagnosticTraversal(get, '/diagnostics/v2/export');
    expect(exported.records.find(record => record.id === failure.id)).toEqual(failure);
    expect((await get('/diagnostics/v2', 'foreign@example.test')).status).toBe(404);
    expect(await restarted.getBrowserDetail()).toEqual(before);
    expect((await restarted.getDispatcherDiagnostics(f.proof.ownerKey))?.parent).toEqual(oldWire?.parent);
    expect(await Promise.all(f.childSubmissions.map(request => request.clone().text()))).toEqual(submissions);
    expect(await restarted.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
    expect((await f.capability.fetch(corrected('after-passive-readback'))).status).toBe(200);
    expect(await receipt(f, 'after-passive-readback')).toMatchObject({ operationCount: 1 });
  }, options));

  it('REQ-OPERATOR-063: AC5 overflow observer failure preserves the original body-limit Error and reader cancellation', async () => {
    let observed: unknown; let cancelled = false; let finish!: () => void;
    const request = new Request('https://operator.internal/v1/dispatcher/source', { method: 'POST',
      body: new ReadableStream<Uint8Array>({ start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3]));
        finish = () => { try { controller.close(); } catch { /* Reader already cancelled. */ } };
      }, cancel() { cancelled = true; } }) });
    // Invoke the proposed optional trailing callback through the existing public function.
    // Baseline compiles without a future signature; the missing observation is the intended RED.
    const result: Promise<string> = Reflect.apply(readDispatcherBody, undefined, [request, request.signal, 2,
      (value: unknown) => { observed = value; throw new Error('PRIVATE_OBSERVER_ERROR'); }]);
    try { await expect(within(result, 'overflow observer rejection')).rejects.toThrow('Dispatcher body exceeds limit'); }
    finally { finish(); await within(result, 'overflow observer cleanup').catch(() => undefined); }
    expect(cancelled).toBe(true);
    expect(observed).toEqual({ byteLimit: 2, observedBytesLowerBound: 3 });
  });

  it.each(['OFF', 'recorder unavailable', 'warning unavailable'])(
    'REQ-OPERATOR-063: AC5 preparation diagnostics %s preserve original refusal authority and unknown-effect fences', mode => fixture(async f => {
      await openApplicationStep(f, true);
      const mutation = { operationId: 'original-unknown-write', method: 'POST',
        url: `${sourceUrl}/issues/17/comments`, body: '{"body":"Original uncertain effect"}' };
      f.loseResponse();
      expect((await f.capability.fetch(genericWire('source', mutation))).status).toBe(409);
      f.restoreTransport();
      const originalReceipt = await receipt(f, mutation.operationId);
      expect(originalReceipt).toMatchObject({ phase: 'unknown', operationCount: 1 });
      const remote = await f.readRemoteComments(); await f.drainBackground();
      if (mode === 'recorder unavailable') await denyDiagnosticWrites(f);
      if (mode === 'warning unavailable') {
        setLogLevel('warn'); vi.spyOn(console, 'warn').mockImplementation(() => { throw new Error('PRIVATE_WARNING_OUTAGE'); });
      }
      try {
        await invalidPreparationRefusal(await f.capability.fetch(new Request('https://operator.internal/v1/dispatcher/source',
          { method: 'POST', headers: genericWire('source', {}).headers, body: 'x'.repeat(byteLimit + 1) })));
        await f.drainBackground();
      } finally { vi.restoreAllMocks(); setLogLevel('silent'); }
      expect(await receipt(f, mutation.operationId)).toEqual(originalReceipt);
      expect((await f.capability.fetch(genericWire('source', mutation))).status).toBe(409);
      expect(await f.readRemoteComments()).toEqual(remote);
      expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'running', result: null });
      expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
      expect((await f.capability.fetch(genericWire('source', { operationId: 'authorized-after-observer-outage', url: sourceUrl }))).status).toBe(200);
      expect(await receipt(f, 'authorized-after-observer-outage')).toMatchObject({ operationCount: 2 });
      if (mode === 'recorder unavailable') {
        expect((await diagnosticSummary(f)).health.gaps).toContain('recorder-unavailable');
        expect((await diagnosticsBrowser(f)('/diagnostics/v2/history')).status).toBe(503);
      } else if (mode === 'OFF') {
        expect((await diagnosticSummary(f)).capture).toBe('disabled');
        expect((await preparationFailures(f)).filter(record => record.preparation !== undefined)).toEqual([]);
      }
    }, { ...options, ...writableApplication, loggingEnabled: mode !== 'OFF' }));

  it.each(['producer', 'runtime', 'protected request'])(
    'REQ-OPERATOR-081: AC2 child %s cannot supply host preparation metadata', channel => fixture(async f => {
      await openApplicationStep(f);
      const preparation = { step: 'parse', failureClass: 'body-limit', route: 'source', byteLimit: 1, observedBytesLowerBound: 2 };
      const request = channel === 'producer' ? diagnosticReport({ stage: 'producer', role: 'comment', outcome: 'failed', code: 'effect-denied', preparation })
        : channel === 'runtime' ? diagnosticReport({ version: 1, preparation }, '/v1/dispatcher/diagnostic/runtime')
          : genericWire('source', { operationId: 'forged-preparation', url: sourceUrl, preparation });
      const response = await f.capability.fetch(request); expect(response.status).toBe(403);
      const failures = await preparationFailures(f);
      expect(failures.some(record => JSON.stringify(record.preparation) === JSON.stringify(preparation))).toBe(false);
      expect(failures.every(record => record.correlation?.submissionDigest === undefined)).toBe(true);
      expect((await f.capability.fetch(corrected('after-forged-preparation'))).status).toBe(200);
      expect(await receipt(f, 'after-forged-preparation')).toMatchObject({ operationCount: 1 });
      expect(await f.readRemoteComments()).toEqual([]);
    }, options));
});
describe('REQ-OPERATOR-081: deterministic recorder integrity and budgets', () => {
  const options = { repositoryOnly: true, loggingEnabled: true };
  it('REQ-OPERATOR-081: AC2/3 recorder outage preserves committed cache bytes and does not repeat remote effects', () => fixture(async f => {
    await openApplicationStep(f, true);
    const wire = { operationId: 'PRIVATE_CACHE_DURING_RECORDER_OUTAGE', method: 'POST',
      url: 'https://api.github.com/repos/another/service/issues/17/comments', body: '{"body":"PRIVATE_ORIGINAL_EFFECT"}' };
    const response = await f.capability.fetch(genericWire('source', wire));
    expect(response.status).toBe(200); const original = await response.text();
    const remote = await f.readRemoteComments();
    await denyDiagnosticWrites(f);
    try {
      expect(await (await f.capability.fetch(genericWire('source', wire))).text()).toBe(original);
      expect(await f.readRemoteComments()).toEqual(remote);
      await f.activity.cancelDrive();
      expect((await f.capability.fetch(genericWire('source', wire))).status).toBe(403);
    } finally { vi.restoreAllMocks(); }
    expect((await diagnosticSummary(f)).fence).toMatchObject({ code: 'cancelled' });
    expect(await f.readRemoteComments()).toEqual(remote);
  }, { ...writableApplication, receiptFixture: true }));

  it.each(['missing', 'null', 'version', 'foreign-binding', 'invalid-counter', 'overflow-list'])(
    'REQ-OPERATOR-081: AC4 expected %s index reconstructs as unavailable rather than legacy or zero loss', fault => fixture(async f => {
      await openApplicationStep(f); await diagnosticSummary(f);
      const { index: healthyIndex } = await seedDiagnosticSnapshot(f);
      await f.mutateEvidence(async storage => {
        const index = await storage.get<FixtureDiagnosticIndex>(diagnosticIndexKey);
        if (fault === 'missing') await storage.delete(diagnosticIndexKey);
        else if (fault === 'null') await storage.put(diagnosticIndexKey, null);
        else await storage.put(diagnosticIndexKey, { ...index,
          ...(fault === 'version' ? { version: 99 } : fault === 'foreign-binding' ? { artifactDigest: 'e'.repeat(64) }
            : fault === 'invalid-counter' ? { evictedRoutine: -1 }
              : { routineIds: Array.from({ length: 1537 }, (_, index) => `e-${index + 1}`) }) });
      });
      f.restart(); await f.drainBackground();
      const get = diagnosticsBrowser(f); const summary = await diagnosticSummary(f);
      expect(summary.capture).toBe('unavailable');
      expect(summary.health).toMatchObject({ status: 'unavailable', sdkImport: 'unavailable' });
      expect(summary.health.gaps).toContain('recorder-unavailable');
      expect(summary.diagnosis.state).toBe('evidence-incomplete');
      expect(summary.highWater.events).toBeNull();
      for (const key of ['epoch', 'firstSequence', 'lastSequence', 'evictedRoutine', 'droppedFailure',
        'droppedTerminal', 'oversized', 'rejected'] as const) expect(summary.retention[key]).toBeNull();
      for (const route of ['/diagnostics/v2/history', '/diagnostics/v2/export']) {
        const response = await get(route); expect(response.status).toBe(503);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.text()).not.toContain('PRIVATE_');
      }
      expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'running', result: null });
      expect(await f.readRemoteComments()).toEqual([]);
      if (fault === 'missing') {
        // A valid index cannot turn missing/corrupt recorder health into known zero loss.
        for (const health of [undefined, { version: 99 }]) {
          await f.mutateEvidence(async storage => {
            await storage.put(diagnosticIndexKey, healthyIndex);
            if (health === undefined) await storage.delete('dispatcher:diagnostics:health');
            else await storage.put('dispatcher:diagnostics:health', health);
          });
          const unavailable = await diagnosticSummary(f);
          expect(unavailable.capture).toBe('unavailable');
          expect(unavailable.health).toMatchObject({ status: 'unavailable', sdkImport: 'unavailable' });
          expect(unavailable.highWater.events).toBeNull();
          expect(unavailable.retention.evictedRoutine).toBeNull();
          expect(unavailable.retention.lastSequence).toBeNull();
          const response = await get('/diagnostics/v2/history');
          expect(response.status).toBe(503);
          expect(response.headers.get('cache-control')).toBe('no-store');
          expect(await response.text()).not.toMatch(/PRIVATE_|private\.jwt|parent-only/);
        }
      }
    }, options));

  it('REQ-OPERATOR-081: AC4/5 maximal admissible metadata stops on bytes and advances through every retained event', () => fixture(async f => {
    await openApplicationStep(f); await diagnosticSummary(f); await f.drainBackground();
    // Controlled public-shaped metadata, not evidence of SDK execution or source-frame capture.
    const full = Array.from({ length: 40 }, (_, index) => maximalDiagnosticEvent(2000 + index));
    // These old maximal records rely on private patch provenance. A host cannot
    // claim their source frames in the shared runtime, even at exactly 4096 bytes.
    await seedDiagnosticSnapshot(f, full);
    expect((await diagnosticsBrowser(f)('/diagnostics/v2/history')).status).toBe(503);
    const records = full.map(record => ({ ...record, source: { package: 'codeflare', boundary: record.boundary,
      baseVersion: null, patchSetDigest: null, status: 'unavailable', frames: [] }, step: { name: 'network',
        status: 200, durationMs: 120, upstreamDigest: 'a'.repeat(64) } }));
    const pageLimit = Math.floor((65536 - 8192) / new TextEncoder().encode(JSON.stringify(records[0])).length);
    expect(pageLimit).toBeLessThan(32);
    // This is a complete synthetic retained snapshot, not a pending SDK outbox import.
    await seedDiagnosticSnapshot(f, records, { sdkImport: 'host-persisted' });
    const get = diagnosticsBrowser(f);
    const first = await diagnosticJson<DiagnosticPage>(await get('/diagnostics/v2/history'));
    expect(first.records.length).toBeGreaterThan(0);
    expect(first.records.length).toBe(pageLimit);
    expect(first.nextCursor).toEqual(expect.any(String));
    const history = await diagnosticTraversal(get, '/diagnostics/v2/history', first);
    expect(history.records.map(record => record.id)).toEqual(records.map(record => record.id));
    for (const page of history.pages) expect(page.records.length).toBeLessThanOrEqual(pageLimit);
    expect(history.pages.at(-1)?.retainedStatus).toBe('complete');
    const exported = await diagnosticTraversal(get, '/diagnostics/v2/export');
    expect(exported.records).toEqual(history.records);
    await seedDiagnosticSnapshot(f, records, { sdkImport: 'unavailable', evictedRoutine: 1 });
    const loss = await diagnosticSummary(f);
    expect(loss.health).toMatchObject({ status: 'loss', sdkImport: 'unavailable' });
    expect(loss.health.gaps).toEqual(expect.arrayContaining(['routine-evicted', 'sdk-import-incomplete']));
    expect(loss.retention.evictedRoutine).toBe(1);
    expect((await diagnosticTraversal(get)).pages.at(-1)?.retainedStatus).toBe('loss');
  }, options));

  it('REQ-OPERATOR-081: AC3/4 full synthetic terminal reserve drops the later capsule but preserves authoritative cancellation', () => fixture(async f => {
    await openApplicationStep(f); await diagnosticSummary(f); await f.drainBackground();
    const ids = Array.from({ length: 64 }, (_, index) => `t-${index + 2}`);
    const { binding } = await seedDiagnosticSnapshot(f, [], { terminalIds: ids });
    await f.mutateEvidence(async storage => {
      for (let index = 0; index < ids.length; index++) await storage.put(`dispatcher:diagnostics:capsule:${ids[index]}`, {
        id: ids[index], kind: 'terminal', binding: { ...binding, generation: index + 2 }, eventId: null,
        code: 'cancelled', error: null, lastHostPersistedId: null, sdk: null,
        affectedOperations: [], affectedOperationsOmitted: null, loss: ['legacy-uncaptured'], uncertainty: 'evidence-incomplete',
      });
    });
    // Reserve-allocation qualification only: these are prefilled metadata slots,
    // not a claim that 64 native runs or terminal generations were executed.
    expect(await f.activity.cancelDrive()).toMatchObject({ ok: true, state: { generation: 2, status: 'cancel-requested' } });
    f.restart(); await f.drainBackground();
    const summary = await diagnosticSummary(f);
    expect(summary.fence).toMatchObject({ code: 'cancelled' });
    expect(summary.retention.droppedTerminal).toBe(1);
    expect(summary.health.gaps).toContain('terminal-overflow');
    expect(summary.health.status).toBe('loss');
    expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
    expect((await f.capability.fetch(genericWire('source', { operationId: 'no-terminal-reserve-replay',
      url: 'https://api.github.com/repos/another/service' }))).status).toBe(403);
  }, options));
});

describe('REQ-OPERATOR-047/048: production Dispatcher lease and restricted effects', () => {
  it('REQ-OPERATOR-082: diagnostic error capture refuses unsafe transport getters without exposing private exception content', () => {
    let accessed = false;
    const error = Object.create(null);
    for (const field of ['message', 'stack', 'cause', 'transportStatus', 'transportReason', 'transportDisposition']) {
      Object.defineProperty(error, field, { get() { accessed = true; throw new Error('PRIVATE_GETTER_CONTENT'); } });
    }
    const captured = captureError(error);
    expect(captured).toMatchObject({ kind: 'other', messageDigest: null, stackDigest: null,
      loss: expect.arrayContaining(['unsafe-error-access']) });
    expect(accessed).toBe(false);
    expect(captured).not.toHaveProperty('transportStatus');
    expect(captured).not.toHaveProperty('transportReason');
    expect(captured).not.toHaveProperty('transportDisposition');
    expect(JSON.stringify(captured)).not.toContain('PRIVATE_GETTER_CONTENT');
  });

  it.each(['pull-request', 'files', 'changed-compose', 'release-notes', 'upstream-guide', 'checks', 'open-pull-requests'])(
    'REQ-OPERATOR-047/051: retired %s projection refuses before I/O without consuming or replacing source evidence', resource => fixture(async f => {
      await openApplicationStep(f);
      const source = { operationId: 'retirement-control', url: 'https://api.github.com/repos/owner/repo/pulls/17' };
      const original = await f.capability.fetch(genericWire('source', source));
      expect(original.status).toBe(200);
      const bytes = await original.text();
      const observed = await f.capability.fetch(genericWire('receipt', { operationId: source.operationId }));
      expect(observed.status).toBe(200);
      const receipt = await observed.json();
      expect(receipt).toMatchObject({ phase: 'completed', operationCount: 1 });
      const sent = [...f.sent];
      for (const extra of [{}, { path: 'other/compose.yaml' }, { ref: 'main' },
        { url: 'https://evil.invalid/' }, { repository: 'other/repo', headers: { authorization: 'forged' } }]) {
        const denied = await f.capability.fetch(genericWire('github/read', { operationId: 'retired-projection', resource, ...extra }));
        expect(denied.status).toBe(403);
        expect(await denied.json()).toEqual({ code: 'OPERATOR_CAPABILITY_DENIED', reason: 'policy-denied', disposition: 'operation-local' });
        expect((await f.capability.fetch(genericWire('receipt', { operationId: 'retired-projection' }))).status).toBe(403);
        expect(await (await f.capability.fetch(genericWire('receipt', { operationId: source.operationId }))).json()).toEqual(receipt);
        const cached = await f.capability.fetch(genericWire('source', source));
        expect(cached.status).toBe(200);
        expect(await cached.text()).toBe(bytes);
        expect(f.sent).toEqual(sent);
        expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'running', result: null });
        expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
      }
    }, { repositoryOnly: true }));

  it('REQ-OPERATOR-047: generic source refuses an oversized checks body without claiming projected conclusions', () => fixture(async f => {
    await openApplicationStep(f);
    f.oversizedChecks(1, 70_000);
    const url = 'https://api.github.com/repos/owner/repo/commits/' + 'b'.repeat(40) + '/check-runs?per_page=1&page=1';
    const response = await f.capability.fetch(sourceRead('bounded-checks-source', url));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ code: 'OPERATOR_SOURCE_INCOMPLETE' });
    const receipt = await f.capability.fetch(genericWire('receipt', { operationId: 'bounded-checks-source' }));
    expect(receipt.status).toBe(200);
    expect(await receipt.json()).toMatchObject({ phase: 'completed', operationCount: 1 });
    expect(f.sent.map(request => request.url)).toEqual([url]);
    expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'running', result: null });
  }, { repositoryOnly: true, sourceResponseBytes: 65536 }));

  it.each(['expire', 'revoke'] as const)('denies %s without new protected effects', action => fixture(async f => {
    await openApplicationStep(f); expect((await f.capability.fetch(sourceRead('read-1', 'https://api.github.com/repos/owner/repo/pulls/17'))).status).toBe(200);
    f[action](); expect((await f.capability.fetch(sourceRead('read-2', 'https://api.github.com/repos/owner/repo/pulls/17'))).status).toBe(403);
    expect(f.sent.map(r => r.url)).toEqual(['https://api.github.com/repos/owner/repo/pulls/17']);
  }));
  it('sends the parent-owned GitHub REST User-Agent for generic files research', () => fixture(async f => {
    await openApplicationStep(f);
    expect((await f.capability.fetch(sourceRead('files-read', 'https://api.github.com/repos/owner/repo/pulls/17/files'))).status).toBe(200);
    expect(f.sent.map(request => request.headers.get('user-agent'))).toEqual([
      'Codeflare-Operator-Dispatcher',
    ]);
    expect(f.sent.every(request => !request.headers.has('authorization'))).toBe(true);
  }));
  it('reconciles completed operation output and conflicts on changed semantics', () => fixture(async f => {
    await openApplicationStep(f); const first = await f.capability.fetch(sourceRead('read-1', 'https://api.github.com/repos/owner/repo/pulls/17'));
    expect(await (await f.capability.fetch(sourceRead('read-1', 'https://api.github.com/repos/owner/repo/pulls/17'))).text()).toBe(await first.text());
    expect((await f.capability.fetch(sourceRead('read-1', 'https://api.github.com/repos/owner/repo/pulls/17/files'))).status).toBe(409);
    expect(f.sent.map(r => r.method)).toEqual(['GET']);
  }));

  it.each(['diagnostic', 'diagnostic/runtime', 'inference', 'native-binding', 'model-admission', 'context', 'schedule', 'abort-authority'])(
    'does not accept %s from a private application or let the request consume a slot', path => fixture(async f => {
      await openApplicationStep(f);
      const response = await f.capability.fetch(genericWire(path, { operationId: 'untrusted', status: 'done' }));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ reason: 'policy-denied' });
      expect(f.sent).toEqual([]);
      expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
      const permitted = await f.capability.fetch(sourceRead('permitted', sourceUrl));
      expect(permitted.status).toBe(200);
      expect(await receipt(f, 'permitted')).toMatchObject({ operationCount: 1, operationLimit: 1 });
    }, { operationLimit: 1 }));

  it.each([409, 502])('REQ-OPERATOR-047: generic source retains upstream HTTP %i as immutable evidence, not a domain verdict', status => fixture(async f => {
    await openApplicationStep(f);
    if (status === 409) f.upstreamConflict(true);
    else f.loseResponse();
    const url = 'https://api.github.com/repos/owner/repo/pulls/17';
    const response = await f.capability.fetch(sourceRead('source-status-evidence', url));
    expect(response.status).toBe(200);
    const bytes = await response.text();
    expect(JSON.parse(bytes)).toMatchObject({ url, status,
      body: JSON.stringify({ error: status === 409 ? 'upstream-conflict' : 'lost response' }) });
    const receipt = await f.capability.fetch(genericWire('receipt', { operationId: 'source-status-evidence' }));
    expect(receipt.status).toBe(200);
    expect(await receipt.json()).toMatchObject({ phase: 'completed', operationCount: 1 });
    f.restoreTransport(); f.upstreamConflict(false); f.restart(); f.throwTransport();
    const cached = await f.capability.fetch(sourceRead('source-status-evidence', url));
    expect(cached.status).toBe(200);
    expect(await cached.text()).toBe(bytes);
    expect(f.sent.map(request => ({ url: request.url, method: request.method }))).toEqual([{ url, method: 'GET' }]);
    expect(await f.activity.getBrowserDetail()).toMatchObject({ executionStatus: 'running', result: null });
    expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
  }, { repositoryOnly: true }));

  it('does not replay uncertain effects and cannot commit waiting afterward', () => fixture(async f => {
    await startApplication(f);
    const mutation = applicationComment('unresolved-before-settlement');
    f.loseResponse();
    const first = await f.capability.fetch(genericWire('source', mutation));
    expect(first.status).toBe(409);
    expect(await first.json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN', reason: 'effect-uncertain' });
    f.restart();
    const retry = await f.capability.fetch(genericWire('source', mutation));
    expect(retry.status).toBe(409);
    expect(await retry.json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN', reason: 'effect-uncertain' });
    await f.activity.reconcileDispatcherLease();
    expect((await f.activity.getBrowserDetail())?.executionStatus).toBe('unknown');
    expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
    expect(remoteMutations(f).map(request => request.url)).toEqual([mutation.url]);
  }, applicationOptions));
  it('denies child authority fields, unknown routes, oversized input and foreign/root scheduling while generic reads work', () => fixture(async f => {
    await openApplicationStep(f); expect((await f.capability.fetch(sourceRead('read-1', 'https://api.github.com/repos/owner/repo/pulls/17'))).status).toBe(200);
    for (const request of [sourceRead('x', 'https://api.github.com/repos/owner/repo', { repository: 'other/repo' }),
      sourceRead('x', 'https://api.github.com/repos/owner/repo', { resource: 'merge' }),
      sourceRead('x', 'https://api.github.com/repos/owner/repo', { padding: 'x'.repeat(65537) }), new Request('https://operator.internal/v1/session'),
      new Request('https://example.test/v1/dispatcher/github/read', { method: 'POST', body: '{}' })]) {
      expect((await f.capability.fetch(request)).status).toBe(403);
    }
    expect((await f.capability.fetch(genericWire('schedule', { callback: 'cancelDrive' }))).status).toBe(403);
    expect(f.sent.map(r => r.method)).toEqual(['GET']);
  }));
});
describe('REQ-OPERATOR-047: package-selected research under managed parent authority', () => {
  it('reads an independently selected GitHub repository with the original owner, without a Dozzle allowlist', () => fixture(async f => {
    await openApplicationStep(f);
    const response = await f.capability.fetch(sourceRead('source-gh', 'https://api.github.com/repos/community/compiler/releases/tags/v3.2.1'));
    expect(response.status).toBe(200);
    const receipt = await response.json() as { status: number; body: string };
    expect(receipt.status).toBe(200);
    expect(JSON.parse(receipt.body)).toEqual({ tag_name: 'v3.2.1', guidance: 'Owned authenticated research' });
  }, { repositoryOnly: true }));
  it.each([25, 1000])('REQ-OPERATOR-047: configured source timeout %i refuses late bodies without claiming complete evidence', sourceTimeoutMs => fixture(async f => {
    await openApplicationStep(f);
    const response = await f.capability.fetch(genericWire('source', { operationId: 'source-time-bound', url: 'https://docs.example.test/guide' }));
    expect(response.status).toBe(sourceTimeoutMs === 25 ? 422 : 200);
    if (response.ok) expect(await response.json()).toMatchObject({ body: 'Official migration guidance' });
    else expect(await response.json()).toEqual({ code: 'OPERATOR_SOURCE_INCOMPLETE' });
    expect((await f.activity.getBrowserDetail())?.result).toBeNull();
  }, { repositoryOnly: true, sourceDelayMs: 100, capacityPolicy: { sourceTimeoutMs } }));

  it('returns bounded Internet content and provenance without upstream session cookies', () => fixture(async f => {
    await openApplicationStep(f);
    const response = await f.capability.fetch(sourceRead('source-web', 'https://docs.example.test/migration'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: 'https://docs.example.test/migration', status: 200,
      headers: { 'content-type': 'text/plain', etag: 'guide-v3' }, body: 'Official migration guidance' });
  }, { repositoryOnly: true }));
  it('serves standard fetch through the same generation-bound capability without passing session cookies', () => fixture(async f => {
    await openApplicationStep(f);
    const response = await f.capability.fetch(new Request('https://docs.example.test/migration', {
      headers: { 'x-codeflare-operator-operation-id': 'standard-fetch' },
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe('guide-v3');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await response.text()).toBe('Official migration guidance');
  }, { repositoryOnly: true }));
  it('denies direct outbound without stable operation identity or with caller credentials', () => fixture(async f => {
    await openApplicationStep(f);
    const deniedHeaders: HeadersInit[] = [{}, { 'x-codeflare-operator-operation-id': 'forged', authorization: 'foreign' }];
    for (const headers of deniedHeaders) {
      const response = await f.capability.fetch(new Request('https://docs.example.test/migration', { headers }));
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'OPERATOR_CAPABILITY_DENIED' });
    }
  }, { repositoryOnly: true }));
  it('denies identity, credential and write substitution while allowing the legitimate source read', () => fixture(async f => {
    await openApplicationStep(f);
    for (const extra of [{ user: 'foreign@example.test' }, { headers: { authorization: 'foreign' } }, { method: 'POST' }]) {
      expect((await f.capability.fetch(sourceRead('forged', 'https://docs.example.test/migration', extra))).status).toBe(403);
    }
    expect((await f.capability.fetch(sourceRead('valid', 'https://docs.example.test/migration'))).status).toBe(200);
  }, { repositoryOnly: true }));
  it('denies a missing registered fetch capability', () => fixture(async f => {
    await openApplicationStep(f);
    expect((await f.capability.fetch(sourceRead('denied', 'https://docs.example.test/migration'))).status).toBe(403);
  }, { repositoryOnly: true, capabilities: ['inference'] }));
  it('denies research after the original caller session is revoked', () => fixture(async f => {
    await openApplicationStep(f);
    f.revokeSession();
    expect((await f.capability.fetch(sourceRead('revoked', 'https://docs.example.test/migration'))).status).toBe(403);
  }, { repositoryOnly: true }));
  it('keeps retired single-PR controllers denied while generic research remains supported', () => fixture(async f => {
    await openApplicationStep(f);
    const before = [...f.sent];
    const denied = await f.capability.fetch(read('retired'));
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ code: 'OPERATOR_CAPABILITY_DENIED', reason: 'policy-denied', disposition: 'operation-local' });
    expect(f.sent).toEqual(before);
    expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
    const response = await f.capability.fetch(sourceRead('legacy', 'https://docs.example.test/migration'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ body: 'Official migration guidance' });
  }));
});


// REQ-OPERATOR-103: Dispatcher operation accounting.
describe('REQ-OPERATOR-047/048: parent-composed source response allowance', () => {
  it.each([undefined, 65536, 131072])('REQ-OPERATOR-047: enforces source allowance %s through Activity and immutable cache', sourceResponseBytes => fixture(async f => {
    await openApplicationStep(f);
    const request = () => sourceRead('large-source', 'https://docs.example.test/migration');
    const response = await f.capability.fetch(request());
    expect(response.status).toBe(sourceResponseBytes === 65536 ? 422 : 200);
    const body = await response.json();
    expect(body).toEqual(sourceResponseBytes === 65536 ? { code: 'OPERATOR_SOURCE_INCOMPLETE' } : {
      url: 'https://docs.example.test/migration', status: 200,
      headers: { 'content-type': 'text/plain', etag: 'guide-v3' }, body: 'x'.repeat(100 * 1024),
    });
    f.sourceBody('Changed upstream content must not replace a completed receipt');
    f.restart();
    const cached = await f.capability.fetch(request());
    expect(cached.status).toBe(response.status);
    expect(await cached.json()).toEqual(body);
  }, { repositoryOnly: true, sourceResponseBytes, sourceBody: 'x'.repeat(100 * 1024) }));

  it('REQ-OPERATOR-047: SQL-backed Activity journals and reloads an exact 1 MiB source envelope', async () => {
    const url = 'https://docs.example.test/migration';
    const headers = { 'content-type': 'text/plain', etag: 'guide-v3' };
    const overhead = new TextEncoder().encode(JSON.stringify({ url, status: 200, headers, body: '' })).byteLength;
    const sourceBody = 'x'.repeat(1024 * 1024 - overhead);
    await fixture(async f => {
      await openApplicationStep(f);
      const request = () => sourceRead('near-max-source', url);
      const response = await f.capability.fetch(request());
      expect(response.status).toBe(200);
      const serialized = await response.text();
      expect(new TextEncoder().encode(serialized).byteLength).toBe(1024 * 1024);
      expect(JSON.parse(serialized)).toEqual({ url, status: 200, headers, body: sourceBody });
      f.sourceBody('Changed upstream content must not replace the near-max journal receipt');
      f.restart();
      const cached = await f.capability.fetch(request());
      expect(cached.status).toBe(200);
      expect(await cached.text()).toBe(serialized);
    }, { repositoryOnly: true, sourceResponseBytes: 1024 * 1024, sourceBody });
  });

  it('REQ-OPERATOR-047: rejects escaped UTF-8 envelope overflow through Activity', () => fixture(async f => {
    await openApplicationStep(f);
    const response = await f.capability.fetch(sourceRead('escaped-source', 'https://docs.example.test/migration'));
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ code: 'OPERATOR_SOURCE_INCOMPLETE' });
  }, { repositoryOnly: true, sourceResponseBytes: 131072, sourceBody: 'é\n'.repeat(33000) }));

  it('REQ-OPERATOR-047: private OPERATOR fetch unwraps the approved large source without cookies', () => fixture(async f => {
    await openApplicationStep(f);
    const response = await f.capability.fetch(new Request('https://docs.example.test/migration', {
      headers: { 'x-codeflare-operator-operation-id': 'large-outbound' },
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe('guide-v3');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await response.text()).toBe('x'.repeat(100 * 1024));
  }, { repositoryOnly: true, sourceResponseBytes: 131072, sourceBody: 'x'.repeat(100 * 1024) }));

  it.each(['source', 'inference'])('REQ-OPERATOR-047: raising source responses leaves %s explicitly configured request limit at 64 KiB', path => fixture(async f => {
    await openApplicationStep(f);
    const response = await f.capability.fetch(genericWire(path, path === 'source' ? {
      operationId: 'oversized-source-request', method: 'POST',
      url: 'https://api.github.com/repos/another/service/issues/17/comments', body: 'x'.repeat(65537),
    } : { operationId: 'oversized-inference-request', input: { messages: [{ role: 'user', content: 'x'.repeat(65537) }] } }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'OPERATOR_CAPABILITY_DENIED' });
    expect(f.sent).toEqual([]);
  }, { repositoryOnly: true, sourceResponseBytes: 131072, inferenceRequestBytes: 65536,
    capacityPolicy: { dispatcherRequestBytes: 65536 } }));

});

// Ownership migration from the retired prospective parent controller:
// - OPERATOR_ADMITTED_TARGET, proof/actor/registration pins, creation cutoff and
//   target eligibility now belong to the Dispatcher SDK application. See
//   codeflare-operator-dispatcher/test/renovate/legacy-admission-parity.test.ts
//   (renovate-admission) and renovate-discovery.test.ts (identity/cutoff/paging).
// - Comment limits/body policy, PR/head/base preflight, merge CAS and positive
//   publisher/readback interpretation belong to test/renovate/github-effects.test.ts.
//   Root's generic transport does not validate those domain semantics.
// - Registration session/bucket/delegation fields no longer authorize execution.
//   Current runtime authority below is the sealed execution context plus live
//   invoker/revision/deadline/role checks, not the historical registration.
const applicationRepository = 'another/service';
const applicationBase = `https://api.github.com/repos/${applicationRepository}`;
const applicationOptions = { repositoryOnly: true,
  applicationConfiguration: { repository: applicationRepository }, applicationWriteRepositoriesPath: '/repository' };
const applicationComment = (operationId = 'application-comment', base = applicationBase) => ({ operationId,
  method: 'POST', url: `${base}/issues/17/comments`, body: JSON.stringify({ body: 'Original application write' }) });
const applicationInference = (_f: DispatcherFixture, operationId: string) => genericWire('inference', {
  operationId, context: { messages: [{ role: 'user', content: 'Bounded application task' }] }, options: {},
});
const startApplication = async (f: DispatcherFixture) => {
  expect(await openApplicationStep(f, true)).toMatchObject({ ok: true });
  expect((await f.activity.getBrowserDetail())?.executionStatus).toBe('running');
};
// Deliberately corrupt trusted persisted metadata, not public request fields.
// Re-encryption preserves the real protection boundary so malformed delegation
// is refused by the runtime parser rather than an unrelated authentication tag.
const replaceApplicationDelegation = async (f: DispatcherFixture, delegation: unknown) => {
  const plan = (await f.activity.getRuntimePlan())!;
  const context = plan.executionContext;
  const binding = { purpose: 'human-access' as const, recordId: context.activityId };
  const payload = JSON.parse(await openOperatorSecret(context.protectedAccessCiphertext, f.environment, binding));
  const protectedAccessCiphertext = await sealOperatorSecret(JSON.stringify({ ...payload, delegation }), f.environment, binding);
  await f.mutateEvidence(async storage => {
    const admission = (await storage.get<Record<string, unknown>>('admission'))!;
    await storage.put('admission', { ...admission, executionContext: { ...context, protectedAccessCiphertext } });
  });
};

describe('REQ-OPERATOR-047/048/061/062/071: registered application parent authority', () => {
  it('forwards configured-repository POST and PUT bytes at the configured API without domain preflight or caller credentials', () => fixture(async f => {
    await startApplication(f);
    const base = `https://github.enterprise.test/repos/${applicationRepository}`;
    // Neither endpoint names nor PR numbers are a Root grant. These generic
    // fixture endpoints retain the request bytes without simulating SDK policy.
    const mutations = [{ ...applicationComment('comment', base), url: `${base}/issues/18/comments` },
      { operationId: 'merge', method: 'PUT', url: `${base}/pulls/18/merge`,
        body: JSON.stringify({ sha: 'b'.repeat(40), merge_method: 'merge' }) }];
    for (const mutation of mutations) {
      const response = await f.capability.fetch(genericWire('source', mutation));
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ url: mutation.url, status: 200 });
    }
    const writes = remoteMutations(f);
    expect(writes.map(request => ({ method: request.method, url: request.url }))).toEqual(
      mutations.map(({ method, url }) => ({ method, url })));
    expect(await Promise.all(writes.map(request => request.clone().text()))).toEqual(mutations.map(value => value.body));
    expect(writes.every(request => !request.headers.has('authorization') && !request.headers.has('cookie')
      && request.redirect === 'manual')).toBe(true);
    expect(f.sent.filter(request => request.method === 'GET')).toEqual([]);
  }, { ...applicationOptions, githubApiHost: 'github.enterprise.test', receiptFixture: true }));

  it.each([
    ['foreign repository', 'POST', 'https://api.github.com/repos/other/project/issues/17/comments'],
    ['repository prefix', 'POST', `${applicationBase}-other/issues/17/comments`],
    ['public host alias', 'POST', `https://github.com/repos/${applicationRepository}/issues/17/comments`],
    ['unconfigured API', 'POST', `https://github.enterprise.test/repos/${applicationRepository}/issues/17/comments`],
    ['lookalike host', 'POST', `https://api.github.com.evil.test/repos/${applicationRepository}/issues/17/comments`],
    ['query', 'POST', `${applicationBase}/issues/17/comments?target=18`],
    ['encoded repository', 'POST', 'https://api.github.com/repos/another/%73ervice/issues/17/comments'],
    ['repository traversal', 'POST', `${applicationBase}/../../other/project/issues/17/comments`],
    ['credentials', 'POST', `https://other:secret@api.github.com/repos/${applicationRepository}/issues/17/comments`],
    ['fragment', 'POST', `${applicationBase}/issues/17/comments#foreign`],
    ['unsupported PATCH', 'PATCH', `${applicationBase}/issues/17`],
    ['unsupported DELETE', 'DELETE', `${applicationBase}/issues/17`],
  ])('rejects generic source %s before remote mutation and keeps the valid write usable', (_name, method, url) => fixture(async f => {
    await startApplication(f);
    const denied = await f.capability.fetch(genericWire('source', { ...applicationComment('refused'), method, url }));
    expect(denied.status).toBe(403);
    expect(remoteMutations(f)).toEqual([]);
    expect((await f.capability.fetch(genericWire('source', applicationComment('valid')))).status).toBe(200);
    expect(remoteMutations(f).map(request => request.url)).toEqual([applicationComment().url]);
  }, applicationOptions));

  it('keeps reads independent of the write repository and does not treat input as a repository grant', () => fixture(async f => {
    await startApplication(f);
    const foreign = 'https://api.github.com/repos/other/project';
    expect((await f.capability.fetch(genericWire('source', { operationId: 'foreign-read', url: foreign }))).status).toBe(200);
    expect((await f.capability.fetch(genericWire('source', {
      ...applicationComment('foreign-write'), url: `${foreign}/issues/17/comments` }))).status).toBe(403);
    expect(remoteMutations(f)).toEqual([]);
    expect((await f.capability.fetch(genericWire('source', applicationComment('configured-write')))).status).toBe(200);
  }, { ...applicationOptions, applicationInput: { repository: 'other/project', createdAfter: '2000-01-01', actor: 'other-human',
    OPERATOR_ADMITTED_TARGET: { repository: 'other/project', pullRequest: 18, headSha: 'c'.repeat(40) } } }));

  it.each(['foreign-url', 'different-path', 'extra-artifact-field', 'missing-url'])(
    'REQ-OPERATOR-010/035: %s stored artifact cannot authorize a configured GitHub write', fault => fixture(async f => {
      await startApplication(f);
      // Establish that the acquisition-shaped pin permits the configured resource.
      expect((await f.capability.fetch(genericWire('source', applicationComment('before-corruption')))).status).toBe(200);
      const before = [...f.sent];
      const selected = await f.environment.OPERATOR_REGISTRY!.getByName('registry').resolveManagementExecution(f.proof.installationId);
      if (!selected.ok) throw Error('Fixture installation unavailable');
      const stored = JSON.parse(selected.value.manifestJson);
      if (fault === 'foreign-url') stored.artifact.url = 'https://foreign.example.test/operator-bundle.json';
      if (fault === 'different-path') stored.artifact.url = 'https://github.com/other-bundle.json';
      if (fault === 'extra-artifact-field') stored.artifact.authority = 'PRIVATE_ARTIFACT_AUTHORITY';
      if (fault === 'missing-url') delete stored.artifact.url;
      const manifestJson = JSON.stringify(stored);
      const plan = (await f.activity.getRuntimePlan())!;
      if (!('selection' in plan.receipt)) throw Error('Fixture management receipt unavailable');
      const receipt = { ...plan.receipt, selection: { ...plan.receipt.selection, manifestJson } };
      // Corrupt both trusted copies so rejection proves manifest validation,
      // rather than merely the independent current-versus-admitted pin fence.
      selected.value.manifestJson = manifestJson;
      await f.mutateEvidence(async storage => {
        const admission = await storage.get<Record<string, unknown>>('admission');
        await storage.put('admission', { ...admission, receipt });
      });
      f.restart();
      const denied = await f.capability.fetch(genericWire('source', applicationComment('after-corruption')));
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ code: 'OPERATOR_CAPABILITY_DENIED' });
      expect(f.sent).toEqual(before);
      expect((await f.activity.getBrowserDetail())?.result).toBeNull();
    }, applicationOptions));

  it('requires an explicit saved write-repository selector while retaining authorized research', () => fixture(async f => {
    await startApplication(f);
    expect((await f.capability.fetch(genericWire('source', applicationComment()))).status).toBe(403);
    expect(remoteMutations(f)).toEqual([]);
    expect((await f.capability.fetch(genericWire('source', {
      operationId: 'read-only', url: applicationBase }))).status).toBe(200);
  }, { ...applicationOptions, applicationWriteRepositoriesPath: undefined }));

  it('applies the same repository fence to standard outbound and refuses retired typed effects/discovery', () => fixture(async f => {
    await startApplication(f);
    const headers = { 'x-codeflare-operator-operation-id': 'outbound',
      'content-type': 'application/json' };
    expect((await f.capability.fetch(new Request('https://api.github.com/repos/other/project/issues/17/comments', {
      method: 'POST', headers, body: '{"body":"foreign"}' }))).status).toBe(403);
    for (const [path, body] of [
      ['github/comment', { operationId: 'typed-comment', target: { pullRequest: 17, headSha: 'b'.repeat(40) },
        decision: 'DO_NOT_MERGE', comment: 'Judgment' }],
      ['github/merge', { operationId: 'typed-merge', target: { pullRequest: 17, headSha: 'b'.repeat(40) },
        decision: 'MERGE', comment: 'Judgment' }],
      ['github/read', { operationId: 'typed-discovery', resource: 'open-pull-requests' }],
    ] as const) {
      const request = genericWire(path, body);
      await expect(parseDispatcherOperation(request.clone())).rejects.toThrow('Dispatcher route denied');
      const denied = await f.capability.fetch(request);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ code: 'OPERATOR_CAPABILITY_DENIED' });
      expect(f.sent).toEqual([]);
    }
    const valid = await f.capability.fetch(new Request(applicationComment().url, {
      method: 'POST', headers: { ...headers, 'x-codeflare-operator-operation-id': 'outbound-valid' },
      body: applicationComment().body }));
    expect(valid.status).toBe(201);
    expect(await valid.json()).toMatchObject({ body: 'Original application write' });
    expect(remoteMutations(f).map(request => request.url)).toEqual([applicationComment().url]);
  }, applicationOptions));

  it.each(['session', 'grant', 'installation', 'installation-revision', 'release', 'expiry', 'cancel', 'stale-capability'] as const)(
    'fences warmed and reconstructed reads writes receipts and inference on current %s loss', fault => fixture(async f => {
      await startApplication(f);
      const read = { operationId: 'authorized-read', url: applicationBase };
      expect((await f.capability.fetch(genericWire('source', read))).status).toBe(200);
      expect((await f.capability.fetch(applicationInference(f, 'authorized-inference'))).status).toBe(403);
      if (fault === 'session') f.revokeSession();
      if (fault === 'grant') f.revokeGrant();
      if (fault === 'installation') f.revoke();
      if (fault === 'installation-revision') f.changeInferenceAuthority('installation');
      if (fault === 'release') f.changeInferenceAuthority('digest');
      if (fault === 'expiry') f.expire();
      if (fault === 'cancel') await f.activity.cancelDrive();
      const capability = fault === 'stale-capability' ? f.staleCapability : f.capability;
      const before = [...f.sent];
      const ownerRequests = [...f.ownerPortRequests];
      for (const reload of [false, true]) {
        if (reload) f.restart();
        for (const request of [genericWire('source', applicationComment(`fenced-write-${reload}`)),
          genericWire('source', read), genericWire('receipt', { operationId: read.operationId }),
          applicationInference(f, `fenced-inference-${reload}`)]) {
          expect((await capability.fetch(request)).status).toBe(403);
        }
      }
      expect(f.sent).toEqual(before);
      expect(f.ownerPortRequests).toEqual(ownerRequests);
    }, applicationOptions));

  it.each(['grant', 'session', 'revision', 'cancel'] as const)(
    'rechecks %s lost while reading the request body before forwarding', fault => fixture(async f => {
      await startApplication(f);
      let changed = false;
      const request = new Request('https://operator.internal/v1/dispatcher/source', { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: new ReadableStream<Uint8Array>({ async pull(controller) {
          changed = true;
          if (fault === 'grant') f.revokeGrant();
          if (fault === 'session') f.revokeSession();
          if (fault === 'revision') f.changeInferenceAuthority('installation');
          if (fault === 'cancel') await f.activity.cancelDrive();
          controller.enqueue(new TextEncoder().encode(JSON.stringify(applicationComment()))); controller.close();
        } }, { highWaterMark: 0 }) });
      expect((await f.capability.fetch(request)).status).toBe(403);
      expect(changed).toBe(true);
      expect(f.sent).toEqual([]);
    }, applicationOptions));

  it('returns identical completed bytes after reconstruction and upstream change; changed arguments still conflict', () => fixture(async f => {
    await startApplication(f);
    const mutation = applicationComment();
    const first = await f.capability.fetch(genericWire('source', mutation));
    expect(first.status).toBe(200);
    const original = await first.text();
    f.genericReadback([{ id: 999, body: 'Changed remote content', user: { id: 42 } }]);
    f.restart(); f.throwTransport();
    const retry = await f.capability.fetch(genericWire('source', mutation));
    expect(retry.status).toBe(200);
    expect(await retry.text()).toBe(original);
    const conflict = await f.capability.fetch(genericWire('source', { ...mutation, body: '{"body":"changed"}' }));
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: 'OPERATOR_OPERATION_CONFLICT' });
    expect(remoteMutations(f).map(request => request.url)).toEqual([mutation.url]);
  }, applicationOptions));

  it.each([false, true])('preserves unknown writes without replay and resolves only with same-generation receipt references (delegated=%s)', delegated => fixture(async f => {
    await startApplication(f);
    const mutation = applicationComment('unknown-original');
    f.loseResponse();
    const first = await f.capability.fetch(genericWire('source', mutation));
    expect(first.status).toBe(409);
    expect(await first.json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN' });
    f.restoreTransport();
    if (delegated) f.revokeSession();
    f.restart(); f.throwTransport();
    const retry = await f.capability.fetch(genericWire('source', mutation));
    expect(retry.status).toBe(409);
    expect(await retry.json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN' });
    expect((await f.capability.fetch(genericWire('source', { ...mutation, body: '{"body":"changed"}' }))).status).toBe(409);
    f.restoreTransport();
    const readback = { operationId: 'positive-readback', url: mutation.url };
    const observed = await f.capability.fetch(genericWire('source', readback));
    expect(observed.status).toBe(200);
    expect(JSON.parse((await observed.json() as { body: string }).body)).toEqual([
      { id: 91, body: 'Original application write', user: { id: 42 } },
    ]);
    const originalResponse = await f.capability.fetch(genericWire('receipt', { operationId: mutation.operationId }));
    expect(originalResponse.status).toBe(200);
    const original = await originalResponse.json() as { requestDigest: string };
    const referenceResponse = await f.capability.fetch(genericWire('receipt', { operationId: readback.operationId }));
    expect(referenceResponse.status).toBe(200);
    const reference = await referenceResponse.json() as { operationId: string; requestDigest: string; responseDigest: string };
    const resolution = { operationId: mutation.operationId, requestDigest: original.requestDigest,
      readbacks: [{ operationId: reference.operationId, requestDigest: reference.requestDigest, responseDigest: reference.responseDigest }] };
    expect((await f.staleCapability.fetch(genericWire('resolve', resolution))).status).toBe(403);
    const forged = await f.capability.fetch(genericWire('resolve', { ...resolution,
      readbacks: [{ ...resolution.readbacks[0], responseDigest: 'f'.repeat(64) }] }));
    expect(forged.status).toBe(409);
    expect(await forged.json()).toMatchObject({ code: 'OPERATOR_OPERATION_UNKNOWN' });
    const expected = { resolved: true, operationId: mutation.operationId, requestDigest: original.requestDigest };
    for (const reload of [false, true]) {
      if (reload) f.restart();
      const resolved = await f.capability.fetch(genericWire('resolve', resolution));
      expect(resolved.status).toBe(200);
      expect(await resolved.json()).toEqual(expected);
      const cached = await f.capability.fetch(genericWire('source', mutation));
      expect(cached.status).toBe(200);
      expect(await cached.json()).toEqual(expected);
    }
    const diagnosis = await f.activity.getDispatcherDiagnosticsV2(f.proof.ownerKey, { view: 'summary' });
    expect(diagnosis).toMatchObject({ status: 200, value: { diagnosis: { unresolvedCount: 0, unresolvedEffects: [],
      firstFailure: { boundary: 'effect', code: 'effect-unknown', disposition: 'recovered' } } } });
    expect(remoteMutations(f).map(request => request.url)).toEqual([mutation.url]);
  }, { ...applicationOptions, delegated, recovery: true }));
});

describe('REQ-OPERATOR-047 AC3/7 /048 AC5 /061 AC3: sealed application delegation', () => {
  it('retains protected source receipts and writes after external logout and reconstruction', () => fixture(async f => {
    await startApplication(f); f.revokeSession();
    for (const reload of [false, true]) {
      if (reload) f.restart();
      const operationId = `delegated-source-${reload}`;
      expect((await f.capability.fetch(genericWire('source', { operationId, url: applicationBase }))).status).toBe(200);
      expect((await f.capability.fetch(genericWire('receipt', { operationId }))).status).toBe(200);
      expect((await f.capability.fetch(genericWire('source', applicationComment(`delegated-write-${reload}`)))).status).toBe(200);
    }
    expect(remoteMutations(f).map(request => request.url)).toEqual([applicationComment().url, applicationComment().url]);
  }, { ...applicationOptions, delegated: true }));

  it.each(['role', 'grant', 'installation', 'revision', 'expiry', 'cancel'] as const)(
    'fresh current %s loss fences delegated work after logout, including cached receipts', fault => fixture(async f => {
      await startApplication(f);
      const read = { operationId: 'delegated-original', url: applicationBase };
      expect((await f.capability.fetch(genericWire('source', read))).status).toBe(200);
      expect((await f.capability.fetch(applicationInference(f, 'delegated-live-inference'))).status).toBe(403);
      f.revokeSession();
      if (fault === 'role') f.environment.KV = { get: async () => '{"role":"user"}' } as unknown as KVNamespace;
      if (fault === 'grant') f.revokeGrant();
      if (fault === 'installation') f.revoke();
      if (fault === 'revision') f.changeInferenceAuthority('installation');
      if (fault === 'expiry') f.expire();
      if (fault === 'cancel') await f.activity.cancelDrive();
      const before = [...f.sent];
      const ownerRequests = [...f.ownerPortRequests];
      for (const reload of [false, true]) {
        if (reload) f.restart();
        for (const request of [genericWire('source', applicationComment()), genericWire('source', read),
          genericWire('receipt', { operationId: read.operationId }), applicationInference(f, 'delegated-inference')]) {
          expect((await f.capability.fetch(request)).status).toBe(403);
        }
      }
      expect(f.sent).toEqual(before);
      expect(f.ownerPortRequests).toEqual(ownerRequests);
    }, { ...applicationOptions, delegated: true }));

  it.each(['role', 'grant', 'cancel'] as const)(
    'current local %s loss during an awaited delegated request prevents forwarding', fault => fixture(async f => {
      await startApplication(f); f.revokeSession();
      const request = new Request('https://operator.internal/v1/dispatcher/source', { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: new ReadableStream<Uint8Array>({ async pull(controller) {
          if (fault === 'role') f.environment.KV = { get: async () => '{"role":"user"}' } as unknown as KVNamespace;
          if (fault === 'grant') f.revokeGrant();
          if (fault === 'cancel') await f.activity.cancelDrive();
          controller.enqueue(new TextEncoder().encode(JSON.stringify(applicationComment()))); controller.close();
        } }, { highWaterMark: 0 }) });
      expect((await f.capability.fetch(request)).status).toBe(403);
      expect(f.sent).toEqual([]);
    }, { ...applicationOptions, delegated: true }));

  it.each([{ version: 2, routingGroups: [] }, { version: 1 }, null, { version: 1, routingGroups: 'all' }])(
    'malformed sealed delegation denies rather than falling back to live authority: %j', delegation => fixture(async f => {
      await startApplication(f);
      await replaceApplicationDelegation(f, delegation);
      for (const reload of [false, true]) {
        if (reload) f.restart();
        expect((await f.capability.fetch(genericWire('source', applicationComment()))).status).toBe(403);
      }
      expect(remoteMutations(f)).toEqual([]);
    }, { ...applicationOptions, delegated: true }));

  it('client delegation flags cannot upgrade live-bound work', () => fixture(async f => {
    await startApplication(f); f.revokeSession();
    expect((await f.capability.fetch(genericWire('source', { ...applicationComment(),
      delegated: true, delegation: { version: 1, routingGroups: [] } }))).status).toBe(403);
    expect(remoteMutations(f)).toEqual([]);
  }, applicationOptions));
});

describe('REQ-OPERATOR-047 AC7 /061 AC3: current delegated routing restrictions', () => {
  it('intersects sealed routing labels with current configured groups in current order; never adds a new membership', () => fixture(async f => {
    await replaceApplicationDelegation(f, { version: 1, routingGroups: ['old', 'second', 'first'] });
    let configured = 'first,second,new';
    f.environment.KV = { get: async (key: string) => key === 'user:owner@example.test' ? '{"role":"admin"}' : configured } as unknown as KVNamespace;
    const plan = (await f.activity.getRuntimePlan())!;
    f.revokeSession();
    expect((await authorizeDispatcherPlan(plan, f.environment, 'inference')).routingGroups).toEqual(['first', 'second']);
    configured = 'new';
    expect((await authorizeDispatcherPlan(plan, f.environment, 'inference')).routingGroups).toEqual([]);
  }, { ...applicationOptions, delegated: true }));
});
