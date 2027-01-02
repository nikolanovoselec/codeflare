/// <reference types="@cloudflare/vitest-plugin/types" />
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileOperatorPackage } from '../../../scripts/operator-package/compiler.mjs';
import type { Env } from '../../types';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import { storeGithubConnection } from '../../lib/github-token';
import { createMockKV } from '../helpers/mock-kv';
import { createOperatorGitHubFixture } from '../helpers/operator-github-fixture';
import { releaseBriefGitHub, releaseBriefPackage } from './fixtures/release-brief';

// Only the upstream identity and GitHub transports are fixtures. Exercise both HTTP surfaces against one real Registry.
const actor = vi.hoisted(() => ({ email: 'admin@example.test', role: 'admin', revoked: false }));
vi.mock('../../middleware/auth', async importOriginal => ({
  ...await importOriginal<typeof import('../../middleware/auth')>(),
  authMiddleware: async (c: import('hono').Context, next: import('hono').Next) => {
    c.set('user', { authenticated: true, email: actor.email, role: actor.role });
    c.set('bucketName', actor.email);
    await next();
  },
}));
vi.mock('../../lib/access', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/access')>(),
  authenticateRequest: async () => ({ bucketName: actor.email,
    user: { authenticated: true, email: actor.email, role: actor.revoked ? 'user' : actor.role } }),
  requireOperatorHumanContext: async () => ({ accessJwt: 'verified-fixture', routingGroups: [],
    human: { subject: actor.email, email: actor.email, issuer: 'https://access.example.test', groups: [],
      audiences: ['app'], issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 } }),
}));
import { acquirePrivateGithubRelease } from '../../operators/github-release-management';
import { operatorOwnerKey } from '../../operators/browser-activity';
import type { CatalogUpdateCandidate } from '../../operators/catalog-update';
import { OperatorRegistry, type CatalogPublication, type OperatorRegistryResult } from '../../operators/registry';
import worker from '../../index';

afterEach(() => { vi.unstubAllGlobals(); });

const admin = 'admin@example.test', manager = 'manager@example.test', consumer = 'reader@example.test';
const everyone = { mode: 'everyone' as const, users: [], groups: [] };
const nobody = { ...everyone, mode: 'nobody' as const };
const selected = { ...everyone, mode: 'selected' as const, users: [consumer] };
const managers = { users: [manager], groups: [] };
const policy = { capabilities: [], resourceProfileId: null };
const base = '/api/operator-management/operators';
const dropdown = '/api/operator-activities/catalog';
const inventory = '/api/operator-activities/installations';
const person = (email: string) => ({ email, subject: email, issuer: 'https://access.example.test', groups: [],
  audiences: ['app'], issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 });
const reviewer = () => ({ human: person(admin), platformAdmin: true });
const creator = person('creator@example.test');
const as = (email: string) => Object.assign(actor, { email, role: email === admin ? 'admin' : 'user', revoked: false });
function value<T>(result: OperatorRegistryResult<T>) {
  if (!result.ok) throw new Error(`Catalog fixture: ${result.reason}`);
  return result.value;
}

type RequestApi = (path: string, body?: unknown, csrf?: boolean) => Promise<Response>;
async function read<T>(request: RequestApi, path: string, body?: unknown, status = 200) {
  const response = await request(path, body);
  expect(response.status, path).toBe(status);
  return await response.json() as T;
}
type Pin = { id: string; revision: number };
type Listing = { action: 'remove' | 'restore'; revision: number; controlsRevision: number; count: number; fingerprint: string };
type Entry = Pin & { name?: string; displayName?: string; listing?: Listing };
type Release = { id: string; bundleDigest: string; manifestDigest: string; name: string; version?: string; tagName?: string };
type Detail = { operator: Entry; releases: Release[]; catalog: { controlsRevision: number; publications: CatalogPublication[] } };
const detail = (request: RequestApi, id: string) => read<Detail>(request, `${base}/${id}`);
const page = (request: RequestApi, query = '') => read<{ items: Entry[]; cursor: string | null }>(request, base + query);
const browse = (request: RequestApi, query = '') => read<{ items: Array<{ name: string; releaseId: string; revision: number;
  operatorId: string; controlsRevision: number; publicationRevision: number }>; total: number }>(request, dropdown + query);

async function withCatalog(test: (request: RequestApi, registry: OperatorRegistry, reopen: () => void, bindings: Env) => Promise<void>, onboarding = false) {
  const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, ctx) => {
    as(admin);
    const kv = createMockKV();
    const mode = onboarding ? { ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'catalog-test-fixture' }
      : { ENTERPRISE_MODE: 'active' };
    const bindings = { ...mode, ENCRYPTION_KEY: btoa('k'.repeat(32)), KV: kv,
      OPERATOR_ACTIVITY: {}, OPERATOR_REGISTRY: { getByName: (): OperatorRegistry => registry } } as unknown as Env;
    let registry = new OperatorRegistry(ctx, bindings);
    kv._set(`user:${admin}`, { subscriptionTier: 'standard', role: 'admin', onboardingComplete: true });
    const sessions = new Map<string, string>();
    if (onboarding) {
      kv._set(`user:${manager}`, { subscriptionTier: 'standard', role: 'user', onboardingComplete: true });
      for (const [email, sub, ghLogin] of [[admin, '123', 'admin'], [manager, '456', 'manager']] as const) {
        sessions.set(email, await signSessionJWT({ email, sub, ghLogin, aud: SESSION_JWT_AUD }, bindings.OAUTH_JWT_SECRET!));
      }
    }
    const request: RequestApi = (path, body, csrf = true) => worker.fetch(new Request(`https://enterprise.example.test${path}`, {
      method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body), headers: {
        'content-type': 'application/json', ...(onboarding ? { cookie: `codeflare_session=${sessions.get(actor.email) ?? ''}` }
          : { 'cf-access-authenticated-user-email': actor.email }),
        ...(csrf && { 'x-requested-with': 'XMLHttpRequest' }),
      },
    }), bindings, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext);
    const limits = { inference: true, githubRead: true, githubWrite: false, httpHosts: [], portalTools: [], r2: false, automatic: false };
    value(await registry.setManagementControls({ revision: 0, managers, ceiling: { capabilities: ['fetch', 'inference'], resourceProfileIds: [] },
      permissions: { use: everyone, createPrivate: everyone, schedule: nobody, manageShared: { ...managers, mode: 'selected' } },
      capabilityLimits: { curated: limits, private: limits } }, { email: admin, expiresAt: person(admin).expiresAt * 1000 }));
    await test(request, registry, () => { registry = new OperatorRegistry(ctx, bindings); }, bindings);
  });
}

async function githubBuild(offset: 0 | 1 | 2, application = 'release-brief') {
  const input = releaseBriefPackage();
  input.manifest.id = application;
  const sourceCommit = ['a', 'b', 'd'][offset].repeat(40), runId = 701 + offset;
  input.provenance.sourceCommit = input.bundle.sourceCommit = sourceCommit;
  input.provenance.workflow.runId = runId;
  const github = await releaseBriefGitHub((await compileOperatorPackage(input)).files, { sourceCommit, runId, offset });
  vi.stubGlobal('fetch', async (request: Request) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith('/contents/package.json')) return Response.json({ operatorCompiler: {
      repository: 'nikolanovoselec/codeflare', commit: input.provenance.compilerCommit } });
    const response = await github.fetcher(request);
    if (!offset || !path.endsWith('/releases')) return response;
    const [release] = await response.json() as object[];
    return Response.json([{ ...release, published_at: `2026-09-${21 + offset}T12:00:00Z` }]);
  });
  return acquirePrivateGithubRelease(github.repositoryUrl, 'fixture-read-only', creator, new AbortController().signal);
}

