/// <reference types="@cloudflare/vitest-plugin/types" />
/** REQ-OPERATOR-045: real registry + HTTP authorization; authentication is an explicit trusted boundary fixture. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import worker from '../../index';
import type { Env } from '../../types';
import { OperatorRegistry, type ManagementPolicy, type ManagementInstallation, type ManagementRelease } from '../../operators/registry';
import { canInvokeOperator } from '../../lib/access';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { MAX_SOURCE_RESPONSE_BYTES } from '../../operators/dispatcher-source-limits';
import { dispatcherCapacityFields, dispatcherCapacityKeys } from '../../operators/dispatcher-capacity-limits';
import { createMockKV } from '../helpers/mock-kv';
import { SETUP_KEYS } from '../../lib/kv-keys';
import { createOperatorGitHubFixture } from '../helpers/operator-github-fixture';
import { getBuiltInProfileRef } from '../../lib/reasoning-profiles';
import { routingGatewayUrl, verifiedRoutingConfiguration } from '../helpers/verified-routing';

const actor = vi.hoisted(() => ({ email: 'manager@example.test', role: 'user', groups: ['operators'] as string[] | undefined }));
vi.mock('../../middleware/auth', async importOriginal => ({
  ...await importOriginal<typeof import('../../middleware/auth')>(),
  authMiddleware: async (c: any, next: any) => {
    c.set('user', { email: actor.email, role: actor.role, authenticated: true });
    c.set('bucketName', actor.email);
    return next();
  },
}));
vi.mock('../../lib/access', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/access')>(),
  authenticateRequest: async () => ({ user: { email: actor.email, role: actor.role, authenticated: true }, bucketName: actor.email }),
  requireOperatorHumanContext: async (_request: Request, _env: Env, _email: string, includeRoutingGroups = false) => ({
    human: { subject: actor.email, email: actor.email, issuer: 'https://issuer.example.test', audiences: ['operator-management'],
      groups: actor.groups, issuedAt: Math.floor(Date.now() / 1000) - 10, expiresAt: Math.floor(Date.now() / 1000) + 300 },
    accessJwt: `verified-${actor.email}`, ...(includeRoutingGroups && { routingGroups: actor.groups ?? [] }),
  }),
}));

type RequestApi = (path: string, method?: string, body?: unknown, csrf?: boolean) => Promise<Response>;
const registration = {
  repositoryUrl: 'https://github.com/acme/release-operator', githubPat: 'write-only-fixture-pat',
  profile: 'conductor', realm: 'internal',
  managers: { users: ['manager@example.test'], groups: [{ issuer: 'https://issuer.example.test', id: 'operators' }] },
  invokers: { users: ['invoker@example.test'], groups: [] },
  policy: { capabilities: [], resourceProfileId: null },
};
async function withApi(test: (request: RequestApi, registry: OperatorRegistry) => Promise<void>, configureKv?: (kv: ReturnType<typeof createMockKV>) => Promise<void>) {
  const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_instance, ctx) => {
    const registry = new OperatorRegistry(ctx, { ENCRYPTION_KEY: btoa('k'.repeat(32)), ENTERPRISE_MODE: 'active' } as Env);
    const kv = createMockKV();
    await configureKv?.(kv);
    const request: RequestApi = (path, method = 'GET', body, csrf = true) => worker.fetch(new Request(`https://operators.example.test${path}`, {
      method, headers: { 'content-type': 'application/json', 'cf-access-authenticated-user-email': actor.email,
        ...(csrf ? { 'x-requested-with': 'XMLHttpRequest' } : {}), 'cf-access-jwt-assertion': 'verified-access-token' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { KV: kv, ENCRYPTION_KEY: btoa('k'.repeat(32)), ENTERPRISE_MODE: 'active',
      OPERATOR_REGISTRY: { getByName: () => registry },
      // Activity persistence is exercised natively elsewhere; this boundary acknowledges admitted preparation only.
      OPERATOR_ACTIVITY: { getByName: () => ({ prepareAuthorized: async () => ({ ok: true, phase: 'prepared' }) }) },
    } as unknown as Env, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext);
    vi.stubGlobal('fetch', (await createOperatorGitHubFixture({ repositoryName: 'release-operator' })).fetcher);
    await test(request, registry);
  });
}
function conductorInvocation(operatorId: string) {
  return { schemaVersion: 1, interfaceVersion: 1, consumerId: 'operator-access-test', activityId: 'pending-activity',
    operatorId, runId: 'operator-access-run', source: { kind: 'direct', reference: 'operator-access-test' },
    revision: { reference: 'test-head', digest: 'a'.repeat(64) }, inputDigest: 'b'.repeat(64),
    input: { repository: 'acme/release-operator' }, attachments: [],
    resources: { inference: null, session: null, storage: null } };
}
async function delegate(request: RequestApi) {
  actor.role = 'admin';
  const result = await request('/api/operator-management/access', 'POST', {
    revision: 0, managers: registration.managers, ceiling: { capabilities: [], resourceProfileIds: [] },
  });
  expect(result.status).toBe(200);
  actor.role = 'user';
}
async function enabledInstallation(request: RequestApi, operator: { id: string; revision: number }, installedPolicy: ManagementPolicy = registration.policy): Promise<string> {
  const refreshed = await request(`/api/operator-management/operators/${operator.id}/releases/refresh`, 'POST', { revision: operator.revision });
  expect(refreshed.status).toBe(200);
  const release = (await refreshed.json() as { items: Array<{ id: string }> }).items[0]!;
  const detail = await request(`/api/operator-management/operators/${operator.id}`);
  expect(detail.status).toBe(200);
  const current = await detail.json() as { operator: { revision: number } };
  const created = await request(`/api/operator-management/operators/${operator.id}/installations`, 'POST', {
    revision: current.operator.revision, name: 'access-fixture', policy: installedPolicy,
  });
  expect(created.status).toBe(201);
  const installation = await created.json() as { id: string; revision: number };
  const promoted = await request(`/api/operator-management/installations/${installation.id}/promote`, 'POST', {
    revision: installation.revision, releaseId: release.id,
  });
  expect(promoted.status).toBe(200);
  const approved = await promoted.json() as { revision: number };
  expect((await request(`/api/operator-management/installations/${installation.id}/enable`, 'POST', {
    revision: approved.revision, enabled: true,
  })).status).toBe(200);
  return installation.id;
}

async function catalogFixture(request: RequestApi, publicationDays?: number[]) {
  actor.role = 'admin';
  const base = '/api/operator-management';
  const nobody = { mode: 'nobody' as const, users: [], groups: [] };
  const everyone = { ...nobody, mode: 'everyone' as const };
  const group = { ...nobody, mode: 'selected' as const, groups: registration.managers.groups };
  const limits = { inference: false, githubRead: false, githubWrite: false, httpHosts: [], portalTools: [], r2: false, automatic: false };
  const controls = { revision: 0, managers: registration.managers, ceiling: { capabilities: [], resourceProfileIds: [] },
    permissions: { use: everyone, createPrivate: nobody, schedule: nobody, manageShared: { ...group, users: [actor.email], groups: [] } },
    capabilityLimits: { private: limits, curated: limits } };
  expect((await request(`${base}/access`, 'POST', controls)).status).toBe(200);
  const github = await createOperatorGitHubFixture({ repositoryName: 'release-operator', profile: 'dispatcher' });
  vi.stubGlobal('fetch', publicationDays ? async (input: Request) => {
    const response = await github.fetcher(input);
    if (!new URL(input.url).pathname.endsWith('/releases')) return response;
    const releases = await response.json() as { tag_name: string }[];
    return Response.json(releases.map(release => ({ ...release,
      published_at: `2026-09-${publicationDays[Number(release.tag_name.slice(1)) - 1]}T12:00:00Z` })));
  } : github.fetcher);
  const created = await (await request(`${base}/operators`, 'POST', { ...registration, profile: 'dispatcher',
    invokers: { users: [actor.email], groups: [] } })).json() as { id: string; revision: number };
  const path = `${base}/operators/${created.id}`;
  const read = async () => await (await request(path)).json() as { operator: { revision: number }; releases: ManagementRelease[];
    installations: ManagementInstallation[]; catalog: { controlsRevision: number; publications: unknown[] } };
  const central = await enabledInstallation(request, created);
  // Dispatcher discovery intentionally checks only the newest release each time.
  const discover = async (version: number) => {
    github.setReleaseCount(version);
    const revision = (await read()).operator.revision;
    expect((await request(`${path}/releases/refresh`, 'POST', { revision })).status).toBe(200);
    const detail = await read();
    return { release: detail.releases.find(item => item.tagName === `v${version}`)!, revision: detail.operator.revision };
  };
  await discover(2);
  return { base, nobody, everyone, group, controls, created, path, read, central, discover };
}

beforeEach(() => { actor.email = 'manager@example.test'; actor.role = 'user'; actor.groups = ['operators']; });
afterEach(() => vi.unstubAllGlobals());

// REQ-OPERATOR-101: Operator budget policy.
describe('REQ-OPERATOR-045: delegated management and invocation', () => {
  it('Persistent is administrator-only, follows current runners and fences stale removal', async () => withApi(async (request, registry) => {
    const { base, central, read, path } = await catalogFixture(request);
    const initial = await read();
    const assignments = { groups: registration.managers.groups, users: ['invoker@example.test'] };
    expect((await request(`${path}/grants`, 'POST', { revision: initial.operator.revision,
      managers: registration.managers, invokers: assignments })).status).toBe(200);
    const current = await read();
    const pin = current.installations[0];
    const command = { revision: pin.revision, operatorRevision: current.operator.revision, persistenceRevision: 0, persistent: true };
    const persist = (changes: object = {}, csrf = true) => request(`${base}/installations/${central}/persistence`, 'POST', { ...command, ...changes }, csrf);
    const items = async () => (await (await request('/api/operator-activities/installations')).json() as { items: unknown[] }).items;
    const remove = () => request(`/api/operator-activities/installations/${central}/dismiss`, 'POST', {
      revision: pin.revision, expectedName: pin.name, confirmed: true });
    expect((await persist({}, false)).status).toBe(403);
    expect((await persist({ revision: pin.revision + 1 })).status).toBe(409);
    actor.role = 'user';
    expect((await persist()).status).toBe(404);
    expect((await remove()).status).toBe(200);
    expect(await items()).toEqual([]);
    actor.role = 'admin';
    expect(await (await persist()).json()).toEqual({ persistent: true, persistenceRevision: 1 });
    expect((await read()).installations[0]).toMatchObject({ persistent: true, persistenceRevision: 1, revision: pin.revision });
    expect((await persist({ persistent: false })).status).toBe(409);
    actor.role = 'user';
    expect(await items()).toMatchObject([{ id: central, persistent: true }]);
    expect((await remove()).status).toBe(409);
    actor.groups = [];
    expect(await items()).toEqual([]);
    actor.email = 'invoker@example.test';
    expect(await items()).toMatchObject([{ id: central, persistent: true }]);
    expect((await remove()).status).toBe(409);
    actor.role = 'admin';
    expect((await persist({ persistenceRevision: 1, persistent: false })).status).toBe(200);
    actor.role = 'user';
    expect((await remove()).status).toBe(200);
    expect(await items()).toEqual([]);
    expect(await registry.resolveManagementExecution(central)).toMatchObject({ ok: true, value: { installation: {
      enabled: true, revision: pin.revision } } });
  }));

  it('REQ-OPERATOR-043/045/046: publishes only an enabled approved version and fences Catalog copies separately from central workflows', async () => withApi(async (request, registry) => {
    const { base, nobody, everyone, group, controls, created, path, read, central } = await catalogFixture(request);
    const before = await read();
    const release = before.releases.find(item => item.id === before.installations[0].releaseId)!;
    const other = before.releases.find(item => item.id !== release.id)!;
    const body = { revision: before.operator.revision, controlsRevision: 1, publicationRevision: 0, releaseId: release.id,
      bundleDigest: release.bundleDigest, manifestDigest: release.manifestDigest, audience: group };
    const publish = (changes: object = {}, csrf = true) => request(`${path}/publication`, 'POST', { ...body, ...changes }, csrf);
    expect(before.catalog).toEqual({ controlsRevision: 1, publications: [] });
    expect((await publish({}, false)).status).toBe(403);
    expect((await publish({ platformAdmin: true })).status).toBe(400);
    expect((await publish({ audience: { ...group, groups: [] } })).status).toBe(400);
    expect((await publish({ audience: { ...group, groups: [{ issuer: 'https://other.example.test', id: 'operators' }] } })).status).toBe(404);
    expect((await publish({ releaseId: other.id, manifestDigest: other.manifestDigest, bundleDigest: other.bundleDigest })).status).toBe(409);
    for (const change of [{ revision: body.revision + 1 }, { controlsRevision: 2 }, { manifestDigest: 'f'.repeat(64) }, { bundleDigest: 'f'.repeat(64) }]) {
      expect((await publish(change)).status).toBe(409);
    }
    actor.role = 'user';
    expect((await read()).catalog).toBeUndefined();
    expect((await publish()).status).toBe(404);
    actor.role = 'admin';
    const human = { subject: 'consumer@example.test', email: 'consumer@example.test', groups: ['operators'],
      issuer: 'https://issuer.example.test', audiences: ['operator-management'], issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
    const ownerKey = await operatorOwnerKey(human);
    const activate = (publicationRevision: number, owner = human) => registry.createPersonalInstallation({ human: owner,
      operatorId: created.id, releaseId: release.id, controlsRevision: 1, revision: body.revision, name: 'My review', publicationRevision });
    expect((await activate(0)).ok).toBe(false);
    expect((await publish()).status).toBe(200);
    expect((await publish()).status).toBe(409);
    expect((await read()).catalog.publications).toMatchObject([{ releaseId: release.id, revision: 1, audience: group }]);
    expect((await read()).installations).toEqual(before.installations);
    expect((await activate(1, { ...human, groups: [] })).ok).toBe(false);
    expect((await activate(1, { ...human, issuer: 'https://other.example.test' })).ok).toBe(false);
    const copy = await activate(1);
    if (!copy.ok) throw new Error('Expected personal activation');
    expect(copy.value).toMatchObject({ enabled: false, configurationJson: '{}', releaseId: release.id });
    const selected = await registry.resolveManagementConfiguration(copy.value.id, ownerKey);
    if (!selected.ok) throw new Error('Expected published release');
    expect(canInvokeOperator(human, selected.value.operator)).toBe(true);
    expect(canInvokeOperator({ ...human, groups: [] }, selected.value.operator)).toBe(false);
    const enabled = await registry.setManagementInstallationEnabled(copy.value.id, true, 1, { controlsRevision: 1,
      operatorRevision: selected.value.operator.revision, expiresAt: human.expiresAt * 1000 }, ownerKey);
    if (!enabled.ok) throw new Error('Expected personal enable');
    actor.role = 'user'; actor.email = human.email;
    const list = async () => await (await request('/api/operator-activities/installations')).json() as { items: unknown[] };
    expect((await list()).items).toMatchObject([{ id: copy.value.id, canManage: false, canInvoke: true }]);
    const preview = `/api/operator-activities/installations/${copy.value.id}/preview`;
    actor.groups = [];
    expect((await list()).items).toEqual([]);
    expect((await request(preview)).status).toBe(404);
    expect((await publish({ publicationRevision: 1 })).status).toBe(404);
    actor.role = 'admin'; actor.email = 'manager@example.test'; actor.groups = ['operators'];
    expect((await publish({ audience: everyone, publicationRevision: 1 })).status).toBe(200);
    expect((await activate(1, { ...human, subject: 'later' })).ok).toBe(false);
    const personal = await registry.resolveManagementExecution(copy.value.id, ownerKey);
    if (!personal.ok) throw new Error('Expected active personal release');
    expect(canInvokeOperator({ ...human, groups: [] }, personal.value.operator)).toBe(true);
    expect((await publish({ audience: { ...group, groups: [], users: [actor.email] }, publicationRevision: 2 })).status).toBe(200);
    const narrowed = await registry.resolveManagementExecution(copy.value.id, ownerKey);
    expect(narrowed.ok && canInvokeOperator(human, narrowed.value.operator)).toBe(false);
    expect((await registry.admitManagement({ installationId: copy.value.id, activityId: 'stale-consent', intentDigest: 'b'.repeat(64),
      expectedInstallationRevision: enabled.value.revision, expectedOperatorRevision: personal.value.operator.revision,
      expectedControlsRevision: 1, deadline: human.expiresAt * 1000 }, ownerKey)).ok).toBe(false);
    expect((await publish({ audience: nobody, publicationRevision: 3 })).status).toBe(200);
    expect((await registry.resolveManagementExecution(copy.value.id, ownerKey)).ok).toBe(false);
    expect(await registry.getManagementInstallation(copy.value.id, ownerKey)).toEqual(enabled);
    expect((await registry.resolveManagementExecution(central)).ok).toBe(true);
    expect((await read()).installations).toEqual(before.installations);
    expect((await publish({ audience: everyone, publicationRevision: 4 })).status).toBe(200);
    const disabled = await request(`${base}/installations/${central}/enable`, 'POST', { revision: before.installations[0].revision, enabled: false });
    expect(disabled.status).toBe(200);
    expect((await registry.resolveManagementExecution(copy.value.id, ownerKey)).ok).toBe(false);
    expect((await publish({ audience: everyone, publicationRevision: 6 })).status).toBe(409);
    expect((await request(`${base}/installations/${central}/enable`, 'POST', { revision: before.installations[0].revision + 1, enabled: true })).status).toBe(200);
    expect((await registry.resolveManagementExecution(copy.value.id, ownerKey)).ok).toBe(false);
    expect((await publish({ audience: everyone, publicationRevision: 6 })).status).toBe(200);
    expect((await request(`${base}/access`, 'POST', { ...controls, revision: 1, permissions: { ...controls.permissions, use: nobody } })).status).toBe(200);
    const revoked = await registry.resolveManagementExecution(copy.value.id, ownerKey);
    expect(revoked.ok && canInvokeOperator(human, revoked.value.operator)).toBe(false);
  }));

  it('REQ-OPERATOR-067/073: filters Catalog links and pages before counts and binds explicit version changes to the owner', async () => withApi(async request => {
    const { path, base, read, created, discover, everyone, group } = await catalogFixture(request);
    const approved: ManagementRelease[] = [];
    for (let n = 1; n <= 7; n++) {
      const detail = await read();
      const { revision, release } = n > 2 ? await discover(n) : { revision: detail.operator.revision,
        release: detail.releases.find(item => item.tagName === `v${n}`)! };
      if (n > 1) {
        const installed = await (await request(`${path}/installations`, 'POST', { revision, name: `shared-${n}`,
          configuration: { sensitive: 'CENTRAL_ONLY' }, policy: registration.policy })).json() as ManagementInstallation;
        const promoted = await request(`${base}/installations/${installed.id}/promote`, 'POST', { releaseId: release.id, revision: installed.revision });
        expect(promoted.status).toBe(200);
        expect((await request(`${base}/installations/${installed.id}/enable`, 'POST', { revision: installed.revision + 1, enabled: true })).status).toBe(200);
      }
      expect((await request(`${path}/publication`, 'POST', { revision, controlsRevision: 1, publicationRevision: 0,
        releaseId: release.id, manifestDigest: release.manifestDigest, bundleDigest: release.bundleDigest, audience: n === 3 ? group : everyone })).status).toBe(200);
      approved.push(release);
    }
    actor.role = 'user'; actor.email = 'alice@example.test'; actor.groups = [];
    const catalog = '/api/operator-activities/catalog';
    const inventory = '/api/operator-activities/installations';
    type Card = { operatorId: string; releaseId: string; revision: number; publicationRevision: number; controlsRevision: number;
      installed: null | { id: string; revision: number; version: string } };
    const page = async (suffix = '') => await (await request(catalog + suffix)).json() as { items: Card[]; total: number; cursor: string | null };
    const one = await page();
    expect(one.total).toBe(6); expect(one.items).toHaveLength(5);
    const two = await page(`?cursor=${one.cursor}`);
    expect(two).toMatchObject({ total: 6, cursor: null });
    expect([...one.items, ...two.items].map(item => item.releaseId).sort()).toEqual(approved.filter((_, n) => n !== 2).map(item => item.id).sort());
    expect(JSON.stringify(one)).not.toMatch(/CENTRAL_ONLY|write-only-fixture-pat|manager@example|configurationJson|invokers|audience|githubPat/);
    expect(await page('?search=v3')).toEqual({ items: [], total: 0, cursor: null });
    const searched = await page('?search=REVIEW%20fixture');
    expect(searched).toEqual(one);
    expect(await page(`?search=fixture&cursor=${searched.cursor}`)).toEqual(two);
    expect((await request(`${catalog}?search=absent&cursor=${one.cursor}`)).status).toBe(404);
    expect(await page('?search=%25')).toEqual({ items: [], total: 0, cursor: null });
    actor.groups = ['operators'];
    expect((await page()).total).toBe(7);
    actor.groups = [];
    for (const key of ['release', 'cursor']) expect((await request(`${catalog}?${key}=${approved[2].id}`)).status).toBe(404);
    expect((await request(`${catalog}?release=one&release=two`)).status).toBe(400);
    const byVersion = async (index: number) => (await page(`?release=${approved[index].id}`)).items[0];
    const first = await byVersion(0), next = await byVersion(1);
    expect(first).toMatchObject({ name: 'Review operator', description: 'Review fixture', version: 'v1', installed: null,
      repositoryUrl: registration.repositoryUrl, permissions: [], destinations: [], limits: { automatic: false } });
    const activate = (item: Card, extra: object = {}) => request(`${catalog}/${item.releaseId}/activate`, 'POST', {
      operatorId: created.id, revision: item.revision, publicationRevision: item.publicationRevision, controlsRevision: item.controlsRevision, ...extra });
    expect((await activate(first, { ownerKey: 'foreign' })).status).toBe(400);
    expect((await activate(first, { publicationRevision: 20 })).status).toBe(409);
    expect((await activate({ ...first, releaseId: approved[2].id })).status).toBe(404);
    const [a, b] = await Promise.all([activate(first), activate(first)]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const saved = await (a.ok ? a : b).json() as { id: string; revision: number };
    expect(saved).toEqual({ id: expect.any(String), enabled: false, revision: 1 });
    expect((await activate(next)).status).toBe(409);
    const settings = `${inventory}/${saved.id}/settings`;
    expect(await (await request(settings)).json()).toEqual({ configuration: {}, revision: 1 });
    expect((await request(`${inventory}/${saved.id}/configure`, 'POST', { configuration: { note: 'ALICE_ONLY' }, revision: 1 })).status).toBe(200);
    actor.email = 'bob@example.test';
    expect((await byVersion(0)).installed).toBeNull();
    expect((await request(`${inventory}?focus=${saved.id}`)).status).toBe(404);
    expect((await request(settings)).status).toBe(404);
    const bob = await (await activate(next)).json() as { id: string };
    expect(bob.id).not.toBe(saved.id);
    expect(await (await request(`${inventory}/${bob.id}/settings`)).json()).toEqual({ configuration: {}, revision: 1 });
    const replace = { id: saved.id, revision: 2, reviewed: true };
    expect((await activate(first, { replace })).status).toBe(404);
    actor.email = 'alice@example.test';
    expect((await byVersion(1)).installed).toMatchObject({ id: saved.id, version: 'v1', revision: 2 });
    expect((await activate(next, { replace: { ...replace, reviewed: false } })).status).toBe(400);
    expect((await activate(next, { replace: { ...replace, revision: 1 } })).status).toBe(409);
    expect(await (await activate(next, { replace })).json()).toEqual({ id: saved.id, revision: 3, enabled: false });
    expect((await byVersion(0)).installed).toMatchObject({ id: saved.id, version: 'v2', revision: 3 });
    expect(await (await activate(first, { replace: { ...replace, revision: 3 } })).json()).toEqual({ id: saved.id, revision: 4, enabled: false });
    expect(await (await request(settings)).json()).toEqual({ configuration: { note: 'ALICE_ONLY' }, revision: 4 });
    expect(await (await request(`${inventory}?focus=${saved.id}`)).json()).toMatchObject({ cursor: null,
      items: [{ id: saved.id, version: 'v1', enabled: false, origin: 'catalog' }] });
    actor.role = 'admin'; actor.email = 'manager@example.test'; actor.groups = ['operators'];
    expect((await request(`${path}/publication`, 'POST', { revision: next.revision, controlsRevision: 1, publicationRevision: 1,
      releaseId: next.releaseId, manifestDigest: approved[1].manifestDigest, bundleDigest: approved[1].bundleDigest, audience: group })).status).toBe(200);
    actor.role = 'user'; actor.email = 'alice@example.test'; actor.groups = [];
    expect((await request(`${catalog}?release=${next.releaseId}`)).status).toBe(404);
    expect((await request(`${catalog}?cursor=${next.releaseId}`)).status).toBe(404);
    expect(await page('?search=fixture')).toMatchObject({ total: 5, cursor: null });
    expect((await activate(next, { replace: { ...replace, revision: 4 } })).status).toBe(404);
  }));

  it('REQ-OPERATOR-235: offers only the latest strictly newer eligible release for the current Catalog owner', async () => withApi(async request => {
    // Publication order deliberately disagrees with every tag, intake order and release page.
    const { path, base, read, created, discover, everyone, group, nobody, controls } = await catalogFixture(request, [13, 15, 20, 16, 14, 13, 12, 16]);
    const releases: ManagementRelease[] = [];
    const publish = async (n: number, audience: object, publicationRevision = 0) => {
      const { id, bundleDigest, manifestDigest } = releases[n - 1];
      const { operator } = await read();
      expect((await request(`${path}/publication`, 'POST', { revision: operator.revision, controlsRevision: 1,
        publicationRevision, releaseId: id, bundleDigest, manifestDigest, audience })).status).toBe(200);
    };
    for (let n = 1; n <= 8; n++) {
      const detail = await read();
      const { revision, release } = n > 2 ? await discover(n) : { revision: detail.operator.revision,
        release: detail.releases.find(item => item.tagName === `v${n}`)! };
      if (n > 1) {
        const pin = await (await request(`${path}/installations`, 'POST', { revision, name: `shared-${n}`, policy: registration.policy })).json() as ManagementInstallation;
        const shared = `${base}/installations/${pin.id}`;
        expect((await request(`${shared}/promote`, 'POST', { releaseId: release.id, revision: pin.revision })).status).toBe(200);
        expect((await request(`${shared}/enable`, 'POST', { enabled: true, revision: pin.revision + 1 })).status).toBe(200);
      }
      releases.push(release);
      await publish(n, n === 3 || n === 8 ? group : everyone);
    }
    const admin = () => { actor.email = 'manager@example.test'; actor.role = 'admin'; actor.groups = ['operators']; };
    const owner = () => { actor.email = 'alice@example.test'; actor.role = 'user'; actor.groups = []; };
    const catalog = '/api/operator-activities/catalog', inventory = '/api/operator-activities/installations';
    const updates = `${catalog}?updates=1`;
    const get = async (url: string) => {
      const response = await request(url);
      expect(response.status).toBe(200);
      return response.json();
    };
    const empty = { items: [], total: 0, cursor: null };
    expect(await get(updates)).toEqual(empty); // Central pins alone never qualify.
    owner();
    for (const suffix of ['&search=x', '&release=x', '&updates=1', '0']) expect((await request(updates + suffix)).status).toBe(400);
    const from = releases[0].id, to = releases[3].id;
    const page = await get(`${catalog}?release=${from}`) as { items: { revision: number }[] };
    const command = { operatorId: created.id, revision: page.items[0].revision, controlsRevision: 1, publicationRevision: 1 };
    const { id, revision } = await (await request(`${catalog}/${from}/activate`, 'POST', command)).json() as { id: string; revision: number };
    const pin = { id, revision };
    expect(pin.revision).toBe(1);
    const update = { releaseId: to, version: 'v4', fromReleaseId: from, fromPublicationRevision: 1 };
    const shown = await get(updates);
    expect(shown).toMatchObject({ total: 1, cursor: null, items: [{ releaseId: to, update, installed: { ...pin, releaseId: from } }] });
    expect(JSON.stringify(shown)).not.toContain(releases[2].id);
    expect(await get(`${catalog}?search=v7`)).toMatchObject({ total: 1, updateCount: 1 });
    expect(await get(`${catalog}?release=${to}`)).toMatchObject({ items: [{ update }] });
    expect(await get(inventory)).toMatchObject({ updateCount: 1, items: [{ ...pin, origin: 'catalog', update }] });
    expect((await request(`${updates}&cursor=${from}`)).status).toBe(404);
    actor.email = 'bob@example.test';
    expect(await get(updates)).toEqual(empty);
    const replace = { ...pin, reviewed: true, updateFrom: { releaseId: from, publicationRevision: 1 } };
    const change = (releaseId: string, extra = {}) => request(`${catalog}/${releaseId}/activate`, 'POST', { ...command, replace: { ...replace, ...extra } });
    expect((await change(to)).status).toBe(404);
    owner();
    expect((await change(releases[1].id)).status).toBe(409); // Not the latest.
    expect((await change(releases[5].id)).status).toBe(409); // Same instant.
    expect((await change(releases[6].id)).status).toBe(409); // Older.
    expect((await change(to, { updateFrom: { ...replace.updateFrom, releaseId: releases[1].id } })).status).toBe(409);
    admin(); await publish(8, everyone, 1); owner();
    expect(await get(updates)).toEqual(empty); // Do not guess between two latest versions.
    expect((await change(to)).status).toBe(409);
    admin(); await publish(8, nobody, 2); await publish(1, group, 1); owner();
    expect(await get(updates)).toEqual(empty);
    const hidden = await get(`${catalog}?release=${to}`);
    expect(hidden).toMatchObject({ items: [{ installed: { releaseId: '', version: 'Unavailable version' } }] });
    expect(JSON.stringify(hidden)).not.toContain(from);
    expect((await change(to)).ok).toBe(false);
    admin(); await publish(1, everyone, 2); owner();
    expect((await change(to)).status).toBe(409); // Same pin, different source publication.
    const fresh = { updateFrom: { releaseId: from, publicationRevision: 3 } };
    expect(await (await change(to, fresh)).json()).toEqual({ id: pin.id, operatorId: created.id, releaseId: to, revision: 2, enabled: false });
    expect((await change(to, fresh)).status).toBe(409);
    expect(await get(updates)).toEqual(empty);
    expect(await get(inventory)).toMatchObject({ items: [{ id: pin.id, version: 'v4', revision: 2, enabled: false }] });
    admin();
    expect((await request(`${base}/access`, 'POST', { ...controls, revision: 1, permissions: { ...controls.permissions, use: nobody } })).status).toBe(200);
    owner();
    expect((await request(updates)).status).toBe(404);
  }));

  it('REQ-OPERATOR-068: source limits reject unsupported capabilities, authority escalation and malformed hosts', async () => withApi(async request => {
    actor.role = 'admin';
    const path = '/api/operator-management/access';
    const limits = { inference: false, githubRead: true, githubWrite: false, httpHosts: ['example.test'], portalTools: [], r2: false, automatic: false };
    const controls = { revision: 0, managers: registration.managers, ceiling: { capabilities: ['fetch'], resourceProfileIds: [] },
      capabilityLimits: { private: limits, curated: { ...limits, githubWrite: true } } };
    for (const change of [{ inference: true }, { r2: true }, { githubRead: false, githubWrite: true },
      { httpHosts: ['*'] }, { httpHosts: ['file:///tmp'] }, { portalTools: ['mcp:research:lookup'] }, { trust: 'curated' }]) {
      expect((await request(path, 'POST', { ...controls, capabilityLimits: { ...controls.capabilityLimits,
        private: { ...limits, ...change } } })).ok).toBe(false);
    }
    expect((await request(path, 'POST', controls)).status).toBe(200);
    expect(await (await request(path)).json()).toMatchObject({ revision: 1, capabilityLimits: controls.capabilityLimits });
    expect((await request('/api/operator-management/operators', 'POST', { ...registration, sourceLimits: limits })).status).toBe(400);
    actor.role = 'user';
    expect((await request(path, 'POST', { ...controls, revision: 1 })).status).toBe(404);
  }));
  it('REQ-OPERATOR-013/044: Enterprise administrators can opt in and revoke local builds without changing audiences or limits', async () => withApi(async request => {
    actor.role = 'admin';
    const path = '/api/operator-management/access';
    const before = await (await request(path)).json() as { revision: number; allowLocalBuilds: boolean };
    expect(before.allowLocalBuilds).toBe(false);
    const limits = { inference: false, githubRead: false, githubWrite: false, httpHosts: [], portalTools: [], r2: false, automatic: false };
    const enable = { ...before, capabilityLimits: { private: limits, curated: limits }, allowLocalBuilds: true };
    expect(await (await request(path, 'POST', enable)).json()).toEqual({ ...enable, revision: before.revision + 1 });
    const revoke = { ...enable, revision: before.revision + 1, allowLocalBuilds: false };
    expect((await request(path, 'POST', revoke)).status).toBe(200);
    expect(await (await request(path)).json()).toEqual({ ...revoke, revision: before.revision + 2 });
  }));
  it('REQ-OPERATOR-013: only administrators set independent audiences; saved permissions survive older writes', async () => withApi(async (request, registry) => {
    const nobody = { mode: 'nobody', users: [], groups: [] };
    const everyone = { ...nobody, mode: 'everyone' };
    const permissions = { use: nobody, createPrivate: everyone, schedule: nobody, manageShared: { ...nobody, mode: 'selected', groups: registration.managers.groups } };
    const access = '/api/operator-management/access';
    const catalog = '/api/operator-management/operators';
    await delegate(request);
    const created = await (await request(catalog, 'POST', registration)).json() as { id: string; revision: number };
    const installationId = await enabledInstallation(request, created);
    actor.role = 'admin';
    const before = await (await request(access)).json() as { revision: number; permissions: typeof permissions };
    expect(before.permissions.use).toMatchObject({ mode: 'selected', users: registration.invokers.users });
    const next = { revision: before.revision, managers: registration.managers, ceiling: { capabilities: [], resourceProfileIds: [] }, permissions };
    expect((await request(access, 'POST', { ...next, permissions: { ...permissions, use: { ...everyone, users: ['x@example.test'] } } })).status).toBe(400);
    expect((await request(access, 'POST', { ...next, permissions: { ...permissions,
      use: { ...nobody, mode: 'selected', groups: [{ issuer: 'https://other.example.test', id: 'operators' }] } } })).status).toBe(404);
    expect((await request(access, 'POST', next)).status).toBe(200);
    expect((await request(access, 'POST', { revision: next.revision + 1, managers: registration.managers, ceiling: next.ceiling })).ok).toBe(false);
    expect((await registry.getManagementControls()).permissions).toEqual(permissions);
    actor.role = 'user';
    expect((await request(access, 'POST', next)).status).toBe(404);
    expect((await request(`${catalog}/${created.id}`)).status).toBe(200);
    actor.groups = undefined;
    expect((await request(`${catalog}?query=release`)).status).toBe(404);
    actor.email = 'invoker@example.test';
    expect((await request(`/api/operator-activities/installations/${installationId}/preview`)).status).toBe(404);
    expect((await request('/api/operator-activities', 'POST', { installationId, invocation: conductorInvocation(created.id) })).status).toBe(404);
  }));
  it.each(['conductor', 'dispatcher'] as const)('persists %s execution logging independently of installation restrictions and Environment limits', async profile => withApi(async request => {
    vi.stubGlobal('fetch', (await createOperatorGitHubFixture({ repositoryName: 'release-operator', profile })).fetcher);
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', { ...registration, profile });
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number; policy: { loggingEnabled?: boolean } };
    expect(operator.policy.loggingEnabled).toBe(true);
    const id = await enabledInstallation(request, operator);
    const detailPath = `/api/operator-management/operators/${operator.id}`;
    const path = `${detailPath}/capabilities`;
    type Detail = { operator: { revision: number; policy: { loggingEnabled?: boolean } }; installations: ManagementInstallation[]; grants: unknown };
    const read = async () => await (await request(detailPath)).json() as Detail;
    const before = await read();
    const revision = before.operator.revision;
    const controls = await (await request('/api/operator-management/access')).json();
    expect((await request(path, 'POST', { revision, capabilities: [], loggingEnabled: true })).status).toBe(200);
    expect(await read()).toEqual(before);
    for (const loggingEnabled of [null, 'false', 0, 1, {}]) {
      expect((await request(path, 'POST', { revision, capabilities: [], loggingEnabled })).status).toBe(400);
    }
    expect((await request(path, 'POST', { revision, capabilities: [], loggingEnabled: false }, false)).status).toBe(403);
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], loggingEnabled: false })).status).toBe(409);
    actor.email = 'other@example.test'; actor.groups = [];
    expect((await request(path, 'POST', { revision, capabilities: [], loggingEnabled: false })).status).toBe(404);
    actor.email = 'manager@example.test'; actor.groups = ['operators'];
    expect(await read()).toEqual(before);
    const changed = await request(path, 'POST', { revision, capabilities: [], loggingEnabled: false });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ revision: revision + 1, policy: { loggingEnabled: false } });
    const after = await read();
    expect(after.grants).toEqual(before.grants);
    expect(after.installations[0]).toEqual({ ...before.installations[0], revision: before.installations[0]!.revision + 1, enabled: false });
    expect(await (await request('/api/operator-management/access')).json()).toEqual(controls);
    expect((await request(path, 'POST', { revision, capabilities: [], loggingEnabled: true })).status).toBe(409);
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [] })).status).toBe(200);
    expect(await read()).toEqual(after);
    expect((await request(`/api/operator-management/installations/${id}/enable`, 'POST', {
      revision: after.installations[0]!.revision, enabled: true,
    })).status).toBe(200);
    const enabled = await read();
    expect(enabled.operator.policy.loggingEnabled).toBe(false);
    expect(enabled.installations[0]!.enabled).toBe(true);
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], loggingEnabled: false })).status).toBe(200);
    expect(await read()).toEqual(enabled);
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], loggingEnabled: true })).status).toBe(200);
    const restored = await read();
    expect(restored.operator).toMatchObject({ revision: revision + 2, policy: { loggingEnabled: true } });
    expect(restored.installations[0]).toEqual({ ...enabled.installations[0], revision: enabled.installations[0]!.revision + 1, enabled: false });
  }));

  it('REQ-OPERATOR-045: persists operator inference bytes with revision fencing and unchanged installation policy', async () => withApi(async request => {
    vi.stubGlobal('fetch', (await createOperatorGitHubFixture({ repositoryName: 'release-operator', profile: 'dispatcher' })).fetcher);
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', { ...registration, profile: 'dispatcher' });
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    const id = await enabledInstallation(request, operator);
    const detailPath = `/api/operator-management/operators/${operator.id}`;
    const path = `${detailPath}/capabilities`;
    type Detail = { operator: { revision: number; policy: ManagementPolicy & { inferenceRequestBytes?: number } };
      installations: ManagementInstallation[]; grants: unknown };
    const before = await (await request(detailPath)).json() as Detail;
    const revision = before.operator.revision;
    const noOp = await request(path, 'POST', { revision, capabilities: [], inferenceRequestBytes: 1048576 });
    expect(noOp.status).toBe(200);
    expect(await noOp.json()).toMatchObject({ revision, policy: registration.policy });
    expect((await (await request(detailPath)).json() as Detail).installations).toEqual(before.installations);
    for (const inferenceRequestBytes of [0, -1, 1.5, null, '65536', Number.MAX_SAFE_INTEGER + 1]) {
      expect((await request(path, 'POST', { revision, capabilities: [], inferenceRequestBytes })).status).toBe(400);
    }
    expect((await request(path, 'POST', { revision, capabilities: [], inferenceRequestBytes: 1048576 }, false)).status).toBe(403);
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], inferenceRequestBytes: 1048576 })).status).toBe(409);
    actor.email = 'other@example.test'; actor.groups = [];
    expect((await request(path, 'POST', { revision, capabilities: [], inferenceRequestBytes: 1048576 })).status).toBe(404);
    actor.email = 'manager@example.test'; actor.groups = ['operators'];
    expect(await (await request(detailPath)).json()).toEqual(before);
    const changed = await request(path, 'POST', { revision, capabilities: [], inferenceRequestBytes: Number.MAX_SAFE_INTEGER });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ revision: revision + 1,
      policy: { ...registration.policy, inferenceRequestBytes: Number.MAX_SAFE_INTEGER } });
    const after = await (await request(detailPath)).json() as Detail;
    expect(after.grants).toEqual(before.grants);
    expect(after.installations[0]).toMatchObject({ id, releaseId: before.installations[0]!.releaseId,
      approvedSourceRevision: before.installations[0]!.approvedSourceRevision,
      policy: before.installations[0]!.policy, enabled: false, revision: before.installations[0]!.revision + 1 });
    const omitted = await request(path, 'POST', { revision: revision + 1, capabilities: [] });
    expect(omitted.status).toBe(200);
    expect(await omitted.json()).toMatchObject({ revision: revision + 1, policy: { inferenceRequestBytes: Number.MAX_SAFE_INTEGER } });
    expect((await request(`/api/operator-management/installations/${id}/enable`, 'POST', {
      revision: after.installations[0]!.revision, enabled: true,
    })).status).toBe(200);
    const enabled = await (await request(detailPath)).json() as Detail;
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], inferenceRequestBytes: Number.MAX_SAFE_INTEGER })).status).toBe(200);
    expect(await (await request(detailPath)).json()).toEqual(enabled);
  }));

  it('REQ-OPERATOR-045: persists operator operation limit with revision fencing and unchanged installation policy', async () => withApi(async request => {
    vi.stubGlobal('fetch', (await createOperatorGitHubFixture({ repositoryName: 'release-operator', profile: 'dispatcher' })).fetcher);
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', { ...registration, profile: 'dispatcher' });
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    const id = await enabledInstallation(request, operator);
    const detailPath = `/api/operator-management/operators/${operator.id}`;
    const path = `${detailPath}/capabilities`;
    type Detail = { operator: { revision: number; policy: ManagementPolicy & { operationLimit?: number } };
      installations: ManagementInstallation[]; grants: unknown };
    const before = await (await request(detailPath)).json() as Detail;
    const revision = before.operator.revision;
    const noOp = await request(path, 'POST', { revision, capabilities: [], operationLimit: 1024 });
    expect(noOp.status).toBe(200);
    expect(await noOp.json()).toMatchObject({ revision, policy: registration.policy });
    expect((await (await request(detailPath)).json() as Detail).installations).toEqual(before.installations);
    for (const operationLimit of [0, -1, 1.5, null, '1024', Number.MAX_SAFE_INTEGER + 1]) {
      expect((await request(path, 'POST', { revision, capabilities: [], operationLimit })).status).toBe(400);
    }
    expect((await request(path, 'POST', { revision, capabilities: [], operationLimit: 2048 }, false)).status).toBe(403);
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], operationLimit: 2048 })).status).toBe(409);
    actor.email = 'other@example.test'; actor.groups = [];
    expect((await request(path, 'POST', { revision, capabilities: [], operationLimit: 2048 })).status).toBe(404);
    actor.email = 'manager@example.test'; actor.groups = ['operators'];
    expect(await (await request(detailPath)).json()).toEqual(before);
    const changed = await request(path, 'POST', { revision, capabilities: [], operationLimit: Number.MAX_SAFE_INTEGER });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ revision: revision + 1,
      policy: { ...registration.policy, operationLimit: Number.MAX_SAFE_INTEGER } });
    const after = await (await request(detailPath)).json() as Detail;
    expect(after.grants).toEqual(before.grants);
    expect(after.installations[0]).toMatchObject({ id, releaseId: before.installations[0]!.releaseId,
      approvedSourceRevision: before.installations[0]!.approvedSourceRevision,
      policy: before.installations[0]!.policy, enabled: false, revision: before.installations[0]!.revision + 1 });
    const omitted = await request(path, 'POST', { revision: revision + 1, capabilities: [] });
    expect(omitted.status).toBe(200);
    expect(await omitted.json()).toMatchObject({ revision: revision + 1, policy: { operationLimit: Number.MAX_SAFE_INTEGER } });
    expect((await request(`/api/operator-management/installations/${id}/enable`, 'POST', {
      revision: after.installations[0]!.revision, enabled: true,
    })).status).toBe(200);
    const enabled = await (await request(detailPath)).json() as Detail;
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], operationLimit: Number.MAX_SAFE_INTEGER })).status).toBe(200);
    expect(await (await request(detailPath)).json()).toEqual(enabled);
  }));

  it('REQ-OPERATOR-045: refuses retired model retries, observation and business settings without changing the admitted policy', async () => withApi(async request => {
    vi.stubGlobal('fetch', (await createOperatorGitHubFixture({ repositoryName: 'release-operator', profile: 'dispatcher' })).fetcher);
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', { ...registration, profile: 'dispatcher' });
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    const id = await enabledInstallation(request, operator);
    const detailPath = `/api/operator-management/operators/${operator.id}`;
    const path = `${detailPath}/capabilities`;
    type Detail = { operator: { revision: number; policy: ManagementPolicy & { inferenceAttemptLimit?: number } };
      installations: ManagementInstallation[]; grants: unknown };
    const before = await (await request(detailPath)).json() as Detail;
    const revision = before.operator.revision;
    expect((await request(`/api/operator-management/installations/${id}/configure`, 'POST', {
      revision: before.installations[0]!.revision, configuration: {},
      policy: { ...before.installations[0]!.policy, inferenceAttemptLimit: 1 },
    })).status).toBe(400);
    for (const setting of ['inferenceAttemptLimit', 'inferenceRetryBaseMs', 'readinessBytes', 'completionObservationLimit',
      'guideBytes', 'commentChars', 'checkRunPageSize', 'updatePageBytes']) {
      expect((await request(path, 'POST', { revision, capabilities: [], [setting]: 4 })).status).toBe(400);
    }
    expect(await (await request(detailPath)).json()).toEqual(before);
  }));

  it.each(dispatcherCapacityKeys)('REQ-OPERATOR-045: capacity %s is operator-only revision-fenced and preserves independent settings', async key => withApi(async request => {
    vi.stubGlobal('fetch', (await createOperatorGitHubFixture({ repositoryName: 'release-operator', profile: 'dispatcher' })).fetcher);
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', { ...registration, profile: 'dispatcher' });
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    const id = await enabledInstallation(request, operator);
    const detailPath = `/api/operator-management/operators/${operator.id}`;
    const path = `${detailPath}/capabilities`;
    type Detail = { operator: { revision: number; policy: Record<string, unknown> }; installations: ManagementInstallation[]; grants: unknown };
    const before = await (await request(detailPath)).json() as Detail;
    const revision = before.operator.revision;
    const defaultValue = dispatcherCapacityFields[key].default;
    expect((await request(path, 'POST', { revision, capabilities: [], [key]: defaultValue })).status).toBe(200);
    expect(await (await request(detailPath)).json()).toEqual(before);
    const value = defaultValue + 1;
    for (const invalid of [0, -1, 1.5, null, '1', Number.MAX_SAFE_INTEGER + 1]) {
      expect((await request(path, 'POST', { revision, capabilities: [], [key]: invalid })).status).toBe(400);
    }
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], [key]: value })).status).toBe(409);
    expect((await request(path, 'POST', { revision, capabilities: [], [key]: value }, false)).status).toBe(403);
    expect((await request(`/api/operator-management/installations/${id}/configure`, 'POST', {
      revision: before.installations[0]!.revision, configuration: {}, policy: { ...registration.policy, [key]: value },
    })).status).toBe(400);
    const changed = await request(path, 'POST', { revision, capabilities: [], [key]: value });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ revision: revision + 1, policy: { ...registration.policy, [key]: value } });
    const after = await (await request(detailPath)).json() as Detail;
    expect(after.grants).toEqual(before.grants);
    expect(after.installations[0]).toMatchObject({ id, policy: before.installations[0]!.policy,
      releaseId: before.installations[0]!.releaseId, approvedSourceRevision: before.installations[0]!.approvedSourceRevision,
      enabled: false, revision: before.installations[0]!.revision + 1 });
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [] })).status).toBe(200);
    expect(await (await request(detailPath)).json()).toEqual(after);
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], [key]: value })).status).toBe(200);
    expect(await (await request(detailPath)).json()).toEqual(after);
  }));

  it('REQ-OPERATOR-045: rejects incompatible capacity pairs without mutating current policy', async () => withApi(async request => {
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', { ...registration, profile: 'dispatcher' });
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    const detailPath = `/api/operator-management/operators/${operator.id}`;
    const path = `${detailPath}/capabilities`;
    const before = await (await request(detailPath)).json();
    for (const policy of [{ inferenceTokenLimit: 1 }, { inferenceDefaultTokens: 32769 },
      { inferenceTokenLimit: 8000, inferenceDefaultTokens: 8001 }]) {
      expect((await request(path, 'POST', { revision: operator.revision, capabilities: [], ...policy })).status).toBe(400);
    }
    expect(await (await request(detailPath)).json()).toEqual(before);
    expect((await request(path, 'POST', { revision: operator.revision, capabilities: [], inferenceTokenLimit: 1, inferenceDefaultTokens: 1 })).status).toBe(200);
  }));

  it('REQ-OPERATOR-045: persists operator inference message limit with revision fencing and unchanged installation policy', async () => withApi(async request => {
    vi.stubGlobal('fetch', (await createOperatorGitHubFixture({ repositoryName: 'release-operator', profile: 'dispatcher' })).fetcher);
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', { ...registration, profile: 'dispatcher' });
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    const id = await enabledInstallation(request, operator);
    const detailPath = `/api/operator-management/operators/${operator.id}`;
    const path = `${detailPath}/capabilities`;
    type Detail = { operator: { revision: number; policy: ManagementPolicy & { inferenceMessageLimit?: number } };
      installations: ManagementInstallation[]; grants: unknown };
    const before = await (await request(detailPath)).json() as Detail;
    const revision = before.operator.revision;
    expect((await request(`/api/operator-management/installations/${id}/configure`, 'POST', {
      revision: before.installations[0]!.revision, configuration: {},
      policy: { ...before.installations[0]!.policy, inferenceMessageLimit: 1 },
    })).status).toBe(400);
    const noOp = await request(path, 'POST', { revision, capabilities: [], inferenceMessageLimit: 256 });
    expect(noOp.status).toBe(200);
    expect(await noOp.json()).toMatchObject({ revision, policy: registration.policy });
    expect((await (await request(detailPath)).json() as Detail).installations).toEqual(before.installations);
    for (const inferenceMessageLimit of [0, -1, 1.5, null, '256', Number.MAX_SAFE_INTEGER + 1]) {
      expect((await request(path, 'POST', { revision, capabilities: [], inferenceMessageLimit })).status).toBe(400);
    }
    expect((await request(path, 'POST', { revision, capabilities: [], inferenceMessageLimit: 139 }, false)).status).toBe(403);
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], inferenceMessageLimit: 139 })).status).toBe(409);
    actor.email = 'other@example.test'; actor.groups = [];
    expect((await request(path, 'POST', { revision, capabilities: [], inferenceMessageLimit: 139 })).status).toBe(404);
    actor.email = 'manager@example.test'; actor.groups = ['operators'];
    expect(await (await request(detailPath)).json()).toEqual(before);
    const changed = await request(path, 'POST', { revision, capabilities: [], inferenceMessageLimit: Number.MAX_SAFE_INTEGER });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ revision: revision + 1,
      policy: { ...registration.policy, inferenceMessageLimit: Number.MAX_SAFE_INTEGER } });
    const after = await (await request(detailPath)).json() as Detail;
    expect(after.grants).toEqual(before.grants);
    expect(after.installations[0]).toMatchObject({ id, releaseId: before.installations[0]!.releaseId,
      approvedSourceRevision: before.installations[0]!.approvedSourceRevision,
      policy: before.installations[0]!.policy, enabled: false, revision: before.installations[0]!.revision + 1 });
    const omitted = await request(path, 'POST', { revision: revision + 1, capabilities: [] });
    expect(omitted.status).toBe(200);
    expect(await omitted.json()).toMatchObject({ revision: revision + 1, policy: { inferenceMessageLimit: Number.MAX_SAFE_INTEGER } });
    expect((await request(`/api/operator-management/installations/${id}/enable`, 'POST', {
      revision: after.installations[0]!.revision, enabled: true,
    })).status).toBe(200);
    const enabled = await (await request(detailPath)).json() as Detail;
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], inferenceMessageLimit: Number.MAX_SAFE_INTEGER })).status).toBe(200);
    expect(await (await request(detailPath)).json()).toEqual(enabled);
    const oneMessage = await request(path, 'POST', { revision: revision + 1, capabilities: [], inferenceMessageLimit: 1 });
    expect(oneMessage.status).toBe(200);
    expect(await oneMessage.json()).toMatchObject({ revision: revision + 2, policy: { inferenceMessageLimit: 1 } });
  }));

  it('REQ-OPERATOR-045: Dispatcher inference message limits are not accepted for Conductor', async () => withApi(async request => {
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', registration);
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    expect((await request(`/api/operator-management/operators/${operator.id}/capabilities`, 'POST', {
      revision: operator.revision, capabilities: [], inferenceMessageLimit: 256,
    })).status).toBe(400);
  }));

  it('REQ-OPERATOR-045: persists operator submission attempt limit with revision fencing and unchanged installation policy', async () => withApi(async request => {
    vi.stubGlobal('fetch', (await createOperatorGitHubFixture({ repositoryName: 'release-operator', profile: 'dispatcher' })).fetcher);
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', { ...registration, profile: 'dispatcher' });
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    const id = await enabledInstallation(request, operator);
    const detailPath = `/api/operator-management/operators/${operator.id}`;
    const path = `${detailPath}/capabilities`;
    type Detail = { operator: { revision: number; policy: ManagementPolicy & { submissionAttemptLimit?: number } };
      installations: ManagementInstallation[]; grants: unknown };
    const before = await (await request(detailPath)).json() as Detail;
    const revision = before.operator.revision;
    expect((await request(`/api/operator-management/installations/${id}/configure`, 'POST', {
      revision: before.installations[0]!.revision, configuration: {},
      policy: { ...before.installations[0]!.policy, submissionAttemptLimit: 1 },
    })).status).toBe(400);
    const noOp = await request(path, 'POST', { revision, capabilities: [], submissionAttemptLimit: 1024 });
    expect(noOp.status).toBe(200);
    expect(await noOp.json()).toMatchObject({ revision, policy: registration.policy });
    expect((await (await request(detailPath)).json() as Detail).installations).toEqual(before.installations);
    for (const submissionAttemptLimit of [0, -1, 1.5, null, '1024', Number.MAX_SAFE_INTEGER + 1]) {
      expect((await request(path, 'POST', { revision, capabilities: [], submissionAttemptLimit })).status).toBe(400);
    }
    expect((await request(path, 'POST', { revision, capabilities: [], submissionAttemptLimit: 8 }, false)).status).toBe(403);
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], submissionAttemptLimit: 8 })).status).toBe(409);
    actor.email = 'other@example.test'; actor.groups = [];
    expect((await request(path, 'POST', { revision, capabilities: [], submissionAttemptLimit: 8 })).status).toBe(404);
    actor.email = 'manager@example.test'; actor.groups = ['operators'];
    expect(await (await request(detailPath)).json()).toEqual(before);
    const changed = await request(path, 'POST', { revision, capabilities: [], submissionAttemptLimit: Number.MAX_SAFE_INTEGER });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ revision: revision + 1,
      policy: { ...registration.policy, submissionAttemptLimit: Number.MAX_SAFE_INTEGER } });
    const after = await (await request(detailPath)).json() as Detail;
    expect(after.grants).toEqual(before.grants);
    expect(after.installations[0]).toMatchObject({ id, releaseId: before.installations[0]!.releaseId,
      approvedSourceRevision: before.installations[0]!.approvedSourceRevision,
      policy: before.installations[0]!.policy, enabled: false, revision: before.installations[0]!.revision + 1 });
    const omitted = await request(path, 'POST', { revision: revision + 1, capabilities: [] });
    expect(omitted.status).toBe(200);
    expect(await omitted.json()).toMatchObject({ revision: revision + 1, policy: { submissionAttemptLimit: Number.MAX_SAFE_INTEGER } });
    expect((await request(`/api/operator-management/installations/${id}/enable`, 'POST', {
      revision: after.installations[0]!.revision, enabled: true,
    })).status).toBe(200);
    const enabled = await (await request(detailPath)).json() as Detail;
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], submissionAttemptLimit: Number.MAX_SAFE_INTEGER })).status).toBe(200);
    expect(await (await request(detailPath)).json()).toEqual(enabled);
    const initialOnly = await request(path, 'POST', { revision: revision + 1, capabilities: [], submissionAttemptLimit: 1 });
    expect(initialOnly.status).toBe(200);
    expect(await initialOnly.json()).toMatchObject({ revision: revision + 2, policy: { submissionAttemptLimit: 1 } });
  }));

  it('REQ-OPERATOR-045: Dispatcher inference byte settings are not accepted for Conductor', async () => withApi(async request => {
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', registration);
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    expect((await request(`/api/operator-management/operators/${operator.id}/capabilities`, 'POST', {
      revision: operator.revision, capabilities: [], inferenceRequestBytes: 1048576,
    })).status).toBe(400);
  }));

  it('REQ-OPERATOR-045: Dispatcher operation limits are not accepted for Conductor', async () => withApi(async request => {
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', registration);
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    expect((await request(`/api/operator-management/operators/${operator.id}/capabilities`, 'POST', {
      revision: operator.revision, capabilities: [], operationLimit: 1024,
    })).status).toBe(400);
  }));

  it('REQ-OPERATOR-045: Dispatcher inference attempt limits are not accepted for Conductor', async () => withApi(async request => {
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', registration);
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    expect((await request(`/api/operator-management/operators/${operator.id}/capabilities`, 'POST', {
      revision: operator.revision, capabilities: [], inferenceAttemptLimit: 4,
    })).status).toBe(400);
  }));

  it('REQ-OPERATOR-045: Dispatcher submission attempt limits are not accepted for Conductor', async () => withApi(async request => {
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', registration);
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    expect((await request(`/api/operator-management/operators/${operator.id}/capabilities`, 'POST', {
      revision: operator.revision, capabilities: [], submissionAttemptLimit: 1024,
    })).status).toBe(400);
  }));

  it('accepts restrictive source byte limits and requires explicit re-enable after configuration while retaining pins and grants', async () => withApi(async request => {
    actor.role = 'admin';
    expect((await request('/api/operator-management/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [], sourceResponseBytes: 262144 } })).status).toBe(200);
    actor.role = 'user';
    const policy = { ...registration.policy, sourceResponseBytes: 196608 };
    const created = await request('/api/operator-management/operators', 'POST', { ...registration, policy });
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    const installedPolicy = { ...policy, sourceResponseBytes: 131072 };
    const id = await enabledInstallation(request, operator, installedPolicy);
    const detailPath = `/api/operator-management/operators/${operator.id}`;
    const before = await (await request(detailPath)).json() as { operator: { revision: number }; installations: ManagementInstallation[]; grants: unknown };
    const installation = before.installations[0]!;
    expect((await request(`/api/operator-management/installations/${id}/configure`, 'POST', {
      revision: installation.revision, policy: { ...installedPolicy, sourceResponseBytes: 98304 }, configuration: {},
    })).status).toBe(200);
    const after = await (await request(detailPath)).json() as typeof before;
    expect(after.grants).toEqual(before.grants);
    expect(after.installations[0]).toMatchObject({ id, releaseId: installation.releaseId,
      approvedSourceRevision: installation.approvedSourceRevision, enabled: false,
      policy: { ...installedPolicy, sourceResponseBytes: 98304 }, revision: installation.revision + 1 });
    expect((await request(`/api/operator-management/installations/${id}/enable`, 'POST', {
      revision: installation.revision + 1, enabled: true,
    })).status).toBe(200);
    actor.role = 'admin';
    expect((await request('/api/operator-management/access', 'POST', { revision: 1, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [], sourceResponseBytes: 65536 } })).status).toBe(200);
    actor.role = 'user';
    expect((await request(`/api/operator-management/installations/${id}/enable`, 'POST', {
      revision: installation.revision + 2, enabled: true,
    })).status).toBe(404);
    const fenced = await (await request(detailPath)).json() as typeof before;
    expect(fenced.grants).toEqual(before.grants);
    expect(fenced.installations[0]?.releaseId).toBe(installation.releaseId);
    actor.email = 'invoker@example.test'; actor.groups = [];
    expect((await request('/api/operator-activities', 'POST', { installationId: id,
      invocation: conductorInvocation(operator.id) })).status).toBe(404);
  }));

  it('REQ-OPERATOR-045/047: authorized source allowances above one MiB retain the Environment hierarchy', async () => withApi(async request => {
    actor.role = 'admin';
    expect((await request('/api/operator-management/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [], sourceResponseBytes: 2097152 } })).status).toBe(200);
    actor.role = 'user';
    const policy = { ...registration.policy, sourceResponseBytes: 1572864 };
    const created = await request('/api/operator-management/operators', 'POST', { ...registration, policy });
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    const id = await enabledInstallation(request, operator, policy);
    const detailPath = `/api/operator-management/operators/${operator.id}`;
    const before = await (await request(detailPath)).json() as { operator: { revision: number; policy: ManagementPolicy }; installations: ManagementInstallation[] };
    expect(before.operator.policy.sourceResponseBytes).toBe(1572864);
    expect(before.installations[0]).toMatchObject({ id, enabled: true, policy });
    expect((await request(`${detailPath}/capabilities`, 'POST', { revision: before.operator.revision, capabilities: [], sourceResponseBytes: 2097153 })).status).toBe(404);
    expect(await (await request(detailPath)).json()).toEqual(before);
  }));

  it('patches source bytes through capabilities, preserving omitted bytes and fencing stale/no-op changes without altering pins or grants', async () => withApi(async request => {
    actor.role = 'admin';
    expect((await request('/api/operator-management/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [], sourceResponseBytes: 262144 } })).status).toBe(200);
    actor.role = 'user';
    const registrationPolicy = { ...registration.policy, sourceResponseBytes: 65536 };
    const registered = await request('/api/operator-management/operators', 'POST', { ...registration, policy: registrationPolicy });
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { id: string; revision: number };
    const id = await enabledInstallation(request, operator, registrationPolicy);
    const detailPath = `/api/operator-management/operators/${operator.id}`;
    const path = `${detailPath}/capabilities`;
    const before = await (await request(detailPath)).json() as { operator: { revision: number; policy: ManagementPolicy }; installations: ManagementInstallation[]; grants: unknown };
    const revision = before.operator.revision;
    const installation = before.installations[0]!;
    const noOp = await request(path, 'POST', { revision, capabilities: [], sourceResponseBytes: 65536 });
    expect(noOp.status).toBe(200);
    expect(await noOp.json()).toMatchObject({ revision, policy: registrationPolicy });
    expect((await (await request(detailPath)).json() as typeof before).installations).toEqual(before.installations);
    for (const sourceResponseBytes of [0, -1, 1.5, NaN, '65536', MAX_SOURCE_RESPONSE_BYTES + 1]) {
      expect((await request(path, 'POST', { revision, capabilities: [], sourceResponseBytes })).status).toBe(400);
    }
    expect((await request(path, 'POST', { revision, capabilities: [], sourceResponseBytes: 262145 })).status).toBe(404);
    expect((await request(path, 'POST', { revision: revision + 1, capabilities: [], sourceResponseBytes: 196608 })).status).toBe(409);
    const changed = await request(path, 'POST', { revision, capabilities: [], sourceResponseBytes: 196608 });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ revision: revision + 1, policy: { ...registration.policy, sourceResponseBytes: 196608 } });
    const after = await (await request(detailPath)).json() as typeof before;
    expect(after.grants).toEqual(before.grants);
    expect(after.installations[0]).toMatchObject({ id, releaseId: installation.releaseId,
      approvedSourceRevision: installation.approvedSourceRevision, policy: installation.policy,
      enabled: false, revision: installation.revision + 1 });
    const omitted = await request(path, 'POST', { revision: revision + 1, capabilities: [] });
    expect(omitted.status).toBe(200);
    expect(await omitted.json()).toMatchObject({ revision: revision + 1, policy: { sourceResponseBytes: 196608 } });
    expect((await request(`/api/operator-management/installations/${id}/configure`, 'POST', {
      revision: installation.revision + 1, policy: { ...registration.policy, sourceResponseBytes: 131072 }, configuration: {},
    })).status).toBe(200);
    expect((await request(`/api/operator-management/installations/${id}/enable`, 'POST', {
      revision: installation.revision + 2, enabled: true,
    })).status).toBe(200);
    const enabled = await (await request(detailPath)).json() as typeof before;
    const equalPatch = await request(path, 'POST', { revision: revision + 1, capabilities: [], sourceResponseBytes: 196608 });
    expect(equalPatch.status).toBe(200);
    expect(await equalPatch.json()).toMatchObject({ revision: revision + 1 });
    expect((await (await request(detailPath)).json() as typeof before).installations).toEqual(enabled.installations);
  }));

  it('retains missing policy and ceiling JSON fields and the default byte ceiling', async () => withApi(async request => {
    await delegate(request);
    actor.role = 'admin';
    expect(await (await request('/api/operator-management/access')).json()).toMatchObject({ ceiling: { capabilities: [], resourceProfileIds: [] } });
    expect((await (await request('/api/operator-management/access')).json() as { ceiling: object }).ceiling).not.toHaveProperty('sourceResponseBytes');
    actor.role = 'user';
    expect((await request('/api/operator-management/operators', 'POST', { ...registration,
      policy: { ...registration.policy, sourceResponseBytes: 1048577 } })).status).toBe(404);
    const created = await request('/api/operator-management/operators', 'POST', registration);
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number; policy: ManagementPolicy };
    expect(operator.policy).toEqual({ ...registration.policy, loggingEnabled: true });
    const installed = await request(`/api/operator-management/operators/${operator.id}/installations`, 'POST', {
      revision: operator.revision, name: 'default', policy: registration.policy,
    });
    expect(installed.status).toBe(201);
    expect(await installed.json()).toMatchObject({ policy: registration.policy });
    expect((await request(`/api/operator-management/operators/${operator.id}/installations`, 'POST', {
      revision: operator.revision, name: 'explicit-default', policy: { ...registration.policy, sourceResponseBytes: 1048576 },
    })).status).toBe(201);
  }));

  it.each([0, -1, 1.5, NaN, '65536', MAX_SOURCE_RESPONSE_BYTES + 1])('rejects invalid public source byte limit %s for controls and policy', async sourceResponseBytes => withApi(async request => {
    actor.role = 'admin';
    expect((await request('/api/operator-management/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [], sourceResponseBytes } })).status).toBe(400);
    await delegate(request);
    expect((await request('/api/operator-management/operators', 'POST', { ...registration,
      policy: { ...registration.policy, sourceResponseBytes } })).status).toBe(400);
    const created = await request('/api/operator-management/operators', 'POST', registration);
    const operator = await created.json() as { id: string; revision: number };
    expect((await request(`/api/operator-management/operators/${operator.id}/installations`, 'POST', {
      revision: operator.revision, name: 'invalid', policy: { ...registration.policy, sourceResponseBytes },
    })).status).toBe(400);
  }));

  it.each([0, -1, 1.5, NaN, '65536', MAX_SOURCE_RESPONSE_BYTES + 1])('rejects invalid source byte limit %s at typed registry boundaries', async invalid => withApi(async (request, registry) => {
    const sourceResponseBytes = invalid as number;
    await expect(registry.setManagementControls({ revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [], sourceResponseBytes } }, {
      email: actor.email, expiresAt: Date.now() + 300000,
    })).rejects.toThrow();
    await delegate(request);
    const authority = { controlsRevision: 1, expiresAt: Date.now() + 300000 };
    await expect(registry.registerManagement({ ...registration, profile: 'conductor', realm: 'internal',
      repositoryId: 123, approvedWorkflow: { id: 1, ref: 'refs/heads/main' },
      policy: { ...registration.policy, sourceResponseBytes } }, authority)).rejects.toThrow();
    const created = await request('/api/operator-management/operators', 'POST', registration);
    const operator = await created.json() as { id: string; revision: number };
    await expect(registry.createManagementInstallation(operator.id, 'invalid', {
      ...registration.policy, sourceResponseBytes,
    }, { ...authority, operatorRevision: operator.revision })).rejects.toThrow();
    expect(await registry.getManagementInstallations(operator.id)).toEqual([]);
  }));

  it('denies policies above Environment and installation policies above their operator', async () => withApi(async request => {
    actor.role = 'admin';
    expect((await request('/api/operator-management/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [], sourceResponseBytes: 262144 } })).status).toBe(200);
    actor.role = 'user';
    expect((await request('/api/operator-management/operators', 'POST', { ...registration,
      policy: { ...registration.policy, sourceResponseBytes: 262145 } })).status).toBe(404);
    const created = await request('/api/operator-management/operators', 'POST', { ...registration,
      policy: { ...registration.policy, sourceResponseBytes: 196608 } });
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    expect((await request(`/api/operator-management/operators/${operator.id}/installations`, 'POST', {
      revision: operator.revision, name: 'too-wide', policy: { ...registration.policy, sourceResponseBytes: 196609 },
    })).status).toBe(400);
    const defaultOperatorResponse = await request('/api/operator-management/operators', 'POST', { ...registration,
      policy: { ...registration.policy, sourceResponseBytes: 65536 } });
    expect(defaultOperatorResponse.status).toBe(201);
    const defaultOperator = await defaultOperatorResponse.json() as { id: string; revision: number };
    expect((await request(`/api/operator-management/operators/${defaultOperator.id}/installations`, 'POST', {
      revision: defaultOperator.revision, name: 'above-default-operator',
      policy: { ...registration.policy, sourceResponseBytes: 65537 },
    })).status).toBe(400);
  }));
  it('edits operator capabilities within Environment limits and disables current runs without changing pins or installation restrictions', async () => withApi(async request => {
    await delegate(request);
    actor.role = 'admin';
    expect((await request('/api/operator-management/access', 'POST', { revision: 1, managers: registration.managers,
      ceiling: { capabilities: ['fetch'], resourceProfileIds: [] } })).status).toBe(200);
    actor.role = 'user';
    const policy = { capabilities: ['fetch'], resourceProfileId: null };
    const registered = await request('/api/operator-management/operators', 'POST', { ...registration, policy });
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { id: string; revision: number };
    const id = await enabledInstallation(request, operator, policy);
    const path = `/api/operator-management/operators/${operator.id}/capabilities`;
    const current = await request(`/api/operator-management/operators/${operator.id}`);
    const before = await current.json() as { operator: { revision: number }; installations: Array<{ id: string; releaseId: string; revision: number; policy: typeof policy; enabled: boolean }> };
    const body = { revision: before.operator.revision, capabilities: [] };
    expect((await request(path, 'POST', body, false)).status).toBe(403);
    actor.email = 'outsider@example.test'; actor.groups = [];
    expect((await request(path, 'POST', body)).status).toBe(404);
    actor.email = 'manager@example.test'; actor.groups = ['operators'];
    expect((await request(path, 'POST', { ...body, capabilities: ['pi'] })).status).toBe(404);
    expect((await request(path, 'POST', { ...body, revision: body.revision + 1 })).status).toBe(409);
    const changed = await request(path, 'POST', body);
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ policy: { capabilities: [], resourceProfileId: null }, revision: body.revision + 1 });
    const detail = await request(`/api/operator-management/operators/${operator.id}`);
    const after = await detail.json() as { installations: typeof before.installations };
    expect(after.installations[0]).toMatchObject({ id, releaseId: before.installations[0]!.releaseId,
      policy, revision: before.installations[0]!.revision + 1, enabled: false });
    expect((await request(`/api/operator-management/installations/${id}/enable`, 'POST', {
      revision: after.installations[0]!.revision, enabled: true })).status).toBe(400);
    expect((await request(path, 'POST', { revision: body.revision + 1, capabilities: ['fetch'] })).status).toBe(200);
    expect((await request(`/api/operator-management/installations/${id}/enable`, 'POST', {
      revision: after.installations[0]!.revision, enabled: true })).status).toBe(200);
  }));
  it('projects only verified configured identity options and authorized limits to eligible managers, not Access credentials', async () => withApi(async request => {
    actor.groups = ['operators', 'review-team'];
    await delegate(request);
    actor.role = 'admin';
    const options = await request('/api/operator-management/options');
    expect(options.status).toBe(200);
    expect(await options.json()).toMatchObject({ users: ['invoker@example.test', 'manager@example.test'],
      groups: [{ issuer: 'https://issuer.example.test', id: 'review-team' }], unresolvedGroups: ['Display Team', 'unverified-id'],
      capabilities: ['session', 'pi', 'storage', 'inference', 'fetch', 'catalog-review'],
      ceiling: { capabilities: [], resourceProfileIds: [] } });
    const directory = '/api/operator-management/options?scope=permissions';
    expect(await (await request(directory)).json()).toMatchObject({ users: ['invoker@example.test', 'manager@example.test'],
      groups: [{ issuer: 'https://issuer.example.test', id: 'review-team' }], unresolvedGroups: ['Display Team', 'unverified-id'] });
    actor.role = 'user';
    expect((await request(directory)).status).toBe(404);
    const managerOptions = await request('/api/operator-management/options');
    expect(managerOptions.status).toBe(200);
    expect(await managerOptions.json()).toMatchObject({ users: ['manager@example.test'] });
    actor.email = 'outsider@example.test'; actor.groups = [];
    expect((await request('/api/operator-management/options')).status).toBe(404);
  }, async kv => {
    await kv.put('user:manager@example.test', JSON.stringify({ role: 'user' }));
    await kv.put('user:invoker@example.test', JSON.stringify({ role: 'user' }));
    await kv.put(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP, 'review-team,Display Team,unverified-id');
  }));
  it('REQ-OPERATOR-007/075: options expose only current verified manager routes and exact executable levels without provider bindings', async () => withApi(async request => {
    await delegate(request);
    actor.groups = ['operators', 'review-team'];
    const response = await request('/api/operator-management/options');
    expect(response.status).toBe(200);
    const value = await response.json() as { managedRoutes: unknown };
    expect(value.managedRoutes).toEqual([{ id: 'tools-off', label: 'tools-off', reasoningLevels: ['off'] }]);
    const wire = JSON.stringify(value);
    for (const secret of ['options-private-token', 'fixture-model', 'connectionFingerprint', 'activeProfile', 'providerConfigId', 'routeAssignments']) {
      expect(wire).not.toContain(secret);
    }
    // A configured but unverified group's wider policy is not this manager's catalog.
    actor.groups = ['operators'];
    const unmatched = await request('/api/operator-management/options');
    expect(unmatched.status).toBe(200);
    expect(await unmatched.json()).toMatchObject({ managedRoutes: [] });
    actor.email = 'outsider@example.test'; actor.groups = [];
    expect((await request('/api/operator-management/options')).status).toBe(404);
  }, async kv => {
    const token = 'options-private-token';
    const configuration = verifiedRoutingConfiguration({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: {
      'tools-off': { activeProfile: getBuiltInProfileRef('openai-gpt-chat-tools-off') },
      'unverified-group-route': { activeProfile: getBuiltInProfileRef('openai-gpt-chat-tools-off') },
    }, fallbackRouting: { enabled: false } }, { gatewayUrl: routingGatewayUrl, token });
    await kv.put(SETUP_KEYS.AIG_GATEWAY_URL, routingGatewayUrl);
    kv._set(SETUP_KEYS.AIG_TOKEN, { token });
    kv._set(SETUP_KEYS.DYNAMIC_ROUTES, ['tools-off', 'unverified-group-route']);
    kv._set(SETUP_KEYS.REASONING_CONFIGURATION, configuration);
    await kv.put(SETUP_KEYS.ENTERPRISE_ACCESS_GROUP, 'review-team,unverified-group');
    kv._set(SETUP_KEYS.GROUP_ROUTING, {
      'review-team': { routes: ['tools-off'], defaultRoute: 'tools-off', reasoning: 'off' },
      'unverified-group': { routes: ['unverified-group-route'], defaultRoute: 'unverified-group-route', reasoning: 'off' },
    });
  }));

  it('REQ-OPERATOR-075: options retain the 64 KiB public-response bound without leaking oversized choices', async () => withApi(async request => {
    actor.role = 'admin';
    const response = await request('/api/operator-management/options');
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('oversized-options-user');
  }, async kv => {
    for (let index = 0; index < 256; index++) {
      await kv.put(`user:oversized-options-user-${index}-${'x'.repeat(256)}@example.test`, JSON.stringify({ role: 'user' }));
    }
  }));

  it('REQ-OPERATOR-049 AC2: management registration, detail and catalog never return the stored GitHub credential', async () => withApi(async request => {
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', registration);
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number };
    expect(JSON.stringify(operator)).not.toContain(registration.githubPat);
    expect((await request(`/api/operator-management/operators/${operator.id}/releases/refresh`, 'POST', { revision: operator.revision })).status).toBe(200);
    const detail = await request(`/api/operator-management/operators/${operator.id}`);
    expect(detail.status).toBe(200);
    const data = await detail.json() as { releases: Array<{ description?: string; name?: string }> };
    expect(data.releases[0]?.description).toEqual(expect.any(String));
    expect(data.releases[0]?.description?.length).toBeGreaterThan(8);
    const catalog = await request('/api/operator-management/operators');
    const listing = await catalog.json() as { items: Array<{ description?: string }> };
    expect(listing.items[0]?.description).toBe(data.releases[0]?.description);
    expect(JSON.stringify(data)).not.toContain(registration.githubPat);
    expect(JSON.stringify(listing)).not.toContain(registration.githubPat);
  }));
  it('REQ-OPERATOR-049 AC2: installed release and grant projections do not reveal stored credentials', async () => withApi(async request => {
    await delegate(request);
    const registered = await request('/api/operator-management/operators', 'POST', registration);
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { id: string; revision: number };
    await enabledInstallation(request, operator);
    const detail = await request(`/api/operator-management/operators/${operator.id}`);
    expect(detail.status).toBe(200);
    const value = await detail.json() as { operator: { revision: number }; installations: unknown[] };
    expect(value.installations.length).toBeGreaterThan(0);
    expect(JSON.stringify(value)).not.toContain(registration.githubPat);
    const grants = await request(`/api/operator-management/operators/${operator.id}/grants`, 'POST', {
      managers: registration.managers, invokers: registration.invokers, revision: value.operator.revision,
    });
    expect(grants.status).toBe(200);
    expect(JSON.stringify(await grants.json())).not.toContain(registration.githubPat);
  }));

  it('registers without a realm choice and keeps the legacy internal storage value', async () => withApi(async request => {
    await delegate(request);
    const input = { repositoryUrl: registration.repositoryUrl, githubPat: registration.githubPat,
      profile: registration.profile, managers: registration.managers, invokers: registration.invokers, policy: registration.policy };
    const result = await request('/api/operator-management/operators', 'POST', input);
    expect(result.status).toBe(201);
    expect(await result.json()).toMatchObject({ realm: 'internal' });
  }));
  it('binds target Action trust only through current platform-admin controls and retains it on unrelated edits', async () => withApi(async request => {
    const action = { repositoryId: 138, installationId: 'review-install', workflowId: 531,
      workflowPath: '.github/workflows/boundary-reviews.yml', protectedRef: 'refs/heads/main',
      workflowDigest: 'a'.repeat(64), events: ['pull_request'], enabled: false };
    const controls = { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] }, boundaryActions: [action] };
    expect((await request('/api/operator-management/access', 'POST', controls)).status).toBe(404);
    actor.role = 'admin';
    const approved = await request('/api/operator-management/access', 'POST', controls);
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ revision: 1, boundaryActions: [action] });
    actor.role = 'user';
    expect((await request('/api/operator-management/access', 'POST', { ...controls, revision: 1,
      boundaryActions: [] })).status).toBe(404);
    actor.role = 'admin';
    const unrelated = await request('/api/operator-management/access', 'POST', {
      revision: 1, managers: registration.managers, ceiling: controls.ceiling,
    });
    expect(unrelated.status).toBe(200);
    expect(await unrelated.json()).toMatchObject({ revision: 2, boundaryActions: [action] });
  }));
  it('REQ-OPERATOR-053: accepts protected pull_request_target registration only for a platform admin with CSRF protection', async () => withApi(async request => {
    const controls = { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] }, boundaryActions: [{
        repositoryId: 138, installationId: 'review-install', workflowId: 531,
        workflowPath: '.github/workflows/boundary-reviews.yml', protectedRef: 'refs/heads/main',
        workflowDigest: 'a'.repeat(64), events: ['pull_request_target'], enabled: false,
      }] };
    actor.role = 'admin';
    expect((await request('/api/operator-management/access', 'POST', controls, false)).status).toBe(403);
    actor.role = 'user';
    expect((await request('/api/operator-management/access', 'POST', controls)).status).toBe(404);
    actor.role = 'admin';
    expect((await request('/api/operator-management/access', 'POST', { ...controls,
      boundaryActions: [{ ...controls.boundaryActions[0], events: ['pull_request_target', 'workflow_dispatch'] }],
    })).status).toBe(400);
    await expect((await request('/api/operator-management/access')).json()).resolves.toMatchObject({ revision: 0 });
    const approved = await request('/api/operator-management/access', 'POST', controls);
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ revision: 1, boundaryActions: controls.boundaryActions });
    expect((await request('/api/operator-management/access', 'POST', { ...controls, revision: 1,
      boundaryActions: [{ ...controls.boundaryActions[0], enabled: true }],
    })).status).toBe(400);
  }));
  it('rejects a cross-origin simple management mutation before it can self-nominate authority', async () => withApi(async request => {
    const denied = await request('/api/operator-management/operators', 'POST', registration, false);
    expect(denied.status).toBe(403);
    expect((await request('/api/operator-management/operators')).status).toBe(404);
  }));

  it('REQ-OPERATOR-049 AC1: management route denies self-nominated users outside global eligibility', async () => withApi(async request => {
    const denied = await request('/api/operator-management/operators', 'POST', registration);
    expect(denied.status).toBe(404);
    expect(await denied.text()).not.toContain(registration.githubPat);
    expect((await request('/api/operator-management/access', 'POST', {
      revision: 0, managers: registration.managers, ceiling: { capabilities: [], resourceProfileIds: [] },
    })).status).toBe(404);
  }));

  it('allows a manager to manage an operator and an independent invoker to prepare its approved enabled installation', async () => withApi(async request => {
    await delegate(request);
    const created = await request('/api/operator-management/operators', 'POST', registration);
    expect(created.status).toBe(201);
    const operator = await created.json() as { id: string; revision: number; enabled: boolean };
    expect(operator).toMatchObject({ id: expect.any(String), enabled: false });
    const installationId = await enabledInstallation(request, operator);
    const catalog = await request('/api/operator-management/operators');
    expect(catalog.status).toBe(200);
    expect(await catalog.json()).toMatchObject({ items: [expect.objectContaining({ id: operator.id })], cursor: null });

    const detail = await request(`/api/operator-management/operators/${operator.id}`);
    expect(detail.status).toBe(200);
    const current = await detail.json() as { operator: { revision: number } };
    const transferred = await request(`/api/operator-management/operators/${operator.id}/grants`, 'POST', {
      managers: { users: ['other-manager@example.test'], groups: [] }, invokers: registration.invokers, revision: current.operator.revision,
    });
    expect(transferred.status).toBe(200);
    const revised = await transferred.json() as { revision: number };
    const deniedMutation = await request(`/api/operator-management/operators/${operator.id}/grants`, 'POST', {
      managers: registration.managers, invokers: registration.invokers, revision: revised.revision,
    }, false);
    expect(deniedMutation.status).toBe(404);
    expect(await deniedMutation.text()).not.toContain(operator.id);

    actor.email = 'invoker@example.test'; actor.groups = [];
    const deniedCatalog = await request('/api/operator-management/operators');
    expect(deniedCatalog.status).toBe(404);
    expect(await deniedCatalog.text()).not.toContain(operator.id);
    const invoked = await request('/api/operator-activities', 'POST', {
      installationId, invocation: conductorInvocation(operator.id),
    });
    expect(invoked.status).toBe(201);
    expect(await invoked.json()).toMatchObject({ activityId: expect.any(String), startCapability: expect.any(String) });

    actor.email = 'manager@example.test'; actor.groups = ['operators'];
    const missing = await request('/api/operator-activities', 'POST', {
      installationId: 'missing-installation', invocation: conductorInvocation(operator.id),
    });
    expect(missing.status).toBe(404);
    const missingBody = await missing.json();
    const unauthorized = await request('/api/operator-activities', 'POST', {
      installationId, invocation: conductorInvocation(operator.id),
    });
    expect(unauthorized.status).toBe(missing.status);
    expect(await unauthorized.json()).toEqual(missingBody);
  }));

  it('rechecks issuer-bound group eligibility and denies revoked or unavailable membership', async () => withApi(async request => {
    await delegate(request);
    expect((await request('/api/operator-management/operators', 'POST', registration)).status).toBe(201);
    actor.email = 'group-member@example.test'; actor.groups = ['operators'];
    const allowed = await request('/api/operator-management/operators');
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ items: [expect.objectContaining({ id: expect.any(String) })] });
    for (const membership of [[], undefined]) {
      actor.groups = membership;
      const denied = await request('/api/operator-management/operators');
      expect(denied.status).toBe(404);
      expect(await denied.json()).not.toHaveProperty('items');
    }
  }));
});


describe('REQ-OPERATOR-007/047: production management inference approval', () => {
  const inference = { allowedSources: ['managed', 'pi-native'] as Array<'managed' | 'pi-native'>,
    routeIds: ['approved-route'], defaultRouteId: 'approved-route', reasoningLevels: ['low'],
    defaultReasoningLevel: 'low', inheritUserDefaults: false };

  it('requires explicit operator and installation approval, persists restrictions and fences protected admission until re-enabled', () => withApi(async (request, registry) => {
    await delegate(request);
    const registered = await request('/api/operator-management/operators', 'POST', registration);
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { id: string; revision: number };
    const id = await enabledInstallation(request, operator);
    const detailPath = `/api/operator-management/operators/${operator.id}`;
    const installationPath = `/api/operator-management/installations/${id}`;
    const read = async () => await (await request(detailPath)).json() as {
      operator: { revision: number; policy: ManagementPolicy }; installations: Array<ManagementInstallation & { configuration: unknown }>; grants: unknown };
    const legacy = await read();
    expect(legacy.operator.policy.inference).toBeUndefined();
    expect(legacy.installations[0].policy.inference).toBeUndefined();
    // An installation override is a preference, not operator source approval.
    expect((await request(`${installationPath}/configure`, 'POST', {
      revision: legacy.installations[0].revision, policy: { ...registration.policy, inference },
      configuration: {}, piReasoningOverride: 'low',
    })).status).toBe(400);
    expect(await read()).toEqual(legacy);

    const approved = await request(`${detailPath}/capabilities`, 'POST', {
      revision: legacy.operator.revision, capabilities: [], inference,
    });
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ revision: legacy.operator.revision + 1, policy: { inference } });
    const operatorApproved = await read();
    expect(operatorApproved.installations[0]).toMatchObject({ revision: legacy.installations[0].revision + 1, enabled: false });
    expect(operatorApproved.installations[0].policy.inference).toBeUndefined();
    const admission = { installationId: id, activityId: 'management-native-approval', intentDigest: 'a'.repeat(64),
      expectedInstallationRevision: operatorApproved.installations[0].revision,
      expectedOperatorRevision: operatorApproved.operator.revision, expectedControlsRevision: 1, deadline: Date.now() + 60_000 };
    expect(await registry.admitManagement(admission)).toEqual({ ok: false, reason: 'disabled' });
    expect(await registry.getManagementAdmission(admission.activityId)).toBeNull();
    expect(await registry.resolveManagementExecution(id)).toEqual({ ok: false, reason: 'disabled' });
    expect((await request(`${detailPath}/capabilities`, 'POST', {
      revision: legacy.operator.revision, capabilities: [], inference: { ...inference, reasoningLevels: ['high'], defaultReasoningLevel: 'high' },
    })).status).toBe(409);

    const configuration = { unrelated: { keep: ['labels'] } };
    const installed = operatorApproved.installations[0];
    // Reasoning cannot be widened by a second explicit source approval.
    expect((await request(`${installationPath}/configure`, 'POST', {
      revision: installed.revision, policy: { ...registration.policy, inference: { ...inference, reasoningLevels: ['low', 'high'] } }, configuration,
    })).status).toBe(400);
    const saved = await request(`${installationPath}/configure`, 'POST', {
      revision: installed.revision, policy: { ...registration.policy, inference }, configuration, piReasoningOverride: 'low',
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ revision: installed.revision + 1, enabled: false,
      policy: { ...registration.policy, inference }, configuration, piReasoningOverride: 'low' });
    expect((await request(`${installationPath}/enable`, 'POST', { revision: installed.revision, enabled: true })).status).toBe(409);
    expect(await registry.resolveManagementExecution(id)).toEqual({ ok: false, reason: 'disabled' });
    expect((await request(`${installationPath}/enable`, 'POST', { revision: installed.revision + 1, enabled: true })).status).toBe(200);
    const selection = await registry.resolveManagementExecution(id);
    expect(selection).toMatchObject({ ok: true, value: { operator: { policy: { inference } }, installation: {
      policy: { inference }, enabled: true, configurationJson: JSON.stringify(configuration), piReasoningOverride: 'low',
    } } });
    expect(await registry.getManagementConfigurationHistory(id, installed.revision + 1)).toMatchObject({ policy: { inference }, enabled: false });
    const admitted = await registry.admitManagement({ ...admission, expectedInstallationRevision: installed.revision + 2 });
    expect(admitted).toMatchObject({ ok: true, value: { selection: { operator: { policy: { inference } },
      installation: { policy: { inference }, piReasoningOverride: 'low' } } } });
    expect(await registry.getManagementAdmission(admission.activityId)).toEqual(admitted.ok ? admitted.value : null);

    // Omitted inference on an unrelated operator settings save preserves the approved restrictions.
    expect((await request(`${detailPath}/capabilities`, 'POST', {
      revision: operatorApproved.operator.revision, capabilities: [], loggingEnabled: false,
    })).status).toBe(200);
    const after = await read();
    expect(after.operator.policy.inference).toEqual(inference);
    expect(after.installations[0]).toMatchObject({ policy: { inference }, configuration, piReasoningOverride: 'low', enabled: false });
    expect(after.grants).toEqual(legacy.grants);
    const authority = { operatorRevision: after.operator.revision, controlsRevision: 1, expiresAt: Date.now() + 60_000 };
    const beforeInvalid = await read();
    await expect(registry.configureManagementInstallation(id, {
      revision: after.installations[0].revision, policy: { ...registration.policy, inference: { ...inference, defaultReasoningLevel: 'high' } },
      configurationJson: JSON.stringify(configuration),
    }, authority)).rejects.toBeDefined();
    await expect(registry.setManagementCapabilities(operator.id, [], authority, undefined, undefined, undefined, undefined,
      undefined, {}, { ...inference, allowedSources: ['pi-native', 'pi-native'] })).rejects.toBeDefined();
    expect(await read()).toEqual(beforeInvalid);
  }));

  it('legacy managed-only installation omission cannot widen a native-only operator through HTTP or RPC', () => withApi(async (request, registry) => {
    await delegate(request);
    const policy = { ...registration.policy, inference: { ...inference, allowedSources: ['pi-native'] as Array<'pi-native'> } };
    const registered = await request('/api/operator-management/operators', 'POST', { ...registration, policy });
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { id: string; revision: number };
    const id = await enabledInstallation(request, operator, policy);
    const path = `/api/operator-management/operators/${operator.id}`;
    const before = await (await request(path)).json() as { operator: { revision: number }; installations: ManagementInstallation[] };
    const installation = before.installations[0];
    expect((await request(`${path}/installations`, 'POST', {
      revision: before.operator.revision, name: 'legacy-managed', policy: registration.policy,
    })).status).toBe(400);
    expect((await request(`/api/operator-management/installations/${id}/configure`, 'POST', {
      revision: installation.revision, policy: registration.policy, configuration: {},
    })).status).toBe(400);
    const authority = { operatorRevision: before.operator.revision, controlsRevision: 1, expiresAt: Date.now() + 60_000 };
    await expect(registry.createManagementInstallation(operator.id, 'legacy-managed', registration.policy, authority)).rejects.toBeDefined();
    await expect(registry.configureManagementInstallation(id, {
      revision: installation.revision, policy: registration.policy, configurationJson: '{}',
    }, authority)).rejects.toBeDefined();
    expect(await (await request(path)).json()).toEqual(before);
  }));

  it('round-trips canonical inference at registration and rejects malformed HTTP and RPC approvals without mutation', () => withApi(async (request, registry) => {
    await delegate(request);
    const response = await request('/api/operator-management/operators', 'POST', { ...registration, policy: { ...registration.policy, inference } });
    expect(response.status).toBe(201);
    const operator = await response.json() as { id: string; revision: number; policy: ManagementPolicy };
    expect(operator.policy.inference).toEqual(inference);
    const path = `/api/operator-management/operators/${operator.id}`;
    const before = await (await request(path)).json();
    for (const invalid of [
      { ...inference, nativeApproved: true }, { ...inference, allowedSources: ['native'] },
      { ...inference, allowedSources: ['pi-native', 'pi-native'] }, { ...inference, reasoningLevels: ['unrestricted'] },
      { ...inference, defaultRouteId: 'other-route' }, { ...inference, defaultReasoningLevel: 'high' },
    ]) {
      expect((await request(`${path}/capabilities`, 'POST', { revision: operator.revision, capabilities: [], inference: invalid })).status).toBe(400);
      expect((await request(`${path}/installations`, 'POST', { revision: operator.revision, name: 'invalid', policy: { ...registration.policy, inference: invalid } })).status).toBe(400);
    }
    const authority = { operatorRevision: operator.revision, controlsRevision: 1, expiresAt: Date.now() + 60_000 };
    await expect(registry.createManagementInstallation(operator.id, 'invalid', { ...registration.policy,
      inference: { ...inference, routeIds: ['other-route'], defaultRouteId: 'approved-route' } }, authority)).rejects.toBeDefined();
    expect(await (await request(path)).json()).toEqual(before);
  }));
});


describe('REQ-OPERATOR-075/045/068/070: Dispatcher defaults are not configuration grants', () => {
  it('rejects the retired Gateway selection without changing either policy, configuration, revision or enablement', () => withApi(async (request, registry) => {
    vi.stubGlobal('fetch', (await createOperatorGitHubFixture({ repositoryName: 'release-operator', profile: 'dispatcher' })).fetcher);
    await delegate(request);
    const response = await request('/api/operator-management/operators', 'POST', { ...registration, profile: 'dispatcher' });
    expect(response.status).toBe(201);
    const operator = await response.json() as { id: string; revision: number };
    const id = await enabledInstallation(request, operator);
    const read = async () => await (await request(`/api/operator-management/operators/${operator.id}`)).json() as {
      operator: { revision: number }; installations: ManagementInstallation[] };
    const before = await read();
    const revision = before.installations[0].revision;
    const gatewaySelection = { operatorRevision: before.operator.revision, routeId: 'arbitrary', reasoningLevel: 'off' };
    const configure = `/api/operator-management/installations/${id}/configure`;
    expect((await request(configure, 'POST', { revision, policy: registration.policy, configuration: {}, gatewaySelection })).status).toBe(400);
    const authority = { operatorRevision: before.operator.revision, controlsRevision: 1, expiresAt: Date.now() + 60000 };
    const input = { revision, policy: registration.policy, configurationJson: '{}' };
    for (const fence of [{ ...authority, operatorRevision: authority.operatorRevision + 1 },
      { ...authority, controlsRevision: 2 }, { ...authority, expiresAt: Date.now() - 1 }]) {
      expect(await registry.configureManagementInstallation(id, input, fence)).toMatchObject({ ok: false });
    }
    await expect(registry.configureManagementInstallation(id, { ...input, configurationJson: '[]' }, authority)).rejects.toBeDefined();
    actor.email = 'foreign@example.test'; actor.groups = [];
    expect((await request(configure, 'POST', { revision, policy: registration.policy, configuration: {} })).status).toBe(404);
    actor.email = 'manager@example.test'; actor.groups = ['operators'];
    expect(await read()).toEqual(before);
  }));
});
