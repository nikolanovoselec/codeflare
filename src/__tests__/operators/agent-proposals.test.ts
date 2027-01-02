/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as pool, runInDurableObject } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';
import type { Env } from '../../types';
import { getBucketName } from '../../lib/access';
import { AppError } from '../../lib/error-types';
import { D1SessionRepository, type D1Session } from '../../lib/session-repository';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import { handleAgentLifecycle } from '../../operators/agent-lifecycle';
import { OperatorRegistry } from '../../operators/registry';
import activities from '../../routes/operator-activities';
import { createMockKV } from '../helpers/mock-kv';

const email = 'owner@example.test';
const ref = { email, bucket: getBucketName(email), sessionId: 'ownersession' };
const origin = 'https://app.example.test';
const path = '/api/operator-activities/agent-requests';
const everyone = { mode: 'everyone' as const, users: [], groups: [] };
const nobody = { ...everyone, mode: 'nobody' as const };
const limits = { inference: false, githubRead: true, githubWrite: false, httpHosts: [], portalTools: [], r2: false, automatic: false };
const scope = { through: 'install', inference: false, repositories: [], writeRepositories: [], httpHosts: [], portalTools: [] };
const proposal = () => ({ id: crypto.randomUUID(), command: { action: 'configure', installationId: 'personal', revision: 3,
  configuration: { repositories: ['owner/project'] } } });

