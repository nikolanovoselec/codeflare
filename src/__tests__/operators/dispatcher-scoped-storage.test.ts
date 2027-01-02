import { describe, expect, it, vi } from 'vitest';
// Register the shared fixture's Access boundary before loading parent consumers.
import { fixture, genericWire, openApplicationStep, type DispatcherFixture } from './fixtures/dispatcher-production';
import * as access from '../../lib/access';
import { getRegimeStateKey } from '../../lib/kv-keys';
import { requireOperatorPrincipal } from '../../lib/operator-identity';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { createOperatorExecutionContext } from '../../operators/execution-context';
import { createMockKV } from '../helpers/mock-kv';

const actualAccess = await vi.importActual<typeof import('../../lib/access')>('../../lib/access');
const account = '0123456789abcdef0123456789abcdef';
const endpoint = `https://${account}.r2.cloudflarestorage.com`;
const email = 'owner@example.test';
const key = 'reports/current.txt';
const text = 'Approved — résumé 🦊\n';
const limits = { inference: true, githubRead: false, githubWrite: false, automatic: false, r2: true, httpHosts: [], portalTools: [] };
const read = (operationId: string) => ({ operationId, operation: 'read', key });
const write = { operationId: 'save', operation: 'write', key, body: text };
const call = (f: DispatcherFixture, body: unknown) => f.capability.fetch(genericWire('storage', body));

// Simulate R2 at the signed HTTP boundary, not the storage operation. An
// independent editor can replace the object between two journaled reads.
function isolatedR2() {
  const objects = new Map<string, string>();
  const traffic: string[] = [];
  let afterRead: (() => void) | undefined;
  let writeFault: 'lost' | 'unavailable' | undefined;
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    traffic.push(`${request.method} ${request.url}`);
    if (url.origin !== endpoint || url.search || request.redirect !== 'manual'
      || !request.headers.get('authorization')?.includes('Credential=PRIVATE_R2_KEY/')
      || request.headers.get('x-amz-server-side-encryption-customer-algorithm') !== 'AES256'
      || !request.headers.get('x-amz-server-side-encryption-customer-key')
      || !request.headers.get('x-amz-server-side-encryption-customer-key-md5')) return new Response('PRIVATE_DENIED', { status: 403 });
    const headers = { etag: '"private-revision"', 'x-amz-meta-private': 'PRIVATE_HEADER' };
    if (request.method === 'PUT') {
      objects.set(url.pathname, await request.text());
      if (writeFault === 'lost') throw Error('PRIVATE_LOST_ACK');
      if (writeFault === 'unavailable') return new Response('PRIVATE_UNKNOWN', { status: 503 });
      return new Response(null, { headers });
    }
    if (request.method !== 'GET') return new Response(null, { status: 405 });
    const body = objects.get(url.pathname);
    afterRead?.();
    return body === undefined ? new Response('PRIVATE_NOT_FOUND', { status: 404 }) : new Response(body, { headers });
  };
  return { objects, traffic, fetcher, onRead: (action: () => void) => { afterRead = action; }, failWrite: (fault: typeof writeFault) => { writeFault = fault; } };
}

type Store = ReturnType<typeof isolatedR2>;
type Scope = { mode?: 'enterprise' | 'onboarding'; source?: 'private' | 'curated' | 'central'; subject?: string;
  worker?: string; applicationId?: string; settled?: boolean; operationLimit?: number; dispatcherRequestBytes?: number;
  undeclared?: boolean; r2?: boolean; legacy?: boolean; fetch?: boolean };

