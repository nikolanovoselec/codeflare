/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as pool, runInDurableObject } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { compileOperatorPackage } from '../../../scripts/operator-package/compiler.mjs';
import type { Env } from '../../types';
import { D1SessionRepository, type D1Session } from '../../lib/session-repository';
import { requireOperatorPrincipal } from '../../lib/operator-identity';
import { signSessionJWT, SESSION_JWT_AUD } from '../../lib/session-jwt';
import { OperatorRegistry } from '../../operators/registry';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { grantOperatorRequest, handleAgentLifecycle } from '../../operators/agent-lifecycle';
import { releaseBriefPackage } from './fixtures/release-brief';
import { createMockKV } from '../helpers/mock-kv';

const compiler = 'c'.repeat(40), requestHash = 'f'.repeat(64);
const ref = { email: 'creator@example.test', bucket: 'creator-bucket', sessionId: 'ownersession' };
const scope = { through: 'test' as const, inference: false, repositories: ['owner/project'], writeRepositories: [], httpHosts: [], portalTools: [] };
const mode = { mode: 'everyone' as const, users: [], groups: [] };
const deny = { ...mode, mode: 'nobody' as const };
const limits = { inference: false, githubRead: true, githubWrite: false, httpHosts: [], portalTools: [], r2: false, automatic: false };
const controls = { managers: deny, ceiling: { capabilities: ['fetch'], resourceProfileIds: [] }, localCompilerCommit: compiler,
  permissions: { use: mode, createPrivate: mode, manageShared: deny, schedule: deny }, capabilityLimits: { private: limits, curated: limits } };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function build(fix = false, inference = false) {
  const { manifest, bundle } = releaseBriefPackage();
  const compiled = await compileOperatorPackage({ manifest: { ...manifest, requiredCapabilities: inference ? ['fetch', 'inference'] : ['fetch'] },
    bundle: { ...bundle, modules: { 'brief.js': { js: bundle.modules['brief.js'].js + (fix ? '\n// corrected' : '') } } },
    provenance: { origin: 'local', sourceCommit: bundle.sourceCommit, compilerCommit: compiler } });
  const files = new FormData();
  for (const [name, data] of compiled.files) files.append(name, new Blob([data.slice()]), name);
  return { files, digest: `${compiled.manifestDigest}.${compiled.bundleDigest}` };
}

