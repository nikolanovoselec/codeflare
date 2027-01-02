/// <reference types="@cloudflare/vitest-plugin/types" />
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import type { Env } from '../../types';
import { OperatorRegistry } from '../../operators/registry';
import { acquirePrivateGithubRelease } from '../../operators/github-release-management';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { clearGithubConnection, storeGithubConnection } from '../../lib/github-token';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import { createMockKV } from '../helpers/mock-kv';
import { createOperatorGitHubFixture } from '../helpers/operator-github-fixture';
import { compileOperatorPackage } from '../../../scripts/operator-package/compiler.mjs';
import { invalidBriefPackages, publisherFiles, releaseBriefGitHub, releaseBriefPackage } from './fixtures/release-brief';

vi.mock('../../lib/access', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/access')>(),
  authenticateRequest: async () => ({ user: { email: 'manager@example.test', role: 'admin', authenticated: true }, bucketName: 'manager' }),
  requireOperatorHumanContext: async () => ({ human: { subject: 'manager', email: 'manager@example.test', issuer: 'https://access.example.test',
    audiences: ['audience'], issuedAt: 1, expiresAt: 2_000_000_000 }, accessJwt: 'test-access-jwt', routingGroups: [] }),
  loadEnterpriseRouteConfig: async () => ({ routeCatalog: ['approved'], defaultRoute: 'approved', defaultReasoning: 'off',
    routeReasoningLevels: { approved: ['off'] }, piDefaultSource: 'managed' }),
}));

import worker from '../../index';

afterEach(() => vi.unstubAllGlobals());

const policy = { capabilities: [], resourceProfileId: null };
const registration = { repositoryUrl: 'https://github.com/acme/review-operator', githubPat: 'acquisition-only-pat', profile: 'conductor', realm: 'internal',
  managers: { users: ['manager@example.test'], groups: [] }, invokers: { users: ['manager@example.test'], groups: [] }, policy };