function run(store: Store, scope: Scope, check: (f: DispatcherFixture, revoke: () => void, bucket: string) => Promise<void>) {
  const capabilities = ['storage', 'inference', ...(scope.fetch ? ['fetch'] : [])];
  return fixture(async f => {
    const kv = createMockKV();
    kv._set(`user:${email}`, { subscriptionTier: 'standard', role: 'user', onboardingComplete: true });
    const worker = scope.worker ?? 'integration';
    const bucket = access.getBucketName(email, worker);
    Object.assign(f.environment, { KV: kv, CLOUDFLARE_WORKER_NAME: worker, R2_ACCOUNT_ID: account,
      R2_ACCESS_KEY_ID: 'PRIVATE_R2_KEY', R2_SECRET_ACCESS_KEY: 'PRIVATE_R2_SECRET',
      CONTAINER: { idFromName: (name: string) => name, get: (name: string) => ({
        claimBucketOwner: async (owner: string) => name === `bucket-owner:${bucket}` && owner === email ? 'owned' : 'conflict',
      }) } });
    vi.stubGlobal('fetch', store.fetcher);
    vi.spyOn(access, 'resolveBucketName').mockImplementation(actualAccess.resolveBucketName);
    // Some Workers pool imports resolve the original Access namespace.
    vi.spyOn(actualAccess, 'observeOperatorAccessIdentity').mockImplementation(access.observeOperatorAccessIdentity);
    vi.spyOn(actualAccess, 'operatorAccessSessionCurrent').mockImplementation(access.operatorAccessSessionCurrent);
    const selected = await f.environment.OPERATOR_REGISTRY!.getByName('registry').resolveManagementExecution(f.proof.installationId);
    if (!selected.ok) throw Error('Missing fixture installation');
    const selection = selected.value;
    const plan = (await f.activity.getRuntimePlan())!;
    let executionContext = plan.executionContext;
    let revoke = f.revokeSession;
    // The shared fixture admits a central Access principal. Supply the actual
    // sealed onboarding principal and matching personal pin before the first step.
    if (scope.mode === 'onboarding') {
      const secret = 'onboarding-storage-fixture';
      Object.assign(f.environment, { ENTERPRISE_MODE: undefined, ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: secret });
      const token = await signSessionJWT({ email, sub: '123', ghLogin: 'owner', aud: SESSION_JWT_AUD }, secret);
      const { human } = await requireOperatorPrincipal(new Request('https://app.example.test/', { headers: { cookie: `codeflare_session=${token}` } }), f.environment);
      executionContext = await createOperatorExecutionContext({ activityId: f.activityId, operatorId: executionContext.operatorId,
        artifactDigest: f.artifactDigest, policyDigest: executionContext.policyDigest, human, sessionJwt: token }, f.environment);
      revoke = () => kv._set(`user:${email}`, { subscriptionTier: 'blocked', role: 'user' });
    }
    const ownerKey = await operatorOwnerKey(executionContext.owner);
    if (scope.source !== 'central') {
      selection.installation.personalOwnerKey = ownerKey;
      selection.operator.useAudience = { mode: 'everyone', users: [], groups: [] };
      if (scope.source === 'curated') {
        selection.installation.catalog = true;
        selection.operator.catalogAudience = selection.operator.useAudience;
        selection.operator.invokers = { users: [], groups: [] };
      }
    }
    await f.mutateEvidence(async storage => {
      const admission = await storage.get<Record<string, unknown>>('admission');
      await storage.put('admission', { ...admission, executionContext, ownerKey, receipt: { ...plan.receipt, selection } });
    });
    await openApplicationStep(f, scope.settled ?? true);
    await check(f, revoke, bucket);
  }, { applicationId: scope.applicationId ?? 'notes', principal: { subject: scope.subject ?? 'owner', email },
    requiredCapabilities: scope.undeclared ? ['inference'] : capabilities, capabilities,
    sourceLimits: scope.legacy ? undefined : { ...limits, r2: scope.r2 ?? true, httpHosts: scope.fetch ? [new URL(endpoint).hostname] : [] },
    loggingEnabled: false,
    operationLimit: scope.operationLimit, capacityPolicy: { dispatcherRequestBytes: scope.dispatcherRequestBytes ?? 1024 } });
}

async function reply(response: Response, expected: unknown) {
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(expected);
  expect(JSON.stringify([...response.headers])).not.toMatch(/PRIVATE_|credential|x-amz|owner@example|private\.jwt/i);
}
async function denied(response: Response) {
  expect([403, 409]).toContain(response.status);
  expect(JSON.stringify([[...response.headers], await response.text()])).not.toMatch(/PRIVATE_|owner@example|private\.jwt|Approved|cloudflarestorage/i);
}

