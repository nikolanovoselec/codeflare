import { describe, expect, it } from 'vitest';
import type { Env } from '../../types';
import { canInvokeOperator } from '../../lib/access';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import { requireOperatorPrincipal, recheckOperatorSession } from '../../lib/operator-identity';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { createOperatorExecutionContext, openOperatorExecutionAccess, projectOperatorExecution } from '../../operators/execution-context';
import { requireOwnerRawReader } from '../../operators/raw-capture-read';
import { createMockKV } from '../helpers/mock-kv';

const email = 'approved@example.test';
const claims = { sub: '527', ghLogin: 'approved', email, aud: SESSION_JWT_AUD };
const secret = 'fixture-only-operator-session';
const request = (jwt: string, extra?: Record<string, string>) => new Request('https://app.example.test/', {
  headers: { cookie: `codeflare_session=${jwt}`, ...extra },
});
function fixture() {
  const kv = createMockKV();
  const account = (subscriptionTier: string, role = 'user') => kv._set(`user:${email}`, { subscriptionTier, role });
  account('standard');
  const env = { KV: kv, ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'login-app', OAUTH_JWT_SECRET: secret,
    ENCRYPTION_KEY: btoa('z'.repeat(32)) } as unknown as Env;
  return { env, account, kv };
}

describe('REQ-OPERATOR-001: onboarding human authentication', () => {
  it('binds the signed GitHub subject to its own issuer and audience and never trusts posted Access headers', async () => {
    const { env } = fixture();
    const jwt = await signSessionJWT(claims, secret);
    const principal = await requireOperatorPrincipal(request(jwt, { 'cf-access-authenticated-user-email': 'admin@example.test',
      'cf-access-jwt-assertion': 'forged', 'x-operator-owner': 'other' }), env);
    expect(principal.human).toMatchObject({ email, subject: 'github:527', issuer: 'https://github.com', groups: [] });
    expect(principal).not.toHaveProperty('accessJwt');
    expect(canInvokeOperator(principal.human, { invokers: { users: [email], groups: [] } })).toBe(true);
    expect(canInvokeOperator(principal.human, { invokers: { users: [], groups: [{ id: 'admin', issuer: 'https://github.com' }] } })).toBe(false);
    const key = await operatorOwnerKey(principal.human);
    const changed = await requireOperatorPrincipal(request(await signSessionJWT({ ...claims, sub: '528' }, secret)), env);
    expect(await operatorOwnerKey(changed.human)).not.toBe(key);
    expect(await operatorOwnerKey({ ...principal.human, issuer: 'https://org.cloudflareaccess.com' })).not.toBe(key);
    const renamed = await requireOperatorPrincipal(request(await signSessionJWT({ ...claims, ghLogin: 'renamed' }, secret)), env);
    expect(await operatorOwnerKey(renamed.human)).toBe(key);
    await expect(requireOperatorPrincipal(request(jwt), env, 'other@example.test')).rejects.toThrow();
    await expect(requireOperatorPrincipal(request(jwt, { 'x-service-auth': 'service' }), env)).rejects.toThrow();
  });

  it('rejects invalid and expired cookies, non-GitHub subjects, unsupported deployments and Access substitution', async () => {
    const { env } = fixture();
    const valid = await signSessionJWT(claims, secret);
    for (const token of ['', 'bogus', await signSessionJWT(claims, secret, -1), await signSessionJWT(claims, 'another'),
      await signSessionJWT({ ...claims, aud: 'another' }, secret), await signSessionJWT({ ...claims, sub: '0' }, secret),
      await signSessionJWT({ ...claims, sub: 'not-an-id' }, secret)]) {
      await expect(requireOperatorPrincipal(request(token, { 'cf-access-jwt-assertion': valid }), env)).rejects.toThrow();
    }
    for (const patch of [{ SAAS_MODE: 'active' }, { ONBOARDING_LANDING_PAGE: undefined }, { OAUTH_CLIENT_ID: '' },
      { ENTERPRISE_MODE: 'active', ONBOARDING_LANDING_PAGE: undefined }]) {
      await expect(requireOperatorPrincipal(request(valid), { ...env, ...patch }, email)).rejects.toThrow();
    }
  });

  it('REQ-OPERATOR-003: reopens only encrypted session authority and rechecks account, role and original subject', async () => {
    const { env, account, kv } = fixture();
    const jwt = await signSessionJWT(claims, secret);
    const authority = await requireOperatorPrincipal(request(jwt), env);
    const context = await createOperatorExecutionContext({ ...authority, activityId: 'original', operatorId: 'job',
      artifactDigest: 'a'.repeat(64), policyDigest: 'b'.repeat(64) }, env);
    expect(JSON.stringify(context)).not.toContain(jwt);
    expect(JSON.stringify(projectOperatorExecution(context))).not.toContain(jwt);
    const reopened = await openOperatorExecutionAccess(context, env);
    expect(reopened).toEqual(authority);
    await expect(recheckOperatorSession(reopened, env)).resolves.toBe('user');
    await expect(recheckOperatorSession({ ...reopened, human: { ...reopened.human, subject: 'github:528' } }, env)).rejects.toThrow();
    await expect(recheckOperatorSession(reopened, { ...env, OAUTH_CLIENT_ID: 'another' })).rejects.toThrow();
    await expect(recheckOperatorSession(reopened, { ...env, ENTERPRISE_MODE: 'active' })).rejects.toThrow();
    account('advanced', 'admin');
    const reader = await requireOwnerRawReader(env, { email, sessionJwt: jwt });
    expect(reader.ownerKey).toBe(await operatorOwnerKey(authority.human));
    account('advanced');
    await expect(reader.authorize()).rejects.toThrow();
    for (const tier of ['blocked', 'pending', 'invalid']) {
      account(tier, 'admin');
      await expect(recheckOperatorSession(reopened, env)).rejects.toThrow();
      await expect(requireOperatorPrincipal(request(jwt), env)).rejects.toThrow();
    }
    await kv.delete(`user:${email}`);
    await expect(recheckOperatorSession(reopened, env)).rejects.toThrow();
  });
});
