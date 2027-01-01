/// <reference types="@cloudflare/vitest-plugin/types" />
/** Compile and execute both pins. Only the identity provider, session lookup, Pi UI and agent's tool choices are fixtures. */
import { createHash } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { env as pool, runInDurableObject } from 'cloudflare:test';
import { afterEach, expect, it, vi } from 'vitest';
import { compileOperatorPackage } from '../../../scripts/operator-package/compiler.mjs';
import { directOperatorRequest } from '../../../web-ui/src/lib/operator-creation';
import type { Env } from '../../types';
import { resetAuthConfigCache } from '../../lib/access';
import { resetJWKSCache } from '../../lib/jwt';
import { SETUP_KEYS } from '../../lib/kv-keys';
import { requireOperatorPrincipal } from '../../lib/operator-identity';
import { D1SessionRepository, type D1Session } from '../../lib/session-repository';
import { SESSION_JWT_AUD, signSessionJWT } from '../../lib/session-jwt';
import { OperatorActivity } from '../../operators/activity';
import { grantOperatorRequest, handleAgentLifecycle } from '../../operators/agent-lifecycle';
import { requestGrant } from '../../operators/agent-request';
import { operatorOwnerKey } from '../../operators/browser-activity';
import { OperatorRegistry } from '../../operators/registry';
import { createMockKV } from '../helpers/mock-kv';
import { releaseBriefGitHub, releaseBriefPackage } from './fixtures/release-brief';
import { storeGithubConnection } from '../../lib/github-token';

const compiler = 'c'.repeat(40);
const ref = { email: 'creator@example.test', bucket: 'creator-bucket', sessionId: 'ownersession' };
const repository = 'owner/project';
const text = `Create a private Operator to report the configured repository ${repository}. Read only. No inference. Test it and repair errors.`;
const everyone = { mode: 'everyone' as const, users: [], groups: [] };
const nobody = { ...everyone, mode: 'nobody' as const };
const limits = { inference: false, githubRead: true, githubWrite: false, httpHosts: [], portalTools: [], r2: false, automatic: false };
const controls = { managers: nobody, ceiling: { capabilities: ['fetch'], resourceProfileIds: [] }, localCompilerCommit: compiler,
  permissions: { use: everyone, createPrivate: everyone, manageShared: nobody, schedule: nobody }, capabilityLimits: { private: limits, curated: limits } };

afterEach(() => { vi.restoreAllMocks(); resetAuthConfigCache(); resetJWKSCache(); });

