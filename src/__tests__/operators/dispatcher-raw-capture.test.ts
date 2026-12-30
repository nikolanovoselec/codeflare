/// <reference types="@cloudflare/vitest-plugin/types" />
import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { fixture, start, type DispatcherFixture } from './fixtures/dispatcher-production';
import { normalCallback } from './fixtures/normal-dispatcher';
import { createOwnerRawCaptureStorage, readRawCapture, discoverRawCaptures } from '../../operators/raw-capture-storage';
import { OperatorOwnerInferenceAuthority } from '../../operators/dispatcher-owner-inference';
import { OperatorDispatcherCapability } from '../../operators/activity';
import type { InferenceArchiveBinding } from '../../lib/inference-archive-capability';
import * as access from '../../lib/access';
import { createMockKV } from '../helpers/mock-kv';
import type { RawCaptureBinding, RawCaptureReceipt } from '../../operators/raw-capture-storage';

type OwnerRawInput = { view: 'discover' | 'export'; scope: RawCaptureBinding['scope']; cursor?: string; captureId?: string };
type OwnerRawReader = { readOwnerRawCaptures(credential: { email: string; accessJwt: string }, input: OwnerRawInput): Promise<Response> };
type OwnerRawPage = { status: 'complete'; bindings: RawCaptureBinding[]; cursor: string | null };
const ownerCredential = { email: 'owner@example.test', accessJwt: 'PRIVATE_RAW_OWNER_JWT' };

// Reuse diagnosticsBrowser's existing requireOperatorHumanContext seam. JWT signature,
// issuer, audience and principal validation are covered by lib/jwt.test.ts and access tests.
// Here a token fixes the signed principal: changing email/owner/role cannot mint one.
function ownerReadAuth(f: DispatcherFixture) {
  const kv = createMockKV();
  kv._set('user:owner@example.test', { role: 'admin' });
  kv._set('user:foreign@example.test', { role: 'admin' });
  f.environment.KV = kv as unknown as KVNamespace;
  const human = vi.spyOn(access, 'requireOperatorHumanContext').mockImplementation(async (request, _environment, email) => {
    const accessJwt = request.headers.get('cf-access-jwt-assertion') ?? '';
    const signedEmail = accessJwt === ownerCredential.accessJwt ? ownerCredential.email
      : accessJwt === 'PRIVATE_RAW_FOREIGN_JWT' ? 'foreign@example.test' : null;
    if (!signedEmail || signedEmail !== email) throw new Error('Authentication rejected');
    return { human: { subject: signedEmail === ownerCredential.email ? 'owner' : 'foreign', email: signedEmail,
      issuer: 'https://access.example.test', audiences: ['audience'], issuedAt: Math.floor(Date.now() / 1000) - 1,
      expiresAt: Math.floor(Date.now() / 1000) + 600 }, accessJwt };
  });
  return { kv, restore: () => human.mockRestore() };
}
const activityScope = (f: DispatcherFixture, generation = 1): RawCaptureBinding['scope'] =>
  ({ kind: 'activity', activityId: f.activityId, generation });
const nativeOwnerRead = (f: DispatcherFixture, input: OwnerRawInput, credential = ownerCredential) =>
  f.inOwnContext(() => (f.activity as typeof f.activity & OwnerRawReader).readOwnerRawCaptures(credential, input));
async function ownerPage(response: Response): Promise<OwnerRawPage> {
  expect(response).toBeInstanceOf(Response);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const page = await response.json() as OwnerRawPage;
  expect(page).toEqual({ status: 'complete', bindings: expect.any(Array), cursor: page.cursor });
  if (page.cursor !== null) expect(page.cursor).toMatch(/^[a-f0-9]{64}$/);
  return page;
}
async function ownerExport(response: Response) {
  expect(response).toBeInstanceOf(Response);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('content-type')).toContain('application/x-ndjson');
  const text = await response.text();
  expect(text.endsWith('\n')).toBe(true);
  const frames = text.trimEnd().split('\n').map(line => JSON.parse(line));
  const last = frames.pop();
  expect(last).toEqual({ type: 'complete', receipt: expect.objectContaining({ status: 'complete' }) });
  for (const frame of frames) expect(frame).toStrictEqual({ type: 'record', stage: expect.any(String), value: frame.value });
  return { records: frames.map(frame => ({ stage: frame.stage as string, value: frame.value as unknown })),
    receipt: last.receipt as RawCaptureReceipt };
}
async function rawDenied(response: Response) {
  expect(response).toBeInstanceOf(Response);
  expect(response.ok).toBe(false);
  const text = await response.text();
  expect(text).not.toMatch(/SYNTHETIC_|PRIVATE_RAW_|"type":"record"|"type":"complete"|owner@example|foreign@example/);
}