async function submission(registry: OperatorRegistry) {
  const candidate = await githubBuild(0);
  const privatePin = value(await registry.installPrivatePackage({ candidate, human: creator, revision: 1, routes: [] }));
  value(await registry.configurePersonalInstallation(privatePin.id, creator, 1, '{"repository":"personal/never-share"}',
    { operatorRevision: 1, controlsRevision: 1, expiresAt: creator.expiresAt * 1000 }));
  const pin = { installationId: privatePin.id, releaseId: privatePin.releaseId!, revision: 2, controlsRevision: 1 };
  const { bundleDigest, manifestDigest } = candidate.release;
  value(await registry.submitPrivateRelease({ ...pin, submissionRevision: 0, description: 'Summarize tagged releases', bundleDigest, manifestDigest }, creator));
  const reviews = async () => (await registry.listSubmissions(null, reviewer()))!.items;
  const [first] = await reviews();
  const approve = async (item = first) => value(await registry.reviewSubmission({ id: item.id, revision: item.revision,
    controlsRevision: item.controlsRevision, bundleDigest: item.bundleDigest, manifestDigest: item.manifestDigest, decision: 'approve' }, reviewer()));
  const proposeUpgrade = async () => {
    const github = await githubBuild(1);
    const command = { ...pin, submissionRevision: 2 };
    const preview = value(await registry.githubSubmission({ ...command, action: 'check' }, creator, github));
    if (!('candidate' in preview) || !preview.candidate) throw new Error('Missing GitHub proposal');
    value(await registry.githubSubmission({ ...command, action: 'submit', fingerprint: preview.candidate.fingerprint,
      description: 'New changelog summary' }, creator, github));
    return (await reviews()).find(item => item.version === 'v2')!;
  };
  return { first, approve, privatePin, proposeUpgrade, id: first.operatorId };
}

async function central(request: RequestApi, profile: 'conductor' | 'dispatcher' = 'dispatcher') {
  const github = await createOperatorGitHubFixture({ profile });
  vi.stubGlobal('fetch', github.fetcher);
  const { id } = await read<Pin>(request, base, { repositoryUrl: 'https://github.com/acme/review-operator',
    githubPat: 'fixture-acquisition-only', profile, managers, invokers: { users: [admin], groups: [] }, policy }, 201);
  const path = `${base}/${id}`;
  let saved: Pin | undefined;
  const install = async (version: number) => {
    github.setReleaseCount(version);
    await read(request, `${path}/releases/refresh`, { revision: (await detail(request, id)).operator.revision });
    const current = await detail(request, id);
    const release = current.releases.find(item => item.tagName === `v${version}`)!;
    const pin = saved ?? await read<Pin>(request, `${path}/installations`, { name: 'Team workflow', policy, revision: current.operator.revision }, 201);
    const installation = `/api/operator-management/installations/${pin.id}`;
    const approved = await read<Pin>(request, `${installation}/promote`, { revision: pin.revision, releaseId: release.id });
    saved = await read<Pin>(request, `${installation}/enable`, { revision: approved.revision, enabled: true });
    return saved;
  };
  return { id, install };
}

const publication = (current: Detail, release: Release, audience: CatalogPublication['audience']) => ({
  revision: current.operator.revision, controlsRevision: current.catalog.controlsRevision, releaseId: release.id,
  publicationRevision: current.catalog.publications.find(item => item.releaseId === release.id)?.revision ?? 0,
  bundleDigest: release.bundleDigest, manifestDigest: release.manifestDigest, audience,
});