// Only the external Access provider is substituted. Onboarding uses a signed session and the real mutation checks.
vi.mock('../../lib/access', async importOriginal => {
  const actual = await importOriginal<typeof import('../../lib/access')>();
  return { ...actual,
    authenticateRequest: async (request: Request, env: Env) => env.ENTERPRISE_MODE === 'active'
      ? { user: { email, role: 'user' }, bucketName: ref.bucket } : actual.authenticateRequest(request, env),
    requireOperatorHumanContext: async () => ({ accessJwt: 'parent-only', human: { email, subject: 'verified',
      issuer: 'https://test.cloudflareaccess.com', audiences: ['app'], groups: [], issuedAt: 1,
      expiresAt: Math.floor(Date.now() / 1000) + 3600 } }),
  };
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function fixture(mode: string, role: 'user' | 'manager' | 'admin' | 'creator' | 'none',
  test: (f: Awaited<ReturnType<typeof workspace>>) => Promise<void>) {
  const namespace = (pool as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  return runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => test(await workspace(state, mode, role)));
}
async function workspace(state: DurableObjectState, mode: string, role: string) {
  const kv = createMockKV();
  kv._set(`user:${email}`, { role: role === 'admin' ? 'admin' : 'user', subscriptionTier: 'standard', onboardingComplete: true });
  const session = { ownerKey: ref.bucket, sessionId: ref.sessionId, agentType: 'pi', workspace: 'terminal', terminalMode: 'classic',
    lifecycleState: 'running', lifecycleGeneration: 7 } as D1Session;
  vi.spyOn(D1SessionRepository.prototype, 'getSession').mockImplementation(async (bucket, id) =>
    bucket === ref.bucket && id === ref.sessionId ? session : null);
  const container = { generation: 7, ordinary: true };
  const env = { ...(mode === 'enterprise' ? { ENTERPRISE_MODE: 'active' } : { ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'test-only' }),
    KV: kv, USAGE_DB: {}, ENCRYPTION_KEY: btoa('k'.repeat(32)), OPERATOR_ACTIVITY: {},
    CONTAINER: { idFromName: (id: string) => id, get: () => ({ claimBucketOwner: async () => 'owned' }),
      getByName: () => ({ getPersonalPiSession: async (owner: typeof ref, ordinaryOnly: boolean) => {
        if (!container.ordinary || !ordinaryOnly || owner.email !== email || owner.bucket !== ref.bucket || owner.sessionId !== ref.sessionId) throw Error('Not ordinary');
        return { generation: container.generation, groups: [] };
      } }) } } as unknown as Env;
  let registry = new OperatorRegistry(state, env);
  Object.assign(env, { OPERATOR_REGISTRY: { getByName: () => registry } });
  const use = role === 'user' || role === 'creator' ? everyone : nobody;
  const manageShared = role === 'manager' ? everyone : nobody;
  await registry.setManagementControls({ revision: 0, managers: manageShared, ceiling: { capabilities: ['fetch'], resourceProfileIds: [] },
    permissions: { use, manageShared, createPrivate: role === 'creator' ? everyone : nobody, schedule: nobody },
    localCompilerCommit: 'c'.repeat(40), capabilityLimits: { private: limits, curated: limits } }, { email, expiresAt: Date.now() + 3600_000 });
  const app = new Hono<{ Bindings: Env }>();
  app.route('/api/operator-activities', activities);
  app.onError((err, c) => err instanceof AppError ? c.json({ code: err.code }, err.statusCode as 403) : c.json({ error: 'failure' }, 500));
  const cookie = async (sub = '43', ttl = 3600) => `codeflare_session=${await signSessionJWT({ email, sub, ghLogin: 'owner', aud: SESSION_JWT_AUD }, 'test-only', ttl)}`;
  const headers: Record<string, string> = { origin, 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' };
  if (mode === 'enterprise') headers['cf-access-authenticated-user-email'] = email;
  else headers.cookie = await cookie();
  let sequence = Date.now() * 1000;
  const turn = () => ({ generation: 7, submission: `7.${++sequence}.${crypto.randomUUID()}`, requestHash: 'f'.repeat(64) });
  const browser = async (op: string, body: unknown, extra: Record<string, string> = {}, sessionId = ref.sessionId) =>
    app.request(`${origin}${path}/${sessionId}${op ? `/${op}` : ''}`,
      { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) }, env);
  const internal = (op: string, identity: ReturnType<typeof turn>, body: unknown, extra: Record<string, string> = {}, owner = ref) =>
    handleAgentLifecycle(new Request(`https://operator.internal/v1/private/${op}`, { method: 'POST', headers: {
      'x-codeflare-request': identity.requestHash, 'x-codeflare-submission': identity.submission, ...extra }, body: JSON.stringify(body) }),
    env, owner, {} as ExecutionContext);
  return { browser, internal, cookie, session, container, env, turn, registry, evict: () => { registry = new OperatorRegistry(state, env); } };
}
async function success(request: Promise<Response>) {
  const response = await request;
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return response.json();
}
async function denied(request: Promise<Response>) {
  const response = await request;
  expect(response.status).toBeGreaterThanOrEqual(400);
  expect(response.status).toBeLessThan(500);
  expect(await response.text()).not.toMatch(/sensitive-fixture|parent-only|codeflare_session/);
}

it.each(['onboarding', 'enterprise'])('REQ-OPERATOR-238: transports inert proposals and only a once-claimed browser answer (%s)', mode =>
  fixture(mode, 'user', async ({ browser, internal, turn, registry }) => {
    const request = turn(), item = proposal(), key = { id: item.id };
    await denied(internal('propose', request, item));
    const opened = await success(browser('open', request)) as { expiresAt: number };
    expect(opened).toEqual({ expiresAt: expect.any(Number) });
    expect(opened.expiresAt).toBeGreaterThan(Date.now());
    expect(opened.expiresAt).toBeLessThanOrEqual(Date.now() + 900_000);
    expect(await registry.readAgentRequest({ ...ref, ...request })).toBeNull();
    await denied(internal('status', request, {}));
    await denied(internal('enable', request, {}, { 'x-codeflare-grant': item.id }));
    const waiting = browser('next', request);
    expect(await success(internal('propose', request, item))).toEqual({ state: 'pending' });
    expect(await success(waiting)).toEqual({ state: 'proposal', ...item });
    await denied(internal('propose', request, proposal()));
    await denied(internal('propose', request, { ...item, command: { action: 'enable' } }));
    await denied(browser('answer', { ...request, ...key, result: true }));
    await denied(browser('claim', { ...request, id: crypto.randomUUID() }));
    const claims = await Promise.all([browser('claim', { ...request, ...key }), browser('claim', { ...request, ...key })]);
    expect(claims.filter(r => r.ok)).toHaveLength(1);
    expect(await claims.find(r => r.ok)!.json()).toEqual({ claimed: true });
    expect(await success(internal('propose', request, item))).toEqual({ state: 'pending' });
    await denied(browser('claim', { ...request, ...key }));
    await denied(internal('propose', request, proposal()));
    const polling = internal('answer', request, key);
    const result = { ok: true, revision: 4 };
    expect(await success(browser('answer', { ...request, ...key, result }))).toEqual({ saved: true });
    expect(await success(polling)).toEqual({ state: 'answered', result });
    await denied(browser('answer', { ...request, ...key, result: false }));
    expect(await success(internal('propose', request, item))).toEqual({ state: 'answered', result });
    const second = proposal();
    expect(await success(internal('propose', request, second))).toEqual({ state: 'pending' });
    expect(await success(browser('next', request))).toEqual({ state: 'proposal', ...second });
    await denied(internal('propose', request, item));
    expect(await success(browser('close', request))).toEqual({ closed: true });
    await denied(browser('claim', { ...request, id: second.id }));
    await denied(browser('open', request));
    await denied(internal('answer', request, key));
  }));

it.each(['manager', 'admin'] as const)('REQ-OPERATOR-238: permits a %s without Use to exchange but grants no other rights', role =>
  fixture('onboarding', role, async ({ browser, internal, turn }) => {
    const request = turn(), item = proposal();
    await success(browser('open', request));
    await success(internal('propose', request, item));
    await success(browser('claim', { ...request, id: item.id }));
    await success(browser('answer', { ...request, id: item.id, result: null }));
    expect(await success(internal('answer', request, { id: item.id }))).toEqual({ state: 'answered', result: null });
    await denied(browser('', { ...turn(), scope }));
    await denied(browser('delivery', { id: item.id, generation: 7 }));
  }));

it('REQ-OPERATOR-238: refuses a browser with no Operator access', () => fixture('onboarding', 'none', async ({ browser, turn }) => {
  await denied(browser('open', turn()));
}));

it('REQ-OPERATOR-238: scopes every operation to a verified browser and the exact ordinary workspace', () =>
  fixture('onboarding', 'user', async ({ browser, internal, turn, cookie, session, container, env }) => {
    const request = turn(), item = proposal(), claim = { ...request, id: item.id };
    const other = { cookie: await cookie('44') };
    const browserHeaders: Record<string, string>[] = [{ cookie: '' }, { 'x-requested-with': '' }, { 'x-service-auth': 'forged' },
      { origin: 'https://other.example.test' }, { 'sec-fetch-site': 'cross-site' }];
    for (const extra of browserHeaders) await denied(browser('open', request, extra));
    await denied(browser('open', request, {}, ''));
    await denied(browser('', request));
    for (const extra of [{ generation: 8 }, { ownerKey: 'forged' }, { requestHash: 'bad' }, { submission: 'invalid' }, { text: 'sensitive-fixture' }]) {
      await denied(browser('open', { ...request, ...extra }));
    }
    await denied(internal('open', request, request));
    await denied(browser('propose', { ...request, ...item }));
    session.boundaryActivityId = 'restricted';
    await denied(browser('open', request));
    delete session.boundaryActivityId;
    await success(browser('open', request));
    const workspaceHeaders: Record<string, string>[] = [{ 'x-codeflare-request': 'a'.repeat(64) }, { 'x-codeflare-submission': turn().submission },
      { 'x-codeflare-grant': item.id }, { authorization: 'Bearer sensitive-fixture' }, { cookie: 'sensitive-fixture' }];
    for (const extra of workspaceHeaders) await denied(internal('propose', request, item, extra));
    for (const owner of [{ ...ref, bucket: 'other' }, { ...ref, email: 'other@example.test' }, { ...ref, sessionId: 'othersession' }]) {
      await denied(internal('propose', request, item, {}, owner));
    }
    await denied(internal('propose?target=other', request, item));
    await denied(internal('claim', request, { id: item.id }));
    session.agentType = 'bash';
    await denied(internal('propose', request, item));
    session.agentType = 'pi';
    container.ordinary = false;
    await denied(internal('propose', request, item));
    container.ordinary = true;
    await success(internal('propose', request, item));
    await denied(browser('next', request, other));
    await denied(browser('close', request, other));
    await denied(browser('claim', claim, other));
    await denied(browser('claim', claim, { 'x-requested-with': '' }));
    await denied(browser('claim', { ...claim, requestHash: 'b'.repeat(64) }));
    container.generation++;
    await denied(browser('claim', claim));
    container.generation--;
    await success(browser('claim', claim));
    await denied(browser('answer', { ...claim, result: null }, other));
    session.lifecycleGeneration++;
    await denied(browser('answer', { ...claim, result: null }));
    await denied(internal('answer', request, { id: item.id }));
    session.lifecycleGeneration--;
    Object.assign(env, { SAAS_MODE: 'active' });
    await denied(browser('answer', { ...claim, result: null }));
    await denied(internal('propose', request, item));
  }));

it('REQ-OPERATOR-238: rejects unsafe envelopes, credentials, transcripts and unbounded values without consuming a proposal', () =>
  fixture('onboarding', 'user', async ({ browser, internal, turn }) => {
    const request = turn(), item = proposal(), key = { id: item.id };
    await success(browser('open', request));
    for (const invalid of [{ ...item, id: 'not-an-id' }, { ...item, route: '/api/admin' }, { ...key, command: {} },
      { ...key, command: { action: 2 } }, { ...key, command: { action: ' ' } }]) await denied(internal('propose', request, invalid));
    const unsafe = [{ cookie: 'sensitive-fixture' }, { nested: [{ accessToken: 'sensitive-fixture' }] },
      { rawTranscript: 'sensitive-fixture' }, { headers: { Authorization: 'sensitive-fixture' } }, { pat: 'sensitive-fixture' },
      { sessionJwt: 'sensitive-fixture' }, { value: `github_pat_${'a'.repeat(60)}` }, { summary: 'Bearer sensitive-fixture' },
      { value: '€'.repeat(23_000) }];
    for (const data of unsafe) await denied(internal('propose', request, { ...key, command: { action: 'change', data } }));
    await success(internal('propose', request, item));
    await denied(internal('answer', request, { ...key, result: 'forged' }));
    await success(browser('claim', { ...request, ...key }));
    for (const result of unsafe) await denied(browser('answer', { ...request, ...key, result }));
    await denied(browser('answer', { ...request, ...key }));
    await success(browser('answer', { ...request, ...key, result: false }));
    expect(await success(internal('answer', request, key))).toEqual({ state: 'answered', result: false });
  }));

it('REQ-OPERATOR-238: shares the durable order fence with private issuance without retaining or granting authority', () =>
  fixture('onboarding', 'creator', async ({ browser, internal, turn, registry, evict }) => {
    const first = turn(), chat = turn(), later = turn(), item = proposal();
    expect((await browser('', { ...first, scope })).status).toBe(201);
    await denied(browser('open', first));
    expect(await registry.readAgentRequest({ ...ref, ...first })).not.toBeNull();
    await success(browser('open', chat));
    expect(await registry.readAgentRequest({ ...ref, ...first })).toBeNull();
    await denied(browser('', { ...chat, scope }));
    await denied(browser('', { ...first, scope }));
    await success(internal('propose', chat, item));
    expect((await browser('', { ...later, scope })).status).toBe(201);
    await denied(browser('claim', { ...chat, id: item.id }));
    await success(internal('cancel', chat, {}));
    expect(await registry.readAgentRequest({ ...ref, ...later })).not.toBeNull();
    const last = turn();
    await success(browser('open', last));
    await success(internal('propose', last, item));
    await success(browser('claim', { ...last, id: item.id }));
    evict();
    await denied(browser('answer', { ...last, id: item.id, result: true }));
    await denied(internal('propose', last, item));
    await denied(browser('open', last));
    await denied(browser('', { ...last, scope }));
    await success(browser('open', turn()));
  }));

it('REQ-OPERATOR-238: supersession and exact cancellation release waiters without replay or cross-turn interference', () =>
  fixture('onboarding', 'user', async ({ browser, internal, turn }) => {
    const first = turn(), second = turn(), item = proposal();
    await success(browser('open', first));
    const waiting = browser('next', first);
    await success(browser('open', second));
    await denied(waiting);
    await denied(browser('open', first));
    await success(internal('cancel', first, {}));
    await success(internal('cancel', { ...second, requestHash: 'e'.repeat(64) }, {}));
    await success(internal('propose', second, item));
    await success(browser('claim', { ...second, id: item.id }));
    const polling = internal('answer', second, { id: item.id });
    await success(internal('cancel', second, {}));
    await denied(polling);
    await denied(browser('answer', { ...second, id: item.id, result: true }));
    await denied(browser('open', second));
    const aborted = turn();
    await success(internal('cancel', aborted, {}));
    await denied(browser('open', aborted));
    const closedEarly = turn();
    expect(await success(browser('close', closedEarly))).toEqual({ closed: true });
    await denied(browser('open', closedEarly));
  }));

it('REQ-OPERATOR-238: bounds operations per turn without discarding the last receipt', () =>
  fixture('onboarding', 'user', async ({ browser, internal, turn }) => {
    const request = turn();
    await success(browser('open', request));
    let last = '';
    for (let i = 0; i < 32; i++) {
      const item = proposal();
      last = item.id;
      await success(internal('propose', request, item));
      await success(browser('claim', { ...request, id: last }));
      await success(browser('answer', { ...request, id: last, result: i }));
    }
    await denied(internal('propose', request, proposal()));
    expect(await success(internal('answer', request, { id: last }))).toEqual({ state: 'answered', result: 31 });
  }));

it('REQ-OPERATOR-238: idle and claimed polls wait for change, time out and never reoffer a claim', () =>
  fixture('onboarding', 'user', async ({ browser, internal, turn }) => {
    const request = turn(), item = proposal();
    await success(browser('open', request));
    await success(internal('propose', request, item));
    await success(browser('claim', { ...request, id: item.id }));
    // Leave Workers I/O on the real clock while advancing only the poll deadlines.
    const settle = new Promise<void>(resolve => setTimeout(resolve, 25));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const replies: unknown[] = [];
    const next = success(browser('next', request)).then(value => replies.push(value));
    const poll = success(internal('answer', request, { id: item.id })).then(value => replies.push(value));
    await settle;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(replies).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    await Promise.all([next, poll]);
    expect(replies).toEqual(expect.arrayContaining([{ state: 'idle' }, { state: 'pending' }]));
  }));

it('REQ-OPERATOR-238: caps a turn by original login expiry even after browser renewal', () =>
  fixture('onboarding', 'user', async ({ browser, internal, turn, cookie }) => {
    const request = turn(), item = proposal(), now = Date.now();
    const { expiresAt } = await success(browser('open', request, { cookie: await cookie('43', 30) })) as { expiresAt: number };
    expect(expiresAt).toBeLessThanOrEqual(now + 31_000);
    await success(internal('propose', request, item));
    vi.spyOn(Date, 'now').mockReturnValue(expiresAt);
    await denied(browser('claim', { ...request, id: item.id }));
    await denied(internal('propose', request, item));
    await denied(browser('open', request));
  }));
