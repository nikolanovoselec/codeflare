/// <reference types="@cloudflare/vitest-plugin/types" />
import { env, runInDurableObject } from 'cloudflare:test';
import { zipSync } from 'fflate';
import { Hono } from 'hono';
import { expect, it } from 'vitest';
import { compileOperatorPackage } from '../../../scripts/operator-package/compiler.mjs';
import { AppError } from '../../lib/error-types';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import { OperatorRegistry } from '../../operators/registry';
import activities from '../../routes/operator-activities';
import management from '../../routes/operator-management';
import type { Env } from '../../types';
import { createMockKV } from '../helpers/mock-kv';
import { releaseBriefPackage } from '../operators/fixtures/release-brief';

// The exact provenance emitted by Codeflare's managed private build, not a deployment SHA.
const managedCompiler = 'c475290a0d34e7d25e69da87dba8d270f98cb7e9';
const email = 'owner@example.test';
const nobody = { mode: 'nobody' as const, users: [], groups: [] };
const owner = { mode: 'selected' as const, users: [email], groups: [] };
const limits = { inference: true, githubRead: true, githubWrite: false, httpHosts: ['example.test'], portalTools: [], r2: false, automatic: false };
const policy = {
  revision: 0, managers: { users: [email], groups: [] },
  ceiling: { capabilities: ['fetch', 'inference'], resourceProfileIds: [] },
  permissions: { use: owner, createPrivate: owner, schedule: nobody, manageShared: owner },
  capabilityLimits: { private: limits, curated: { ...limits, githubWrite: true } },
};

async function fixture(state: DurableObjectState) {
  const kv = createMockKV();
  const role = (role: 'user' | 'admin') => kv._set(`user:${email}`, { subscriptionTier: 'standard', role, onboardingComplete: true });
  role('admin');
  const bindings = { ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'onboarding-route-fixture',
    KV: kv, ENCRYPTION_KEY: btoa('k'.repeat(32)), OPERATOR_ACTIVITY: {},
    CONTAINER: { idFromName: (id: string) => id, get: () => ({ claimBucketOwner: async () => 'owned' }) } } as unknown as Env;
  const registry = new OperatorRegistry(state, bindings);
  const app = new Hono<{ Bindings: Env }>();
  app.route('/api/operator-management', management).route('/api/operator-activities', activities);
  app.onError((error, c) => {
    if (!(error instanceof AppError)) throw error;
    return c.json(error.toJSON(), error.statusCode as 400 | 403 | 404 | 409);
  });
  const token = await signSessionJWT({ email, sub: '123', ghLogin: 'owner', aud: SESSION_JWT_AUD }, bindings.OAUTH_JWT_SECRET!);
  const request = (path: string, body?: object, csrf = true) => app.request(`/api/operator-${path}`, {
    method: body === undefined ? 'GET' : 'POST', headers: { cookie: `codeflare_session=${token}`,
      'content-type': body instanceof Uint8Array ? 'application/zip' : 'application/json',
      ...(csrf && { 'x-requested-with': 'XMLHttpRequest' }) },
    body: body instanceof Uint8Array ? body.slice() : JSON.stringify(body),
  }, { ...bindings, OPERATOR_REGISTRY: { getByName: () => registry } } as unknown as Env);
  const access = (body?: object, csrf = true) => request('management/access', body, csrf);
  const inventory = async () => {
    const response = await request('activities/installations');
    expect(response.status).toBe(200);
    return response.json();
  };
  const upload = async (compilerCommit: string) => {
    const { manifest, bundle } = releaseBriefPackage();
    const { files } = await compileOperatorPackage({ manifest, bundle,
      provenance: { origin: 'local', sourceCommit: bundle.sourceCommit, compilerCommit } });
    return request('activities/packages', zipSync(Object.fromEntries(files)));
  };
  return { access, inventory, upload, role, registry, request };
}

