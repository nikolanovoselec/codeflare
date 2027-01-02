import { Hono } from 'hono';
import { expect, it } from 'vitest';
import type { Env } from '../../types';
import { AppError } from '../../lib/error-types';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import activities from '../../routes/operator-activities';
import management from '../../routes/operator-management';
import profile from '../../routes/user-profile';
import { createMockKV } from '../helpers/mock-kv';
import { operatorOwnerKey } from '../../operators/browser-activity';

const email = 'owner@example.test';
async function fixture() {
  const kv = createMockKV();
  const account = (subscriptionTier: string, role = 'user') => kv._set(`user:${email}`, { subscriptionTier, role, onboardingComplete: true });
  account('standard');
  const denied = { mode: 'nobody', users: [] as string[], groups: [] as { issuer: string; id: string }[] };
  const selected = { ...denied, mode: 'selected', users: [email] };
  const controls = { revision: 1, managers: { users: [email], groups: [] }, ceiling: { capabilities: ['fetch'], resourceProfileIds: [] },
    permissions: { use: selected, createPrivate: denied, schedule: denied, manageShared: selected } };
  const registry = {
    getManagementControls: async () => controls,
    getManagementOperator: async () => ({ ok: true, value: { profile: 'conductor' } }),
    listOwnedActivities: async (owner: string) => [{ activityId: owner }],
    acknowledgeOwnedActivities: async () => ({ unreadCount: 0 }),
  };
  const env = { ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'onboarding-route-fixture',
    ENCRYPTION_KEY: btoa('k'.repeat(32)),
    KV: kv, OPERATOR_REGISTRY: { getByName: () => registry }, OPERATOR_ACTIVITY: {},
    CONTAINER: { idFromName: (id: string) => id, get: () => ({ claimBucketOwner: async () => 'owned' }) } } as unknown as Env;
  const app = new Hono<{ Bindings: Env }>();
  app.route('/activities', activities).route('/management', management).route('/user', profile);
  app.onError((err, c) => err instanceof AppError ? c.json({ code: err.code }, err.statusCode as 403) : c.json({ error: 'failure' }, 500));
  const request = async (path: string, subject = '123', body?: unknown, csrf = true) => {
    const token = await signSessionJWT({ email, sub: subject, ghLogin: 'owner', aud: SESSION_JWT_AUD }, env.OAUTH_JWT_SECRET!);
    return app.request(path, { method: body === undefined ? 'GET' : 'POST', headers: {
      cookie: `codeflare_session=${token}`, 'content-type': 'application/json',
      ...(csrf && { 'x-requested-with': 'XMLHttpRequest' }), 'cf-access-authenticated-user-email': 'forged@example.test',
    }, body: JSON.stringify(body) }, env);
  };
  return { request, env, account, controls, denied, registry };
}

it('REQ-OPERATOR-045: a workspace cannot mint an onboarding request, forge identity, delegate administration or bypass CSRF', async () => {
  const { request, controls, account } = await fixture();
  const path = '/activities/agent-requests/ownersession';
  const body = { generation: 1, submission: `1.${Date.now() * 1000}.${crypto.randomUUID()}`, requestHash: 'a'.repeat(64), scope: { through: 'test', inference: false,
    repositories: ['owner/project'], writeRepositories: [], httpHosts: [], portalTools: [] } };
  expect((await request(path, '123', body)).status).toBe(404);
  Object.assign(controls, { capabilityLimits: { private: {} }, localCompilerCommit: 'c'.repeat(40) });
  controls.permissions.createPrivate = controls.permissions.use;
  expect((await request(path, '123', body, false)).status).toBe(403);
  for (const command of [{ ...body, email }, { ...body, submission: undefined }, { ...body, submission: 'invalid' },
    { ...body, sessionJwt: 'forged' }, { ...body, scope: { ...body.scope, through: 'publish' } },
    { ...body, scope: { ...body.scope, writeRepositories: ['other/repo'] } }, { ...body, scope: { ...body.scope, schedule: true } }]) {
    expect((await request(path, '123', command)).status).toBe(400);
  }
  account('blocked');
  expect((await request(path, '123', body)).ok).toBe(false);
});