async function login(env: Env, deployment: string, github?: (request: Request) => Promise<Response>) {
  const headers = new Headers();
  const domain = 'journey.cloudflareaccess.com', issuer = `https://${domain}`, audience = 'operators';
  const subject = 'creator-id', email = ref.email;
  if (deployment === 'enterprise') {
    await env.KV.put(SETUP_KEYS.AUTH_DOMAIN, domain);
    await env.KV.put(SETUP_KEYS.ACCESS_AUD, audience);
    const keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
    const jwk = { ...await crypto.subtle.exportKey('jwk', keys.publicKey) as JsonWebKey, kid: 'journey', alg: 'RS256', use: 'sig' };
    const now = Math.floor(Date.now() / 1000);
    const encode = (data: object) => Buffer.from(JSON.stringify(data)).toString('base64url');
    const data = `${encode({ alg: 'RS256', typ: 'JWT', kid: jwk.kid })}.${encode({ type: 'app', sub: subject, email,
      iss: issuer, aud: [audience], iat: now - 1, exp: now + 600 })}`;
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(data));
    const token = `${data}.${Buffer.from(signature).toString('base64url')}`;
    headers.set('cf-access-jwt-assertion', token);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (github && new URL(request.url).hostname === 'api.github.com') return github(request);
      if (request.url === `${issuer}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
      if (request.url === `${issuer}/cdn-cgi/access/get-identity` && request.headers.get('cookie') === `CF_Authorization=${token}`) {
        return Response.json({ user_uuid: subject, email, groups: [] });
      }
      throw Error('Unexpected upstream request');
    });
  } else {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (github) return github(new Request(input, init));
      throw Error('Unexpected upstream request');
    });
    const token = await signSessionJWT({ email, sub: '43', ghLogin: 'creator', aud: SESSION_JWT_AUD }, env.OAUTH_JWT_SECRET!);
    headers.set('cookie', `codeflare_session=${token}`);
  }
  return requireOperatorPrincipal(new Request('https://app.example.test/', { headers }), env, email, true);
}

// Forward each RPC into its own durable storage context, including the repair-time callback from Registry to Activity.
function owner<T extends object>(namespace: DurableObjectNamespace, name: string, create: (ctx: DurableObjectState) => T) {
  let instance: T | undefined;
  // Stubs belong to the calling I/O context, which changes on nested RPCs.
  return new Proxy({} as T, { get: (_, method) => (...args: unknown[]) => runInDurableObject(namespace.getByName(name), async (_pool, ctx) => {
    instance ??= create(ctx);
    const handler = Reflect.get(instance, method);
    if (typeof handler !== 'function') throw Error('Unknown RPC');
    return Reflect.apply(handler, instance, args);
  }) });
}

function workspace(surface: string, deployment: string) {
  const kv = createMockKV();
  kv._set(`user:${ref.email}`, { role: 'user', subscriptionTier: 'standard' });
  const session = { ownerKey: ref.bucket, sessionId: ref.sessionId, agentType: 'pi', workspace: 'terminal', terminalMode: 'classic',
    piSurface: surface === 'Code' ? 'terminal' : 'chat', lifecycleState: 'running', lifecycleGeneration: 7 } as D1Session;
  vi.spyOn(D1SessionRepository.prototype, 'getSession').mockImplementation(async (bucket, id) =>
    bucket === ref.bucket && id === ref.sessionId ? session : null);
  const bindings = pool as unknown as { LOADER: Env['LOADER']; OPERATOR_ACTIVITY: DurableObjectNamespace; OPERATOR_REGISTRY: DurableObjectNamespace };
  const activities = new Map<string, OperatorActivity>();
  const activity = (id: string) => {
    if (!activities.has(id)) activities.set(id, owner(bindings.OPERATOR_ACTIVITY, id, ctx => new OperatorActivity(ctx, env)));
    return activities.get(id)!;
  };
  const env = { ...(deployment === 'enterprise' ? { ENTERPRISE_MODE: 'active' } : { ONBOARDING_LANDING_PAGE: 'active', OAUTH_CLIENT_ID: 'app', OAUTH_JWT_SECRET: 'test-only' }),
    KV: kv, USAGE_DB: {}, ENCRYPTION_KEY: btoa('k'.repeat(32)), LOADER: bindings.LOADER,
    CONTAINER: { getByName: () => ({ getPersonalPiSession: async () => ({ generation: 7, groups: [] }) }) },
    OPERATOR_ACTIVITY: { getByName: activity, idFromName: (id: string) => bindings.OPERATOR_ACTIVITY.idFromName(id) },
    OPERATOR_REGISTRY: { getByName: () => registry } } as unknown as Env;
  const registry = owner(bindings.OPERATOR_REGISTRY, crypto.randomUUID(), ctx => new OperatorRegistry(ctx, env));
  return { env, registry, activities };
}

async function compileReport(outcome: 'invalid' | 'interrupted' | 'corrected', github = false) {
  const { manifest, bundle, provenance } = releaseBriefPackage();
  const corrected = outcome === 'corrected';
  const sourceCommit = corrected ? 'b'.repeat(40) : bundle.sourceCommit;
  const js = `export default { async fetch(request) {
    const { initialData: { configuration } } = await request.json();
    ${outcome === 'interrupted' ? 'return new Response(null, { status: 503 });' : ''}
    return Response.json({ kind: 'complete', checkpoint: null, result: { ${outcome === 'corrected' ? 'repository' : 'wrongField'}: configuration.repository } });
  } };`;
  return compileOperatorPackage({ manifest: { ...manifest, name: 'Repository report', requiredCapabilities: ['fetch'],
    outputSchema: { type: 'object', additionalProperties: false, required: ['repository'], properties: { repository: { type: 'string' } } } },
    bundle: { ...bundle, sourceCommit, modules: { 'brief.js': { js } } }, provenance: github
      ? { ...provenance, sourceCommit, workflow: { ...provenance.workflow, runId: corrected ? 702 : 701 } }
      : { origin: 'local', sourceCommit, compilerCommit: compiler } });
}

async function build(cwd: string, outcome: 'invalid' | 'interrupted' | 'corrected') {
  const compiled = await compileReport(outcome);
  for (const [file, bytes] of compiled.files) await writeFile(`${cwd}/${file}`, bytes);
  return `${compiled.manifestDigest}.${compiled.bundleDigest}`;
}

type PiContext = { cwd: string; hasUI: boolean; sessionManager: { getSessionId(): string }; ui: {
  onTerminalInput(listener: (frame: string) => unknown): () => void } };
type Handler = (event: { source?: string; text?: string }, ctx: PiContext) => Promise<unknown>;
type Tool = { execute(id: string, input: object, signal: undefined, update: undefined, ctx: PiContext): Promise<{ content: { text: string }[] }> };

async function conversation(env: Env, surface: string, submission: string, cwd: string, requestText = text) {
  const pending: Promise<unknown>[] = [];
  const runtime = { exports: { OperatorRuntimeCapability: () => { throw Error('Not a session Operator'); } },
    waitUntil: (work: Promise<unknown>) => pending.push(work) } as unknown as ExecutionContext;
  const events: Record<string, Handler> = {};
  let tool!: Tool, terminal!: (frame: string) => unknown;
  const ctx = { cwd, hasUI: true, sessionManager: { getSessionId: () => 'selected' },
    ui: { onTerminalInput(listener: typeof terminal) { terminal = listener; return () => {}; } } };
  // Load the shipped Node extension, not a reconstruction of its request headers or pin tracking.
  const { registerOperatorLifecycle } = await vi.importActual<{ registerOperatorLifecycle(pi: {
    on(name: string, handler: Handler): void; registerTool(definition: Tool): void;
  }, send: typeof fetch): void }>('../../../preseed/agents/pi/extensions/operator-lifecycle.ts');
  registerOperatorLifecycle({ on(name, handler) { events[name] = handler; }, registerTool(definition) { tool = definition; } },
    (input, { method, headers, body, signal } = {}) => {
      // In-process transport never follows redirects. This Workers compatibility date
      // rejects Node's redirect: 'error' when constructing a Request.
      return handleAgentLifecycle(new Request(input, { method, headers, body, signal, redirect: 'manual' }), env, ref, runtime);
    });
  await events.session_start({}, ctx);
  if (surface === 'Code') {
    expect(terminal(`\u001bPcodeflare;operator-input;${submission}\u001b\\`)).toEqual({ consume: true });
    await events.input({ source: 'interactive', text: requestText }, ctx);
  } else {
    expect(await events.input({ source: 'rpc', text: `${requestText}\n[codeflare-request:${submission}]` }, ctx)).toEqual({ action: 'transform', text: requestText });
  }
  return async (action: string, params = {}) => {
    const response = await tool.execute(action, { action, ...params }, undefined, undefined, ctx);
    await Promise.all(pending.splice(0));
    const value = response.content[0].text;
    expect(value).not.toMatch(/accessJwt|sessionJwt|startCapability|ciphertext|wrongField|owner-test-connection/);
    return value.startsWith('{') ? JSON.parse(value) : value;
  };
}

it.each(['enterprise', 'onboarding'].flatMap(deployment => ['Vibe', 'Code'].map(surface => ({ deployment, surface }))))(
  'REQ-OPERATOR-233: $deployment $surface delivers and corrects only the selected GitHub release', async ({ deployment, surface }) => {
    const { env, registry, activities } = workspace(surface, deployment);
    const token = 'owner-test-connection';
    const first = await compileReport('invalid', true), second = await compileReport('corrected', true);
    const initial = await releaseBriefGitHub(first.files);
    const correction = await releaseBriefGitHub(second.files, { sourceCommit: 'b'.repeat(40), runId: 702, offset: 1 });
    let source = initial;
    const principal = await login(env, deployment, async request => {
      const url = new URL(request.url);
      if (request.headers.get('authorization') !== `Bearer ${token}` || url.hostname !== 'api.github.com') return new Response(null, { status: 403 });
      if (url.pathname === '/repositories/417/contents/package.json') return Response.json({ operatorCompiler: {
        repository: 'nikolanovoselec/codeflare', commit: compiler } });
      return source.fetcher(request);
    });
    const admin = { email: 'admin@example.test', expiresAt: principal.human.expiresAt * 1000 };
    expect(await registry.setManagementControls({ ...controls, localCompilerCommit: null, revision: 0 }, admin)).toMatchObject({ ok: true });
    const request = `${text} Operator source: acme/release-brief`;
    const scope = directOperatorRequest(request);
    expect(scope).toMatchObject({ repositories: [repository], githubSource: 'acme/release-brief', writeRepositories: [] });
    const submission = `7.${Date.now() * 1000}.${crypto.randomUUID()}`;
    const input = { generation: 7, submission, requestHash: createHash('sha256').update(request).digest('hex') };
    await expect(grantOperatorRequest(env, ref, principal, requestGrant.parse({ ...input, scope: directOperatorRequest(text) }))).rejects.toThrow();
    const grant = await grantOperatorRequest(env, ref, principal, requestGrant.parse({ ...input, scope }));
    const run = await conversation(env, surface, submission, '/no-local-build', request);
    expect(await run('status')).toMatchObject({ id: grant.id, scope, revision: 0 });
    expect(await run('inspect')).toContain('OPERATOR_GITHUB_READ_REQUIRED');
    await storeGithubConnection(env, ref.bucket, { source: 'pat', accessToken: token });
    const selected = await run('inspect');
    expect(selected).toMatchObject({ version: 'v1', sourceCommit: 'a'.repeat(40), build: `${first.manifestDigest}.${first.bundleDigest}` });
    const pin = { build: selected.build, release: selected.release };
    source = correction;
    expect(await run('install', pin)).toContain('CHECK_PRIVATE_REQUEST_STATUS');
    expect(await run('status')).toMatchObject({ revision: 0 });
    source = initial;
    const installed = await run('install', pin);
    expect(installed).toMatchObject({ enabled: false, trust: 'github-release', version: 'v1', revision: 1, build: selected.build });
    const { installationId } = installed;
    expect(await run('configure', { configuration: { repository } })).toMatchObject({ revision: 2 });
    expect(await run('enable')).toMatchObject({ enabled: true });
    const failed = await run('test', { invocation: {} });
    expect(await run('result')).toMatchObject({ activityId: failed.activityId, executionStatus: 'failed', repairable: true });
    source = correction;
    const next = await run('inspect');
    expect(next).toMatchObject({ version: 'v2', sourceCommit: 'b'.repeat(40), build: `${second.manifestDigest}.${second.bundleDigest}` });
    expect(await run('repair', { build: next.build, release: pin.release })).toContain('CHECK_PRIVATE_REQUEST_STATUS');
    expect(await run('status')).toMatchObject({ installationId, activityId: failed.activityId, build: selected.build });
    expect(await run('repair', { build: next.build, release: next.release })).toMatchObject({ installationId, enabled: false, version: 'v2' });
    expect(await run('enable')).toMatchObject({ enabled: true });
    const passed = await run('test', { invocation: {} });
    expect(await run('result')).toMatchObject({ activityId: passed.activityId, executionStatus: 'completed', result: { repository } });
    expect([...activities.keys()]).toEqual([failed.activityId, passed.activityId]);
  });

const trials = ['enterprise', 'onboarding'].flatMap(deployment => [
  ...['Code', 'Vibe'].map(surface => ({ deployment, surface, outcome: 'invalid' })),
  { deployment, surface: 'Code', outcome: 'cancelled' },
  { deployment, surface: 'Vibe', outcome: 'revoked' },
]);
it.each([...trials, { deployment: 'enterprise', surface: 'Code', outcome: 'interrupted' }])(
  'REQ-OPERATOR-241: $deployment $surface executes and repairs only a confirmed private failure ($outcome)',
  async ({ deployment, surface, outcome }) => {
    const { env, registry, activities } = workspace(surface, deployment);
    const principal = await login(env, deployment);
    const ownerKey = await operatorOwnerKey(principal.human);
    const admin = { email: 'admin@example.test', expiresAt: principal.human.expiresAt * 1000 };
    expect(await registry.setManagementControls({ ...controls, revision: 0 }, admin)).toMatchObject({ ok: true });
    const submission = `7.${Date.now() * 1000}.${crypto.randomUUID()}`;
    const scope = directOperatorRequest(text);
    expect(scope).toMatchObject({ through: 'test', repositories: [repository], inference: false, writeRepositories: [] });
    const grant = await grantOperatorRequest(env, ref, principal, requestGrant.parse({ generation: 7, submission, scope,
      requestHash: createHash('sha256').update(text).digest('hex') }));
    const cwd = `/tmp/${crypto.randomUUID()}`;
    await mkdir(cwd);
    try {
      const run = await conversation(env, surface, submission, cwd);
      expect(await run('status')).toMatchObject({ id: grant.id, revision: 0, scope });
      const first = await build(cwd, outcome === 'interrupted' ? 'interrupted' : 'invalid');
      expect(await run('install', { directory: '.' })).toContain('Build changed');
      expect(await run('install', { directory: '.', build: 'different' })).toContain('Build changed');
      const installed = await run('install', { directory: '.', build: first });
      expect(installed).toMatchObject({ revision: 1, enabled: false, build: first });
      const { installationId } = installed;
      expect(await run('configure', { configuration: { repository } })).toMatchObject({ revision: 2, enabled: false });
      expect(await run('enable')).toMatchObject({ revision: 3, enabled: true });
      if (outcome === 'cancelled' || outcome === 'revoked') {
        // The Pi turn still has its original pin. A stop in the browser or a change of
        // permissions must prevent even the first test from being admitted.
        if (outcome === 'cancelled') {
          expect(await registry.revokeAgentRequest({ ...ref, generation: 7, id: grant.id }, ownerKey)).not.toBeNull();
        } else {
          expect(await registry.setManagementControls({ ...controls, revision: 1,
            permissions: { ...controls.permissions, createPrivate: nobody } }, admin)).toMatchObject({ ok: true });
        }
        expect(await run('test', { invocation: {} })).toContain('PRIVATE_REQUEST_UNAVAILABLE');
        expect(await run('status')).toContain('PRIVATE_REQUEST_UNAVAILABLE');
        expect(activities.size).toBe(0);
        return;
      }
      const failed = await run('test', { invocation: {} });
      expect(failed).toMatchObject({ installationId, activityId: expect.any(String) });
      const inspection = await run('result');
      if (outcome === 'interrupted') {
        expect(inspection).toMatchObject({ activityId: failed.activityId, executionStatus: 'unknown', repairable: false, result: null });
        const buildId = await build(cwd, 'corrected');
        expect(await run('repair', { directory: '.', build: buildId })).toContain('CHECK_PRIVATE_REQUEST_STATUS');
        expect(await run('status')).toMatchObject({ installationId, revision: 3, activityId: failed.activityId, build: first });
        expect(await run('test', { invocation: {} })).toContain('Do not repeat');
        expect([...activities.keys()]).toEqual([failed.activityId]);
        return;
      }
      expect(inspection).toMatchObject({ activityId: failed.activityId, executionStatus: 'failed', repairable: true,
        result: null, diagnostics: { operations: 0, unresolved: 0 } });
      const corrected = await build(cwd, 'corrected');
      expect(corrected).not.toBe(first);
      expect(await run('repair', { directory: '.', build: first })).toContain('Build changed');
      expect(await run('repair', { directory: '.', build: corrected })).toMatchObject({ installationId, enabled: false, revision: 4, build: corrected });
      expect(await run('enable')).toMatchObject({ installationId, revision: 5, enabled: true });
      const second = await run('test', { invocation: {} });
      expect(second.activityId).not.toBe(failed.activityId);
      const result = await run('result');
      expect(result).toMatchObject({ activityId: second.activityId, executionStatus: 'completed', result: { repository }, repairable: false,
        diagnostics: { operations: 0, unresolved: 0 } });
      expect(await run('result')).toEqual(result);
      expect(await run('test', { invocation: {} })).toContain('Do not repeat');
      expect(await run('cancel')).toMatchObject({ cancelled: true });
      expect(await run('result')).toContain('No matching user request');
      expect(await activities.get(failed.activityId)!.getBrowserSummary(ownerKey)).toMatchObject({ executionStatus: 'failed' });
      expect(await activities.get(second.activityId)!.getBrowserSummary('f'.repeat(64))).toBeNull();
      expect([...activities.keys()]).toEqual([failed.activityId, second.activityId]);
    } finally { await rm(cwd, { force: true, recursive: true }); }
  });