async function withControls(check: (api: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const namespace = (env as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => check(await fixture(state)));
}

it('REQ-OPERATOR-013/044: only an explicit admin boolean can enable local imports, never a client pin', () =>
  withControls(async ({ access, role }) => {
    const enable = { ...policy, allowLocalBuilds: true };
    role('user');
    expect((await access(enable)).status).toBe(404);
    role('admin');
    expect((await access(enable, false)).status).toBe(403);
    for (const command of [{ ...policy, localCompilerCommit: managedCompiler }, { ...enable, localCompilerCommit: 'a'.repeat(40) },
      { ...enable, allowLocalBuilds: 'true' }, { ...enable, allowLocalBuilds: null }, { ...enable, capabilityLimits: undefined }]) {
      expect((await access(command)).status).toBe(400);
    }
    expect(await (await access()).json()).toMatchObject({ revision: 0, allowLocalBuilds: false });
    const saved = await access(enable);
    expect(saved.status).toBe(200);
    const value = await saved.json();
    expect(value).toMatchObject({ ...enable, revision: 1 });
    expect(value).not.toHaveProperty('localCompilerCommit');
    expect((await access({ ...policy, allowLocalBuilds: false })).status).toBe(409);
    expect(await (await access()).json()).toEqual(value);
  }));

it('REQ-OPERATOR-044/233: managed compiler compatibility gates ZIP intake; revocation blocks the saved copy without deleting it or denying GitHub', () =>
  withControls(async ({ access, inventory, upload, request }) => {
    expect((await access(policy)).status).toBe(200);
    expect(await inventory()).not.toHaveProperty('canImportLocal', true);
    expect((await upload(managedCompiler)).status).toBe(404);
    expect((await access({ ...policy, revision: 1, allowLocalBuilds: true })).status).toBe(200);
    expect(await inventory()).toMatchObject({ canImportLocal: true, canImportGithub: true });
    // These are otherwise valid, reproducible assets from an unapproved compiler.
    const incompatible = await upload('d'.repeat(40));
    expect(incompatible.status).toBe(400);
    expect(await incompatible.text()).not.toContain('d'.repeat(40));
    expect(await inventory()).toMatchObject({ items: [] });
    const installed = await upload(managedCompiler);
    expect(installed.status).toBe(201);
    const { id } = await installed.json() as { id: string };
    expect(await inventory()).toMatchObject({ items: [{ id, approved: true, enabled: false, trust: 'local-build' }] });
    const copy = `activities/installations/${id}`;
    const configuration = { repository: 'acme/retained' };
    const configured = await request(`${copy}/configure`, { revision: 1, configuration });
    expect(await configured.json()).toMatchObject({ revision: 2, enabled: false });
    const revoked = await access({ ...policy, revision: 2, allowLocalBuilds: false });
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toMatchObject({ ...policy, revision: 3, allowLocalBuilds: false });
    const after = await inventory();
    expect(after).not.toHaveProperty('canImportLocal', true);
    expect(after).toMatchObject({ canImportGithub: true, items: [{ id, approved: false, canActivateAutomaticRuns: false }] });
    expect((await request(`${copy}/enable`, { revision: 2, enabled: true })).status).toBe(404);
    expect((await upload(managedCompiler)).status).toBe(404);
    expect((await access({ ...policy, revision: 3, allowLocalBuilds: true })).status).toBe(200);
    expect(await (await request(`${copy}/settings`)).json()).toEqual({ revision: 2, configuration });
    expect(await inventory()).toMatchObject({ items: [{ id, approved: true, enabled: false }] });
  }));

it('REQ-OPERATOR-013/044: an unrelated access save preserves an existing explicit compiler policy without exposing or silently rotating it', () =>
  withControls(async ({ registry, access, inventory, upload }) => {
    const previous = 'c'.repeat(40);
    const seeded = await registry.setManagementControls({ ...policy, localCompilerCommit: previous }, { email, expiresAt: Date.now() + 60_000 });
    expect(seeded.ok).toBe(true);
    const before = await (await access()).json();
    expect(before).toMatchObject({ revision: 1, allowLocalBuilds: true });
    expect(before).not.toHaveProperty('localCompilerCommit');
    const permissions = { ...policy.permissions, schedule: owner };
    const updated = await access({ ...policy, permissions, revision: 1 });
    expect(updated.status).toBe(200);
    const saved = await updated.json();
    expect(saved).toMatchObject({ ...policy, permissions, revision: 2, allowLocalBuilds: true });
    expect(saved).not.toHaveProperty('localCompilerCommit');
    expect((await upload(previous)).status).toBe(201);
    expect(await inventory()).toMatchObject({ items: [{ approved: true }] });
    expect((await access({ ...policy, permissions, revision: 2, allowLocalBuilds: true })).status).toBe(200);
    expect(await inventory()).toMatchObject({ items: [{ approved: true }] });
    expect((await upload(managedCompiler)).status).toBe(400);
    expect((await access({ ...policy, permissions, revision: 3, allowLocalBuilds: false })).status).toBe(200);
    expect((await access({ ...policy, permissions, revision: 4, allowLocalBuilds: true })).status).toBe(200);
    expect(await inventory()).toMatchObject({ items: [{ approved: false }] });
    expect((await upload(previous)).status).toBe(400);
  }));