it('REQ-OPERATOR-238: only the current owner can read a matching delivery receipt without issuing work', async () => {
  const { request, controls, registry } = await fixture();
  Object.assign(controls, { capabilityLimits: { private: {} } });
  controls.permissions.createPrivate = controls.permissions.use;
  const path = '/activities/agent-requests/ownersession/delivery';
  const input = { id: crypto.randomUUID(), generation: 7 };
  const receipt = { ...input, destination: { surface: 'terminal', conversation: 'selected' }, state: 'saved', entryId: 'aabbccdd' };
  const owner = (await (await request('/activities')).json() as { items: { activityId: string }[] }).items[0].activityId;
  Object.assign(registry, { agentDelivery: async (binding: typeof input & { sessionId: string }, subject: string) =>
    subject === owner && binding.sessionId === 'ownersession' && binding.generation === 7 && binding.id === input.id ? receipt : null });
  expect((await request(path, '123', input, false)).status).toBe(403);
  expect((await request(path, '456', input)).status).toBe(404);
  expect((await request(path, '123', { ...input, generation: 8 })).status).toBe(404);
  expect((await request(path, '123', { ...input, owner })).status).toBe(400);
  const response = await request(path, '123', input);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual(receipt);
});

it('REQ-OPERATOR-045: onboarding submissions separate creator and administrator, enforce CSRF and reject stale privilege', async () => {
  const { request, controls, account, registry } = await fixture();
  const path = '/activities/installations/private/submission', inbox = '/management/submissions';
  const digests = { manifestDigest: 'b'.repeat(64), bundleDigest: 'a'.repeat(64) };
  const command = { ...digests, releaseId: 'private-release', revision: 2, submissionRevision: 0, controlsRevision: 1, description: 'Report changes.' };
  const decision = { ...digests, revision: 1, controlsRevision: 1, decision: 'approve' };
  Object.assign(registry, { privateSubmission: async () => ({ status: 'draft' }),
    submitPrivateRelease: async () => ({ ok: true, value: { revision: 1 } }),
    listSubmissions: async () => ({ items: [], cursor: null }),
    reviewSubmission: async () => ({ ok: true, value: { revision: 2 } }) });
  expect((await request(path)).status).toBe(404);
  Object.assign(controls, { capabilityLimits: { private: {} } });
  controls.permissions.createPrivate = controls.permissions.use;
  expect((await request(path)).status).toBe(200);
  expect((await request(path, '123', command, false)).status).toBe(403);
  const check = { action: 'check', releaseId: 'private-release', revision: 2, submissionRevision: 2, controlsRevision: 1 };
  expect((await request(`${path}/github`, '123', check, false)).status).toBe(403);
  expect((await request(`${path}/github`, '123', { ...check, owner: email })).status).toBe(400);
  expect((await request(`${path}/github`, '123', check)).status).toBe(404);
  expect((await request(path, '123', command)).status).toBe(201);
  expect((await request(inbox)).status).toBe(404);
  expect((await request(`${inbox}/one`, '123', decision)).status).toBe(404);
  account('standard', 'admin');
  expect((await request(inbox)).status).toBe(200);
  expect((await request(`${inbox}/one`, '123', decision, false)).status).toBe(403);
  expect((await request(`${inbox}/one`, '123', { ...decision, decision: 'changes' })).status).toBe(400);
  expect((await request(`${inbox}/one`, '123', { ...decision, audience: 'everyone' })).status).toBe(400);
  expect((await request(`${inbox}/one`, '123', decision)).status).toBe(200);
  account('blocked');
  expect((await request(path, '123', command)).ok).toBe(false);
});

it('REQ-OPERATOR-067: onboarding Catalog discovery and activation require the current eligible owner and CSRF', async () => {
  const { request, registry, controls, denied, account } = await fixture();
  Object.assign(registry, {
    listPublishedReleases: async ({ human }: { human: { subject: string } }) => human.subject === 'github:123'
      ? { items: [{ name: 'Visible to owner' }], total: 1, cursor: null } : null,
    createPersonalInstallation: async ({ human }: { human: { subject: string } }) => human.subject === 'github:123'
      ? { ok: true, value: { id: 'my-copy', revision: 1, enabled: false } } : { ok: false, reason: 'not-found' },
  });
  const path = '/activities/catalog';
  const activation = `${path}/v1/activate`;
  const command = { operatorId: 'published', revision: 2, controlsRevision: 1, publicationRevision: 1 };
  expect(await (await request(path)).json()).toMatchObject({ total: 1 });
  expect((await request(activation, '123', command, false)).status).toBe(403);
  expect((await request(activation, '123', command)).status).toBe(201);
  expect((await request(activation, '456', command)).status).toBe(404);
  controls.permissions.use = denied;
  expect((await request(path)).status).toBe(404);
  expect((await request(activation, '123', command)).status).toBe(404);
  account('blocked');
  expect((await request(path)).status).toBe(403);
});

