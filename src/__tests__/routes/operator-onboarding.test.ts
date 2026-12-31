import { Hono } from 'hono';
import { expect, it } from 'vitest';
import type { Env } from '../../types';
import { AppError } from '../../lib/error-types';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import activities from '../../routes/operator-activities';
import management from '../../routes/operator-management';
import profile from '../../routes/user-profile';
import { createMockKV } from '../helpers/mock-kv';

const email = 'owner@example.test';
async function fixture() {
  const kv = createMockKV();
  const account = (subscriptionTier: string, role = 'user') => kv._set(`user:${email}`, { subscriptionTier, role, onboardingComplete: true });
  account('standard');
  const controls = { revision: 1, managers: { users: [email], groups: [] }, ceiling: { capabilities: ['fetch'], resourceProfileIds: [] } };
  const registry = {
    getManagementControls: async () => controls,
    getManagementOperator: async () => ({ ok: true, value: { profile: 'conductor' } }),
    listOwnedActivities: async (owner: string) => [{ activityId: owner }],
    acknowledgeOwnedActivities: async () => ({ unreadCount: 0 }),
  };
  const env = { ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'onboarding-route-fixture',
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
  return { request, env, account };
}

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