const options = { repositoryOnly: true };
const payload = () => ({ stage: 'turn_request', value: {
  password: 'SYNTHETIC_RAW_PASSWORD', apiKey: 'SYNTHETIC_RAW_TOKEN', placeholder: 'CF_TOKEN',
  headers: { authorization: 'Bearer SYNTHETIC_RAW_AUTH' },
  messages: [{ role: 'user', content: '漢🦊é'.repeat(45_000) }],
  errorInfo: { message: 'SYNTHETIC_THROW_SITE', stack: 'Error: SYNTHETIC_THROW_SITE\n at original.ts:9:2',
    cause: { message: 'SYNTHETIC_NESTED_CAUSE' } },
} });
async function discoverRetained(f: DispatcherFixture) {
  const archives: Array<Awaited<ReturnType<typeof readRawCapture>>> = [];
  await f.mutateEvidence(async native => {
    const scope = { ownerKey: f.proof.ownerKey, scope: { kind: 'activity' as const, activityId: f.activityId, generation: 1 } };
    const storage = await createOwnerRawCaptureStorage(f.environment, native, async () => {});
    let cursor: string | null = null;
    do {
      const page = await discoverRawCaptures({ scope, storage, cursor: cursor ?? undefined, authorize: async requested => {
        if (requested.ownerKey !== f.proof.ownerKey || requested.scope.kind !== 'activity'
          || requested.scope.activityId !== f.activityId || requested.scope.generation !== 1) throw new Error('Foreign scope');
      } });
      expect(page.status).toBe('complete');
      for (const binding of page.bindings) archives.push(await readRawCapture({ binding, storage }));
      cursor = page.cursor;
    } while (cursor);
  });
  return archives;
}
async function persistedState(f: DispatcherFixture) {
  let state = new Map<string, unknown>();
  await f.mutateEvidence(async storage => { state = structuredClone(await storage.list()); });
  return state;
}

async function interceptorArchive(f: DispatcherFixture, patch: Partial<InferenceArchiveBinding> = {}) {
  const plan = await f.activity.getRuntimePlan();
  if (!plan) throw new Error('Missing original fixture plan');
  const receiptDigest = Buffer.from(await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(JSON.stringify(plan.receipt)))).toString('hex');
  const binding = { activityId: f.activityId, generation: 1, ownerKey: f.proof.ownerKey, receiptDigest, ...patch };
  const handle = new OperatorDispatcherCapability({ props: { ...binding, rawOnly: true } } as unknown as ExecutionContext,
    f.environment as unknown as ConstructorParameters<typeof OperatorDispatcherCapability>[1]);
  return { handle, binding };
}

it('REQ-OPERATOR-090/091: logging-only interceptor handle durably retains full private evidence without execution authority', () => fixture(async f => {
  await start(f); await f.drainBackground();
  const { handle } = await interceptorArchive(f);
  const before = await persistedState(f);
  const network = f.sent.map(request => request.url);
  const value = { password: 'SYNTHETIC_INTERCEPTOR_SECRET', bytes: '漢🦊'.repeat(40_000),
    error: new Error('SYNTHETIC_INTERCEPTOR_ERROR', { cause: new Error('SYNTHETIC_ORIGINAL_CAUSE') }) };
  await handle.record('interceptor-private-fixture', value);
  const records = (await discoverRetained(f)).flatMap(archive => archive.records);
  expect(records).toContainEqual({ stage: 'interceptor-private-fixture', value: expect.objectContaining({
    password: value.password, bytes: value.bytes, error: expect.objectContaining({ message: value.error.message,
      cause: expect.objectContaining({ message: 'SYNTHETIC_ORIGINAL_CAUSE' }) }) }) });
  expect((await handle.fetch(new Request('https://operator.internal/v1/dispatcher/inference', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: '{}' }))).status).toBe(403);
  await expect(f.capability.record('ungranted-archive', value)).rejects.toThrow('Dispatcher binding unavailable');
  const after = await persistedState(f);
  for (const [key, original] of before) if (key !== 'dispatcher:diagnostics:health') expect(after.get(key)).toEqual(original);
  expect(f.sent.map(request => request.url)).toEqual(network);
}, options));