it.each(['enterprise', 'onboarding'])('REQ-OPERATOR-043/045/070/075/099: reconciles a delegated build, interrupted test and corrected pin (%s)', async deployment => {
  const namespace = (pool as unknown as { OPERATOR_REGISTRY: DurableObjectNamespace }).OPERATOR_REGISTRY;
  await runInDurableObject(namespace.get(namespace.newUniqueId()), async (_, state) => {
    const kv = createMockKV();
    kv._set(`user:${ref.email}`, { role: 'user', subscriptionTier: 'standard' });
    const session = { ownerKey: ref.bucket, sessionId: ref.sessionId, agentType: 'pi', workspace: 'terminal', terminalMode: 'classic',
      lifecycleState: 'running', lifecycleGeneration: 7 } as D1Session;
    vi.spyOn(D1SessionRepository.prototype, 'getSession').mockImplementation(async (bucket, id) =>
      bucket === ref.bucket && id === ref.sessionId ? session : null);
    const started: string[] = [];
    let grantOwner = '', terminal = false, repairable = false;
    const prepared = new Map<string, { startVerifier: string; installationId: string }>();
    const activities = { getByName: (id: string) => ({
      prepareAuthorized: async (intent: { startVerifier: string; installationId: string; activityId: string }) => {
        expect(intent.activityId).toBe(id);
        if (prepared.has(id)) throw Error('duplicate');
        prepared.set(id, intent); return { ok: true };
      },
      start: async (capability: string) => {
        expect(Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(capability))).toString('hex')).toBe(prepared.get(id)?.startVerifier);
        started.push(id);
        if (started.length === 1) throw Error('lost response after commit');
        return { ok: true };
      },
      getRuntimePlan: async () => null,
      getBrowserSummary: async (owner: string) => owner === grantOwner && started.includes(id) ? { activityId: id } : null,
      getPreparedInstallationId: async () => prepared.get(id)?.installationId,
      getBrowserDetail: async () => ({ activityId: id, executionStatus: terminal ? 'completed' : 'failed', result: terminal ? { summary: 'v2' } : null }),
      getDispatcherDiagnostics: async () => ({ activityId: id, consistency: 'stable-binding', parent: { journal: { unresolved: repairable ? 0 : 1 }, executionStatus: terminal ? 'completed' : 'failed' } }),
      agentTestRepairable: async (owner: string) => owner === grantOwner && started.includes(id) && repairable && !terminal,
      cancelDrive: async () => ({ ok: false }),
    }) };
    const env = { ...(deployment === 'enterprise' ? { ENTERPRISE_MODE: 'active' } : { ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'test-only' }),
      ENCRYPTION_KEY: btoa('k'.repeat(32)), KV: kv, USAGE_DB: {}, OPERATOR_ACTIVITY: activities,
      CONTAINER: { getByName: () => ({ getPersonalPiSession: async () => ({ generation: 7, groups: [] }) }) } } as unknown as Env;
    const registry = new OperatorRegistry(state, env);
    Object.assign(env, { OPERATOR_REGISTRY: { getByName: () => registry } });
    const human = { email: ref.email, subject: 'verified', issuer: 'https://test.cloudflareaccess.com', audiences: ['app'], groups: [],
      issuedAt: 1, expiresAt: Math.floor(Date.now() / 1000) + 3600 };
    vi.stubGlobal('fetch', async () => Response.json({ user_uuid: human.subject, email: ref.email, groups: [] }));
    const principal = deployment === 'enterprise' ? { human, accessJwt: 'parent-only', routingGroups: [] } : await requireOperatorPrincipal(
      new Request('https://app.example.test/', { headers: { cookie: `codeflare_session=${await signSessionJWT({ email: ref.email, sub: '43', ghLogin: 'login', aud: SESSION_JWT_AUD }, 'test-only')}` } }), env, ref.email, true);
    grantOwner = await operatorOwnerKey(principal.human);
    const actor = { email: ref.email, expiresAt: human.expiresAt * 1000 };
    await registry.setManagementControls({ ...controls, revision: 0 }, actor);
    let sequence = Date.now() * 1000;
    const next = () => `7.${++sequence}.${crypto.randomUUID()}`;
    let submission = next();
    const grant = async (through: 'install' | 'test' = 'test', token = next()) => {
      submission = token;
      return grantOperatorRequest(env, ref, principal, { generation: 7, submission, requestHash, scope: { ...scope, inference: true, through } });
    };
    const text = 'Summarize releases from owner/project';
    const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex');
    const destination = { surface: 'chat' as const, conversation: 'selected' };
    await expect(grantOperatorRequest(env, ref, principal, { generation: 7, submission, requestHash, scope, text, destination })).rejects.toThrow();
    await expect(grantOperatorRequest(env, ref, principal, { generation: 7, submission, requestHash: hash, scope, text })).rejects.toThrow();
    await expect(grantOperatorRequest(env, ref, principal, { generation: 7, submission, requestHash: hash, scope, destination })).rejects.toThrow();
    const panel = await grantOperatorRequest(env, ref, principal, { generation: 7, submission, requestHash: hash, scope, text, destination });
    const panelHeaders = { 'x-codeflare-request': hash, 'x-codeflare-submission': submission,
      'x-codeflare-surface': 'chat', 'x-codeflare-conversation': 'selected' };
    const handoff = (action: string, extra: Record<string, string> = {}, body = action === 'status' ? '{}' : '') => handleAgentLifecycle(new Request(`https://operator.internal/v1/private/${action}`, {
      method: 'POST', headers: { ...panelHeaders, ...extra }, body,
    }), env, ref, {} as ExecutionContext);
    const prompt = (key: string) => handoff('prompt', { 'x-codeflare-request': key });
    const binding = { ...ref, generation: 7, id: panel.id };
    const receipt = () => registry.agentDelivery(binding, grantOwner);
    const ack = { 'x-codeflare-grant': panel.id, 'x-codeflare-revision': '0', 'x-codeflare-entry': 'aabbccdd' };
    expect(await receipt()).toEqual({ id: panel.id, generation: 7, destination, state: 'pending' });
    expect(await registry.agentDelivery(binding, 'other-owner')).toBeNull();
    expect(await registry.agentDelivery({ ...binding, generation: 8 }, grantOwner)).toBeNull();
    expect((await prompt(requestHash)).status).toBe(403);
    expect((await handoff('prompt', { 'x-codeflare-conversation': 'other' })).ok).toBe(false);
    expect((await handoff('prompt', { 'x-codeflare-surface': 'terminal' })).ok).toBe(false);
    expect((await handoff('delivered', ack)).ok).toBe(false);
    expect((await handoff('prompt', {}, '{}')).ok).toBe(false);
    const claims = await Promise.all([prompt(hash), prompt(hash)]);
    expect(claims.filter(result => result.ok)).toHaveLength(1);
    expect(await claims.find(result => result.ok)!.json()).toEqual({ id: panel.id, text });
    expect((await handoff('status')).ok).toBe(false);
    expect((await handoff('delivered', { ...ack, 'x-codeflare-grant': crypto.randomUUID() })).ok).toBe(false);
    expect((await handoff('delivered', { ...ack, 'x-codeflare-conversation': 'other' })).ok).toBe(false);
    expect(await receipt()).toMatchObject({ state: 'pending' });
    expect((await handoff('delivered', ack)).ok).toBe(true);
    expect(await receipt()).toEqual({ id: panel.id, generation: 7, destination, state: 'saved', entryId: 'aabbccdd' });
    expect((await handoff('delivered', { ...ack, 'x-codeflare-entry': 'bbccddee' })).ok).toBe(false);
    expect((await handoff('status')).ok).toBe(true);
    await expect(grantOperatorRequest(env, ref, { ...principal, human: { ...principal.human, expiresAt: 1 } },
      { generation: 7, submission: next(), requestHash, scope })).rejects.toThrow();
    const cancelEarly = (token: string) => handleAgentLifecycle(new Request('https://operator.internal/v1/private/cancel', {
      method: 'POST', body: '{}', headers: { 'x-codeflare-request': requestHash, 'x-codeflare-submission': token },
    }), env, ref, {} as ExecutionContext);
    // A panel lookup starts after issuance. An unverified later frame cannot fence an intervening valid submission.
    const cancelLookup = (token: string) => handleAgentLifecycle(new Request('https://operator.internal/v1/private/cancel', {
      method: 'POST', body: JSON.stringify({ issuedOnly: true }), headers: { 'x-codeflare-request': hash, 'x-codeflare-submission': token },
    }), env, ref, {} as ExecutionContext);
    const fresh = next(), unverified = next();
    expect((await cancelLookup(unverified)).ok).toBe(true);
    expect((await prompt(hash)).ok).toBe(false); // Restart cannot claim or cancel a previously saved handoff.
    expect((await cancelLookup(submission)).ok).toBe(true);
    expect(await receipt()).toMatchObject({ state: 'saved', entryId: 'aabbccdd' });
    await registry.revokeAgentRequest(binding, grantOwner);
    expect(await receipt()).toBeNull();
    expect((await prompt(hash)).status).toBe(403);
    await grant('install', fresh);
    expect(await registry.readAgentRequest({ ...ref, requestHash, submission: fresh })).toMatchObject({ submission: fresh });
    // One browser submission can be stopped before issuance. The same words are not the same turn.
    const impossible = `7.${Number.MAX_SAFE_INTEGER}.${crypto.randomUUID()}`;
    expect((await cancelEarly(impossible)).ok).toBe(false);
    await expect(grant('test', impossible)).rejects.toThrow();
    const aborted = next();
    expect((await cancelEarly(aborted)).ok).toBe(true);
    await expect(grant('test', aborted)).rejects.toThrow();
    for (const cancelled of [false, true]) {
      const earlier = next(), later = next();
      let resume!: () => void;
      const delayed = new Promise<void>(resolve => { resume = resolve; });
      const controlsNow = await registry.getManagementControls();
      vi.spyOn(registry, 'getManagementControls').mockImplementationOnce(async () => { await delayed; return controlsNow; });
      const late = grant('test', earlier);
      const newest = await grant('install', later);
      if (cancelled) expect((await cancelEarly(later)).ok).toBe(true);
      resume();
      await expect(late).rejects.toThrow();
      await expect(grant('test', later)).rejects.toThrow();
      await cancelEarly(earlier);
      const bound = await registry.readAgentRequest({ ...ref, requestHash, submission: later });
      if (cancelled) expect(bound).toBeNull();
      else expect(bound).toMatchObject({ id: newest.id, scope: { through: 'install', inference: false } });
    }
    let id = (await grant('install')).id;
    const first = await build(), fix = await build(true);
    const context = { exports: { OperatorRuntimeCapability: () => ({}) }, waitUntil: (work: Promise<unknown>) => { void work; } } as unknown as ExecutionContext;
    const send = async (action: string, revision = 0, body: unknown = {}, digest = first.digest, owner = ref) => {
      const multipart = body instanceof FormData;
      const response = await handleAgentLifecycle(new Request(`https://operator.internal/v1/private/${action}`, { method: 'POST',
        headers: { 'x-codeflare-request': requestHash, 'x-codeflare-submission': submission, ...(action === 'status' ? {} : { 'x-codeflare-grant': id,
          'x-codeflare-revision': String(revision), 'x-codeflare-build': digest }), ...(multipart ? {} : { 'content-type': 'application/json' }) },
        body: multipart ? body : JSON.stringify(body) }), env, owner, context);
      const text = await response.text();
      expect(text).not.toMatch(/parent-only|sessionJwt|accessJwt|startCapability|startVerifier|ciphertext/);
      return { status: response.status, data: JSON.parse(text) };
    };
    expect((await prompt(hash)).status).toBe(403);
    expect((await send('status')).data).toMatchObject({ id, revision: 0, compiler, scope: { inference: false } });
    const active = submission;
    submission = aborted;
    expect((await send('status')).status).toBe(403);
    submission = active;
    expect((await send('status', 0, {}, first.digest, { ...ref, email: 'other@example.test' })).status).toBe(403);
    expect((await send('status', 0, {}, first.digest, { ...ref, sessionId: 'othersession' })).status).toBe(403);
    expect((await send('test', 0, { invocation: {} })).status).not.toBe(200);
    const original = id;
    id = (await grant()).id;
    expect(id).not.toBe(original);
    const current = id; id = original;
    expect((await send('install', 0, first.files)).status).not.toBe(200);
    id = current;
    const requiresModel = await build(false, true);
    expect((await send('install', 0, requiresModel.files, requiresModel.digest)).status).not.toBe(200);
    expect((await send('status')).data).toMatchObject({ id, revision: 0, scope: { inference: false } });
    expect((await send('install', 0, fix.files)).status).not.toBe(200);
    expect((await send('install', 0, first.files)).status).toBe(200);
    const installed = (await send('status')).data;
    expect(installed).toMatchObject({ revision: 1, enabled: false, build: first.digest, trust: 'local-build' });
    expect((await send('install', 0, first.files)).status).not.toBe(200);
    const configuration = { repository: 'owner/project' };
    expect((await send('configure', 1, { configuration: { ...configuration, automatic: true } })).status).not.toBe(200);
    expect((await send('configure', 1, { configuration, ownerKey: grantOwner })).status).not.toBe(200);
    expect((await send('configure', 1, { configuration })).data).toMatchObject({ revision: 2, enabled: false });
    expect((await send('enable', 1)).status).not.toBe(200);
    expect((await send('enable', 2, {}, fix.digest)).status).not.toBe(200);
    expect((await send('enable', 2)).data).toMatchObject({ revision: 3, enabled: true });
    expect((await send('test', 3, { invocation: {} })).status).not.toBe(200);
    const run = (await send('status')).data.activityId;
    const inventory = async (ownerKey = grantOwner) => (await registry.listManagementInstallationPage({ ownerKey,
      email: ref.email, issuer: principal.human.issuer, groups: [], platformAdmin: true, useEligible: true, cursor: null })).items;
    expect(await inventory()).toMatchObject([{ id: installed.installationId, testActivityId: run }]);
    expect(await inventory('f'.repeat(64))).toEqual([]);
    expect(started).toEqual([run]);
    expect((await send('test', 3, { invocation: {} })).status).not.toBe(200);
    expect((await send('result', 3)).data).toMatchObject({ activityId: run, executionStatus: 'failed', diagnostics: { unresolved: 1 } });
    expect((await send('repair', 3, fix.files, fix.digest)).status).not.toBe(200);
    expect((await send('status')).data).toMatchObject({ installationId: installed.installationId, revision: 3, build: first.digest, activityId: run });
    expect(started).toEqual([run]);
    repairable = true;
    expect((await send('repair', 3, fix.files, fix.digest)).data).toMatchObject({ installationId: installed.installationId, revision: 4, enabled: false, build: fix.digest });
    expect((await registry.getManagementInstallation(installed.installationId, grantOwner))).toMatchObject({ ok: true, value: { configurationJson: JSON.stringify(configuration) } });
    expect((await inventory())[0]).not.toHaveProperty('testActivityId');
    expect((await send('enable', 4, {}, fix.digest)).status).toBe(200);
    terminal = true;
    const second = (await send('test', 5, { invocation: {} }, fix.digest)).data.activityId;
    expect(second).not.toBe(run);
    expect(await inventory()).toMatchObject([{ id: installed.installationId, testActivityId: second }]);
    expect(started).toEqual([run, second]);
    expect((await send('result', 5, {}, fix.digest)).data).toMatchObject({ activityId: second, executionStatus: 'completed', result: { summary: 'v2' } });
    session.lifecycleGeneration++;
    expect((await send('status')).status).toBe(403);
    session.lifecycleGeneration--;
    expect((await send('cancel', 5, {}, fix.digest)).status).toBe(200);
    expect((await inventory())[0]).not.toHaveProperty('testActivityId');
    expect((await send('status')).status).toBe(403);
    await grant();
    await registry.setManagementControls({ ...controls, revision: 1, permissions: { ...controls.permissions, createPrivate: deny } }, actor);
    expect((await send('status')).status).toBe(403);
    await expect(grant()).rejects.toThrow();
  });
});