async function listing(request: RequestApi, id: string, action: Listing['action'] = 'remove') {
  const item = (await page(request, action === 'restore' ? '?removed=1' : '')).items.find(row => row.id === id);
  expect(item?.listing).toMatchObject({ action, revision: item?.revision, controlsRevision: 1, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
  return item!.listing!;
}

describe('REQ-OPERATOR-234/237/242: recoverable administrator Catalog listings', () => {
  it.each(['dispatcher', 'conductor'] as const)('keeps %s configurations, authority and admissions intact while removing and restoring the listing', profile => withCatalog(async (request, registry, reopen) => {
    const { id, install } = await central(request, profile);
    const path = `${base}/${id}/listing`;
    const disabled = await listing(request, id);
    expect(await read(request, path, disabled)).toEqual({ removed: true, withdrawn: 0 });
    expect(await page(request)).toEqual({ items: [], cursor: null });
    expect(await page(request, `?removed=1&state=disabled&profile=${profile}`)).toMatchObject({ items: [{ id, enabled: false }] });
    expect(await read(request, path, await listing(request, id, 'restore'))).toEqual({ removed: false, withdrawn: 0 });
    expect((await request(path, disabled)).status).toBe(409);
    expect(await detail(request, id)).toMatchObject({ operator: { enabled: false }, installations: [] });
    const enabled = await install(1);
    const before = await detail(request, id);
    const selection = value(await registry.resolveManagementExecution(enabled.id));
    const command = await listing(request, id);
    if (profile === 'dispatcher') {
      await read(request, `${base}/${id}/publication`, publication(before, before.releases[0], everyone));
      expect((await request(path, command)).status).toBe(409);
      expect(await browse(request)).toMatchObject({ total: 1 });
    }
    expect(await read(request, path, await listing(request, id))).toEqual({ removed: true, withdrawn: profile === 'dispatcher' ? 1 : 0 });
    reopen();
    expect(await page(request, '?state=enabled')).toEqual({ items: [], cursor: null });
    expect(await page(request, '?removed=1&query=review&state=enabled')).toMatchObject({ items: [{ id, profile, enabled: true }] });
    const removed = await detail(request, id);
    expect(removed).toMatchObject({ operator: { catalogRemoved: true }, grants: { managers }, installations: [enabled] });
    if (profile === 'dispatcher') expect((await request(`${base}/${id}/publication`, publication(removed, removed.releases[0], everyone))).status).toBe(409);
    expect(await browse(request)).toMatchObject({ total: 0 });
    const admission = { activityId: 'shared-run', installationId: enabled.id, expectedInstallationRevision: enabled.revision,
      expectedOperatorRevision: selection.operator.revision, expectedControlsRevision: 1, intentDigest: 'a'.repeat(64), deadline: Date.now() + 60_000 };
    expect(value(await registry.admitManagement(admission)).selection).toEqual(selection);
    const restore = await listing(request, id, 'restore');
    as(manager);
    const managed = await page(request);
    expect(managed).toMatchObject({ items: [{ id, enabled: true }], cursor: null });
    expect(managed.items[0]).not.toHaveProperty('listing');
    expect((await detail(request, id)).operator).not.toHaveProperty('catalogRemoved');
    expect((await request(`${base}?removed=1`)).status).toBe(404);
    expect((await request(path, restore)).status).toBe(404);
    as(admin);
    expect(await read(request, path, restore)).toEqual({ removed: false, withdrawn: 0 });
    expect(value(await registry.resolveManagementExecution(enabled.id))).toEqual(selection);
    expect(await detail(request, id)).toMatchObject({ operator: before.operator, installations: [enabled],
      catalog: { publications: profile === 'dispatcher' ? [{ audience: nobody, revision: 2 }] : [] } });
    expect(await browse(request)).toMatchObject({ total: 0 });
    expect((await request(path, restore)).status).toBe(409);
    const stale = await listing(request, id);
    as(manager);
    const stopped = await read<Pin>(request, `/api/operator-management/installations/${enabled.id}/enable`, { revision: enabled.revision, enabled: false });
    as(admin);
    expect((await request(path, stale)).status).toBe(409);
    await read(request, path, await listing(request, id));
    await read(request, path, await listing(request, id, 'restore'));
    expect(await detail(request, id)).toMatchObject({ operator: { enabled: false }, installations: [stopped] });
  }));

  it('withdraws every live version on removal, fences new Catalog admissions and retains evidence and copies after restore', () => withCatalog(async (request, registry, reopen) => {
    const { id, first, approve, proposeUpgrade, privatePin } = await submission(registry);
    await approve();
    const path = `${base}/${id}`;
    const initial = await detail(request, id);
    await read(request, `${path}/publication`, publication(initial, initial.releases[0], everyone));
    const second = await proposeUpgrade();
    await approve(second);
    const updated = await detail(request, id);
    await read(request, `${path}/publication`, publication(updated, updated.releases[0], everyone));
    const both = await listing(request, id);
    expect(both.count).toBe(2);
    const current = await detail(request, id);
    await read(request, `${path}/publication`, publication(current, current.releases[0], selected));
    expect((await request(`${path}/listing`, both)).status).toBe(409);
    const owner = await operatorOwnerKey(person(consumer));
    const copy = value(await registry.createPersonalInstallation({ human: person(consumer), operatorId: id, releaseId: first.id,
      revision: current.operator.revision, controlsRevision: 1, publicationRevision: 1 }));
    const configured = value(await registry.resolveManagementConfiguration(copy.id, owner));
    const authority = { controlsRevision: 1, operatorRevision: configured.operator.revision, expiresAt: person(consumer).expiresAt * 1000 };
    const saved = value(await registry.configurePersonalInstallation(copy.id, person(consumer), copy.revision, '{"repository":"my/project"}', authority));
    const enabled = value(await registry.setManagementInstallationEnabled(copy.id, true, saved.revision, authority, owner));
    const admission = { installationId: copy.id, activityId: 'original', expectedInstallationRevision: enabled.revision,
      expectedOperatorRevision: authority.operatorRevision, expectedControlsRevision: 1, intentDigest: 'c'.repeat(64), deadline: Date.now() + 60_000 };
    const receipt = value(await registry.admitManagement(admission, owner));
    const creatorCopy = value(await registry.getManagementInstallation(privatePin.id, privatePin.personalOwnerKey));
    const review = await registry.privateSubmission(privatePin.id, creator);
    expect(review).toMatchObject({ status: 'approved', published: true });
    as(consumer);
    expect(await browse(request)).toMatchObject({ total: 2 });
    as(admin);
    expect(await read(request, `${path}/listing`, await listing(request, id))).toEqual({ removed: true, withdrawn: 2 });
    reopen();
    const removed = await page(request, '?removed=1');
    expect(removed).toMatchObject({ items: [{ id, version: 'v2', publication: { audience: nobody }, listing: { action: 'restore', count: 0 } }] });
    for (const hidden of [creator.email, privatePin.id, copy.id, 'my/project', 'personal/never-share', 'configurationJson', 'privateOwnerKey']) {
      expect(JSON.stringify(removed)).not.toContain(hidden);
    }
    expect(await page(request)).toEqual({ items: [], cursor: null });
    const hidden = await detail(request, id);
    expect(hidden.catalog.publications).toMatchObject([{ releaseId: second.id, audience: nobody, revision: 3 },
      { releaseId: first.id, audience: nobody, revision: 2 }]);
    expect((await request(`${path}/publication`, publication(hidden, hidden.releases[0], everyone))).status).toBe(409);
    expect(value(await registry.getManagementInstallation(privatePin.id, privatePin.personalOwnerKey))).toEqual(creatorCopy);
    expect(await registry.privateSubmission(privatePin.id, creator)).toEqual({ ...review, published: false });
    expect((await registry.listSubmissions(null, reviewer()))!.items).toMatchObject([
      { status: 'approved', catalogRemoved: true }, { status: 'approved', catalogRemoved: true },
    ]);
    as(consumer);
    expect(await browse(request)).toMatchObject({ total: 0 });
    expect((await request(`${dropdown}/${first.id}/activate`, { operatorId: id, revision: current.operator.revision,
      publicationRevision: 1, controlsRevision: 1 })).status).toBe(404);
    expect(await registry.getManagementAdmission('original', owner)).toEqual(receipt);
    expect(await registry.admitManagement({ ...admission, activityId: 'after' }, owner)).toEqual({ ok: false, reason: 'disabled' });
    as(admin);
    await read(request, `${path}/listing`, await listing(request, id, 'restore'));
    expect(await detail(request, id)).toMatchObject({ releases: current.releases, catalog: hidden.catalog });
    for (const item of (await registry.listSubmissions(null, reviewer()))!.items) expect(item).not.toHaveProperty('catalogRemoved');
    expect(value(await registry.getManagementInstallation(copy.id, owner))).toEqual(enabled);
    expect((await registry.resolveManagementExecution(copy.id, owner)).ok).toBe(false);
    expect(await browse(request)).toMatchObject({ total: 0 });
    const restored = await detail(request, id);
    await read(request, `${path}/publication`, publication(restored, restored.releases[0], everyone));
    expect(await browse(request)).toMatchObject({ total: 1, items: [{ releaseId: second.id }] });
  }));

  it('keeps unpublished and withdrawn approvals recoverable and rejects changed version sets in onboarding', () => withCatalog(async (request, registry) => {
    const { id, approve, proposeUpgrade } = await submission(registry);
    await approve();
    const path = `${base}/${id}/listing`;
    const unpublished = await listing(request, id);
    expect(unpublished.count).toBe(0);
    await read(request, path, unpublished);
    const stale = await listing(request, id, 'restore');
    await approve(await proposeUpgrade());
    expect((await request(path, stale)).status).toBe(409);
    expect(await page(request)).toEqual({ items: [], cursor: null });
    expect(await page(request, '?removed=1&query=changelog')).toMatchObject({ items: [{ id, version: 'v2', publication: null }] });
    await read(request, path, await listing(request, id, 'restore'));
    const initial = await detail(request, id);
    expect(initial.catalog.publications).toEqual([]);
    const before = await listing(request, id);
    await read(request, `${base}/${id}/publication`, publication(initial, initial.releases[0], everyone));
    const live = await detail(request, id);
    await read(request, `${base}/${id}/publication`, publication(live, live.releases[0], nobody));
    expect((await request(path, before)).status).toBe(409);
    const withdrawn = await detail(request, id);
    await read(request, path, await listing(request, id));
    expect(await page(request, '?removed=1')).toMatchObject({ items: [{ id, publication: { audience: nobody, revision: 2 } }] });
    await read(request, path, await listing(request, id, 'restore'));
    expect(await detail(request, id)).toEqual(withdrawn);
  }, true));

  it('rechecks listing authority and exact snapshots and filters both inventories before the cursor', () => withCatalog(async (request, registry) => {
    const { id, approve, privatePin, proposeUpgrade } = await submission(registry);
    const first = await central(request);
    const second = await central(request, 'conductor');
    const path = `${base}/${id}/listing`;
    const other = await listing(request, first.id);
    expect((await request(path, other)).status).toBe(404);
    await approve();
    const original = await listing(request, id);
    expect((await request(`${base}/${privatePin.operatorId}/listing`, original)).status).toBe(404);
    expect((await request(path, original, false)).status).toBe(403);
    expect((await registry.setCatalogListing(id, original, { human: { ...person(admin), expiresAt: 1 }, platformAdmin: true })).ok).toBe(false);
    for (const change of [{ action: 'purge' }, { platformAdmin: true }, { count: -1 }, { audience: everyone }]) {
      expect((await request(path, { ...original, ...change })).status).toBe(400);
    }
    for (const change of [{ action: 'restore' }, { revision: 2 }, { controlsRevision: 2 }, { count: 1 }, { fingerprint: other.fingerprint }]) {
      expect((await request(path, { ...original, ...change })).status).toBe(409);
    }
    for (const query of ['removed=0', 'removed=1&removed=1']) expect((await request(`${base}?${query}`)).status).toBe(400);
    as(manager);
    expect((await request(`${base}/${first.id}/listing`, other)).status).toBe(404);
    as(admin); actor.revoked = true;
    expect((await request(path, original)).status).toBe(404);
    expect((await request(`${base}?removed=1`)).status).toBe(404);
    as(admin);
    await approve(await proposeUpgrade());
    expect((await request(path, original)).status).toBe(409);
    await read(request, path, await listing(request, id));
    await read(request, `${base}/${first.id}/listing`, other);
    expect(await page(request, '?limit=1')).toMatchObject({ items: [{ id: second.id }], cursor: null });
    const removed = await page(request, '?removed=1&limit=1');
    expect(removed.cursor).toBe(removed.items[0].id);
    const next = await page(request, `?removed=1&limit=1&cursor=${removed.cursor}`);
    expect(next.cursor).toBeNull();
    expect([...removed.items, ...next.items].map(row => row.id)).toEqual([id, first.id].sort());
    const restore = await listing(request, id, 'restore');
    actor.revoked = true;
    expect((await request(path, restore)).status).toBe(404);
    as(admin);
    const controls = await registry.getManagementControls();
    value(await registry.setManagementControls(controls, { email: admin, expiresAt: person(admin).expiresAt * 1000 }));
    expect((await request(path, restore)).status).toBe(409);
    expect(await page(request, '?removed=1&query=changelog')).toMatchObject({ items: [{ id }] });
  }));
});

describe('REQ-OPERATOR-043/045/067/234/237: administrator Catalog', () => {
  it('pages and searches approved submissions alongside registrations, never private or pending packages or manager-invisible entries', () => withCatalog(async (request, registry) => {
    const { id, approve, privatePin } = await submission(registry);
    const shared = await central(request);
    expect((await page(request)).items.map(item => item.id)).toEqual([shared.id]);
    expect(await page(request, '?query=acme%2Freview-operator')).toMatchObject({ items: [{ id: shared.id, installationCount: 0 }] });
    expect((await request(`${base}/${id}`)).status).toBe(404);
    await approve();
    const first = await page(request, '?profile=dispatcher&limit=1');
    expect(first.items).toHaveLength(1);
    expect(first.cursor).toBe(first.items[0].id);
    const next = await page(request, `?profile=dispatcher&limit=1&cursor=${first.cursor}`);
    expect(next.cursor).toBeNull();
    expect([...first.items, ...next.items].map(item => item.id)).toEqual([id, shared.id].sort());
    for (const term of ['Release BRIEF', 'tagged releases', 'acme/release-brief']) {
      expect(await page(request, `?query=${encodeURIComponent(term)}`)).toMatchObject({ items: [{ id, catalogOnly: true,
        name: 'Release brief', description: 'Summarize tagged releases', version: 'v1', publication: null }], cursor: null });
    }
    expect(await page(request, '?query=personal')).toEqual({ items: [], cursor: null });
    expect(await page(request, '?state=enabled')).toEqual({ items: [], cursor: null });
    expect((await request(`${base}/${privatePin.operatorId}`)).status).toBe(404);
    expect(await browse(request)).toMatchObject({ total: 0 });
    as(manager);
    expect(await page(request, '?limit=1')).toMatchObject({ items: [{ id: shared.id }], cursor: null });
    expect(await page(request, '?query=tagged')).toEqual({ items: [], cursor: null });
    expect((await request(`${base}/${id}`)).status).toBe(404);
  }));

  it('separates authentication, identity, controls and inventory timing without exposing identity or choice data', () => withCatalog(async request => {
    const result = await request(base);
    expect(result.status).toBe(200);
    expect(result.headers.get('server-timing')).toMatch(/^auth;dur=\d+, identity;dur=\d+, controls;dur=\d+, inventory;dur=\d+$/);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect((await request(`${base}?limit=0`)).headers.has('server-timing')).toBe(false);
  }));

  it('groups before pagination and restricts version reads to the matching Operator and administrator', () => withCatalog(async (request, registry) => {
    const { id, first, approve, proposeUpgrade } = await submission(registry);
    await approve();
    const update = await proposeUpgrade();
    const path = '/api/operator-management/submissions';
    const groups = `${path}?view=operators`;
    const history = `${path}?view=history&operatorId=${id}&exclude=${update.id}`;
    const exact = `${path}?view=release&operatorId=${id}&id=${update.id}`;
    const result = await read(request, groups);
    expect(result).toMatchObject({ totals: { all: 1, pending: 1, approved: 1 },
      items: [{ operatorId: id, id: update.id, status: 'pending', version: 'v2', versions: 2, update: true }], cursor: null });
    expect(JSON.stringify(result)).not.toContain('personal/never-share');
    expect(await read(request, `${groups}&filter=approved`)).toMatchObject({ items: [{ id: first.id, status: 'approved' }] });
    expect(await read(request, `${groups}&cursor=${id}`)).toMatchObject({ items: [], cursor: null });
    expect(await read(request, `${groups}&query=unrelated`)).toMatchObject({ items: [], totals: { all: 0 } });
    expect(await read(request, history)).toMatchObject({ items: [{ id: first.id, version: 'v1' }], cursor: null });
    expect(await read(request, exact)).toMatchObject({ items: [{ id: update.id, version: 'v2', bundleDigest: update.bundleDigest }] });
    expect((await request(exact.replace(`operatorId=${id}`, 'operatorId=other'))).status).toBe(404);
    expect((await request(`${groups}&filter=bogus`)).status).toBe(400);
    expect((await request(`${exact}&id=${first.id}`)).status).toBe(400);
    const flat = await read<{ items: { id: string }[] }>(request, path);
    expect(flat.items.map(row => row.id).sort()).toEqual([first.id, update.id].sort());
    as(manager);
    for (const url of [groups, history, exact]) expect((await request(url)).status).toBe(404);
  }));

  it('counts first submissions and updates only for admins and returns feedback only to the creator', () => withCatalog(async (request, registry) => {
    const path = '/api/operator-activities/notifications/counts';
    const { approve, proposeUpgrade } = await submission(registry);
    const empty = { runs: 0, updates: 0, changes: 0 };
    const response = await request(path);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ ...empty, submissions: 1 });
    actor.revoked = true;
    expect(await read(request, path)).toEqual(empty);
    as(manager);
    expect(await read(request, path)).toEqual(empty);
    expect((await request(`${path}?platformAdmin=true`)).status).toBe(400);
    as(admin);
    await approve();
    expect(await read(request, path)).toEqual({ ...empty, submissions: 0 });
    const pending = await proposeUpgrade();
    expect(await read(request, path)).toEqual({ ...empty, submissions: 1 });
    value(await registry.reviewSubmission({ id: pending.id, revision: pending.revision, controlsRevision: pending.controlsRevision,
      bundleDigest: pending.bundleDigest, manifestDigest: pending.manifestDigest, decision: 'changes', feedback: 'Describe the change' }, reviewer()));
    expect(await read(request, path)).toEqual({ ...empty, submissions: 0 });
    as(consumer);
    expect(await read(request, path)).toEqual(empty);
    as(creator.email);
    expect(await read(request, path)).toEqual({ ...empty, changes: 1 });
  }));

  it('counts only eligible published updates for the owner and deduplicates working, unread and failed runs', () => withCatalog(async (request, registry) => {
    const path = '/api/operator-activities/notifications/counts';
    const { approve, proposeUpgrade, first, id } = await submission(registry);
    await approve();
    const initial = await detail(request, id);
    await read(request, `${base}/${id}/publication`, publication(initial, initial.releases[0], everyone));
    as(consumer);
    const [card] = (await browse(request)).items;
    await read(request, `${dropdown}/${first.id}/activate`, { operatorId: id, revision: card.revision,
      publicationRevision: card.publicationRevision, controlsRevision: card.controlsRevision }, 201);
    const second = await proposeUpgrade();
    await approve(second);
    expect(await read(request, path)).toEqual({ updates: 0, changes: 0, runs: 0 });
    as(admin);
    const current = await detail(request, id);
    await read(request, `${base}/${id}/publication`, publication(current, current.releases[0], everyone));
    const owner = await operatorOwnerKey(person(consumer));
    const run = { operatorId: id, executionStatus: 'running' as const, cleanupStatus: 'pending' as const,
      collectionStatus: 'unavailable' as const, attention: false, sessionId: null, source: null, updatedAt: Date.now() };
    for (let n = 0; n < 7; n++) await registry.upsertOwnedActivity(owner, { ...run, activityId: `work-${n}` });
    await registry.upsertOwnedActivity(owner, { ...run, activityId: 'work-1', attention: true, executionStatus: 'failed' });
    await registry.upsertOwnedActivity(owner, { ...run, activityId: 'work-2', executionStatus: 'completed' });
    expect(await read(request, path)).toEqual({ updates: 0, changes: 0, runs: 0, submissions: 0 });
    as(consumer);
    expect(await read(request, path)).toEqual({ updates: 1, changes: 0, runs: 7 });
    await registry.acknowledgeOwnedActivities(owner, 7);
    expect(await read(request, path)).toEqual({ updates: 1, changes: 0, runs: 6 });
  }));

  it('withdraws only the confirmed publication set and preserves registrations and approved history', () => withCatalog(async (request, registry) => {
    const { id, approve, proposeUpgrade, first, privatePin } = await submission(registry);
    await approve();
    const path = `${base}/${id}`;
    const publish = async (version: string) => {
      const current = await detail(request, id);
      await read(request, `${path}/publication`, publication(current, current.releases.find(item => item.id === version)!, everyone));
    };
    const snapshot = async () => (await read<{ items: Array<Entry & { withdrawal?: { count: number; revision: number;
      controlsRevision: number; fingerprint: string } }> }>(request, base)).items.find(item => item.id === id)?.withdrawal;
    await publish(first.id);
    const second = await proposeUpgrade();
    await approve(second);
    const one = await snapshot();
    expect(one).toMatchObject({ count: 1 });
    await publish(second.id);
    const shared = await central(request);
    const two = await snapshot();
    expect(two).toMatchObject({ count: 2 });
    const endpoint = `${path}/withdraw`;
    expect((await request(endpoint, two, false)).status).toBe(403);
    as(manager);
    expect((await request(endpoint, two)).status).toBe(404);
    as(admin);
    expect((await request(`${base}/${privatePin.operatorId}/withdraw`, two)).status).toBe(404);
    for (const stale of [one, { ...two, controlsRevision: 10 }, { ...two, revision: 90 }, { ...two, fingerprint: '0'.repeat(64) }]) {
      expect((await request(endpoint, stale)).status).toBe(409);
    }
    expect(await browse(request)).toMatchObject({ total: 2 });
    const before = await detail(request, id);
    await read(request, `${path}/publication`, publication(before, before.releases[0], selected));
    expect((await request(endpoint, two)).status).toBe(409);
    const confirmed = await snapshot();
    expect(await read(request, endpoint, confirmed)).toEqual({ withdrawn: 2 });
    expect((await request(endpoint, confirmed)).status).toBe(409);
    expect(await snapshot()).toBeUndefined();
    expect(await listing(request, id)).toMatchObject({ action: 'remove', count: 0 });
    expect(await browse(request)).toMatchObject({ total: 0 });
    expect((await detail(request, id)).releases).toEqual(before.releases);
    expect((await detail(request, id)).catalog.publications.map(item => item.audience)).toEqual([nobody, nobody]);
    expect(await detail(request, shared.id)).toMatchObject({ operator: { id: shared.id } });
  }));

  it('lets onboarding administrators inspect and label an approval but not publish to groups', () => withCatalog(async (request, registry) => {
    const { id, approve } = await submission(registry);
    await approve();
    const current = await detail(request, id);
    const path = `${base}/${id}`;
    const audience = { ...selected, groups: [{ issuer: 'https://github.com', id: 'owners' }] };
    expect((await request(`${path}/publication`, publication(current, current.releases[0], audience))).status).toBe(404);
    await read(request, `${path}/publication`, publication(current, current.releases[0], everyone));
    await read(request, `${path}/display-name`, { revision: current.operator.revision, controlsRevision: 1, displayName: 'Daily notes' });
    expect(await page(request, '?query=daily')).toMatchObject({ items: [{ id, displayName: 'Daily notes' }] });
    expect(await browse(request)).toMatchObject({ total: 1, items: [{ name: 'Daily notes' }] });
  }, true));

  it('inspects approved facts and changes or withdraws only the audience, without exposing personal data or unlocking central operations', () => withCatalog(async (request, registry) => {
    const { id, first, approve, privatePin } = await submission(registry);
    await approve();
    const path = `${base}/${id}`;
    const initial = await detail(request, id);
    expect(initial).toMatchObject({ operator: { id, catalogOnly: true }, catalog: { controlsRevision: 1, publications: [] },
      releases: [{ id: first.id, approved: true, version: 'v1', source: 'github-release', repositoryUrl: first.repositoryUrl,
        name: first.name, description: first.description, permissions: first.permissions, destinations: ['api.github.com'],
        setup: ['repository'], manifestDigest: first.manifestDigest, bundleDigest: first.bundleDigest }] });
    const revision = initial.operator.revision;
    for (const [action, input] of Object.entries({ installations: { name: 'unauthorized', policy }, grants: { managers, invokers: managers },
      capabilities: { capabilities: [] }, 'releases/refresh': {}, source: { repositoryUrl: first.repositoryUrl, githubPat: 'fixture' } })) {
      expect((await request(`${path}/${action}`, { revision, ...input })).status, action).toBe(404);
    }
    const publish = publication(initial, initial.releases[0], selected);
    as(manager);
    expect((await request(`${path}/publication`, publish)).status).toBe(404);
    as(admin);
    expect((await request(`${path}/publication`, { ...publish, bundleDigest: 'f'.repeat(64) })).status).toBe(409);
    await read(request, `${path}/publication`, publish);
    expect(await browse(request)).toMatchObject({ total: 0 });
    as(consumer);
    const [card] = (await browse(request)).items;
    expect(card).toMatchObject({ releaseId: first.id, name: first.name });
    expect(JSON.stringify(card)).not.toContain('audience');
    const copy = await read<Pin>(request, `${dropdown}/${first.id}/activate`, { operatorId: id, revision,
      publicationRevision: card.publicationRevision, controlsRevision: card.controlsRevision }, 201);
    as(admin);
    const published = await detail(request, id);
    expect(published.catalog.publications).toMatchObject([{ releaseId: first.id, revision: 1, audience: selected }]);
    expect(await page(request)).toMatchObject({ items: [{ id, publication: { audience: { mode: 'selected' } } }] });
    const visible = JSON.stringify([published, await page(request)]);
    for (const hidden of [privatePin.id, privatePin.operatorId, privatePin.releaseId!, privatePin.personalOwnerKey!, creator.email,
      copy.id, 'personal/never-share', 'configurationJson', 'githubPat', 'personalOwnerKey', 'privateOwnerKey', 'originalReleaseId']) {
      expect(visible).not.toContain(hidden);
    }
    expect((await request(`${inventory}?focus=${copy.id}`)).status).toBe(404);
    await read(request, `${path}/publication`, publication(published, published.releases[0], everyone));
    expect((await request(`${path}/publication`, publish)).status).toBe(409);
    as(manager);
    expect(await browse(request)).toMatchObject({ total: 1, items: [{ releaseId: first.id }] });
    expect(await page(request)).toEqual({ items: [], cursor: null });
    expect((await request(path)).status).toBe(404);
    as(admin);
    const widened = await detail(request, id);
    await read(request, `${path}/publication`, publication(widened, widened.releases[0], nobody));
    expect(await detail(request, id)).toMatchObject({ releases: initial.releases,
      catalog: { publications: [{ releaseId: first.id, revision: 3, audience: nobody }] } });
    expect(await page(request)).toMatchObject({ items: [{ id, publication: { revision: 3, audience: nobody } }] });
    as(consumer);
    expect((await request(`${dropdown}?release=${first.id}`)).status).toBe(404);
  }));
});