it.each(['owner', 'receipt', 'generation'] as const)('REQ-OPERATOR-090/091: interceptor logging denies foreign %s', fault => fixture(async f => {
  await start(f); await f.drainBackground();
  const { handle } = await interceptorArchive(f, fault === 'owner' ? { ownerKey: 'f'.repeat(64) }
    : fault === 'receipt' ? { receiptDigest: 'e'.repeat(64) } : { generation: 2 });
  await f.drainBackground();
  const before = await persistedState(f);
  await expect(handle.record('foreign-interceptor-value', { password: 'SYNTHETIC_SECRET' })).rejects.toThrow('Raw capture unavailable');
  expect(await persistedState(f)).toEqual(before);
}, options));

it.each(['receipt', 'generation'] as const)('REQ-OPERATOR-090/091: previously issued interceptor logging denies replaced %s', fault => fixture(async f => {
  await start(f); await f.drainBackground();
  const { handle } = await interceptorArchive(f);
  let originalDigest: string | undefined;
  try {
    await f.mutateEvidence(async storage => {
      const state = await storage.get<{ receipt: { intentDigest: string }; drive: { generation: number } }>('admission');
      if (!state) throw new Error('Missing fixture admission');
      if (fault === 'receipt') {
        originalDigest = state.receipt.intentDigest;
        state.receipt.intentDigest = 'd'.repeat(64);
      } else state.drive.generation++;
      await storage.put('admission', state);
    });
    const before = await persistedState(f);
    await expect(handle.record('stale-interceptor-value', { password: 'SYNTHETIC_SECRET' })).rejects.toThrow('Raw capture unavailable');
    expect(await persistedState(f)).toEqual(before);
  } finally {
    // Restore the original binding for teardown.
    const intentDigest = originalDigest;
    if (intentDigest !== undefined) await f.mutateEvidence(async storage => {
      const state = await storage.get<{ receipt: { intentDigest: string } }>('admission');
      if (!state) throw new Error('Missing fixture admission');
      await storage.put('admission', { ...state, receipt: { ...state.receipt, intentDigest } });
    });
  }
}, options));

it('REQ-OPERATOR-090/091: original logging OFF denies a logging-only interceptor handle', () => fixture(async f => {
  await start(f); await f.drainBackground();
  const { handle } = await interceptorArchive(f);
  const before = await persistedState(f);
  await expect(handle.record('disabled-interceptor-value', { password: 'SYNTHETIC_SECRET' })).rejects.toThrow('Raw capture unavailable');
  expect(await persistedState(f)).toEqual(before);
}, { ...options, loggingEnabled: false }));

it('REQ-OPERATOR-090/091: original logging survives terminal expiry without renewing work', () => fixture(async f => {
  await start(f); await f.drainBackground();
  const { handle } = await interceptorArchive(f);
  await f.mutateEvidence(async storage => {
    const state = await storage.get<{ intent: { deadline: number }; drive: { status: string } }>('admission');
    if (!state) throw new Error('Missing fixture admission');
    state.intent.deadline = Date.now() - 1; state.drive.status = 'failed';
    await storage.put('admission', state);
  });
  const before = await persistedState(f);
  await handle.record('expired-interceptor-value', { cause: 'SYNTHETIC_ORIGINAL_ERROR' });
  expect((await discoverRetained(f)).flatMap(archive => archive.records)).toContainEqual({
    stage: 'expired-interceptor-value', value: { cause: 'SYNTHETIC_ORIGINAL_ERROR' } });
  const after = await persistedState(f);
  for (const [key, original] of before) if (key !== 'dispatcher:diagnostics:health') expect(after.get(key)).toEqual(original);
}, options));

async function retain(f: DispatcherFixture, content: unknown = payload()) {
  const { handle } = await interceptorArchive(f);
  await handle.record('private-observation', content);
  await f.drainBackground();
  const archive = (await discoverRetained(f)).find(item => item.records.some(record => record.stage === 'private-observation'));
  if (!archive?.receipt) throw Error('Missing private observation');
  return archive.receipt.captureId;
}

