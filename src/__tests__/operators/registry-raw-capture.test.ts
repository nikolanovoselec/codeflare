/// <reference types="@cloudflare/vitest-plugin/types" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env, reset, runInDurableObject } from 'cloudflare:test';
import { OperatorRegistry, type ManagementExecutionSelection } from '../../operators/registry';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { createMockKV } from '../helpers/mock-kv';
import * as access from '../../lib/access';
import { type RawCaptureBinding } from '../../operators/raw-capture-storage';
import type { Env } from '../../types';

const at = new Date().toISOString();
// Manually driven fixtures must not leave backing objects or alarms for later cases.
afterEach(async () => { await reset(); });
const claims = (email: string, lifetimeSeconds = 300) => ({ subject: email, email, issuer: 'https://owner.cloudflareaccess.com',
  audiences: ['audience'], issuedAt: Math.floor(Date.now() / 1000) - 20,
  expiresAt: Math.floor(Date.now() / 1000) + lifetimeSeconds });
async function fixture(run: (context: { registry: OperatorRegistry;
  native: DurableObjectState; environment: Env; selection: object;
  state: { sessions: Map<string, { generation: number; status: string }>;
    roles: Map<string, string>; revoked: Set<string>; enabled: boolean;
    identityFault: 'valid' | 'revoked' | 'forbidden' | 'unavailable' | 'malformed' | 'transport-error' | 'timeout' } }) => Promise<void>) {
  const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  await runInDurableObject(namespace.getByName(`observation-registry-${crypto.randomUUID()}`), async (_instance, native) => {
    const state = { sessions: new Map([['asession01', { generation: 3, status: 'running' }],
      ['zsession01', { generation: 4, status: 'running' }]]),
      roles: new Map([['a@example.test', 'admin'], ['z@example.test', 'admin']]),
      revoked: new Set<string>(), enabled: true,
      identityFault: 'valid' as 'valid' | 'revoked' | 'forbidden' | 'unavailable' | 'malformed' | 'transport-error' | 'timeout' };
    const kv = createMockKV();
    const database = { prepare: () => ({ bind: (...args: unknown[]) => ({ first: async () => {
      const session = state.sessions.get(String(args[1]));
      return session && args[0] === 'owner-bucket' ? {
        owner_key: 'owner-bucket', session_id: args[1], lifecycle_state: session.status,
        lifecycle_generation: session.generation, name: 'Admin session', workspace: 'default',
        terminal_mode: 'terminal', created_at: at, last_accessed_at: at, response_revision: 0,
        observation_sequence: 0, editor_ready: 1, editor_ready_error: 0,
      } : null;
    } }) }) };
    kv.get = vi.fn(async (key: string, type?: string) => {
      const value = key.startsWith('user:') ? JSON.stringify({ role: state.roles.get(key.slice(5)) ?? 'user' })
        : kv._store.get(key) ?? null;
      return type === 'json' && value !== null ? JSON.parse(value) : value;
    }) as typeof kv.get;
    const environment = { ENCRYPTION_KEY: btoa('k'.repeat(32)), USAGE_DB: database, KV: kv } as unknown as Env;
    const registry = new OperatorRegistry(native, environment);
    const selection = { controlsRevision: 1, installation: { id: 'dispatcher-install', operatorId: 'dispatcher',
      enabled: true, revision: 1, releaseId: 'release',
      configurationJson: JSON.stringify({ renovate: { repository: 'acme/updates', automaticRuns: true, repetitionIntervalSeconds: 900 } }), policy: { capabilities: ['fetch'], resourceProfileId: null } },
      operator: { id: 'dispatcher', operatorId: 'dispatcher', profile: 'dispatcher', revision: 1,
        policy: { capabilities: ['fetch'], resourceProfileId: null },
        invokers: { users: ['a@example.test', 'z@example.test'], groups: [] } },
      release: { id: 'release', bundleDigest: 'c'.repeat(64) }, manifestJson: JSON.stringify({
        id: 'renovate-dispatcher', profile: 'dispatcher', intentVersion: '3' }) };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (_request, init) => {
      const cookie = new Headers(init?.headers).get('Cookie') ?? '';
      const token = cookie.replace(/^CF_Authorization=/, '');
      if (state.revoked.has(token) || state.identityFault === 'revoked') return new Response(null, { status: 401 });
      if (state.identityFault === 'forbidden') return new Response(null, { status: 403 });
      if (state.identityFault === 'unavailable') return new Response(null, { status: 503 });
      if (state.identityFault === 'timeout') throw new DOMException('Timed out', 'TimeoutError');
      if (state.identityFault === 'transport-error') throw new Error('Identity transport unavailable');
      return Response.json({ id: `${token.slice(0, 1)}@example.test`,
        email: `${token.slice(0, 1)}@example.test`,
        ...(state.identityFault === 'malformed' ? { groups: null } : {}) });
    };
    try { await run({ registry, native, environment, selection, state }); }
    finally { globalThis.fetch = originalFetch; }
  });
}
type NativeRawInput = { view: 'discover' | 'export'; scope: RawCaptureBinding['scope']; cursor?: string; captureId?: string };
type NativeRawReader = { readOwnerRawCaptures(credential: { email: string; accessJwt: string }, input: NativeRawInput): Promise<Response> };
// Existing authenticated native owner-read boundary; no scheduler activation.
// Tokens fix their typed verified claims; the DO must still check live Access and KV admin.
function registryReadAuth() {
  return vi.spyOn(access, 'requireOperatorHumanContext').mockImplementation(async (request, _environment, email) => {
    const accessJwt = request.headers.get('cf-access-jwt-assertion') ?? '';
    const signedEmail = accessJwt === 'a-jwt' ? 'a@example.test' : accessJwt === 'z-jwt' ? 'z@example.test' : null;
    if (!signedEmail || signedEmail !== email) throw new Error('Authentication rejected');
    return { human: claims(signedEmail, 3600), accessJwt };
  });
}
async function registryRawPage(response: Response) {
  expect(response).toBeInstanceOf(Response);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const page = await response.json() as { status: 'complete'; bindings: RawCaptureBinding[]; cursor: string | null };
  expect(page).toEqual({ status: 'complete', bindings: expect.any(Array), cursor: page.cursor });
  if (page.cursor !== null) expect(page.cursor).toMatch(/^[a-f0-9]{64}$/);
  return page;
}
async function registryRawExport(response: Response) {
  expect(response).toBeInstanceOf(Response);
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.get('content-type')).toContain('application/x-ndjson');
  const text = await response.text();
  expect(text.endsWith('\n')).toBe(true);
  const frames = text.trimEnd().split('\n').map(line => JSON.parse(line));
  expect(frames.pop()).toEqual({ type: 'complete', receipt: expect.objectContaining({ status: 'complete' }) });
  for (const frame of frames) expect(frame).toStrictEqual({ type: 'record', stage: expect.any(String), value: frame.value });
  return frames.map(frame => ({ stage: frame.stage as string, value: frame.value as unknown }));
}
async function registryRawDenied(response: Response) {
  expect(response).toBeInstanceOf(Response);
  expect(response.ok).toBe(false);
  expect(await response.text()).not.toMatch(/SYNTHETIC_|a-jwt|z-jwt|"type":"record"|"type":"complete"|@example.test/);
}