const connectAdmin = (bindings: Env) => storeGithubConnection(bindings, admin, { source: 'pat', accessToken: 'fixture-admin-only' });
async function adminRelease(offset: 0 | 1 | 2, fault = '', duringRead?: () => Promise<void>) {
  const github = await githubBuild(offset, fault === 'application' ? 'different-app' : undefined);
  const transport = globalThis.fetch;
  vi.stubGlobal('fetch', async (request: Request) => {
    if (request.headers.get('authorization') !== 'Bearer fixture-admin-only') return new Response(null, { status: 403 });
    const path = new URL(request.url).pathname;
    if (path.endsWith('/zip')) await duringRead?.();
    const response = await transport(request);
    if (fault === 'repository' && path.startsWith('/repos/')) return Response.json({ ...await response.json() as object, id: 418 });
    if (fault === 'workflow' && path.endsWith('/release.yml')) return Response.json({ ...await response.json() as object, id: 10 });
    if (path.endsWith('/releases')) {
      const [release] = await response.json() as object[];
      if (fault === 'mutable') return Response.json([{ ...release, immutable: false }]);
      if (fault === 'retag') return Response.json([{ ...release, id: 999 }]);
      if (fault === 'lower id') return Response.json([{ ...release, id: 12 }]);
      if (fault === 'same time') return Response.json([{ ...release, published_at: '2026-09-21T12:00:00Z' }]);
      return Response.json([release]);
    }
    return response;
  });
  return github.release;
}
const checkUpdate = (releaseId: string) => ({ action: 'check', releaseId, revision: 1, controlsRevision: 1 });
type Update = { candidate: CatalogUpdateCandidate };