describe('REQ-OPERATOR-004/020/048/230: parent-mediated Dispatcher storage', () => {
  for (const mode of ['enterprise', 'onboarding'] as const) {
    it.each(['private', 'curated'] as const)(`${mode} %s: signed round trip, cold replay and original identity revocation`, async source => {
      const store = isolatedR2();
      await run(store, { mode, source }, async (f, revoke, bucket) => {
        await reply(await call(f, write), { written: true });
        const [[path, stored]] = store.objects;
        expect(path.startsWith(`/${bucket}/`)).toBe(true);
        expect(path).not.toMatch(/\/(?:Operators|\.pi|\.codeflare\/operators)\//);
        expect(stored).toBe(text);
        await reply(await call(f, read('inspect')), { body: text });
        expect(store.traffic).toEqual([`PUT ${endpoint}${path}`, `GET ${endpoint}${path}`]);
        store.objects.set(path, 'Edited independently');
        f.restart();
        await reply(await call(f, write), { written: true });
        await reply(await call(f, read('inspect')), { body: text });
        expect((await call(f, { ...write, body: 'changed request' })).status).toBe(409);
        await reply(await call(f, read('fresh')), { body: 'Edited independently' });
        revoke();
        await denied(await call(f, read('inspect')));
        await denied(await call(f, read('new-read')));
        await denied(await call(f, { ...write, operationId: 'new-write' }));
        expect(store.objects.get(path)).toBe('Edited independently');
        expect(store.traffic).toEqual([`PUT ${endpoint}${path}`, `GET ${endpoint}${path}`, `GET ${endpoint}${path}`]);
      });
    });
  }

  it('isolates identical keys across owners sharing an email, installations and deployments', async () => {
    const store = isolatedR2();
    for (const [index, scope] of [{}, { subject: 'different-subject' }, { applicationId: 'another' }, { worker: 'other-env' }].entries()) {
      await run(store, { ...scope, source: 'central' }, async f => {
        await reply(await call(f, read('absent')), { body: null });
        await reply(await call(f, { ...write, body: `scope ${index}` }), { written: true });
      });
    }
    expect([...store.objects.values()].sort()).toEqual(['scope 0', 'scope 1', 'scope 2', 'scope 3']);
  });

  it('retains an empty object across activities for the same owner and pin, not in the HTTP receipt API', async () => {
    const store = isolatedR2();
    await run(store, { fetch: true }, async f => {
      await reply(await call(f, { ...write, body: '' }), { written: true });
      await denied(await f.capability.fetch(genericWire('receipt', { operationId: 'save' })));
    });
    await run(store, { fetch: true }, async f => {
      await reply(await call(f, read('inspect')), { body: '' });
      await denied(await f.capability.fetch(genericWire('receipt', { operationId: 'inspect' })));
    });
    expect(store.traffic.map(item => item.split(' ')[0])).toEqual(['PUT', 'GET']);
  });

  it('rejects forged scope, unsafe keys, unsupported operations and stale generations before storage I/O', async () => {
    const store = isolatedR2();
    await run(store, {}, async f => {
      const invalid = [{ bucket: 'foreign-bucket' }, { ownerKey: 'b'.repeat(64) }, { environment: 'other-env' },
        { installationId: 'foreign' }, { operation: 'delete' }, { operation: 'copy' }, { operation: 'list' },
        { operation: 'write' }, { body: 'read with a body' }, { headers: { authorization: 'caller' } },
        ...['', '/', '/foreign/key', '../other', 'reports/../other', 'reports//other', 'reports/./x', 'a\\b',
          '%2e%2e/other', 'a%2fb', 'a\0b', 'a/', 'a?list', 'a#b', 'a'.repeat(1025), 'https://other.example.test/a'].map(key => ({ key }))];
      for (const [index, patch] of invalid.entries()) await denied(await call(f, { ...read(`bad-${index}`), ...patch }));
      await denied(await call(f, { ...write, key: '../.pi/agent/auth.json' }));
      await denied(await f.staleCapability.fetch(genericWire('storage', write)));
      expect(store.traffic).toEqual([]);
      await reply(await call(f, write), { written: true });
    });
  });

  it('cannot combine storage with a matching HTTPS grant to read raw R2 paths through source', async () => {
    const store = isolatedR2();
    await run(store, { fetch: true }, async (f, _, bucket) => {
      for (const target of [bucket, 'another-bucket']) {
        await denied(await f.capability.fetch(genericWire('source', { operationId: target, url: `${endpoint}/${target}/.pi/agent/auth.json` })));
      }
      expect(store.traffic).toEqual([]);
      await reply(await call(f, read('permitted')), { body: null });
    });
  });

  it('allows preparation reads but no writes before an answered settlement', async () => {
    const store = isolatedR2();
    await run(store, { settled: false }, async f => {
      await denied(await call(f, write));
      expect(store.traffic).toEqual([]);
      await reply(await call(f, read('prepare')), { body: null });
    });
  });

  it.each(['undeclared', 'source denied', 'no limits', 'operator', 'installation', 'owner', 'manifest', 'different installation', 'account', 'migration', 'unconfigured', 'foreign endpoint'] as const)(
    'fails closed before object access: %s', async fault => {
      const store = isolatedR2();
      await run(store, { undeclared: fault === 'undeclared', r2: fault !== 'source denied',
        legacy: fault === 'no limits', source: fault === 'no limits' ? 'central' : 'private' }, async (f, _, bucket) => {
        const current = await f.environment.OPERATOR_REGISTRY!.getByName('registry').resolveManagementExecution(f.proof.installationId, f.proof.ownerKey);
        if (!current.ok) throw Error('Missing selection');
        if (fault === 'operator' || fault === 'installation') current.value[fault].policy.capabilities = ['inference'];
        if (fault === 'owner') current.value.installation.personalOwnerKey = 'c'.repeat(64);
        if (fault === 'manifest') current.value.release.manifestDigest = 'e'.repeat(64);
        if (fault === 'different installation') current.value.installation.id = 'different';
        if (fault === 'account') await f.environment.KV.put(`user:${email}`, JSON.stringify({ role: 'user', subscriptionTier: 'blocked' }));
        if (fault === 'foreign endpoint') f.environment.R2_ENDPOINT = 'https://foreign.example.test';
        if (fault === 'unconfigured') f.environment.R2_SECRET_ACCESS_KEY = '';
        if (fault === 'migration') await f.environment.KV.put(getRegimeStateKey(bucket), JSON.stringify({ status: 'migrating', regime: 'sse-c', generation: 1 }));
        await denied(await call(f, read('inspect')));
        await denied(await call(f, write));
        expect(store.traffic).toEqual([]);
      });
    });

  it('rechecks the live installation before releasing bytes, including previously completed reads', async () => {
    const store = isolatedR2();
    await run(store, {}, async f => {
      await reply(await call(f, write), { written: true });
      await reply(await call(f, read('prior')), { body: text });
      store.onRead(f.revoke);
      await denied(await call(f, read('in-flight')));
      await denied(await call(f, read('prior')));
      await denied(await call(f, { ...write, operationId: 'later' }));
      expect(store.traffic.map(item => item.split(' ')[0])).toEqual(['PUT', 'GET', 'GET']);
    });
  });

  it('bounds complete envelopes in bytes and charges only new authorized operations to the journal', async () => {
    const store = isolatedR2();
    await run(store, { operationLimit: 1, dispatcherRequestBytes: 160 }, async f => {
      await denied(await call(f, { ...write, body: '🦊'.repeat(40) }));
      expect(store.traffic).toEqual([]);
      await reply(await call(f, write), { written: true });
      await reply(await call(f, write), { written: true });
      await denied(await call(f, read('over-budget')));
      expect(store.traffic.map(item => item.split(' ')[0])).toEqual(['PUT']);
    });
  });

  it('withholds oversized object data instead of truncating or releasing it', async () => {
    const store = isolatedR2();
    await run(store, { dispatcherRequestBytes: 160 }, async f => {
      await reply(await call(f, write), { written: true });
      const [path] = store.objects.keys();
      store.objects.set(path, 'PRIVATE_OVERSIZE' + '🦊'.repeat(40));
      await denied(await call(f, read('large')));
      expect(store.traffic).toEqual([`PUT ${endpoint}${path}`, `GET ${endpoint}${path}`]);
    });
  });

  it.each(['lost', 'unavailable'] as const)('does not silently retry or acknowledge an uncertain PUT, including after a cold wake (%s)', async fault => {
    const store = isolatedR2();
    store.failWrite(fault);
    await run(store, {}, async f => {
      const first = await call(f, write);
      expect(first.status).toBe(409);
      expect(await first.json()).toMatchObject({ reason: 'effect-uncertain' });
      f.restart();
      await denied(await call(f, write));
      await denied(await call(f, { ...write, operationId: 'different' }));
      expect([...store.objects.values()]).toEqual([text]);
      expect(store.traffic.map(item => item.split(' ')[0])).toEqual(['PUT']);
    });
  });
});