describe('REQ-OPERATOR-090/091 AC6/7: Registry-native private observation reads', () => {
  it('exports all 538181 retained pre-admission bytes and nested errors without an Activity or current registration', () => fixture(async ({ registry, native, environment, selection, state }) => {
    environment.ENTERPRISE_MODE = 'active';
    const body = new TextEncoder().encode('SYNTHETIC_PRE_ADMISSION_BODY;'.repeat(20_000)).slice(0, 538181);
    const cause = new TypeError('SYNTHETIC_PRE_ADMISSION_CAUSE', { cause: new Error('SYNTHETIC_DEEPEST_CAUSE') });
    const original = new Error('SYNTHETIC_PRE_ADMISSION_STREAM_ERROR', { cause });
    const binding: RawCaptureBinding = { ownerKey: await operatorOwnerKey(claims('a@example.test')),
      installationId: 'dispatcher-install', releaseId: 'release', captureId: crypto.randomUUID(),
      scope: { kind: 'observation', observationId: crypto.randomUUID() } };
    const records: Array<{ stage: string; value: unknown }> = [{ stage: 'discovery-observation', value: { accessJwt: 'a-jwt' } }];
    for (let offset = 0; offset < body.length; offset += 8192) records.push({ stage: 'discovery-response-chunk',
      value: { bytes: Array.from(body.subarray(offset, offset + 8192)) } });
    records.push({ stage: 'discovery-response-error', value: { error: original } });
    // Generic owner persistence consumes original producer bytes, without
    // resurrecting Registry's retired discovery/alarm implementation.
    const receipt = await registry.retainRawObservation({ binding, records, termination: 'failed', failed: false });
    expect(receipt).toMatchObject({ status: 'complete', termination: 'failed' });
    environment.OPERATOR_ACTIVITY = { getByName: () => { throw Error('No Activity exists for this observation'); } } as never;
    (selection as ManagementExecutionSelection).operator.policy.loggingEnabled = false;
    state.enabled = false; state.sessions.clear();
    const before = structuredClone(await native.storage.list()), alarm = await native.storage.getAlarm();
    const users = await environment.KV.list();
    const auth = registryReadAuth();
    try {
      const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
      const read = (input: NativeRawInput) => runInDurableObject(namespace.get(native.id), () =>
        (new OperatorRegistry(native, environment) as OperatorRegistry & NativeRawReader)
          .readOwnerRawCaptures({ email: 'a@example.test', accessJwt: 'a-jwt' }, input));
      let cursor: string | undefined;
      const exported: Array<{ stage: string; value: unknown }> = [];
      do {
        const page = await registryRawPage(await read({ view: 'discover', scope: binding.scope, cursor }));
        for (const capture of page.bindings) exported.push(...await registryRawExport(await read({
          view: 'export', scope: binding.scope, cursor, captureId: capture.captureId })));
        cursor = page.cursor ?? undefined;
      } while (cursor);
      expect(exported.find(record => record.stage === 'discovery-observation')?.value).toEqual({ accessJwt: 'a-jwt' });
      expect(Uint8Array.from(exported.filter(record => record.stage === 'discovery-response-chunk')
        .flatMap(record => (record.value as { bytes: number[] }).bytes))).toEqual(body);
      expect(exported.find(record => record.stage === 'discovery-response-error')?.value).toMatchObject({ error: {
        name: original.name, message: original.message, stack: original.stack, cause: {
          name: cause.name, message: cause.message, stack: cause.stack,
          cause: { message: 'SYNTHETIC_DEEPEST_CAUSE', stack: (cause.cause as Error).stack } } } });
      expect(await native.storage.list()).toEqual(before);
      expect(await native.storage.getAlarm()).toBe(alarm);
      expect(await environment.KV.list()).toEqual(users);
      expect(JSON.stringify([...before])).not.toMatch(/SYNTHETIC_PRE_ADMISSION_|SYNTHETIC_DEEPEST_CAUSE/);
    } finally { auth.mockRestore(); }
  }));

  it.each(['foreign-owner', 'forged-email', 'unsigned-admin', 'revoked', 'non-admin', 'scope', 'capture', 'page', 'corrupt'] as const)(
    'native Registry %s read is generic non-success without private output or mutation', fault => fixture(async ({ native, environment, state }) => {
      environment.ENTERPRISE_MODE = 'active';
      const owner = new OperatorRegistry(native, environment);
      const binding: RawCaptureBinding = { ownerKey: await operatorOwnerKey(claims('a@example.test')),
        installationId: 'dispatcher-install', releaseId: 'original-release', captureId: 'registry-private-capture',
        scope: { kind: 'observation', observationId: 'registry-private-observation' } };
      expect(await owner.retainRawObservation({ binding, records: [{ stage: 'private-native-read-fixture',
        value: { password: 'SYNTHETIC_REGISTRY_PRIVATE_PASSWORD', error: 'SYNTHETIC_REGISTRY_PRIVATE_ERROR' } }],
      termination: 'failed', failed: false })).toMatchObject({ status: 'complete' });
      const auth = registryReadAuth();
      try {
        const credential = fault === 'foreign-owner' ? { email: 'z@example.test', accessJwt: 'z-jwt' }
          : fault === 'forged-email' ? { email: 'a@example.test', accessJwt: 'z-jwt' }
          : fault === 'unsigned-admin' ? { email: 'a@example.test', accessJwt: 'UNSIGNED_ADMIN', role: 'admin', ownerKey: binding.ownerKey, human: true }
          : { email: 'a@example.test', accessJwt: 'a-jwt' };
        if (fault === 'revoked') state.revoked.add('a-jwt');
        if (fault === 'non-admin') state.roles.set('a@example.test', 'user');
        if (fault === 'corrupt') {
          const entries = await native.storage.list({ prefix: 'operator-raw:' });
          const segment = [...entries.keys()].find(key => key.includes('/segment-'));
          expect(segment).toBeDefined();
          await native.storage.put(segment!, 'v1:AAAA');
        }
        const before = structuredClone(await native.storage.list()), alarm = await native.storage.getAlarm();
        const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
        const scope = fault === 'scope' ? { kind: 'observation' as const, observationId: 'foreign-observation' } : binding.scope;
        const response = await runInDurableObject(namespace.get(native.id), () => (owner as OperatorRegistry & NativeRawReader)
          .readOwnerRawCaptures(credential, { view: 'export', scope,
            captureId: fault === 'capture' ? 'foreign-capture' : binding.captureId, ...(fault === 'page' ? { cursor: 'f'.repeat(64) } : {}) }));
        await registryRawDenied(response);
        expect(await native.storage.list()).toEqual(before);
        expect(await native.storage.getAlarm()).toBe(alarm);
      } finally { auth.mockRestore(); }
    }));
});