it('REQ-OPERATOR-045: onboarding administrators cannot grant Catalog access to a group', async () => {
  const { request, account, registry } = await fixture();
  account('standard', 'admin');
  Object.assign(registry, { getManagementOperator: async () => ({ ok: true, value: { id: 'release', profile: 'dispatcher' } }),
    setCatalogPublication: async () => ({ ok: true, value: { revision: 1 } }) });
  const payload = { revision: 1, controlsRevision: 1, publicationRevision: 0, releaseId: 'v1',
    bundleDigest: 'a'.repeat(64), manifestDigest: 'b'.repeat(64), audience: { mode: 'selected', users: [] as string[],
      groups: [{ issuer: 'https://github.com', id: 'owners' }] } };
  const path = '/management/operators/release/publication';
  expect((await request(path, '123', payload)).status).toBe(404);
  expect((await request(path, '123', { ...payload, audience: { mode: 'selected', users: [email], groups: [] } })).status).toBe(200);
  account('standard');
  expect((await request(path, '123', { ...payload, audience: { mode: 'everyone', users: [], groups: [] } })).status).toBe(404);
});

it('REQ-OPERATOR-044: onboarding GitHub imports reject missing access, branches and forged source authority', async () => {
  const { request, controls } = await fixture();
  const path = '/activities/packages/github';
  const repositoryUrl = 'https://github.com/acme/release-brief';
  expect((await request(path, '123', { repositoryUrl })).status).toBe(404);
  controls.permissions.createPrivate = controls.permissions.use;
  Object.assign(controls, { capabilityLimits: { private: {} } });
  for (const body of [{ repositoryUrl, ownerKey: 'foreign' }, { repositoryUrl, githubPat: 'PRIVATE_TEST' },
    { repositoryUrl, ref: 'main' }, { repositoryUrl: `${repositoryUrl}/tree/main` }, { repositoryUrl: 'https://other.invalid/app' }]) {
    const response = await request(path, '123', body);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain('PRIVATE_TEST');
  }
  expect((await request(path, '123', { repositoryUrl }, false)).status).toBe(403);
  expect((await request(path, '123', { repositoryUrl })).status).toBe(409);
});

it('REQ-OPERATOR-044: onboarding package uploads require current creator rights, administrator trust and CSRF before processing', async () => {
  const { request, controls } = await fixture();
  const path = '/activities/packages';
  const upload = () => request(path, '123', { script: 'PRIVATE_TEST' });
  expect((await upload()).status).toBe(404);
  controls.permissions.createPrivate = controls.permissions.use;
  expect((await upload()).status).toBe(404);
  Object.assign(controls, { localCompilerCommit: 'a'.repeat(40), capabilityLimits: { private: {} } });
  expect((await request(path, '123', {}, false)).status).toBe(403);
  const rejected = await upload();
  expect(rejected.status).toBe(400);
  expect(await rejected.text()).not.toContain('PRIVATE_TEST');
});