describe('REQ-OPERATOR-237/242: administrator GitHub updates', () => {
  it.each(['enterprise', 'onboarding'])('checks and approves from Catalog with only the administrator grant in %s, retaining both earlier audiences', mode => withCatalog(async (request, registry, reopen, bindings) => {
    const { id, first, approve, privatePin, proposeUpgrade } = await submission(registry);
    await approve();
    const path = `${base}/${id}`;
    const initial = await detail(request, id);
    await read(request, `${path}/publication`, publication(initial, initial.releases[0], everyone));
    const second = await proposeUpgrade();
    await approve(second);
    const reviewed = await detail(request, id);
    await read(request, `${path}/publication`, publication(reviewed, reviewed.releases[0], selected));
    const previous = await detail(request, id);
    const original = await registry.privateSubmission(privatePin.id, creator);
    const check = checkUpdate(second.id);
    expect(await page(request)).toMatchObject({ items: [{ id, version: 'v2', updatePin: { releaseId: second.id, controlsRevision: 1 },
      publication: { audience: selected } }] });
    const endpoint = `${path}/catalog-update`;
    await connectAdmin(bindings);
    expect(await read(request, endpoint, check)).toEqual({ candidate: null });
    const latest = await adminRelease(2, 'lower id');
    const preview = await read<Update>(request, endpoint, check);
    expect(preview.candidate).toMatchObject({ version: 'v3', githubReleaseId: 12, applicationId: 'release-brief', repositoryId: 417,
      workflowId: 9, sourceCommit: latest.sourceCommit, publishedAt: latest.publishedAt, bundleDigest: latest.bundleDigest,
      manifestDigest: latest.manifestDigest, permissions: ['GitHub read', 'Inference'], destinations: ['api.github.com'],
      setup: ['repository'], changes: expect.arrayContaining(['Build', 'Version']), fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
    for (const hidden of [privatePin.id, privatePin.operatorId, creator.email, 'fixture-admin-only', 'personal/never-share', 'manifestJson', 'bundleBytes']) {
      expect(JSON.stringify(preview)).not.toContain(hidden);
    }
    expect(await detail(request, id)).toEqual(previous);
    expect((await registry.listSubmissions(null, reviewer()))!.items).toHaveLength(2);
    const { fingerprint, id: releaseId } = preview.candidate;
    const assess = { ...check, action: 'assess', fingerprint };
    const report = await read(request, endpoint, assess);
    expect(report).toMatchObject({ fingerprint, bundleDigest: latest.bundleDigest, sourceCommit: latest.sourceCommit,
      modulesChecked: expect.any(Number), recommendation: expect.stringMatching(/^(hold|review|low-risk)$/) });
    expect(JSON.stringify(report)).not.toContain('manifestJson');
    expect((await request(endpoint, { ...assess, fingerprint: '0'.repeat(64) })).status).toBe(409);
    as(manager);
    expect((await request(endpoint, assess)).status).toBe(404);
    as(admin);
    expect(await detail(request, id)).toEqual(previous);
    expect((await registry.listSubmissions(null, reviewer()))!.items).toHaveLength(2);
    expect(await registry.privateSubmission(privatePin.id, creator)).toEqual(original);
    const decision = { ...check, action: 'approve', fingerprint };
    expect(await read(request, endpoint, decision)).toEqual({ releaseId, fingerprint });
    reopen();
    expect((await request(endpoint, decision)).status).toBe(409);
    const current = await detail(request, id);
    expect(current.releases).toEqual([expect.objectContaining({ id: releaseId, version: 'v3', valid: true,
      bundleDigest: latest.bundleDigest, manifestDigest: latest.manifestDigest }), ...previous.releases]);
    expect(current.catalog).toEqual(previous.catalog);
    expect(await registry.privateSubmission(privatePin.id, creator)).toEqual(original);
    expect((await registry.listSubmissions(null, reviewer()))!.items).toContainEqual(expect.objectContaining({
      id: releaseId, status: 'approved', valid: true, publication: null, catalogUpdate: true }));
    expect(await browse(request)).toMatchObject({ total: 1, items: [{ releaseId: first.id }] });
    expect(await page(request, '?query=v3')).toMatchObject({ items: [{ id, version: 'v3', publication: null }] });
    expect(await read(request, endpoint, checkUpdate(releaseId))).toEqual({ candidate: null });
    await read(request, `${path}/publication`, publication(current, current.releases[0], everyone));
    expect((await browse(request)).items.map(item => item.releaseId).sort()).toEqual([first.id, releaseId].sort());
  }, mode === 'onboarding'));

  it('does not require private creation, use or a working creator review path for Catalog approval', () => withCatalog(async (request, registry, _reopen, bindings) => {
    const { id, first, approve, privatePin } = await submission(registry);
    await approve(); await connectAdmin(bindings);
    value(await registry.changePersonalInstallation(privatePin.id, creator, 1, { revision: 2, expectedName: privatePin.name, confirmed: true }));
    const controls = await registry.getManagementControls();
    value(await registry.setManagementControls({ ...controls, permissions: { ...controls.permissions!, createPrivate: nobody, use: nobody },
      capabilityLimits: { ...controls.capabilityLimits!, private: { ...controls.capabilityLimits!.private, inference: false } } },
    { email: admin, expiresAt: person(admin).expiresAt * 1000 }));
    expect(await registry.privateSubmission(privatePin.id, creator)).toBeNull();
    await adminRelease(1);
    const endpoint = `${base}/${id}/catalog-update`, check = { ...checkUpdate(first.id), controlsRevision: 2 };
    const { candidate } = await read<Update>(request, endpoint, check);
    await read(request, endpoint, { ...check, action: 'approve', fingerprint: candidate.fingerprint });
    expect((await detail(request, id)).releases.map(item => item.id)).toEqual([candidate.id, first.id]);
  }));

  it('does not open a second review when Catalog approves a build after the creator previewed it', () => withCatalog(async (request, registry, _reopen, bindings) => {
    const { id, first, approve, privatePin } = await submission(registry);
    await approve(); await connectAdmin(bindings);
    const github = await githubBuild(1);
    const pin = { installationId: privatePin.id, releaseId: privatePin.releaseId!, revision: 2, controlsRevision: 1, submissionRevision: 2 };
    const preview = value(await registry.githubSubmission({ ...pin, action: 'check' }, creator, github));
    if (!('candidate' in preview) || !preview.candidate) throw new Error('Missing GitHub proposal');
    const endpoint = `${base}/${id}/catalog-update`, check = checkUpdate(first.id);
    const { candidate } = await read<Update>(request, endpoint, check);
    await read(request, endpoint, { ...check, action: 'approve', fingerprint: candidate.fingerprint });
    expect(await registry.githubSubmission({ ...pin, action: 'submit', fingerprint: preview.candidate.fingerprint,
      description: 'Late proposal' }, creator, github)).toEqual({ ok: false, reason: 'revision-conflict' });
    expect((await registry.listSubmissions(null, reviewer()))!.items).toHaveLength(2);
    expect(await registry.privateSubmission(privatePin.id, creator)).toMatchObject({ version: 'v1', status: 'approved' });
  }));

  it('requires current administrator, CSRF, a closed command and the exact approved GitHub definition before acquisition', () => withCatalog(async (request, registry, _reopen, bindings) => {
    const { id, first, approve, privatePin } = await submission(registry);
    const shared = await central(request);
    const endpoint = `${base}/${id}/catalog-update`, check = checkUpdate(first.id);
    expect((await request(endpoint, check)).status).toBe(404);
    await approve();
    await storeGithubConnection(bindings, creator.email, { source: 'pat', accessToken: 'fixture-creator-only' });
    expect(await read(request, endpoint, check, 409)).toMatchObject({ code: 'OPERATOR_GITHUB_READ_REQUIRED' });
    await connectAdmin(bindings);
    const before = await detail(request, id);
    for (const target of [privatePin.operatorId, shared.id]) expect((await request(`${base}/${target}/catalog-update`, check)).status).toBe(404);
    as(manager);
    expect((await request(endpoint, check)).status).toBe(404);
    as(admin); actor.revoked = true;
    expect((await request(endpoint, check)).status).toBe(404);
    as(admin);
    expect((await request(endpoint, check, false)).status).toBe(403);
    for (const change of [{ repositoryUrl: first.repositoryUrl }, { platformAdmin: true }, { action: 'approve' }, { audience: everyone }]) {
      expect((await request(endpoint, { ...check, ...change })).status).toBe(400);
    }
    for (const change of [{ controlsRevision: 2 }, { revision: 2 }, { releaseId: privatePin.releaseId }]) {
      expect(await read(request, endpoint, { ...check, ...change }, 409)).toMatchObject({ code: 'CONFLICT' });
    }
    expect(await detail(request, id)).toEqual(before);
  }));

  it('rejects source substitution, non-newer builds, competing reviews and changed releases without overwriting history', () => withCatalog(async (request, registry, _reopen, bindings) => {
    const { id, first, approve, proposeUpgrade } = await submission(registry);
    await approve(); await connectAdmin(bindings);
    const endpoint = `${base}/${id}/catalog-update`, check = checkUpdate(first.id);
    const before = await detail(request, id);
    for (const fault of ['repository', 'workflow', 'application', 'mutable', 'same time']) {
      await adminRelease(1, fault);
      expect((await request(endpoint, check)).status, fault).toBe(409);
    }
    await adminRelease(1);
    const { candidate } = await read<Update>(request, endpoint, check);
    const decision = { ...check, action: 'approve', fingerprint: candidate.fingerprint };
    expect((await request(endpoint, { ...decision, fingerprint: '0'.repeat(64) })).status).toBe(409);
    await adminRelease(1, 'retag');
    expect((await request(endpoint, decision)).status).toBe(409);
    await adminRelease(2);
    expect((await request(endpoint, decision)).status).toBe(409);
    const pending = await proposeUpgrade();
    await adminRelease(1);
    expect((await request(endpoint, decision)).status).toBe(409);
    expect(await detail(request, id)).toEqual(before);
    expect((await registry.listSubmissions(null, reviewer()))!.items).toContainEqual(pending);
    await approve(pending);
    expect((await request(endpoint, decision)).status).toBe(409);
  }));

  it('fences grant rotation, role revocation, stale labels and curated limits even after GitHub verification', () => withCatalog(async (request, registry, _reopen, bindings) => {
    const { id, first, approve } = await submission(registry);
    await approve(); await connectAdmin(bindings);
    const endpoint = `${base}/${id}/catalog-update`, check = checkUpdate(first.id);
    await adminRelease(1);
    const { candidate } = await read<Update>(request, endpoint, check);
    const decision = { ...check, action: 'approve', fingerprint: candidate.fingerprint };
    await adminRelease(1, '', async () => { actor.revoked = true; });
    expect((await request(endpoint, decision)).status).toBe(404);
    as(admin);
    await adminRelease(1, '', () => connectAdmin(bindings));
    expect((await request(endpoint, decision)).status).toBe(404);
    await adminRelease(1);
    await read(request, `${base}/${id}/display-name`, { revision: 1, controlsRevision: 1, displayName: 'Briefs' });
    expect((await request(endpoint, decision)).status).toBe(409);
    const controls = await registry.getManagementControls();
    const limits = controls.capabilityLimits!;
    value(await registry.setManagementControls({ ...controls, capabilityLimits: { ...limits, curated: { ...limits.curated, inference: false } } },
      { email: admin, expiresAt: person(admin).expiresAt * 1000 }));
    expect((await request(endpoint, { ...check, revision: 2, controlsRevision: 2 })).status).toBe(409);
    expect((await detail(request, id)).releases.map(item => item.id)).toEqual([first.id]);
  }));
});

describe('REQ-OPERATOR-043/045/067/235: Catalog display names', () => {
  it('rejects delegated managers, revoked admins, private targets, stale controls and invalid rename commands without changing the catalog', () => withCatalog(async (request, registry) => {
    const { privatePin, approve, id } = await submission(registry);
    await approve();
    const shared = await central(request);
    const before = await page(request);
    const command = { revision: 1, controlsRevision: 1, displayName: 'Unauthorized label' };
    expect((await request(`${base}/${privatePin.operatorId}/display-name`, command)).status).toBe(404);
    for (const target of [id, shared.id]) {
      const rename = (body: object, csrf = true) => request(`${base}/${target}/display-name`, body, csrf);
      as(manager);
      expect((await rename(command)).status).toBe(404);
      as(admin);
      actor.revoked = true;
      expect((await rename(command)).status).toBe(404);
      as(admin);
      expect((await rename(command, false)).status).toBe(403);
      for (const change of [{ displayName: '   ' }, { displayName: 'x'.repeat(257) }, { audience: everyone }, { platformAdmin: true }]) {
        expect((await rename({ ...command, ...change })).status).toBe(400);
      }
      expect((await rename({ ...command, controlsRevision: 2 })).status).toBe(409);
    }
    expect(await page(request)).toEqual(before);
  }));

  it.each(['central', 'submission'])('renames a %s entry without changing its package, audience or personal names, including after an upgrade', source => withCatalog(async (request, registry, reopen) => {
    const submitted = source === 'submission' ? await submission(registry) : undefined;
    const shared = submitted ? undefined : await central(request);
    if (submitted) await submitted.approve();
    else await shared!.install(1);
    const id = submitted?.id ?? shared!.id;
    const path = `${base}/${id}`;
    const publish = async (version: string) => {
      const current = await detail(request, id);
      const release = current.releases.find(item => (item.version ?? item.tagName) === version)!;
      await read(request, `${path}/publication`, publication(current, release, selected));
      return release;
    };
    const original = await publish('v1');
    as(consumer);
    const [card] = (await browse(request)).items;
    expect(card).toMatchObject({ name: original.name, releaseId: original.id });
    const activate = (item: typeof card, replace?: object) => read<Pin>(request, `${dropdown}/${item.releaseId}/activate`, {
      operatorId: id, revision: item.revision, controlsRevision: item.controlsRevision, publicationRevision: item.publicationRevision, replace,
    }, replace ? 200 : 201);
    const copy = await activate(card);
    const personal = () => read<{ items: Array<{ installationName: string }> }>(request, `${inventory}?focus=${copy.id}`);
    const before = await personal();
    expect(before.items).toMatchObject([{ id: copy.id, origin: 'catalog', installationName: original.name, canManage: false }]);
    as(admin);
    const current = await detail(request, id);
    const command = { revision: current.operator.revision, controlsRevision: current.catalog.controlsRevision, displayName: 'Morning digest' };
    const rename = (body: object) => request(`${path}/display-name`, body);
    expect(await read(request, `${path}/display-name`, command)).toEqual({ revision: command.revision + 1 });
    expect((await rename({ ...command, displayName: 'Stale label' })).status).toBe(409);
    const renamed = await detail(request, id);
    expect(renamed).toEqual({ ...current, operator: { ...current.operator, displayName: command.displayName, revision: command.revision + 1 } });
    expect(await page(request, '?query=MORNING')).toMatchObject({ items: [{ id, displayName: command.displayName }] });
    expect(await browse(request, '?search=morning')).toMatchObject({ total: 0 });
    as(consumer);
    expect(await browse(request, '?search=MORNING')).toMatchObject({ total: 1, items: [{ name: command.displayName, releaseId: original.id }] });
    expect(await browse(request, `?release=${original.id}`)).toMatchObject({ items: [{ name: command.displayName, bundleDigest: original.bundleDigest }] });
    expect(await personal()).toEqual(before);
    as(admin);
    const displayName = 'Team bulletin';
    expect((await rename({ ...command, revision: renamed.operator.revision, displayName })).status).toBe(200);
    expect(await page(request, '?query=morning')).toEqual({ items: [], cursor: null });
    as(consumer);
    expect(await browse(request, '?search=morning')).toEqual({ items: [], total: 0, cursor: null });
    as(admin);
    if (submitted) {
      const proposed = await submitted.proposeUpgrade();
      expect((await detail(request, id)).releases).toEqual(current.releases);
      expect(await page(request, '?query=changelog')).toEqual({ items: [], cursor: null });
      await submitted.approve(proposed);
    } else await shared!.install(2);
    const upgrade = await publish('v2');
    reopen();
    const upgraded = await detail(request, id);
    expect(upgraded.operator).toMatchObject({ id, displayName });
    expect(upgraded.releases.map(item => item.id).sort()).toEqual([original.id, upgrade.id].sort());
    expect(await page(request, '?query=bulletin')).toMatchObject({ items: [{ id, displayName }], cursor: null });
    expect(await page(request, `?query=${encodeURIComponent(upgrade.name)}`)).toMatchObject({ items: [{ id, displayName }] });
    if (submitted) expect(await page(request, '?query=changelog')).toMatchObject({ items: [{ id, displayName }] });
    as(consumer);
    const versions = await browse(request, '?search=BULLETIN');
    expect(versions.items.map(item => item.releaseId).sort()).toEqual(submitted ? [original.id, upgrade.id].sort() : [upgrade.id]);
    expect(versions.items.every(item => item.name === displayName)).toBe(true);
    const next = versions.items.find(item => item.releaseId === upgrade.id)!;
    // REQ-OPERATOR-235: both visible approved submissions qualify. The shared v1 was withdrawn on promotion.
    const updates = await browse(request, '?updates=1');
    if (submitted) expect(updates).toMatchObject({ total: 1, items: [{ name: displayName, releaseId: upgrade.id,
      update: { fromReleaseId: original.id, version: 'v2' }, installed: { id: copy.id, revision: copy.revision } }] });
    else expect(updates).toEqual({ items: [], total: 0, cursor: null });
    expect(await activate(next, { id: copy.id, revision: copy.revision, reviewed: true })).toMatchObject({ id: copy.id, enabled: false });
    expect(await personal()).toMatchObject({ items: [{ id: copy.id, installationName: before.items[0].installationName, version: 'v2' }] });
  }));
});