type ManagementRequest = (path: string, method?: string, body?: unknown) => Promise<Response>;
async function withManagementApi(test: (request: ManagementRequest, registry: OperatorRegistry, storage: DurableObjectStorage) => Promise<void>) {
  const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_instance, ctx) => {
    const registry = new OperatorRegistry(ctx, { ENCRYPTION_KEY: btoa('k'.repeat(32)) });
    const request = (path: string, method = 'GET', body?: unknown) => worker.fetch(new Request(
      `https://enterprise.example.test/api/operator-management${path}`, { method, headers: { 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest', 'cf-access-authenticated-user-email': 'manager@example.test' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    { KV: createMockKV(), ENCRYPTION_KEY: btoa('k'.repeat(32)), ENTERPRISE_MODE: 'active', OPERATOR_REGISTRY: { getByName: () => registry } } as unknown as Env,
    { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext);
    await test(request, registry, ctx.storage);
  });
}

describe('private GitHub imports', () => {
  const human = { subject: 'verified', email: 'creator@example.test', issuer: 'https://access.example.test',
    audiences: ['app'], issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
  const token = 'fixture-read-only';
  async function source(fault = '', offset = 0, capabilities?: string[]) {
    const input = releaseBriefPackage();
    if (capabilities) input.manifest.requiredCapabilities = capabilities;
    const sourceCommit = ['a', 'b', 'd'][offset].repeat(40);
    input.bundle.sourceCommit = sourceCommit;
    input.provenance.sourceCommit = sourceCommit;
    const runId = 701 + offset;
    input.provenance.workflow.runId = runId;
    if (fault === 'substitution') input.manifest.id = 'different-operator';
    const compiled = await compileOperatorPackage(input);
    const files = compiled.files;
    if (fault === 'incompatible') files.set('operator-bundle.json', new TextEncoder().encode('{"schemaVersion":1}'));
    const github = await releaseBriefGitHub(files, { sourceCommit, runId, offset });
    const abort = new AbortController();
    const pin = { repository: 'nikolanovoselec/codeflare', commit: fault === 'compiler' ? 'd'.repeat(40) : input.provenance.compilerCommit };
    let discovered = false;
    vi.stubGlobal('fetch', async (request: Request) => {
      const url = new URL(request.url);
      if (request.headers.get('authorization') !== `Bearer ${token}` || fault === 'denied') return new Response('PRIVATE_TEST', { status: 404 });
      if (url.pathname.includes('/contents/')) {
        if (url.searchParams.get('ref') !== input.bundle.sourceCommit) return new Response(null, { status: 404 });
        if (url.pathname.endsWith('/package.json')) return Response.json(fault === 'config' ? {} : { operatorCompiler: pin });
        if (url.pathname.endsWith('/config/codeflare-operator-compiler.json')) return Response.json(pin);
      }
      if (fault === 'wrong source' && url.pathname.startsWith('/repos/')) return Response.json({ id: 8, full_name: 'other/app',
        html_url: 'https://github.com/other/app', default_branch: 'main' });
      const response = await github.fetcher(request);
      if (url.pathname.endsWith('/releases')) {
        const [item] = await response.json() as Array<Record<string, unknown>>;
        if (fault === 'changed' && discovered) item.id = 782;
        if (fault === 'mutable') item.immutable = false;
        if (offset && fault !== 'older') item.published_at = `2026-09-${21 + offset}T12:00:00Z`;
        discovered = true;
        return Response.json([item]);
      }
      if (fault === 'cancel' && url.pathname.endsWith('/zip')) abort.abort();
      return response;
    });
    return { acquire: () => acquirePrivateGithubRelease(github.repositoryUrl, token, human, abort.signal), compiled };
  }
  it.each(['denied', 'wrong source', 'compiler', 'mutable', 'changed', 'incompatible', 'cancel'])(
    'REQ-OPERATOR-044: refuses a %s private GitHub release without disclosing acquisition data or trying an older release', async fault => {
      const { acquire } = await source(fault);
      await expect(acquire()).rejects.toThrow('GitHub release could not be verified');
    });
  async function privateApi(state: DurableObjectState, deployment: string) {
    const mode = deployment === 'enterprise' ? { ENTERPRISE_MODE: 'active' }
      : { ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'test-only' };
    const registry = new OperatorRegistry(state, mode as Env);
    const allowed = { mode: 'everyone' as const, users: [], groups: [] };
    const nobody = { ...allowed, mode: 'nobody' as const };
    const limits = { inference: true, githubRead: true, githubWrite: false, httpHosts: [], portalTools: [], r2: false, automatic: false };
    const controls = { revision: 0, managers: nobody, ceiling: { capabilities: ['fetch', 'inference'], resourceProfileIds: [] },
      permissions: { use: allowed, createPrivate: allowed, schedule: nobody, manageShared: nobody }, capabilityLimits: { private: limits, curated: limits } };
    const actor = { email: human.email, expiresAt: human.expiresAt * 1000 };
    await registry.setManagementControls(controls, actor);
    const email = 'manager@example.test';
    const kv = createMockKV();
    const bindings = { ...mode, KV: kv, ENCRYPTION_KEY: btoa('k'.repeat(32)),
      OPERATOR_REGISTRY: { getByName: () => registry }, OPERATOR_ACTIVITY: {} } as unknown as Env;
    const headers = new Headers({ 'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' });
    if (deployment === 'onboarding') {
      kv._set(`user:${email}`, { role: 'user', subscriptionTier: 'standard', onboardingComplete: true });
      const session = await signSessionJWT({ email, sub: '17', ghLogin: 'manager', aud: SESSION_JWT_AUD }, bindings.OAUTH_JWT_SECRET!);
      headers.set('cookie', `codeflare_session=${session}`);
    } else headers.set('cf-access-authenticated-user-email', email);
    await storeGithubConnection(bindings, 'manager', { source: 'pat', accessToken: token });
    const request = (path: string, body?: unknown) => worker.fetch(new Request(`https://enterprise.example.test/api/operator-activities${path}`,
      { method: body ? 'POST' : 'GET', headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    bindings, { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext);
    return { registry, allowed, nobody, controls, actor, request, bindings };
  }
  it.each(['enterprise', 'onboarding'])('REQ-OPERATOR-233/236: reimporting a named GitHub follow-up keeps its existing review (%s)', async deployment => {
    const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
    await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => {
      const { registry, request } = await privateApi(state, deployment);
      const admin = { platformAdmin: true, human };
      const input = { repositoryUrl: 'https://github.com/acme/release-brief', installationName: '  My releases  ' };
      await source();
      const install = async () => {
        const response = await request('/packages/github', input);
        expect(response.status).toBe(201);
        const saved = await response.json() as { id: string; name: string };
        expect(saved.name).toBe('My releases');
        return `/installations/${saved.id}`;
      };
      const copy = await install();
      const path = `${copy}/submission`;
      const { releaseId, bundleDigest, manifestDigest } = await (await request(path)).json() as {
        releaseId: string; bundleDigest: string; manifestDigest: string };
      const pin = { revision: 1, controlsRevision: 1, releaseId };
      expect((await request(path, { ...pin, submissionRevision: 0, bundleDigest, manifestDigest, description: 'Report releases' })).status).toBe(201);
      const original = (await registry.listSubmissions(null, admin))!.items[0];
      expect((await registry.reviewSubmission({ id: original.id, revision: 1, controlsRevision: 1,
        bundleDigest, manifestDigest, decision: 'approve' }, admin)).ok).toBe(true);
      await source('', 1);
      const check = { ...pin, submissionRevision: 2, action: 'check' };
      const { candidate } = await (await request(`${path}/github`, check)).json() as { candidate: { fingerprint: string } };
      expect((await request(`${path}/github`, { ...check, action: 'submit', fingerprint: candidate.fingerprint,
        description: 'Report recent releases' })).status).toBe(201);
      const pending = await (await request(path)).json();
      expect(pending).toMatchObject({ name: 'Release brief', version: 'v2', status: 'pending' });
      expect((await request(`${copy}/remove`, { revision: 1, expectedName: 'My releases', confirmed: true })).status).toBe(200);
      const fresh = await install();
      expect(fresh).not.toBe(copy);
      expect(await (await request(`${fresh}/submission`)).json()).toEqual(pending);
      expect(await (await request('/installations')).json()).toMatchObject({ items: [{ origin: 'private', enabled: false,
        version: 'v2', name: 'Release brief', installationName: 'My releases', submissionStatus: 'pending' }] });
      expect((await registry.listSubmissions(null, admin))!.items).toHaveLength(2);
    });
  });
  it.each(['enterprise', 'onboarding'])('REQ-OPERATOR-236: preserves restricted proposal feedback and accepts a compliant replacement after changes (%s)', async deployment => {
    const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
    await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => {
      const { registry, controls, actor, request, bindings } = await privateApi(state, deployment);
      const admin = { platformAdmin: true, human };
      await source('', 0, ['fetch']);
      const { id } = await (await request('/packages/github', { repositoryUrl: 'https://github.com/acme/release-brief' })).json() as { id: string };
      const path = `/installations/${id}/submission`, github = `${path}/github`;
      const status = async () => await (await request(path)).json() as { releaseId: string; bundleDigest: string; manifestDigest: string };
      const draft = await status();
      const pin = { revision: 1, controlsRevision: 1, releaseId: draft.releaseId };
      const original = { ...pin, submissionRevision: 0, bundleDigest: draft.bundleDigest, manifestDigest: draft.manifestDigest, description: 'List releases' };
      await clearGithubConnection(bindings, 'manager');
      expect((await request(path, original)).status).toBe(201);
      const changes = async (version: string, feedback: string) => {
        const review = (await registry.listSubmissions(null, admin))!.items.find(item => item.version === version)!;
        expect((await registry.reviewSubmission({ id: review.id, revision: review.revision, controlsRevision: review.controlsRevision,
          bundleDigest: review.bundleDigest, manifestDigest: review.manifestDigest, decision: 'changes', feedback }, admin)).ok).toBe(true);
      };
      await changes('v1', 'Explain the report');
      expect((await request(path, { ...original, submissionRevision: 2, description: 'List release tags' })).status).toBe(201);
      await changes('v1', 'Include summaries');
      await storeGithubConnection(bindings, 'manager', { source: 'pat', accessToken: token });
      const propose = async (releaseId: string, controlsRevision: number, submissionRevision: number, version: string) => {
        const current = { ...pin, releaseId, controlsRevision, submissionRevision };
        const { candidate } = await (await request(github, { ...current, action: 'check' })).json() as { candidate: { fingerprint: string } };
        expect(candidate).toMatchObject({ version });
        expect((await request(github, { ...current, action: 'submit', fingerprint: candidate.fingerprint, description: 'Updated report' })).status).toBe(201);
        expect(await status()).toMatchObject({ version, status: 'pending', published: false });
      };
      await source('', 1);
      await propose(draft.releaseId, 1, 4, 'v2');
      await changes('v2', 'Remove inference');
      const previous = await status();
      const limits = { ...controls.capabilityLimits, private: { ...controls.capabilityLimits.private, inference: false } };
      expect((await registry.setManagementControls({ ...controls, revision: 1, capabilityLimits: limits }, actor)).ok).toBe(true);
      const restricted = await status();
      expect(restricted).toMatchObject({ releaseId: previous.releaseId, status: 'changes', feedback: 'Remove inference', valid: false, submissionRevision: 2 });
      expect((await request(path, { ...pin, releaseId: previous.releaseId, bundleDigest: previous.bundleDigest,
        manifestDigest: previous.manifestDigest, controlsRevision: 2, submissionRevision: 2, description: 'Still requires inference' })).status).toBe(409);
      expect(await status()).toEqual(restricted);
      await source('', 2, ['fetch']);
      await propose(previous.releaseId, 2, 2, 'v3');
      const reviews = (await registry.listSubmissions(null, admin))!.items;
      expect(reviews.find(item => item.version === 'v2')).toMatchObject({ status: 'changes', feedback: 'Remove inference' });
      expect(reviews.find(item => item.version === 'v3')).toMatchObject({ status: 'pending', permissions: ['GitHub read'] });
      expect(await (await request('/installations')).json()).toMatchObject({ items: [{ id, version: 'v1', revision: 1 }] });
    });
  });
  it.each(['enterprise', 'onboarding'])('REQ-OPERATOR-236: verifies and reviews a newer GitHub version without moving either pin (%s)', async deployment => {
    const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
    await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => {
      const { registry, allowed, nobody, controls, actor, request, bindings } = await privateApi(state, deployment);
      const admin = { platformAdmin: true, human };
      const first = await source();
      const repositoryUrl = 'https://github.com/acme/release-brief';
      const { id } = await (await request('/packages/github', { repositoryUrl })).json() as { id: string };
      const path = `/installations/${id}/submission`, github = `${path}/github`;
      type Status = { releaseId: string; bundleDigest: string; manifestDigest: string; submissionRevision: number };
      const status = async () => await (await request(path)).json() as Status;
      const { releaseId, bundleDigest, manifestDigest } = await status();
      const pin = { revision: 1, controlsRevision: 1, releaseId };
      const check = { ...pin, submissionRevision: 2, action: 'check' };
      expect((await request(github, check)).ok).toBe(false);
      expect((await request(path, { ...pin, bundleDigest, manifestDigest, submissionRevision: 0, description: 'Report releases' })).status).toBe(201);
      const reviews = async () => (await registry.listSubmissions(null, admin))!.items;
      const original = (await reviews())[0];
      const approve = { id: original.id, revision: 1, controlsRevision: 1, bundleDigest, manifestDigest, decision: 'approve' as const };
      expect((await registry.reviewSubmission(approve, admin)).ok).toBe(true);
      const publish = { releaseId: original.id, revision: 1, publicationRevision: 0, controlsRevision: 1, audience: allowed, bundleDigest, manifestDigest };
      expect((await registry.setCatalogPublication(original.operatorId, publish, admin)).ok).toBe(true);
      const browse = async () => (await registry.listPublishedReleases({ human, search: '', cursor: null, release: null }))!.items;
      const installed = await registry.createPersonalInstallation({ ...(await browse())[0], human });
      if (!installed.ok) throw new Error('Expected original Catalog installation');
      const catalogBefore = await browse();
      const ownerBefore = await (await request('/installations')).json();
      const originalReview = await reviews();
      expect(await (await request(github, check)).json()).toEqual({ candidate: null });
      const other = { ...human, subject: 'other', email: 'other@example.test' };
      const foreign = await registry.installPrivatePackage({ candidate: await first.acquire(), human: other, revision: 1, routes: [] });
      if (!foreign.ok) throw new Error('Expected separate private owner');
      expect((await request(`/installations/${foreign.value.id}/submission/github`, check)).status).toBe(404);
      for (const fault of ['mutable', 'compiler', 'substitution', 'older']) {
        await source(fault, 1);
        expect((await request(github, check)).status).toBe(409);
      }
      const next = await source('', 1);
      expect((await request(github, { ...check, repositoryUrl })).status).toBe(400);
      const preview = await (await request(github, check)).json() as { candidate: { fingerprint: string } };
      expect(preview.candidate).toMatchObject({ version: 'v2', repositoryUrl, permissions: ['GitHub read', 'Inference'],
        fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/), bundleDigest: next.compiled.bundleDigest });
      expect(JSON.stringify(preview)).not.toContain(token);
      const confirm = { ...check, action: 'submit', fingerprint: preview.candidate.fingerprint, description: 'Report newer releases' };
      for (const stale of [{ revision: 2 }, { controlsRevision: 2 }, { submissionRevision: 1 }, { fingerprint: '0'.repeat(64) }]) {
        expect((await request(github, { ...confirm, ...stale })).status).toBe(409);
      }
      const verifiedSource = globalThis.fetch;
      await source('', 2);
      expect((await request(github, confirm)).status).toBe(409);
      expect(await reviews()).toEqual(originalReview);
      vi.stubGlobal('fetch', verifiedSource);
      expect((await request(github, confirm)).status).toBe(201);
      expect((await request(github, confirm)).ok).toBe(false);
      const pending = await status();
      expect(pending).toMatchObject({ status: 'pending', version: 'v2', submissionRevision: 1, published: false });
      expect((await request(github, { ...check, releaseId: pending.releaseId, submissionRevision: 1 })).status).toBe(409);
      const items = await reviews();
      expect(items).toHaveLength(2);
      expect(items).toContainEqual(originalReview[0]);
      const proposed = items.find(item => item.version === 'v2')!;
      expect(proposed).toMatchObject({ operatorId: original.operatorId, status: 'pending', valid: true, publication: null,
        changes: expect.arrayContaining(['Version', 'Build']), description: confirm.description });
      expect(await browse()).toEqual(catalogBefore);
      const version = { id: proposed.id, bundleDigest: proposed.bundleDigest, manifestDigest: proposed.manifestDigest };
      expect((await registry.reviewSubmission({ ...approve, ...version, decision: 'changes', feedback: 'Explain the report' }, admin)).ok).toBe(true);
      const feedback = await status();
      expect(feedback).toMatchObject({ version: 'v2', status: 'changes', feedback: 'Explain the report', submissionRevision: 2 });
      const correction = { ...pin, releaseId: pending.releaseId, bundleDigest: pending.bundleDigest,
        manifestDigest: pending.manifestDigest, submissionRevision: 2, description: 'List release tags' };
      await clearGithubConnection(bindings, 'manager');
      expect((await request(path, correction)).status).toBe(409);
      expect(await status()).toEqual(feedback);
      await storeGithubConnection(bindings, 'manager', { source: 'pat', accessToken: token });
      // GitHub can revoke a credential without Codeflare receiving a disconnect.
      vi.stubGlobal('fetch', async () => new Response('PRIVATE_TEST', { status: 401 }));
      const denied = await request(path, correction);
      expect(denied.status).toBe(409);
      expect(await denied.text()).not.toContain('PRIVATE_TEST');
      expect(await status()).toEqual(feedback);
      const repository = { id: 417, full_name: 'acme/release-brief', html_url: repositoryUrl, default_branch: 'main' };
      vi.stubGlobal('fetch', async () => Response.json({ ...repository, id: 418 }));
      expect((await request(path, correction)).status).toBe(409);
      expect(await status()).toEqual(feedback);
      vi.stubGlobal('fetch', async () => {
        await clearGithubConnection(bindings, 'manager');
        return Response.json(repository);
      });
      expect((await request(path, correction)).status).toBe(409);
      expect(await status()).toEqual(feedback);
      await storeGithubConnection(bindings, 'manager', { source: 'pat', accessToken: token });
      // Reconnecting with the same PAT replaces the grant while the original read is in flight.
      vi.stubGlobal('fetch', async () => {
        await storeGithubConnection(bindings, 'manager', { source: 'pat', accessToken: token });
        return Response.json(repository);
      });
      expect((await request(path, correction)).status).toBe(404);
      expect(await status()).toEqual(feedback);
      // Repository access is enough: release discovery and downloads are unavailable.
      vi.stubGlobal('fetch', async (read: Request) => read.method === 'GET' && read.url === 'https://api.github.com/repos/acme/release-brief'
        && read.headers.get('authorization') === `Bearer ${token}` ? Response.json(repository) : new Response(null, { status: 403 }));
      expect((await request(path, correction)).status).toBe(201);
      expect(await status()).toMatchObject({ version: 'v2', releaseId: pending.releaseId, status: 'pending', submissionRevision: 3 });
      vi.stubGlobal('fetch', verifiedSource);
      expect((await registry.reviewSubmission({ ...approve, ...version, revision: 3 }, admin)).ok).toBe(true);
      expect(await browse()).toEqual(catalogBefore);
      expect((await registry.setCatalogPublication(original.operatorId, { ...publish, releaseId: proposed.id,
        bundleDigest: proposed.bundleDigest, manifestDigest: proposed.manifestDigest }, admin)).ok).toBe(true);
      expect(await browse()).toHaveLength(2);
      expect(await status()).toMatchObject({ published: true, version: 'v2', status: 'approved' });
      expect(await (await request('/installations')).json()).toEqual(ownerBefore);
      expect(await registry.resolveManagementConfiguration(installed.value.id, await operatorOwnerKey(human)))
        .toMatchObject({ ok: true, value: { installation: installed.value, release: { tagName: 'v1' } } });
      const latest = { ...check, releaseId: pending.releaseId, submissionRevision: 4 };
      expect(await (await request(github, latest)).json()).toEqual({ candidate: null });
      await source('', 2);
      const third = await (await request(github, latest)).json() as typeof preview;
      expect(third.candidate).toMatchObject({ version: 'v3' });
      const limits = { ...controls.capabilityLimits, curated: { ...controls.capabilityLimits.curated, inference: false } };
      await registry.setManagementControls({ ...controls, revision: 1, capabilityLimits: limits }, actor);
      expect((await request(github, { ...latest, controlsRevision: 2 })).status).toBe(409);
      expect(await reviews()).toHaveLength(2);
      await registry.setManagementControls({ ...controls, revision: 2, permissions: { ...controls.permissions, createPrivate: nobody } }, actor);
      expect((await request(github, { ...latest, controlsRevision: 3 })).status).toBe(404);
    });
  });
  it.each([['package', 'enterprise'], ['config', 'enterprise'], ['package', 'onboarding'], ['config', 'onboarding']])(
    'REQ-OPERATOR-046: a verified %s compiler pin creates only the owner’s disabled immutable copy (%s)', async (kind, deployment) => {
    const { acquire, compiled } = await source(kind);
    const candidate = await acquire();
    expect(JSON.stringify(candidate)).not.toContain(token);
    expect(candidate).toMatchObject({ origin: 'github-release', repositoryUrl: 'https://github.com/acme/release-brief',
      release: { bundleDigest: compiled.bundleDigest, manifestDigest: compiled.manifestDigest, githubReleaseId: 81,
        repositoryId: 417, tagName: 'v1', provenance: { compilerCommit: 'c'.repeat(40), workflowId: 9 } } });
    const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
    await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => {
      const { registry, nobody, controls, actor, request } = await privateApi(state, deployment);
      const install = (owner = human) => registry.installPrivatePackage({ human: owner, revision: 1, candidate, routes: [] });
      const first = await install();
      if (!first.ok) throw new Error('Expected GitHub installation');
      expect(first.value).toMatchObject({ revision: 1, enabled: false, configurationJson: '{}', personalOwnerKey: await operatorOwnerKey(human) });
      expect(await install()).toEqual({ ok: false, reason: 'already-exists' });
      const other = { ...human, subject: 'other', email: 'other@example.test' };
      const second = await install(other);
      if (!second.ok) throw new Error('Expected separate owner');
      expect(first.value.operatorId).not.toBe(second.value.operatorId);
      expect((await registry.getManagementAcquisition(first.value.operatorId)).ok).toBe(false);
      expect((await registry.getManagementOperator(first.value.operatorId)).ok).toBe(false);
      expect((await registry.resolveManagementConfiguration(first.value.id, await operatorOwnerKey(other))).ok).toBe(false);
      const imported = await request('/packages/github', { repositoryUrl: candidate.repositoryUrl });
      expect(imported.status).toBe(201);
      expect(await imported.json()).toEqual({ id: expect.any(String), repositoryUrl: candidate.repositoryUrl, name: 'Release brief',
        version: 'v1', trust: 'github-release', requestedCapabilities: ['fetch', 'inference'] });
      const page = await (await request('/installations')).json();
      expect(page).toMatchObject({ canImportGithub: true, items: [{ trust: 'github-release', repositoryUrl: candidate.repositoryUrl,
        version: 'v1', enabled: false, approved: true, canInvoke: true, canManage: false, canActivateAutomaticRuns: false }] });
      expect(JSON.stringify(page)).not.toContain(token);
      const { items } = page as { items: { id: string }[] };
      const path = `/installations/${items[0].id}/submission`;
      const draft = await (await request(path)).json() as { releaseId: string; bundleDigest: string; manifestDigest: string };
      expect(draft).toMatchObject({ source: 'github-release', repositoryUrl: candidate.repositoryUrl, status: 'draft', version: 'v1' });
      const command = { releaseId: draft.releaseId, bundleDigest: draft.bundleDigest, manifestDigest: draft.manifestDigest,
        revision: 1, controlsRevision: 1, submissionRevision: 0, description: 'Report the newest release.' };
      expect((await request(`/installations/${first.value.id}/submission`)).status).toBe(404);
      expect((await request(path, { ...command, owner: 'forged' })).status).toBe(400);
      expect((await request(path, command)).status).toBe(201);
      const pending = await (await request(path)).json();
      expect(pending).toMatchObject({ status: 'pending', submissionRevision: 1 });
      expect(JSON.stringify(pending)).not.toContain(token);
      const reviewer = { human, platformAdmin: true };
      const review = (await registry.listSubmissions(null, reviewer))!.items[0];
      expect(review).toMatchObject({ version: 'v1', repositoryUrl: candidate.repositoryUrl, source: 'github-release', valid: true });
      expect(JSON.stringify(review)).not.toContain(token);
      const decision = { id: review.id, revision: 1, controlsRevision: 1, bundleDigest: draft.bundleDigest,
        manifestDigest: draft.manifestDigest, decision: 'approve' as const };
      state.storage.sql.exec(`UPDATE operator_releases SET data=json_set(data,'$.tagName','v2') WHERE id=?`, draft.releaseId);
      expect((await registry.reviewSubmission(decision, reviewer)).ok).toBe(false);
      expect((await registry.listSubmissions(null, reviewer))!.items[0].valid).toBe(false);
      expect(await registry.resolveManagementConfiguration(first.value.id, await operatorOwnerKey(human))).toMatchObject({ ok: true,
        value: { operator: { source: { kind: 'github-release', credentialConfigured: false }, invokers: { users: [human.email] } },
          release: { bundleDigest: compiled.bundleDigest, tagName: 'v1', approved: true } } });
      await registry.setManagementControls({ ...controls, revision: 1, permissions: { ...controls.permissions, createPrivate: nobody } }, actor);
      expect((await install({ ...human, subject: 'new' })).ok).toBe(false);
    });
  });
});

describe('application-only Dispatcher releases', () => {
  const briefPolicy = { ...policy, capabilities: ['fetch', 'inference'] };
  async function discover(request: ManagementRequest, files: ReadonlyMap<string, Uint8Array>, profile = 'dispatcher') {
    const github = await releaseBriefGitHub(files);
    vi.stubGlobal('fetch', github.fetcher);
    expect((await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: briefPolicy.capabilities, resourceProfileIds: [] } })).status).toBe(200);
    const registered = await request('/operators', 'POST', { ...registration, repositoryUrl: github.repositoryUrl,
      profile, policy: briefPolicy });
    expect(registered.status).toBe(201);
    const { operatorId, revision } = await registered.json() as { operatorId: string; revision: number };
    const path = `/operators/${operatorId}`;
    const refreshed = await request(`${path}/releases/refresh`, 'POST', { revision });
    const detail = await request(path);
    expect(detail.status).toBe(200);
    const state = await detail.json() as { operator: { revision: number }; releases: { id: string; bundleDigest: string; manifestDigest: string }[]; installations: unknown[] };
    return { github, path, refreshed, state };
  }

  it('REQ-OPERATOR-044: acquires the exact compiled release brief from the immutable release and Actions archive', () =>
    withManagementApi(async (request, registry) => {
      const input = releaseBriefPackage();
      const compiled = await compileOperatorPackage(input);
      const { refreshed, state, github } = await discover(request, compiled.files);
      expect(refreshed.status).toBe(200);
      expect(state).toMatchObject({ installations: [], releases: [{ approved: false, application: input.manifest.application,
        sourceCommit: input.bundle.sourceCommit, manifestDigest: compiled.manifestDigest, bundleDigest: compiled.bundleDigest,
        requestedCapabilities: input.manifest.requiredCapabilities, provenance: { compilerCommit: input.provenance.compilerCommit,
          artifactDigest: github.artifactDigest, runId: input.provenance.workflow.runId } }] });
      expect(await registry.getManagementBundle(compiled.bundleDigest)).toEqual(compiled.files.get('operator-bundle.json'));
    }));

  it.each(invalidBriefPackages)('REQ-OPERATOR-030/044: refuses release-brief acquisition with $fault', ({ input }) =>
    withManagementApi(async request => {
      const { refreshed, state } = await discover(request, publisherFiles(input), input.manifest.profile);
      // Package validation errors and GitHub identity mismatches have different public error classes.
      expect([400, 503]).toContain(refreshed.status);
      expect(await refreshed.text()).not.toContain(registration.githubPat);
      expect(state).toMatchObject({ releases: [], installations: [] });
    }));

  it('REQ-OPERATOR-045/046/225: pins the release brief disabled and enables without an installation Worker or timer', () =>
    withManagementApi(async (request, registry, storage) => {
      const input = releaseBriefPackage();
      const { github, path, refreshed, state } = await discover(request, publisherFiles(input));
      expect(refreshed.status).toBe(200);
      const { id: releaseId, bundleDigest } = state.releases[0];
      const configuration = { repository: 'acme/widget', automatic: true, every: 900 };
      const created = await request(`${path}/installations`, 'POST', { name: 'Release brief', revision: state.operator.revision,
        policy: { ...policy, capabilities: ['fetch'] }, configuration });
      expect(created.status).toBe(201);
      const initial = await created.json() as { id: string; revision: number };
      expect(initial).toMatchObject({ enabled: false, releaseId: null });
      const install = `/installations/${initial.id}`;
      // A package declaration cannot grant the missing inference permission.
      expect((await request(`${install}/promote`, 'POST', { revision: initial.revision, releaseId })).status).toBe(400);
      const saved = await request(`${install}/configure`, 'POST', { revision: initial.revision, policy: briefPolicy, configuration });
      expect(saved.status).toBe(200);
      const configured = await saved.json() as { revision: number };
      expect(configured).toMatchObject({ enabled: false, releaseId: null, configuration });
      expect(await storage.getAlarm()).toBeNull();
      const promoted = await request(`${install}/promote`, 'POST', { revision: configured.revision, releaseId });
      expect(promoted.status).toBe(200);
      const pinned = await promoted.json() as { revision: number };
      expect(pinned).toMatchObject({ enabled: false, releaseId, configuration });
      expect(await registry.resolveManagementExecution(initial.id)).toMatchObject({ ok: false, reason: 'disabled' });
      // A manager with all the old connection fields cannot reattach an installed Worker.
      const legacy = await request(`${install}/dispatcher-connection`, 'POST', { revision: pinned.revision, releaseId,
        connectionSecret: 'PRIVATE_retired_connection', workerName: 'installed-dispatcher',
        workerVersionId: '11111111-2222-4333-8444-555555555555', sourceCommit: input.bundle.sourceCommit,
        compilerCommit: input.provenance.compilerCommit, manifestDigest: state.releases[0].manifestDigest, bundleDigest });
      expect(legacy.status).toBe(404);
      expect(await legacy.text()).not.toContain('PRIVATE_retired_connection');
      const enable = () => request(`${install}/enable`, 'POST', { revision: pinned.revision, enabled: true });
      const substituted = new TextEncoder().encode(JSON.stringify({ ...input.bundle, sourceCommit: 'b'.repeat(40) }));
      const transport = vi.spyOn(registry, 'getManagementBundle').mockResolvedValue(substituted);
      try {
        const conflict = await enable();
        expect(conflict.status).toBe(409);
        expect(await conflict.json()).toMatchObject({ code: 'CONFLICT' });
        expect(await registry.resolveManagementExecution(initial.id)).toMatchObject({ ok: false, reason: 'disabled' });
      } finally { transport.mockRestore(); }
      expect((await enable()).status).toBe(200);
      const active = await registry.resolveManagementExecution(initial.id);
      expect(active).toMatchObject({ ok: true, value: { installation: { id: initial.id, enabled: true, releaseId },
        release: { approved: true, bundleDigest } } });
      expect(active).not.toHaveProperty('value.installation.dispatcherConnection');
      expect(await storage.getAlarm()).toBeNull();
      expect(github.requests.every(item => item.origin === 'https://api.github.com')).toBe(true);
    }));
});