describe('REQ-OPERATOR-090/091: authenticated private Dispatcher retention', () => {
  it.each(['owner-context', 'owner-raw'])('a workspace cannot reopen the retired Dispatcher %s service', async path => {
    const environment = {} as import('../../types').Env;
    const endpoint = new OperatorOwnerInferenceAuthority({ props: { bucket: 'owner-bucket', sessionId: 'ownerhost123',
      email: 'owner@example.test' } } as unknown as ExecutionContext, environment);
    const body = JSON.stringify({ activityId: 'historical', generation: 1, stage: 'owner', value: 'PRIVATE' });
    const response = await endpoint.fetch(new Request(`https://operator.internal/v1/dispatcher/${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body }));
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain('PRIVATE');
  });

  it.each([true, false])('an old SDK upload cannot persist a record or change the journal with logging=%s', loggingEnabled => fixture(async f => {
    await start(f); await f.drainBackground();
    const before = await persistedState(f);
    const response = await f.capability.fetch(normalCallback(f.activityId, 'diagnostic/raw', payload(), {
      'x-codeflare-raw-capture': 'old-capture' }));
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain('SYNTHETIC_');
    await f.drainBackground();
    expect(await persistedState(f)).toEqual(before);
    expect(f.sent).toEqual([]);
  }, { ...options, loggingEnabled }));

  it('REQ-OPERATOR-091 AC6/7: native owner Response exports every authenticated SDK byte after current OFF and generation advance without renewing execution', () => fixture(async f => {
    await start(f); await f.drainBackground();
    const auth = ownerReadAuth(f);
    const output: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => { output.push(String(line)); });
    try {
      const content = payload(), bytes = new TextEncoder().encode(JSON.stringify(content));
      expect(bytes.byteLength).toBeGreaterThan(256 * 1024);
      const captureId = await retain(f, content);
      await f.drainBackground();
      f.setCurrentLogging(false); f.expire();
      // Read history, not a lease/current-generation/deadline grant. Preserve the original receipt.
      let originalLease: unknown, originalAdmission: unknown;
      await f.mutateEvidence(async storage => {
        originalLease = await storage.get('dispatcher:lease');
        originalAdmission = await storage.get('admission');
        const admission = originalAdmission as { drive: Record<string, unknown> };
        await storage.put('dispatcher:lease', { ...originalLease as object, generation: 2 });
        await storage.put('admission', { ...admission, drive: { ...admission.drive, generation: 2 } });
      });
      try {
        const before = await persistedState(f), alarm = await f.nextAlarm();
        const users = [...auth.kv._store];
        const network = f.sent.map(request => request.url), profiles = structuredClone(f.ownerPortRequests);
        const page = await ownerPage(await nativeOwnerRead(f, { view: 'discover', scope: activityScope(f), cursor: '0'.repeat(64) }));
        const binding = page.bindings.find(value => value.captureId === captureId);
        expect(binding).toEqual({ ownerKey: f.proof.ownerKey, installationId: 'installation', releaseId: 'release',
          captureId, scope: activityScope(f) });
        // Only the ID from scoped discovery crosses the public read boundary, not a full binding/storage callback.
        const archive = await ownerExport(await nativeOwnerRead(f, { view: 'export', scope: activityScope(f),
          cursor: '0'.repeat(64), captureId: binding!.captureId }));
        expect(archive.records).toEqual([{ stage: 'private-observation', value: content }]);
        expect(archive.receipt).toMatchObject({ status: 'complete', captureId, termination: 'complete' });
        expect(await persistedState(f)).toEqual(before);
        expect(await f.nextAlarm()).toBe(alarm);
        expect(f.sent.map(request => request.url)).toEqual(network);
        expect(f.ownerPortRequests).toEqual(profiles);
        expect([...auth.kv._store]).toEqual(users);
        expect(JSON.stringify([...before])).not.toMatch(/SYNTHETIC_RAW_PASSWORD|SYNTHETIC_RAW_TOKEN|SYNTHETIC_THROW_SITE/);
        expect(output.join('\n')).not.toMatch(/SYNTHETIC_RAW_PASSWORD|SYNTHETIC_RAW_TOKEN|SYNTHETIC_THROW_SITE/);
      } finally {
        await f.mutateEvidence(async storage => {
          await storage.put('admission', originalAdmission);
          await storage.put('dispatcher:lease', originalLease);
        });
      }
    } finally { log.mockRestore(); auth.restore(); }
  }, options));

  it.each(['revoked-session', 'lost-admin', 'expired-reader', 'replaced-owner'] as const)(
    'REQ-OPERATOR-091 AC7: native export cannot seal completion after %s while its Response is backpressured', fault => fixture(async f => {
      await start(f); await f.drainBackground();
      const captureId = await retain(f);
      // Consume within the owning request: returning a Response through RPC can
      // demand and transfer an authorized prefix before the caller revokes access.
      await f.inOwnContext(async () => {
        const auth = ownerReadAuth(f);
        let originalAdmission: unknown;
        try {
          const response = await (f.activity as typeof f.activity & OwnerRawReader)
            .readOwnerRawCaptures(ownerCredential, { view: 'export', scope: activityScope(f), captureId });
          expect(response.status).toBe(200);
          expect(response.body).not.toBeNull();
          if (fault === 'revoked-session') f.revokeSession();
          if (fault === 'lost-admin') auth.kv._set('user:owner@example.test', { role: 'user' });
          if (fault === 'expired-reader') f.advanceClock(660_000);
          if (fault === 'replaced-owner') await f.mutateEvidence(async storage => {
            originalAdmission = await storage.get('admission');
            await storage.put('admission', { ...originalAdmission as object, ownerKey: 'f'.repeat(64) });
          });
          const before = await persistedState(f), alarm = await f.nextAlarm();
          const network = f.sent.map(request => request.url), profiles = structuredClone(f.ownerPortRequests);
          const reader = response.body!.getReader(), decoder = new TextDecoder();
          let text = '', failed = false;
          try {
            for (;;) {
              const chunk = await reader.read();
              if (chunk.done) break;
              text += decoder.decode(chunk.value, { stream: true });
            }
          } catch { failed = true; }
          finally { reader.releaseLock(); }
          text += decoder.decode();
          expect(failed).toBe(true);
          // Local guards deny new delivery, not bytes already transferred under earlier authority.
          if (fault !== 'revoked-session') expect(text).toBe('');
          expect(text.split('\n').filter(Boolean).some(line => {
            try { return JSON.parse(line).type === 'complete'; } catch { return false; }
          })).toBe(false);
          expect(await persistedState(f)).toEqual(before);
          expect(await f.nextAlarm()).toBe(alarm);
          expect(f.sent.map(request => request.url)).toEqual(network);
          expect(f.ownerPortRequests).toEqual(profiles);
        } finally {
          if (originalAdmission !== undefined) await f.mutateEvidence(storage => storage.put('admission', originalAdmission));
          auth.restore();
        }
      });
    }, options));

  it('REQ-OPERATOR-091 AC6: reads an original zero-controls-revision archive without changing retained work', () => fixture(async f => {
    await start(f); await f.drainBackground();
    const content = { stage: 'original-zero-controls', value: { text: '秘密🦊' } };
    const captureId = await retain(f, content);
    const auth = ownerReadAuth(f);
    let original: unknown;
    try {
      await f.mutateEvidence(async storage => {
        original = await storage.get('admission');
        const state = structuredClone(original) as { intent: { expectedControlsRevision: number };
          receipt: { expectedControlsRevision: number; selection: { controlsRevision: number } } };
        state.intent.expectedControlsRevision = 0;
        state.receipt.expectedControlsRevision = 0;
        state.receipt.selection.controlsRevision = 0;
        await storage.put('admission', state);
      });
      const before = await persistedState(f), alarm = await f.nextAlarm();
      const network = f.sent.map(request => request.url);
      const archive = await ownerExport(await nativeOwnerRead(f, { view: 'export', scope: activityScope(f), captureId }));
      expect(archive.records).toEqual([{ stage: 'private-observation', value: content }]);
      expect(await persistedState(f)).toEqual(before);
      expect(await f.nextAlarm()).toBe(alarm);
      expect(f.sent.map(request => request.url)).toEqual(network);
    } finally {
      await f.mutateEvidence(storage => storage.put('admission', original));
      auth.restore();
    }
  }, options));

  it.each(['foreign-owner', 'forged-email', 'unsigned-admin', 'missing-credential', 'revoked-session', 'non-admin'] as const)(
    'REQ-OPERATOR-090/091: native owner read refuses %s without private partial data or work', fault => fixture(async f => {
      await start(f); await f.drainBackground();
      const captureId = await retain(f);
      const auth = ownerReadAuth(f);
      try {
        const credential = fault === 'foreign-owner' ? { email: 'foreign@example.test', accessJwt: 'PRIVATE_RAW_FOREIGN_JWT' }
          : fault === 'forged-email' ? { email: 'owner@example.test', accessJwt: 'PRIVATE_RAW_FOREIGN_JWT' }
          : fault === 'unsigned-admin' ? { ...ownerCredential, accessJwt: 'UNSIGNED_ADMIN', ownerKey: f.proof.ownerKey, role: 'admin', human: true }
          : fault === 'missing-credential' ? { ...ownerCredential, accessJwt: '' } : ownerCredential;
        if (fault === 'revoked-session') f.revokeSession();
        if (fault === 'non-admin') auth.kv._set('user:owner@example.test', { role: 'user' });
        const before = await persistedState(f), alarm = await f.nextAlarm();
        const network = f.sent.map(request => request.url), profiles = structuredClone(f.ownerPortRequests);
        for (const view of ['discover', 'export'] as const) await rawDenied(await nativeOwnerRead(f,
          { view, scope: activityScope(f), ...(view === 'export' ? { captureId } : {}) }, credential));
        expect(await persistedState(f)).toEqual(before);
        expect(await f.nextAlarm()).toBe(alarm);
        expect(f.sent.map(request => request.url)).toEqual(network);
        expect(f.ownerPortRequests).toEqual(profiles);
      } finally { auth.restore(); }
    }, options));

  it.each(['activity', 'generation', 'observation', 'capture', 'malformed-capture', 'cursor', 'malformed-cursor'] as const)(
    'REQ-OPERATOR-091 AC6/7: native export cannot resolve another %s or a capture outside its discovery page', fault => fixture(async f => {
      await start(f); await f.drainBackground();
      const captureId = await retain(f);
      const auth = ownerReadAuth(f);
      try {
        const page = await ownerPage(await nativeOwnerRead(f, { view: 'discover', scope: activityScope(f) }));
        expect(page.bindings.some(binding => binding.captureId === captureId)).toBe(true);
        const input: OwnerRawInput = { view: 'export', scope: activityScope(f), captureId };
        if (fault === 'activity') input.scope = { kind: 'activity', activityId: 'foreign-activity', generation: 1 };
        if (fault === 'generation') input.scope = activityScope(f, 2);
        if (fault === 'observation') input.scope = { kind: 'observation', observationId: f.activityId };
        if (fault === 'capture') input.captureId = 'foreign-capture';
        if (fault === 'malformed-capture') input.captureId = '../foreign/capture';
        if (fault === 'cursor') input.cursor = 'f'.repeat(64); // After every capture on this scope's page.
        if (fault === 'malformed-cursor') input.cursor = 'not-a-native-cursor';
        const before = await persistedState(f), alarm = await f.nextAlarm();
        const network = f.sent.map(request => request.url);
        await rawDenied(await nativeOwnerRead(f, input));
        // Native cursors work in both views; discovery isn't a whole-run certificate.
        const end = await ownerPage(await nativeOwnerRead(f, { view: 'discover', scope: activityScope(f), cursor: 'f'.repeat(64) }));
        expect(end.bindings).toEqual([]);
        expect(end.cursor).toBeNull();
        expect(await persistedState(f)).toEqual(before);
        expect(await f.nextAlarm()).toBe(alarm);
        expect(f.sent.map(request => request.url)).toEqual(network);
      } finally { auth.restore(); }
    }, options));

  it('REQ-OPERATOR-091 AC6/7: native owner read cannot materialize original OFF history after current ON', () => fixture(async f => {
    await start(f); await f.drainBackground(); f.setCurrentLogging(true);
    const captureId = 'absent';
    await expect(retain(f)).rejects.toThrow('Raw capture unavailable');
    const auth = ownerReadAuth(f);
    try {
      const before = await persistedState(f), alarm = await f.nextAlarm();
      const network = f.sent.map(request => request.url);
      await rawDenied(await nativeOwnerRead(f, { view: 'discover', scope: activityScope(f) }));
      await rawDenied(await nativeOwnerRead(f, { view: 'export', scope: activityScope(f), captureId }));
      expect(await persistedState(f)).toEqual(before);
      expect(await f.nextAlarm()).toBe(alarm);
      expect(f.sent.map(request => request.url)).toEqual(network);
    } finally { auth.restore(); }
  }, { ...options, loggingEnabled: false }));

  it.each(['receipt', 'owner', 'activity', 'installation', 'release'] as const)(
    'REQ-OPERATOR-091 AC6/7: native owner read checks actual retained %s binding rather than caller claims', fault => fixture(async f => {
      await start(f); await f.drainBackground();
      const captureId = await retain(f);
      const auth = ownerReadAuth(f);
      let original: unknown;
      try {
        await f.mutateEvidence(async storage => {
          original = await storage.get('admission');
          const state = structuredClone(original) as { ownerKey: string; intent: { activityId: string };
            receipt?: { selection: { installation: { id: string }; release: { id: string } } } };
          if (fault === 'receipt') delete state.receipt;
          if (fault === 'owner') state.ownerKey = 'f'.repeat(64);
          if (fault === 'activity') state.intent.activityId = 'foreign-activity';
          if (fault === 'installation') state.receipt!.selection.installation.id = 'foreign-installation';
          if (fault === 'release') state.receipt!.selection.release.id = 'foreign-release';
          await storage.put('admission', state);
        });
        const before = await persistedState(f), alarm = await f.nextAlarm();
        const network = f.sent.map(request => request.url);
        await rawDenied(await nativeOwnerRead(f, { view: 'discover', scope: activityScope(f) }));
        await rawDenied(await nativeOwnerRead(f, { view: 'export', scope: activityScope(f), captureId }));
        expect(await persistedState(f)).toEqual(before);
        expect(await f.nextAlarm()).toBe(alarm);
        expect(f.sent.map(request => request.url)).toEqual(network);
      } finally {
        await f.mutateEvidence(storage => storage.put('admission', original));
        auth.restore();
      }
    }, options));

  it.each(['missing', 'locator', 'segment', 'receipt', 'incomplete'] as const)(
    'REQ-OPERATOR-091 AC6/7: %s private SDK archive never produces a native success or partial private response', fault => fixture(async f => {
      await start(f); await f.drainBackground();
      const captureId = fault === 'missing' ? 'missing' : await retain(f);
      const auth = ownerReadAuth(f);
      try {
        if (fault !== 'missing') await f.mutateEvidence(async storage => {
          const context = JSON.stringify(['codeflare-operator-raw-v1', f.proof.ownerKey, 'installation', 'release',
            captureId, 'activity', f.activityId, 1]);
          const prefix = `operator-raw:v1:${Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(context))).toString('hex')}/`;
          const indexContext = JSON.stringify(['codeflare-operator-raw-index-v1', f.proof.ownerKey, 'activity', f.activityId, 1]);
          const indexPrefix = `operator-raw-index:v1:${Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(indexContext))).toString('hex')}/`;
          // Corrupt the encrypted archive, never the caller’s discovery result.
          const entries = await storage.list<string>({ prefix: fault === 'locator' ? indexPrefix : prefix });
          const name = [...entries.keys()].find(key => fault === 'locator' ? key.endsWith(prefix.slice('operator-raw:v1:'.length, -1))
            : fault === 'segment' ? key.includes('/segment-') : key.endsWith('/receipt'));
          expect(name).toBeDefined();
          if (fault === 'incomplete') await storage.delete(name!);
          else await storage.put(name!, 'v1:AAAA');
        });
        const before = await persistedState(f), alarm = await f.nextAlarm();
        const network = f.sent.map(request => request.url);
        await rawDenied(await nativeOwnerRead(f, { view: 'export', scope: activityScope(f), captureId }));
        if (fault === 'locator') await rawDenied(await nativeOwnerRead(f, { view: 'discover', scope: activityScope(f) }));
        expect(await persistedState(f)).toEqual(before);
        expect(await f.nextAlarm()).toBe(alarm);
        expect(f.sent.map(request => request.url)).toEqual(network);
      } finally { auth.restore(); }
    }, options));

  it('native retention failure cannot mutate original business state or claim a complete capture', () => fixture(async f => {
    await start(f); await f.drainBackground();
    const { handle } = await interceptorArchive(f);
    const before = await persistedState(f);
    const network = f.sent.map(request => request.url);
    await f.mutateEvidence(async storage => {
      const transaction = vi.spyOn(storage, 'transaction').mockRejectedValue(new Error('SYNTHETIC_RAW_STORAGE_FAILURE'));
      try {
        await expect(handle.record('private-observation', payload())).rejects.toThrow();
      } finally { transaction.mockRestore(); }
    });
    expect(await persistedState(f)).toEqual(before);
    expect(f.sent.map(request => request.url)).toEqual(network);
  }, options));
});