it('REQ-OPERATOR-099: My Operators settings are owner-only and mutations never accept identity or grant overrides', async () => {
  const { request, registry, controls, account, denied } = await fixture();
  const ownerKey = await operatorOwnerKey({ email, subject: 'github:123', issuer: 'https://github.com', audiences: ['onboarding:app'] });
  const installation = { id: 'my-copy', personalOwnerKey: ownerKey, operatorId: 'application', revision: 1,
    policy: { capabilities: ['fetch'], resourceProfileId: null }, enabled: false, configurationJson: '{"choice":"only-mine"}' };
  const selected = { installation, controlsRevision: 1, operator: { profile: 'dispatcher', revision: 2, invokers: { users: [email], groups: [] } },
    release: { id: 'release', bundleDigest: 'a'.repeat(64), requestedCapabilities: ['fetch'] } };
  Object.assign(registry, { resolveManagementConfiguration: async (id: string, key: string) =>
    id === installation.id && key === ownerKey ? { ok: true, value: selected } : { ok: false, reason: 'not-found' } });
  const path = '/activities/installations/my-copy';
  expect(await (await request(`${path}/settings`)).json()).toEqual({ revision: 1, configuration: { choice: 'only-mine' } });
  account('standard', 'admin');
  for (const suffix of ['settings', 'configure', 'enable']) {
    const response = await request(`${path}/${suffix}`, '456', suffix === 'settings' ? undefined
      : suffix === 'configure' ? { revision: 1, configuration: {} } : { revision: 1, enabled: true });
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain('only-mine');
  }
  for (const extra of [{ ownerKey }, { managers: [email] }, { policy: {} }, { releaseId: 'foreign' }]) {
    expect((await request(`${path}/configure`, '123', { revision: 1, configuration: {}, ...extra })).status).toBe(400);
  }
  controls.permissions.use = denied;
  expect((await request(`${path}/settings`)).status).toBe(404);
});

it('REQ-OPERATOR-045: onboarding is opt-in and separates private use from management, creation and scheduling', async () => {
  const { request, account, controls, denied } = await fixture();
  const everyone = { ...denied, mode: 'everyone' };
  const profile = async () => (await request('/user')).json();
  controls.permissions = { use: denied, createPrivate: everyone, schedule: everyone, manageShared: everyone };
  expect(await profile()).toMatchObject({ operatorsAvailable: false, operatorManagementEligible: true,
    operatorPermissions: { use: false, createPrivate: true, schedule: true, manageShared: true } });
  expect((await request('/activities')).status).toBe(404);
  expect((await request('/activities/read', '123', { through: 1 })).status).toBe(404);
  expect((await request('/management/access', '123', controls)).status).toBe(404);
  controls.permissions = { use: everyone, createPrivate: denied, schedule: denied, manageShared: denied };
  expect(await profile()).toMatchObject({ operatorsAvailable: true, operatorManagementEligible: false });
  expect((await request('/management/operators?query=hidden')).status).toBe(404);
  expect((await request('/activities')).status).toBe(200);
  account('pending');
  expect((await request('/activities')).status).toBe(403);
  account('standard', 'admin');
  controls.permissions.use = { ...denied, mode: 'selected', groups: [{ issuer: 'https://github.com', id: 'owners' }] };
  expect((await request('/management/access', '123', controls)).ok).toBe(false);
  Reflect.deleteProperty(controls, 'permissions');
  expect(await profile()).toMatchObject({ operatorsAvailable: false, operatorManagementEligible: true });
  expect((await request('/activities')).status).toBe(404);
});

it('REQ-OPERATOR-045: onboarding profile, owner history, CSRF, admin and revocation use the same verified account', async () => {
  const { request, account, env } = await fixture();
  expect(await (await request('/user')).json()).toMatchObject({ enterpriseMode: false, operatorsAvailable: true, operatorManagementEligible: true });
  const first = await request('/activities');
  expect(first.status).toBe(200);
  const index = await first.json();
  expect(await (await request('/activities', '456')).json()).not.toEqual(index);
  expect((await request('/activities/read', '123', { through: 1 }, false)).status).toBe(403);
  expect((await request('/activities/read', '123', { through: 1 })).status).toBe(200);
  expect((await request('/management/access')).status).toBe(404);
  account('advanced', 'admin');
  expect((await request('/management/access')).status).toBe(200);
  expect((await request('/management/operators/conductor')).status).toBe(404);
  expect((await request('/management/boundary-actions/propose', '123', {})).status).toBe(404);
  expect((await request('/activities', '123', { operatorId: 'legacy', invocation: {} })).status).toBe(404);
  for (const tier of ['pending', 'blocked']) {
    account(tier, 'admin');
    expect((await request('/activities')).status).toBe(403);
    expect((await request('/management/access')).status).toBe(403);
  }
  account('standard', 'admin');
  env.SAAS_MODE = 'active';
  expect((await request('/activities')).status).toBe(404);
  expect((await request('/management/access')).status).toBe(404);
});
