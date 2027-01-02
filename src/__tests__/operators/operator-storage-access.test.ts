/// <reference types="@cloudflare/vitest-plugin/types" />
import { env, runInDurableObject } from 'cloudflare:test';
import { Hono } from 'hono';
import { zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { compileOperatorPackage } from '../../../scripts/operator-package/compiler.mjs';
import { AppError } from '../../lib/error-types';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { readPrivatePackage } from '../../operators/private-package';
import { OperatorRegistry, type OperatorRegistryResult } from '../../operators/registry';
import management from '../../routes/operator-management';
import type { Env } from '../../types';
import { createMockKV } from '../helpers/mock-kv';
import { releaseBriefPackage } from './fixtures/release-brief';

const nobody = { mode: 'nobody' as const, users: [], groups: [] };
const everyone = { ...nobody, mode: 'everyone' as const };
const blocked = { inference: false, githubRead: false, githubWrite: false, r2: false, automatic: false, portalTools: [], httpHosts: [] };
const allowed = { ...blocked, r2: true };
const controls = { revision: 0, managers: { users: [], groups: [] }, ceiling: { capabilities: ['storage'], resourceProfileIds: [] },
  permissions: { use: everyone, createPrivate: everyone, schedule: nobody, manageShared: nobody },
  capabilityLimits: { private: allowed, curated: allowed } };
const compilerCommit = 'c'.repeat(40);
const onboarding = { ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'storage-route-fixture' };
function value<T>(result: OperatorRegistryResult<T>): T {
  if (!result.ok) throw Error(`Registry refused: ${result.reason}`);
  return result.value;
}
function registryLane(check: (state: DurableObjectState) => Promise<void>) {
  const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  return runInDurableObject(namespace.get(namespace.newUniqueId()), (_, state) => check(state));
}

async function storagePackage() {
  const { manifest, bundle } = releaseBriefPackage();
  const { files } = await compileOperatorPackage({ bundle, manifest: { ...manifest, id: 'notes', name: 'Notes',
    requiredCapabilities: ['storage'], application: { controlVersion: 1 } },
    provenance: { origin: 'local', sourceCommit: bundle.sourceCommit, compilerCommit } });
  return readPrivatePackage(new Request('https://app.example.test/api/operator-activities/packages', {
    method: 'POST', headers: { 'content-type': 'application/zip' }, body: zipSync(Object.fromEntries(files)).slice(),
  }), compilerCommit);
}

describe('Operator storage permissions', () => {
  it('REQ-OPERATOR-013/224: onboarding offers storage without Conductor authority and saves either source independently', () => registryLane(async state => {
    const email = 'admin@example.test';
    const kv = createMockKV();
    kv._set(`user:${email}`, { subscriptionTier: 'standard', role: 'admin', onboardingComplete: true });
    const bindings = { ...onboarding, KV: kv, ENCRYPTION_KEY: btoa('k'.repeat(32)),
      CONTAINER: { idFromName: (id: string) => id, get: () => ({ claimBucketOwner: async () => 'owned' }) } } as unknown as Env;
    const registry = new OperatorRegistry(state, bindings);
    Object.assign(bindings, { OPERATOR_REGISTRY: { getByName: () => registry } });
    const token = await signSessionJWT({ email, sub: '123', ghLogin: 'admin', aud: SESSION_JWT_AUD }, onboarding.OAUTH_JWT_SECRET);
    const app = new Hono<{ Bindings: Env }>();
    app.route('/api/operator-management', management);
    app.onError((error, c) => {
      if (!(error instanceof AppError)) throw error;
      return c.json({ code: error.code }, error.statusCode as 400 | 403 | 404);
    });
    const request = (path: string, body?: unknown) => app.request(`/api/operator-management/${path}`, {
      method: body === undefined ? 'GET' : 'POST', headers: { cookie: `codeflare_session=${token}`,
        'content-type': 'application/json', 'x-requested-with': 'XMLHttpRequest' }, body: JSON.stringify(body),
    }, bindings);
    const options = await request('options');
    expect(options.status).toBe(200);
    const choices = await options.json() as { capabilities: string[] };
    expect(choices.capabilities).toContain('storage');
    expect(choices.capabilities).not.toContain('session');
    expect(choices.capabilities).not.toContain('pi');
    for (const ceiling of [{ capabilities: [], resourceProfileIds: [] }, { capabilities: ['storage'], resourceProfileIds: ['review-profile'] },
      { capabilities: ['storage', 'session'], resourceProfileIds: [] }]) {
      expect([400, 404]).toContain((await request('access', { ...controls, ceiling })).status);
    }
    let revision = 0;
    for (const capabilityLimits of [{ private: allowed, curated: blocked }, { private: blocked, curated: allowed }]) {
      const saved = await request('access', { ...controls, revision, capabilityLimits });
      expect(saved.status).toBe(200);
      revision++;
      expect(await (await request('access')).json()).toMatchObject({ revision, ceiling: controls.ceiling, capabilityLimits });
    }
  }));

  it('REQ-OPERATOR-044/220: a storage-only package survives compilation and verified ZIP intake without fetch or a session', async () => {
    expect((await storagePackage()).requestedCapabilities).toEqual(['storage']);
  });

  it.each(['enterprise', 'onboarding'])('REQ-OPERATOR-014/233/235: %s enforces the applicable limit on private and reviewed copies', mode => registryLane(async state => {
    const enterprise = mode === 'enterprise';
    const registry = new OperatorRegistry(state, (enterprise ? { ENTERPRISE_MODE: 'active' } : onboarding) as Env);
    const human = (name: string, id: number) => ({ email: `${name}@example.test`, subject: enterprise ? name : `github:${id}`,
      issuer: enterprise ? 'https://access.example.test' : 'https://github.com', audiences: [enterprise ? 'app' : 'onboarding:app'],
      groups: [], issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 });
    const creator = human('creator', 1), consumer = human('consumer', 2);
    const admin = { platformAdmin: true, human: human('admin', 3) };
    const actor = { email: admin.human.email, expiresAt: admin.human.expiresAt * 1000 };
    const save = async (revision: number, privateR2: boolean, curatedR2: boolean) => value(await registry.setManagementControls({
      ...controls, revision, localCompilerCommit: compilerCommit,
      capabilityLimits: { private: { ...blocked, r2: privateR2 }, curated: { ...blocked, r2: curatedR2 } },
    }, actor));
    const candidate = await storagePackage();
    const install = (revision: number) => registry.installPrivatePackage({ human: creator, revision, routes: [], candidate });
    await save(0, false, true);
    expect(await install(1)).toMatchObject({ ok: false, reason: 'artifact-unapproved' });
    await save(1, true, true);
    const personal = value(await install(2));
    const creatorKey = await operatorOwnerKey(creator), consumerKey = await operatorOwnerKey(consumer);
    const pin = { controlsRevision: 2, bundleDigest: candidate.bundleDigest, manifestDigest: candidate.manifestDigest };
    value(await registry.submitPrivateRelease({ ...pin, installationId: personal.id, releaseId: personal.releaseId!,
      revision: personal.revision, submissionRevision: 0, description: 'Save notes' }, creator));
    const proposal = (await registry.listSubmissions(null, admin))!.items[0];
    expect(proposal.permissions.join(' ')).toMatch(/R2|scoped storage/i);
    value(await registry.reviewSubmission({ ...pin, id: proposal.id, revision: proposal.revision, decision: 'approve' }, admin));
    value(await registry.setCatalogPublication(proposal.operatorId, { ...pin, releaseId: proposal.id,
      revision: proposal.operatorRevision, publicationRevision: 0, audience: everyone }, admin));
    const card = (await registry.listPublishedReleases({ human: consumer, search: '', cursor: null, release: null }))!.items[0];
    expect(card.permissions.join(' ')).toMatch(/R2|scoped storage/i);
    const curated = value(await registry.createPersonalInstallation({ ...card, human: consumer }));
    for (const [copy, owner, other] of [[personal, creatorKey, consumerKey], [curated, consumerKey, creatorKey]] as const) {
      const selected = value(await registry.resolveManagementConfiguration(copy.id, owner));
      expect(selected.installation.policy).toMatchObject({ capabilities: ['storage'], resourceProfileId: null });
      value(await registry.setManagementInstallationEnabled(copy.id, true, copy.revision, {
        operatorRevision: selected.operator.revision, controlsRevision: 2, expiresAt: actor.expiresAt,
      }, owner));
      expect((await registry.resolveManagementExecution(copy.id, owner)).ok).toBe(true);
      expect((await registry.resolveManagementExecution(copy.id, other)).ok).toBe(false);
    }
    await save(2, false, true);
    expect((await registry.resolveManagementExecution(personal.id, creatorKey)).ok).toBe(false);
    expect((await registry.resolveManagementExecution(curated.id, consumerKey)).ok).toBe(true);
    await save(3, true, false);
    expect((await registry.resolveManagementExecution(personal.id, creatorKey)).ok).toBe(true);
    expect((await registry.resolveManagementExecution(curated.id, consumerKey)).ok).toBe(false);
  }));
});