describe('REQ-OPERATOR-044: GitHub immutable package acquisition', () => {
  it('stores a canonical repository identity without returning its acquisition-only PAT, then discovers a matching immutable release without enabling it', async () => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture();
    vi.stubGlobal('fetch', fixture.fetcher);
    const controls = await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } });
    expect(controls.status).toBe(200);
    const registered = await request('/operators', 'POST', registration);
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { operatorId: string; revision: number };
    const detail = await request(`/operators/${operator.operatorId}`);
    expect(detail.status).toBe(200);
    expect(await detail.text()).not.toContain(registration.githubPat);

    const refreshed = await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision });
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({ items: [expect.objectContaining({ operatorId: operator.operatorId, githubReleaseId: 81,
      sourceCommit: 'a'.repeat(40), manifestDigest: expect.stringMatching(/^[0-9a-f]{64}$/), bundleDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
      interfaceVersion: 1, approved: false, tagName: 'v1', publishedAt: '2026-09-21T12:00:00Z',
      provenance: expect.objectContaining({ compilerCommit: 'c'.repeat(40) }) })] });
    const readback = await request(`/operators/${operator.operatorId}`);
    await expect(readback.json()).resolves.toMatchObject({ releases: [expect.objectContaining({
      tagName: 'v1', publishedAt: '2026-09-21T12:00:00Z',
    })] });
  }));

  it('refreshes a fifth immutable release without reacquiring four retained bundles or changing an enabled pin', async () => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture({ bundlePaddingBytes: 3_400_000, releaseCount: 4 });
    vi.stubGlobal('fetch', fixture.fetcher);
    expect((await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } })).status).toBe(200);
    const registered = await request('/operators', 'POST', registration);
    const operator = await registered.json() as { operatorId: string; revision: number };
    const first = await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision });
    expect(first.status).toBe(200);
    const initial = await (await request(`/operators/${operator.operatorId}`)).json() as {
      operator: { revision: number }; releases: Array<{ id: string; githubReleaseId: number; bundleDigest: string }>;
    };
    expect(initial.releases).toHaveLength(4);
    const installed = await request(`/operators/${operator.operatorId}/installations`, 'POST', {
      name: 'integration', policy, revision: initial.operator.revision,
    });
    expect(installed.status).toBe(201);
    const installation = await installed.json() as { id: string; revision: number };
    const promoted = await request(`/installations/${installation.id}/promote`, 'POST', {
      releaseId: initial.releases[0]!.id, revision: installation.revision,
    });
    expect(promoted.status).toBe(200);
    const pinned = await promoted.json() as { revision: number };
    expect((await request(`/installations/${installation.id}/enable`, 'POST', { revision: pinned.revision, enabled: true })).status).toBe(200);
    fixture.setReleaseCount(5);
    const before = await (await request(`/operators/${operator.operatorId}`)).json() as { operator: { revision: number } };
    const refreshed = await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: before.operator.revision });
    expect(refreshed.status).toBe(200);
    const after = await (await request(`/operators/${operator.operatorId}`)).json() as {
      releases: Array<{ id: string; githubReleaseId: number; bundleDigest: string; approved: boolean }>;
      installations: Array<{ id: string; releaseId: string; enabled: boolean }>;
    };
    expect(after.releases).toHaveLength(5);
    expect(after.releases.filter(release => initial.releases.some(old => old.id === release.id)))
      .toMatchObject(initial.releases.map(old => expect.objectContaining({ id: old.id, bundleDigest: old.bundleDigest })));
    expect(after.releases).toEqual(expect.arrayContaining([expect.objectContaining({ githubReleaseId: 85, approved: false })]));
    expect(after.installations).toEqual(expect.arrayContaining([expect.objectContaining({
      id: installation.id, releaseId: initial.releases[0]!.id, enabled: true,
    })]));
  }));

  it.each(['operator-bundle.json', 'operator-provenance.json'] as const)(
    'rejects a changed retained %s without admitting a new release or changing an enabled pin', async assetName => withManagementApi(async request => {
      const fixture = await createOperatorGitHubFixture({ releaseCount: 4 });
      vi.stubGlobal('fetch', fixture.fetcher);
      expect((await request('/access', 'POST', { revision: 0, managers: registration.managers,
        ceiling: { capabilities: [], resourceProfileIds: [] } })).status).toBe(200);
      const created = await request('/operators', 'POST', registration);
      expect(created.status).toBe(201);
      const operator = await created.json() as { operatorId: string; revision: number };
      expect((await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision })).status).toBe(200);
      const discovered = await (await request(`/operators/${operator.operatorId}`)).json() as {
        operator: { revision: number }; releases: Array<{ id: string }>;
      };
      const installed = await request(`/operators/${operator.operatorId}/installations`, 'POST', {
        name: 'integration', policy, revision: discovered.operator.revision,
      });
      expect(installed.status).toBe(201);
      const installation = await installed.json() as { id: string; revision: number };
      const promoted = await request(`/installations/${installation.id}/promote`, 'POST', {
        releaseId: discovered.releases[0]!.id, revision: installation.revision,
      });
      expect(promoted.status).toBe(200);
      const pinned = await promoted.json() as { revision: number };
      expect((await request(`/installations/${installation.id}/enable`, 'POST', { revision: pinned.revision, enabled: true })).status).toBe(200);
      const before = await (await request(`/operators/${operator.operatorId}`)).json() as {
        operator: { revision: number }; releases: unknown[]; installations: unknown[];
      };
      fixture.setReleaseCount(5);
      fixture.changeRetainedAsset(assetName);
      expect((await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: before.operator.revision })).status).toBe(503);
      expect(await (await request(`/operators/${operator.operatorId}`)).json()).toEqual(before);
    }));

  it('rejects a moved retained tag rather than reusing its formerly verified source', async () => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture();
    vi.stubGlobal('fetch', fixture.fetcher);
    expect((await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } })).status).toBe(200);
    const created = await request('/operators', 'POST', registration);
    expect(created.status).toBe(201);
    const operator = await created.json() as { operatorId: string; revision: number };
    expect((await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision })).status).toBe(200);
    const before = await (await request(`/operators/${operator.operatorId}`)).json() as { operator: { revision: number } };
    fixture.moveRetainedTag();
    expect((await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: before.operator.revision })).status).toBe(503);
    expect(await (await request(`/operators/${operator.operatorId}`)).json()).toEqual(before);
  }));

  it('reacquires a release under a changed trusted source revision without inheriting approval', async () => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture();
    vi.stubGlobal('fetch', fixture.fetcher);
    expect((await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } })).status).toBe(200);
    const created = await request('/operators', 'POST', registration);
    expect(created.status).toBe(201);
    const operator = await created.json() as { operatorId: string; revision: number };
    expect((await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision })).status).toBe(200);
    const first = await (await request(`/operators/${operator.operatorId}`)).json() as {
      operator: { revision: number }; releases: Array<{ id: string; approved: boolean }>;
    };
    const installed = await request(`/operators/${operator.operatorId}/installations`, 'POST', {
      name: 'integration', policy, revision: first.operator.revision,
    });
    expect(installed.status).toBe(201);
    const installation = await installed.json() as { id: string; revision: number };
    const promoted = await request(`/installations/${installation.id}/promote`, 'POST', {
      releaseId: first.releases[0]!.id, revision: installation.revision,
    });
    expect(promoted.status).toBe(200);
    const pinned = await promoted.json() as { revision: number };
    expect((await request(`/installations/${installation.id}/enable`, 'POST', { revision: pinned.revision, enabled: true })).status).toBe(200);
    const approved = await (await request(`/operators/${operator.operatorId}`)).json() as {
      operator: { revision: number }; releases: Array<{ id: string; approved: boolean }>;
    };
    expect(approved.releases[0]?.approved).toBe(true);
    const changed = await request(`/operators/${operator.operatorId}/source`, 'POST', {
      revision: approved.operator.revision, repositoryUrl: registration.repositoryUrl, githubPat: registration.githubPat,
    });
    expect(changed.status).toBe(200);
    const current = await (await request(`/operators/${operator.operatorId}`)).json() as { operator: { revision: number } };
    expect((await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: current.operator.revision })).status).toBe(200);
    const after = await (await request(`/operators/${operator.operatorId}`)).json() as {
      releases: Array<{ id: string; sourceRevision: number; approved: boolean }>;
      installations: Array<{ id: string; releaseId: string; enabled: boolean }>;
    };
    expect(after.releases).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.releases[0]!.id, sourceRevision: 1, approved: true }),
      expect.objectContaining({ sourceRevision: 2, approved: false }),
    ]));
    expect(after.releases).toHaveLength(2);
    expect(after.installations).toEqual(expect.arrayContaining([expect.objectContaining({
      id: installation.id, releaseId: first.releases[0]!.id, enabled: false,
    })]));
  }));

  it('fails closed on newly acquired bytes exceeding the aggregate budget without partially admitting releases', async () => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture({ bundlePaddingBytes: 3_400_000, releaseCount: 5 });
    vi.stubGlobal('fetch', fixture.fetcher);
    expect((await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } })).status).toBe(200);
    const created = await request('/operators', 'POST', registration);
    const operator = await created.json() as { operatorId: string; revision: number };
    expect((await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision })).status).toBe(503);
    const after = await (await request(`/operators/${operator.operatorId}`)).json() as { releases: unknown[] };
    expect(after.releases).toEqual([]);
  }));

  it('REQ-OPERATOR-044: a fresh Dispatcher acquires the newest release without importing older artifacts and keeps verified pins', () => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture({ profile: 'dispatcher', releaseCount: 3 });
    // The superseded releases are not candidates and do not have usable artifacts.
    fixture.changeRetainedAsset('operator-bundle.json');
    vi.stubGlobal('fetch', fixture.fetcher);
    expect((await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } })).status).toBe(200);
    const registered = await request('/operators', 'POST', { ...registration, profile: 'dispatcher' });
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { operatorId: string; revision: number };
    const base = `/operators/${operator.operatorId}`;
    const refresh = (revision: number) => request(`${base}/releases/refresh`, 'POST', { revision });
    expect((await refresh(operator.revision)).status).toBe(200);
    const before = await (await request(base)).json() as { operator: { revision: number }; releases: unknown[] };
    expect(before.releases).toMatchObject([{ githubReleaseId: 83, approved: false }]);
    fixture.setReleaseCount(4);
    expect((await refresh(before.operator.revision)).status).toBe(200);
    const after = await (await request(base)).json() as { releases: unknown[] };
    expect(after.releases).toHaveLength(2);
    expect(after.releases).toEqual(expect.arrayContaining([...before.releases, expect.objectContaining({ githubReleaseId: 84, approved: false })]));
    expect(fixture.requests.some(item => item.path.endsWith('/assets/92'))).toBe(false);
  }));

  it('REQ-OPERATOR-048: acquires only the strict Dispatcher application and binds its source to provenance', async () => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture({ profile: 'dispatcher' });
    vi.stubGlobal('fetch', fixture.fetcher);
    expect((await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } })).status).toBe(200);
    const registered = await request('/operators', 'POST', { ...registration, profile: 'dispatcher' });
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { operatorId: string; revision: number };
    const refreshed = await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision });
    expect(refreshed.status).toBe(200);
    await expect(refreshed.json()).resolves.toMatchObject({ items: [expect.objectContaining({
      sourceCommit: fixture.sourceCommit, bundleDigest: fixture.bundleDigest,
    })] });
  }));

  it.each([
    { ref: 'refs/heads/main', accepted: true },
    { ref: 'refs/heads/develop', accepted: false },
    { ref: '.github/workflows/other.yml@refs/heads/main', accepted: false },
  ])('REQ-OPERATOR-044: binds Dispatcher provenance $ref to the approved workflow', async ({ ref, accepted }) => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture({ profile: 'dispatcher', provenanceWorkflowRef: ref });
    vi.stubGlobal('fetch', fixture.fetcher);
    expect((await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } })).status).toBe(200);
    const registered = await request('/operators', 'POST', { ...registration, profile: 'dispatcher' });
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { operatorId: string; revision: number };
    const refreshed = await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision });
    expect(refreshed.status).toBe(accepted ? 200 : 503);
    const detail = await request(`/operators/${operator.operatorId}`);
    expect(detail.status).toBe(200);
    const state = await detail.json() as { releases: Array<{ bundleDigest: string; approved: boolean }> };
    expect(state.releases).toEqual(accepted ? [expect.objectContaining({
      bundleDigest: fixture.bundleDigest, approved: false,
    })] : []);
  }));

  it('REQ-OPERATOR-048: rejects a Dispatcher application whose embedded source differs from provenance', async () => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture({ profile: 'dispatcher', dispatcherSourceMismatch: true });
    vi.stubGlobal('fetch', fixture.fetcher);
    expect((await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } })).status).toBe(200);
    const registered = await request('/operators', 'POST', { ...registration, profile: 'dispatcher' });
    const operator = await registered.json() as { operatorId: string; revision: number };
    const refreshed = await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision });
    expect(refreshed.status).toBe(400);
    const detail = await request(`/operators/${operator.operatorId}`);
    await expect(detail.json()).resolves.toMatchObject({ releases: [] });
  }));

  it.each(['provenance-repository', 'provenance-compiler', 'mutable-release', 'failed-run', 'build-bytes', 'unsafe-redirect'] as const)(
    'rejects %s without admitting release bytes or disclosing the PAT', async fault => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture({ fault });
    vi.stubGlobal('fetch', fixture.fetcher);
    const controls = await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } });
    expect(controls.status).toBe(200);
    const registered = await request('/operators', 'POST', registration);
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { operatorId: string; revision: number };
    const refreshed = await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision });
    expect(refreshed.status).toBe(503);
    expect(await refreshed.text()).not.toContain(registration.githubPat);
    const detail = await request(`/operators/${operator.operatorId}`);
    expect(detail.status).toBe(200);
    expect(await detail.json()).toMatchObject({ releases: [], installations: [] });
    expect(fixture.requests.every(outbound => outbound.origin === 'https://api.github.com')).toBe(true);
  }));

  it.each(['productionresultssa1.blob.core.windows.net', 'productionresultssa2.blob.core.windows.net',
    'productionresultssa3.blob.core.windows.net', 'productionresultssa6.blob.core.windows.net', 'productionresultssa8.blob.core.windows.net',
    'productionresultssa16.blob.core.windows.net', 'productionresultssa22.blob.core.windows.net',
    'productionresultssa66.blob.core.windows.net'] as const)(
    'REQ-OPERATOR-044: release CDN transport via %s succeeds without forwarding acquisition credentials', async artifactCdnHost => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture({ useCdn: true, artifactCdnHost });
    vi.stubGlobal('fetch', fixture.fetcher);
    const controls = await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } });
    expect(controls.status).toBe(200);
    const registered = await request('/operators', 'POST', registration);
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { operatorId: string; revision: number };
    const refreshed = await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision });
    expect(refreshed.status).toBe(200);
    const discovered = await refreshed.json() as { items: unknown[] };
    expect(discovered.items).toEqual([expect.objectContaining({ sourceCommit: fixture.sourceCommit,
      bundleDigest: fixture.bundleDigest, manifestDigest: fixture.manifestDigest, approved: false })]);
    const detail = await (await request(`/operators/${operator.operatorId}`)).json();
    expect(detail).toMatchObject({ releases: discovered.items, installations: [] });
    // The outbound origin/header contract is intentional security evidence, not private-call counting.
    const cdnRequests = fixture.requests.filter(outbound => outbound.origin === 'https://release-assets.githubusercontent.com'
      || outbound.origin === `https://${artifactCdnHost}`);
    expect(cdnRequests.some(outbound => outbound.origin === 'https://release-assets.githubusercontent.com')).toBe(true);
    expect(cdnRequests.some(outbound => outbound.origin === `https://${artifactCdnHost}`)).toBe(true);
    expect(cdnRequests.every(outbound => outbound.authorization === null)).toBe(true);
    expect(fixture.requests.some(outbound => outbound.origin === 'https://api.github.com'
      && outbound.authorization === `Bearer ${registration.githubPat}`)).toBe(true);
    expect(JSON.stringify(discovered)).not.toContain(registration.githubPat);
  }));

  it.each(['productionresultssa2.blob.core.windows.net.attacker.example'] as const)(
    'rejects unapproved Actions artifact CDN host %s without forwarding the PAT or committing a release', async artifactCdnHost => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture({ useCdn: true, artifactCdnHost });
    vi.stubGlobal('fetch', fixture.fetcher);
    const controls = await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } });
    expect(controls.status).toBe(200);
    const registered = await request('/operators', 'POST', registration);
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { operatorId: string; revision: number };
    const refreshed = await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision });
    expect(refreshed.status).toBe(503);
    expect(await refreshed.text()).not.toContain(registration.githubPat);
    const detail = await (await request(`/operators/${operator.operatorId}`)).json() as { releases: unknown[] };
    expect(detail.releases).toHaveLength(0);
    expect(fixture.requests.some(outbound => outbound.origin === `https://${artifactCdnHost}`)).toBe(false);
  }));

  it('rejects mismatched build bytes from the approved Actions CDN without admitting a release', async () => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture({ useCdn: true,
      artifactCdnHost: 'productionresultssa2.blob.core.windows.net', fault: 'build-bytes' });
    vi.stubGlobal('fetch', fixture.fetcher);
    expect((await request('/access', 'POST', { revision: 0, managers: registration.managers,
      ceiling: { capabilities: [], resourceProfileIds: [] } })).status).toBe(200);
    const registered = await request('/operators', 'POST', registration);
    expect(registered.status).toBe(201);
    const operator = await registered.json() as { operatorId: string; revision: number };
    const refreshed = await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision });
    expect(refreshed.status).toBe(503);
    const detail = await (await request(`/operators/${operator.operatorId}`)).json();
    expect(detail).toMatchObject({ releases: [], installations: [] });
    expect(fixture.requests.some(outbound => outbound.origin === 'https://productionresultssa2.blob.core.windows.net')).toBe(true);
    expect(fixture.requests.filter(outbound => outbound.origin !== 'https://api.github.com')
      .every(outbound => outbound.authorization === null)).toBe(true);
  }));

  it('rejects an approved CDN response that crosses the acquisition deadline without committing a release', async () => withManagementApi(async request => {
    const fixture = await createOperatorGitHubFixture({ useCdn: true,
      artifactCdnHost: 'productionresultssa2.blob.core.windows.net' });
    const clock = vi.spyOn(Date, 'now');
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await fixture.fetcher(input, init);
      if (new URL(new Request(input, init).url).origin === 'https://productionresultssa2.blob.core.windows.net') {
        clock.mockReturnValue(Date.now() + 31_000);
      }
      return response;
    });
    try {
      expect((await request('/access', 'POST', { revision: 0, managers: registration.managers,
        ceiling: { capabilities: [], resourceProfileIds: [] } })).status).toBe(200);
      const registered = await request('/operators', 'POST', registration);
      expect(registered.status).toBe(201);
      const operator = await registered.json() as { operatorId: string; revision: number };
      const refreshed = await request(`/operators/${operator.operatorId}/releases/refresh`, 'POST', { revision: operator.revision });
      expect(refreshed.status).toBe(503);
      const detail = await (await request(`/operators/${operator.operatorId}`)).json();
      expect(detail).toMatchObject({ releases: [], installations: [] });
      expect(fixture.requests.some(outbound => outbound.origin === 'https://productionresultssa2.blob.core.windows.net')).toBe(true);
    } finally { clock.mockRestore(); }
  }));
});
