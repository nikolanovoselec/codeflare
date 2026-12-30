/// <reference types="@cloudflare/vitest-plugin/types" />
import { describe, expect, it, vi } from 'vitest';
import { env, runInDurableObject } from 'cloudflare:test';
import { inspect } from 'node:util';
import { normalizeContext } from '@earendil-works/pi-ai';
import type { Env } from '../../types';
// Register the fixture's existing Access boundary before any production importer.
import {
  type DispatcherFixture, diagnosticSummary, diagnosticTraversal, diagnosticsBrowser, digest, fixture,
} from './fixtures/dispatcher-production';
import * as fixtureAccess from '../../lib/access';
import * as fixtureAig from '../../lib/aig-config';
import { SETUP_KEYS } from '../../lib/kv-keys';
import type { PiReasoningLevel } from '../../lib/reasoning-profiles';
import { type ConfiguredDispatcherInference, discoverDispatcherOwnerProfile, dispatcherSdkOwnerContext } from '../../operators/dispatcher-owner-inference';
import { initializeDiagnostics } from '../../operators/dispatcher-diagnostics-store';
import { readModelEvents } from '../../operators/dispatcher-model-stream';
import { dispatcherSdkCredentials, forwardDispatcherSdkHttp } from '../../operators/dispatcher-sdk-services';
import { setLogLevel } from '../../lib/logger';
import { normalCallback } from './fixtures/normal-dispatcher';
import { nativePiAuthFailure } from '../../operators/pi-auth-failure';
import { createOwnerRawCaptureStorage, createRawCapture, readRawCapture } from '../../operators/raw-capture-storage';

// Metadata-only Root: replace the external container lifecycle base, not Root's
// ownership/credential coordination. Native DO storage and RPC remain real; no
// container process or user-session Host is available in this lane.
vi.mock('@cloudflare/containers', async importOriginal => {
  const sdk = await importOriginal<typeof import('@cloudflare/containers')>();
  const { DurableObject } = await import('cloudflare:workers');
  return { ...sdk, Container: DurableObject };
});

// CI observed the original resolver executing while fixture replacements lived
// on a different namespace. Configure the original exports as well, acquiring
// them in the Runner context rather than performing loader I/O in DO callbacks.
const [access, r2, regime, aig] = await Promise.all([
  vi.importActual<typeof import('../../lib/access')>('../../lib/access'),
  vi.importActual<typeof import('../../lib/r2-client')>('../../lib/r2-client'),
  vi.importActual<typeof import('../../lib/r2-regime-state')>('../../lib/r2-regime-state'),
  vi.importActual<typeof import('../../lib/aig-config')>('../../lib/aig-config'),
]);

// Only trusted Activity calls can read settings and acquire request authentication.
// A correctly signed former installation is an untrusted caller, never an SDK peer.
// Security assertions must inspect actual bytes, including both private binary wire generations.
function retainedBinaryBytes(value: unknown): Uint8Array | undefined {
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  if ('binary' in value) {
    const binary = value.binary as { type?: unknown; encoding?: unknown; data?: unknown } | null;
    if (binary?.type === 'Uint8Array' && binary.encoding === 'base64' && typeof binary.data === 'string') {
      return Uint8Array.from(atob(binary.data), character => character.charCodeAt(0));
    }
  }
  const entries = Object.entries(value);
  if (entries.length && entries.every(([key, byte], index) => key === String(index)
    && Number.isInteger(byte) && byte >= 0 && byte <= 255)) return Uint8Array.from(entries.map(([, byte]) => byte));
}
function decodeRetainedBytes(value: unknown): unknown {
  const bytes = retainedBinaryBytes(value);
  if (bytes) return new TextDecoder().decode(bytes);
  if (Array.isArray(value)) return value.map(decodeRetainedBytes);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, decodeRetainedBytes(entry)]));
  return value;
}
const settingsKey = '.pi/agent/settings.json';
const authKey = '.pi/agent/auth.json';
const canary = 'PRIVATE_R2_SERVICES_CANARY_é🦊';
const managedSse = 'data: {"choices":[{"index":0,"delta":{"content":"managed"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
const providerId = 'openai';
const logical = { provider: providerId, model: 'gpt-5.4', api: 'openai-responses', reasoningLevel: 'low' };
const oldOAuth = { type: 'oauth', access: 'PRIVATE_R2_SERVICES_CANARY_old_access', refresh: `${canary}_old_refresh`, expires: Date.now() + 3_600_000, clientId: 'owner-issued-client', scopes: ['chatgpt.tokens.use.direct'] };
const other = { type: 'api_key', key: `${canary}_other_provider`, env: { PROJECT: 'unchanged' } };
const callback = (f: DispatcherFixture, path: string, body: unknown, headers?: Record<string, string>) =>
  f.capability.fetch(normalCallback(f.activityId, path, body, headers));
const config = (f: DispatcherFixture) => callback(f, 'pi/config', { operation: 'read' });
const gateway = (f: DispatcherFixture) => callback(f, 'gateway', { operation: 'read' });
// Public SDK TranscriptContext wire: the non-serializable SDK brand is not an HTTP field.
const modelContext = { messages: [{ role: 'user', content: 'Owner SDK transport input.', timestamp: 1 }] };
const modelAdmission = (f: DispatcherFixture, operationId = 'sdk-model-operation') =>
  callback(f, 'model-admission', { operationId, context: modelContext, options: { maxTokens: 16 } });
const credentials = (f: DispatcherFixture, body: Record<string, unknown>) => callback(f, 'pi/credentials', body);
const read = (f: DispatcherFixture) => credentials(f, { operation: 'read', providerId });
async function denied(response: Response, statuses = [403, 404, 503]) {
  expect(statuses).toContain(response.status);
  expect(response.headers.get('x-codeflare-sdk-model-response')).toBeNull();
  expect(await response.text()).not.toContain(canary);
}

/** Protected R2 wire: fixed GETs and conditional auth PUT only. */
function storageBoundary() {
  const objects = new Map<string, { body: string; etag: string }>();
  const escapedReads: string[] = [];
  const touchedKeys = new Set<string>();
  let ordinal = 0;
  let afterRead: ((path: string) => void | Promise<void>) | undefined;
  let responseOverride: ((path: string) => Response | undefined) | undefined;
  let requireSse = false;
  let beforeWrite: (() => void | Promise<void>) | undefined;
  const put = (key: string, value: unknown, bucket = 'owner-bucket') => {
    objects.set(`/${bucket}/${key}`, { body: JSON.stringify(value), etag: `"revision-${++ordinal}"` });
  };
  put(settingsKey, { defaultProvider: providerId, defaultModel: logical.model, defaultThinkingLevel: 'low',
    privateSetting: `${canary}_settings`, env: { SECRET: `${canary}_env` },
    extensions: [`${canary}_extension`], resources: { files: [`${canary}_resource`] } });
  put(authKey, { [providerId]: oldOAuth, other });
  put(authKey, { victim: { type: 'api_key', key: `${canary}_CROSS_OWNER` } }, 'foreign-bucket');
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const path = url.pathname;
    if (url.origin !== 'https://r2.example.test' || ![settingsKey, authKey]
      .some(key => path === `/owner-bucket/${key}`) || url.search || !['GET', 'PUT'].includes(request.method)
      || request.method === 'PUT' && path !== `/owner-bucket/${authKey}`) {
      escapedReads.push(`${request.method} ${request.url}`);
      return new Response(`${canary}_CROSS_OWNER`, { status: 403 });
    }
    touchedKeys.add(path);
    if (requireSse && (request.headers.get('x-amz-server-side-encryption-customer-algorithm') !== 'AES256'
      || !request.headers.get('x-amz-server-side-encryption-customer-key')
      || !request.headers.get('x-amz-server-side-encryption-customer-key-md5'))) return new Response(null, { status: 403 });
    if (request.method === 'PUT') {
      const action = beforeWrite; beforeWrite = undefined; await action?.();
      const object = objects.get(path);
      if (!object || request.headers.get('if-match') !== object.etag) return new Response(null, { status: 412 });
      put(authKey, JSON.parse(await request.text()));
      return new Response(null, { headers: { etag: objects.get(path)!.etag } });
    }
    const object = objects.get(path);
    const response = responseOverride?.(path) ?? (object ? new Response(object.body,
      { headers: { etag: object.etag, 'content-type': 'application/json' } }) : new Response(null, { status: 404 }));
    const action = afterRead; afterRead = undefined; await action?.(path);
    return response;
  };
  return { fetcher, escapedReads, touchedKeys, put,
    value: (key: string) => JSON.parse(objects.get(`/owner-bucket/${key}`)!.body),
    etag: (key: string) => objects.get(`/owner-bucket/${key}`)!.etag,
    beforeWrite: (action: () => void | Promise<void>) => { beforeWrite = action; },
    afterRead: (action: (path: string) => void | Promise<void>) => { afterRead = action; },
    override: (action: (path: string) => Response | undefined) => { responseOverride = action; },
    requireSse: () => { requireSse = true; },
  };
}
// Exercise the public SDK's real auth resolver, replacing only external OAuth HTTP.
const tokenUrl = 'https://auth.openai.com/api/accounts/oauth/token';
function oauthBoundary(reply: (request: Request, ordinal: number) => Promise<Response> = async () => {
  throw new Error('Fresh OAuth must not exchange tokens');
}) {
  const requests: Request[] = [];
  const original = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url !== tokenUrl) return original(request);
    requests.push(request.clone());
    const response = reply(request, requests.length);
    // Observe the fixture-owned promise before forwarding across the DO I/O
    // boundary. Await the original rejection so the real SDK still handles it.
    void response.catch(() => undefined);
    return await response;
  });
  return requests;
}
const renewedAccess = 'PRIVATE_R2_SERVICES_CANARY_renewed_access';
const renewedRefresh = `${canary}_renewed_refresh`;
const tokenReply = () => Response.json({ access_token: renewedAccess, refresh_token: renewedRefresh,
  expires_in: 3600, scope: 'openid chatgpt.tokens.use.direct' });
type Store = ReturnType<typeof storageBoundary>;
const laneStores = new WeakMap<DispatcherFixture, Store>();
async function lane(run: (f: DispatcherFixture, store: Store, metadataEnvironment: Env) => Promise<void>, native = true,
  realInterceptors = false, limits: { delegated?: boolean; operationLimit?: number; inferenceRequestBytes?: number; managedProviderDefault?: boolean;
    nativeProviderDefault?: boolean; nativeNullProfile?: boolean; loggingEnabled?: boolean } = {}) {
  return fixture(async f => {
    const store = storageBoundary();
    laneStores.set(f, store);
    if (limits.nativeProviderDefault || limits.nativeNullProfile) {
      const { defaultThinkingLevel: _thinking, ...saved } = store.value(settingsKey);
      store.put(settingsKey, saved);
    }
    const cleanups: Array<() => void> = [];
    const spy = <T extends { mockRestore(): void }>(value: T) => { cleanups.push(() => value.mockRestore()); return value; };
    // Reuse the shared fixture's external identity/configuration behavior on the
    // original exports used by the application. Real invoker checks stay intact.
    spy(vi.spyOn(access, 'resolveOperatorGroupIdentity')).mockImplementation(fixtureAccess.resolveOperatorGroupIdentity);
    spy(vi.spyOn(access, 'observeOperatorAccessIdentity')).mockImplementation(fixtureAccess.observeOperatorAccessIdentity);
    spy(vi.spyOn(access, 'operatorAccessSessionCurrent')).mockImplementation(fixtureAccess.operatorAccessSessionCurrent);
    spy(vi.spyOn(access, 'resolveBucketName')).mockImplementation(fixtureAccess.resolveBucketName);
    spy(vi.spyOn(access, 'resolveSessionAccessGroup')).mockImplementation(fixtureAccess.resolveSessionAccessGroup);
    spy(vi.spyOn(access, 'loadEnterpriseRouteConfig')).mockImplementation(fixtureAccess.loadEnterpriseRouteConfig);
    spy(vi.spyOn(access, 'requireOperatorHumanContext')).mockImplementation((...args) => fixtureAccess.requireOperatorHumanContext(...args));
    spy(vi.spyOn(aig, 'getAigConfig')).mockImplementation(fixtureAig.getAigConfig);
    // The existing bucket-owner DO is metadata, not a running user container.
    // Keep that real coordination boundary while denying every user-session Host.
    const metadataNamespace = (env as unknown as Env).CONTAINER;
    const metadataName = 'bucket-owner:owner-bucket';
    const metadataId = metadataNamespace.idFromName(metadataName);
    const parent = (await f.activity.getRuntimePlan())!;
    const metadata = metadataNamespace.get(metadataId) as unknown as {
      claimBucketOwner(email: string, allowInitialClaim: boolean): Promise<'owned' | 'conflict' | 'ambiguous'>;
    };
    // Match the ownership claim normally established by production resolveBucketName.
    if (await metadata.claimBucketOwner(parent.executionContext.owner.email, true) !== 'owned') {
      throw new Error('Owner metadata fixture claim failed');
    }
    const onlyMetadataName = (name: string) => {
      if (name !== metadataName) throw new Error('User-session Host access is unavailable');
      return metadataId;
    };
    f.environment.CONTAINER = {
      idFromName: onlyMetadataName,
      get: (id: DurableObjectId) => {
        if (id.toString() !== metadataId.toString()) throw new Error('User-session Host access is unavailable');
        return metadataNamespace.get(id);
      },
      getByName: (name: string) => metadataNamespace.get(onlyMetadataName(name)),
    } as Env['CONTAINER'];
    spy(vi.spyOn(r2, 'createR2Client')).mockImplementation(() => ({ fetch: store.fetcher }) as unknown as ReturnType<typeof r2.createR2Client>);
    spy(vi.spyOn(regime, 'getRegimeState')).mockResolvedValue({ status: 'ready', regime: 'plain', generation: 1 });
    spy(vi.spyOn(regime, 'isBucketMigrating')).mockResolvedValue(false);
    spy(vi.spyOn(regime, 'isR2SseDisabledForBucket')).mockResolvedValue(true);
    // External strict-Gateway transport reaches the selected HTTP ledger; the
    // real Root egress interceptor and its fail-closed checks remain in the path.
    f.environment.EGRESS = { fetch: (request: Request) => globalThis.fetch(request) } as Env['EGRESS'];
    vi.stubGlobal('fetch', async () => { throw new Error('Unapproved outbound request'); });
    // Public test API, real Root metadata instance: credential storage executes
    // with this environment, not the Activity fixture's separate configuration.
    let metadataEnvironment!: Env;
    await runInDurableObject(metadataNamespace.get(metadataId), instance => {
      metadataEnvironment = (instance as unknown as { env: Env }).env;
    });
    const environmentKeys = ['ENCRYPTION_KEY', 'R2_ACCOUNT_ID', 'R2_ENDPOINT', 'ENTERPRISE_MODE'] as const;
    const originalEnvironment = environmentKeys.map(key => ({ key,
      present: Object.hasOwn(metadataEnvironment, key), value: metadataEnvironment[key] }));
    for (const key of environmentKeys) metadataEnvironment[key] = f.environment[key];
    const previousGateway = { KV: metadataEnvironment.KV, EGRESS: metadataEnvironment.EGRESS };
    Object.assign(metadataEnvironment, { KV: f.environment.KV, EGRESS: f.environment.EGRESS });
    try { await run(f, store, metadataEnvironment); }
    finally {
      Object.assign(metadataEnvironment, previousGateway);
      for (const { key, present, value } of originalEnvironment) {
        if (present) metadataEnvironment[key] = value;
        else delete metadataEnvironment[key];
      }
      cleanups.reverse().forEach(cleanup => cleanup());
    }
  }, { managedInference: true, repositoryOnly: true, recovery: true,
    nativeInference: native, realInterceptors, ...limits });
}
async function resolveProfile(f: DispatcherFixture, signal?: AbortSignal, privateArchive?: (stage: string, value: unknown) => void) {
  const plan = (await f.activity.getRuntimePlan())!;
  return (await discoverDispatcherOwnerProfile({ generation: 1, plan, env: f.environment, signal,
    raw: { activityId: f.activityId, generation: 1, privateArchive }, current: () => f.activity.dispatcherGenerationCurrent(1) })).selection;
}
async function admitted(f: DispatcherFixture) {
  const plan = (await f.activity.getRuntimePlan())!;
  const { selection } = await discoverDispatcherOwnerProfile({ generation: 1, plan, env: f.environment, current: async () => true });
  await seedAssessment(f, selection);
  laneStores.get(f)?.touchedKeys.clear();
}

// Credential tests start at an admitted private Activity. A blanket HTTP refusal
// is not evidence that the actual metadata RPC, SDK resolver or CAS is safe.
async function admitCredential(f: DispatcherFixture, profile = logical) {
  const identity = { source: 'pi-native', ...profile };
  await seedAssessment(f, { ...identity, profileDigest: await digest(JSON.stringify(identity)) } as ConfiguredDispatcherInference);
}
async function seedAssessment(f: DispatcherFixture, configuredSelection: ConfiguredDispatcherInference) {
  const plan = (await f.activity.getRuntimePlan())!;
  await f.mutateEvidence(async storage => {
    const admission = (await storage.get<Record<string, unknown>>('admission'))!;
    const binding = { generation: 1, inputDigest: plan.receipt.intentDigest, artifactDigest: f.artifactDigest };
    await initializeDiagnostics(storage, binding);
    await storage.put({ 'dispatcher:journal': { generation: 1, count: 0, nextOrdinal: 0, unresolved: 0 },
    admission: { ...admission, configuredSelection, diagnosticsVersion: 1, diagnosticBinding: binding,
      drive: { status: 'running', generation: 1, checkpoint: null, result: null } },
    'dispatcher:lease': { generation: 1, hosting: 'application', status: 'running', configuredSelection,
      inputDigest: plan.receipt.intentDigest, artifactDigest: f.artifactDigest, expiresAt: plan.deadline,
      assessment: { id: `${f.activityId}.${'b'.repeat(64)}`, tools: [] }, application: { delivery: { token: 'private', ordinal: 1 } } } });
  });
}
async function privateCredential(f: DispatcherFixture, signal?: AbortSignal) {
  const plan = (await f.activity.getRuntimePlan())!;
  return dispatcherSdkCredentials({ plan, generation: 1, env: f.environment, signal,
    current: () => f.activity.dispatcherGenerationCurrent(1) });
}

async function generate(f: DispatcherFixture, prompt = 'Owner SDK transport input.') {
  const context = normalizeContext({ messages: [{ role: 'user', content: prompt, timestamp: 1 }] });
  const response = await f.activity.streamAssessmentModel(`${f.activityId}.${'b'.repeat(64)}`, context);
  return readModelEvents(response, () => undefined);
}

// REQ-007 AC1/2 and 047 AC1/2/3: owner default, constrained by all four grants.
async function managedOwner(f: DispatcherFixture, options: {
  reasoning?: 'low' | null; deniedScope?: number; denial?: 'route' | 'reasoning';
  missingRoute?: boolean; eligibleRoutes?: string[]; supportedReasoning?: PiReasoningLevel[];
} = {}) {
  await admitted(f);
  const plan = (await f.activity.getRuntimePlan())!;
  if (!('selection' in plan.receipt)) throw new Error('Expected management receipt');
  const live = await f.environment.OPERATOR_REGISTRY!.getByName('registry')
    .resolveManagementExecution(plan.receipt.selection.installation.id);
  if (!live.ok) throw new Error('Expected current management grants');
  const pinned = plan.receipt.selection;
  const policies = [pinned.installation.policy, pinned.operator.policy,
    live.value.installation.policy, live.value.operator.policy];
  policies.forEach((policy, index) => {
    policy.inference = { allowedSources: ['managed'], routeIds: ['approved', 'policy-default'],
      defaultRouteId: 'policy-default', reasoningLevels: ['off', 'low', 'medium'],
      defaultReasoningLevel: 'off', inheritUserDefaults: false };
    if (index === options.deniedScope) {
      if (options.denial === 'route') policy.inference.routeIds = ['policy-default'];
      else policy.inference.reasoningLevels = ['off', 'medium'];
    }
  });
  pinned.installation.policy.inference!.defaultRouteId = null;
  const routes = await fixtureAccess.loadEnterpriseRouteConfig(f.environment, []);
  const routeConfig = { ...routes, routeCatalog: options.eligibleRoutes ?? ['approved', 'policy-default'],
    defaultRoute: options.missingRoute ? '' : 'approved', defaultReasoning: options.reasoning === null ? '' : 'low',
    ...(options.supportedReasoning ? { routeReasoningLevels: { approved: options.supportedReasoning } } : {}),
    piDefaultSource: 'managed' as const, allowPersonalPiProviders: true };
  const routeBoundary = vi.spyOn(access, 'loadEnterpriseRouteConfig').mockResolvedValue(routeConfig);
  const grants = structuredClone({ pinned, live: live.value });
  return {
    select: (selection?: ConfiguredDispatcherInference) => dispatcherSdkOwnerContext({ plan, generation: 1, env: f.environment,
      current: () => f.activity.operatorGenerationCurrent(1) }, selection),
    changeAccountDefaults: (route: string, reasoning: string) => routeBoundary.mockResolvedValue({ ...routeConfig,
      defaultRoute: route, defaultReasoning: reasoning }),
    unchanged: () => expect({ pinned, live: live.value }).toEqual(grants),
  };
}

const managedSelection = (routeId = 'approved', reasoningLevel: 'low' | 'off' = 'low'): ConfiguredDispatcherInference => ({
  source: 'managed', provider: 'codeflare-gateway', model: routeId, routeId,
  api: 'openai-completions', reasoningLevel, profileDigest: 'a'.repeat(64),
});

describe('REQ-OPERATOR-007/047: Dispatcher owner Gateway default', () => {
  it('selects the owner Gateway default despite different policy defaults and personal Pi permission', () => lane(async f => {
    const owner = await managedOwner(f);
    expect(await owner.select()).toMatchObject({ source: 'managed', managed: { routeId: 'approved', reasoningLevel: 'low' } });
    owner.unchanged();
  }, false));

  it('a new selection follows the changed owner default while a pinned assessment refuses drift', () => lane(async f => {
    const owner = await managedOwner(f);
    const selection = managedSelection();
    expect(await owner.select(selection)).toMatchObject({ managed: { routeId: 'approved', reasoningLevel: 'low' } });
    owner.changeAccountDefaults('policy-default', 'medium');
    await expect(owner.select(selection)).rejects.toThrow('Owner managed selection changed');
    expect(await owner.select()).toMatchObject({ managed: { routeId: 'policy-default', reasoningLevel: 'medium' } });
    owner.unchanged();
  }, false));

  it.each([
    { scope: 'admitted installation', index: 0 }, { scope: 'admitted operator', index: 1 },
    { scope: 'current installation', index: 2 }, { scope: 'current operator', index: 3 },
  ].flatMap(scope => [false, true].map(delegated => ({ ...scope, delegated }))))('refuses owner route denied by $scope without substitution or grant mutation (delegated=$delegated)', ({ index, delegated }) => lane(async f => {
    const owner = await managedOwner(f, { deniedScope: index, denial: 'route' });
    if (delegated) f.revokeSession();
    await expect(owner.select()).rejects.toMatchObject({ code: 'ROUTE_NOT_ELIGIBLE' });
    owner.unchanged();
  }, false, false, { delegated }));

  it.each([
    { scope: 'admitted installation', index: 0 }, { scope: 'admitted operator', index: 1 },
    { scope: 'current installation', index: 2 }, { scope: 'current operator', index: 3 },
  ].flatMap(scope => [false, true].map(delegated => ({ ...scope, delegated }))))('refuses owner Low denied by $scope without substitution or grant mutation (delegated=$delegated)', ({ index, delegated }) => lane(async f => {
    const owner = await managedOwner(f, { deniedScope: index, denial: 'reasoning' });
    if (delegated) f.revokeSession();
    await expect(owner.select()).rejects.toMatchObject({ code: 'REASONING_NOT_ELIGIBLE' });
    owner.unchanged();
  }, false, false, { delegated }));

  it('refuses the owner default excluded by the eligible catalog without substitution', () => lane(async f => {
    const owner = await managedOwner(f, { eligibleRoutes: ['policy-default'] });
    await expect(owner.select()).rejects.toMatchObject({ code: 'ROUTE_NOT_ELIGIBLE' });
    owner.unchanged();
  }, false));

  it('refuses explicit Low unsupported by the known route profile without substituting Off', () => lane(async f => {
    const owner = await managedOwner(f, { supportedReasoning: ['off', 'medium'] });
    await expect(owner.select()).rejects.toMatchObject({ code: 'REASONING_NOT_ELIGIBLE' });
    owner.unchanged();
  }, false));

  it('retains owner provider-default null rather than forcing policy Off', () => lane(async f => {
    const owner = await managedOwner(f, { reasoning: null, supportedReasoning: ['off'] });
    expect(await owner.select()).toMatchObject({ source: 'managed', managed: { routeId: 'approved', reasoningLevel: null } });
    owner.unchanged();
  }, false));

  it('missing owner default refuses with ROUTE_SELECTION_REQUIRED despite an approved alternative', () => lane(async f => {
    const owner = await managedOwner(f, { missingRoute: true });
    await expect(owner.select()).rejects.toMatchObject({ code: 'ROUTE_SELECTION_REQUIRED' });
    owner.unchanged();
  }, false));

  it.each([
    { changed: 'route', selection: managedSelection('policy-default') },
    { changed: 'reasoning', selection: managedSelection('approved', 'off') },
  ])('refuses a changed already selected $changed without substitution or grant mutation', ({ selection }) => lane(async f => {
    const owner = await managedOwner(f);
    expect(await owner.select(managedSelection())).toMatchObject({ managed: { routeId: 'approved', reasoningLevel: 'low' } });
    await expect(owner.select(selection)).rejects.toThrow('Owner managed selection changed');
    owner.unchanged();
  }, false));
});

// Requirements: 007 AC4/5/6; 047 AC1/2/3/5; 048 AC2/5/6 + native/default constraints; 058 AC1.
// REQ-OPERATOR-100, REQ-OPERATOR-102, REQ-OPERATOR-105: Extracted owner authentication and inference contracts.
describe('REQ-OPERATOR-007/047/048/058: owner R2 private service contracts', () => {
  it('pins the saved built-in logical profile with zero Host catalog and no source-session descriptor', () => lane(async (f, store) => {
    await admitted(f);
    const plan = (await f.activity.getRuntimePlan())!;
    // Native ON has no managed route defaults; the legacy installation field is inert.
    expect(plan.receipt).toMatchObject({ selection: { installation: { piReasoningOverride: 'low',
      policy: { inference: { routeIds: [], defaultRouteId: null } } } } });
    expect(await dispatcherSdkOwnerContext({ plan, generation: 1, env: f.environment,
      current: () => f.activity.operatorGenerationCurrent(1) })).toMatchObject({ source: 'pi-native' });
    expect(await resolveProfile(f)).toEqual({ source: 'pi-native', ...logical,
      profileDigest: await digest(JSON.stringify({ source: 'pi-native', ...logical })) });
    expect((await f.activity.getRuntimePlan())!.configuredSelection).toMatchObject({ source: 'pi-native', ...logical });
    expect(JSON.stringify(await Promise.all(f.childSubmissions.map(request => request.clone().text())))).not.toMatch(/ownerhost123|sessionGeneration|private\.jwt/);
    expect(await privateCredential(f)).toEqual({ auth: { apiKey: oldOAuth.access } });
    expect(store.touchedKeys).toEqual(new Set([settingsKey, authKey].map(key => `/owner-bucket/${key}`)));
    expect(store.escapedReads).toEqual([]);
  }));

  it('preserves inherited Dispatcher native reasoning and the admitted identity on a cold read', () => lane(async (f, store) => {
    store.put(settingsKey, { defaultProvider: providerId, defaultModel: logical.model, defaultThinkingLevel: 'low' });
    await admitted(f);
    const selection = (await f.activity.getRuntimePlan())!.configuredSelection;
    expect(selection).toMatchObject({ source: 'pi-native', ...logical });
    await f.mutateEvidence(async storage => {
      const saved = await storage.get('admission');
      const cold = f.restart();
      expect((await cold.getBrowserDetail())?.inferenceSelection).toEqual({ ...selection, reasoningSource: 'inherited' });
      expect((await cold.getRuntimePlan())?.configuredSelection).toEqual(selection);
      expect(await storage.get('admission')).toEqual(saved);
    });
  }, true, false, { nativeProviderDefault: true, loggingEnabled: false }));

  it('admits normal native provider-default when approved without inventing an explicit reasoning level', () => lane(async f => {
    await admitted(f);
    const selected = (await f.activity.getRuntimePlan())!.configuredSelection;
    expect(selected).toMatchObject({ source: 'pi-native', provider: providerId, model: logical.model, reasoningLevel: null });
    expect((await f.activity.getBrowserDetail())?.inferenceSelection).toMatchObject({
      source: 'pi-native', provider: providerId, model: logical.model, reasoningLevel: null });
    expect(await resolveProfile(f)).toEqual((await f.activity.getRuntimePlan())!.configuredSelection);
  }, true, false, { nativeProviderDefault: true }));

  it('provider-default owner R2 discovery ignores legacy installation Low without relabelling its receipt', () => lane(async f => {
    await admitted(f);
    expect((await f.activity.getRuntimePlan())?.receipt).toMatchObject({
      selection: { installation: { piReasoningOverride: 'low' } } });
    expect((await f.activity.getRuntimePlan())?.configuredSelection).toMatchObject({ reasoningLevel: null });
    expect((await f.activity.getBrowserDetail())?.inferenceSelection).toMatchObject({
      source: 'pi-native', reasoningLevel: null, reasoningSource: 'inherited' });
    expect(await resolveProfile(f)).toEqual((await f.activity.getRuntimePlan())!.configuredSelection);
  }, true, false, { nativeNullProfile: true }));

  it('inherits exact-model R2 Off instead of global High or legacy installation Low without changing saved preferences', () => lane(async (f, store) => {
    store.put(settingsKey, { defaultProvider: providerId, defaultModel: logical.model, defaultThinkingLevel: 'high',
      modelThinkingLevels: { [`${providerId}/${logical.model}`]: 'off' } });
    // Explicitly approve Off at every original/current scope, without changing the legacy field.
    const plan = (await f.activity.getRuntimePlan())!;
    if (!('selection' in plan.receipt)) throw new Error('Expected installation receipt');
    const current = await f.environment.OPERATOR_REGISTRY!.getByName('registry')
      .resolveManagementExecution(plan.receipt.selection.installation.id);
    if (!current.ok) throw new Error('Expected current grants');
    for (const policy of [current.value.operator.policy, current.value.installation.policy]) {
      policy.inference!.reasoningLevels.push('off');
    }
    await f.mutateEvidence(async storage => {
      const state = (await storage.get<any>('admission'))!;
      for (const policy of [state.receipt.selection.operator.policy, state.receipt.selection.installation.policy]) {
        policy.inference.reasoningLevels.push('off');
      }
      await storage.put('admission', state);
    });
    const saved = store.value(settingsKey);
    await admitted(f);
    expect((await f.activity.getRuntimePlan())?.configuredSelection).toMatchObject({ reasoningLevel: 'off' });
    expect((await f.activity.getBrowserDetail())?.inferenceSelection).toMatchObject({ reasoningLevel: 'off', reasoningSource: 'inherited' });
    expect(await resolveProfile(f)).toMatchObject({ reasoningLevel: 'off' });
    expect(store.value(settingsKey)).toEqual(saved);
  }));

  it.each(['medium', 'high'])('REQ-OPERATOR-007: normal Native admits saved R2 %s independently of Gateway Low', level => lane(async (f, store) => {
    store.put(settingsKey, { defaultProvider: providerId, defaultModel: logical.model, defaultThinkingLevel: level });
    const saved = store.value(settingsKey);
    const original = (await f.activity.getRuntimePlan())!.receipt;
    if (!('selection' in original)) throw new Error('Expected management receipt');
    const policies = structuredClone([original.selection.operator.policy, original.selection.installation.policy]);
    expect(policies.map(policy => policy.inference?.reasoningLevels)).toEqual([['low'], ['low']]);
    await admitted(f);
    expect((await f.activity.getRuntimePlan())?.configuredSelection).toMatchObject({ source: 'pi-native', reasoningLevel: level });
    expect((await f.activity.getBrowserDetail())?.inferenceSelection).toMatchObject({ reasoningLevel: level, reasoningSource: 'inherited' });
    expect(await resolveProfile(f)).toEqual((await f.activity.getRuntimePlan())!.configuredSelection);
    const retained = (await f.activity.getRuntimePlan())!.receipt;
    if (!('selection' in retained)) throw new Error('Expected management receipt');
    expect([retained.selection.operator.policy, retained.selection.installation.policy]).toEqual(policies);
    expect(store.value(settingsKey)).toEqual(saved);
  }));

  it.each((['original-operator', 'original-installation', 'current-operator', 'current-installation'] as const)
    .flatMap(scope => (['source', 'inference'] as const).flatMap(check => [false, true].map(delegated => ({ scope, check, delegated })))))(
    'REQ-OPERATOR-007/047: normal Native retains $scope $check authorization (delegated=$delegated)', ({ scope, check, delegated }) => lane(async f => {
      await admitted(f);
      if (delegated) f.revokeSession();
      const plan = (await f.activity.getRuntimePlan())!;
      if (!('selection' in plan.receipt)) throw new Error('Expected management receipt');
      const current = await f.environment.OPERATOR_REGISTRY!.getByName('registry')
        .resolveManagementExecution(plan.receipt.selection.installation.id);
      if (!current.ok) throw new Error('Expected current grants');
      if (scope.startsWith('current-')) {
        const policy = scope === 'current-operator' ? current.value.operator.policy : current.value.installation.policy;
        if (check === 'source') policy.inference!.allowedSources = ['managed'];
        else policy.capabilities = policy.capabilities.filter(value => value !== 'inference');
      } else await f.mutateEvidence(async storage => {
        const state = (await storage.get<any>('admission'))!;
        const policy = scope === 'original-operator' ? state.receipt.selection.operator.policy : state.receipt.selection.installation.policy;
        if (check === 'source') policy.inference.allowedSources = ['managed'];
        else policy.capabilities = policy.capabilities.filter((value: string) => value !== 'inference');
        await storage.put('admission', state);
      });
      await expect(resolveProfile(f)).rejects.toThrow();
      await expect(generate(f)).rejects.toThrow();
      expect(f.sent).toEqual([]);
    }, true, false, { delegated }));

  it('later owner R2 reasoning changes do not replace the original admitted identity across reconstruction', () => lane(async (f, store) => {
    await admitted(f);
    const selected = (await f.activity.getRuntimePlan())!.configuredSelection;
    const original = (await f.activity.getBrowserDetail())!.inferenceSelection;
    store.put(settingsKey, { defaultProvider: providerId, defaultModel: logical.model, defaultThinkingLevel: 'high' });
    const cold = f.restart();
    expect((await cold.getRuntimePlan())!.configuredSelection).toEqual(selected);
    expect((await cold.getBrowserDetail())!.inferenceSelection).toEqual(original);
    f.activity = cold;
    await expect(generate(f)).rejects.toThrow();
    expect(f.sent).toEqual([]);
  }));

  it.each([false, true])('caller High cannot replace admitted native reasoning (provider-default: %s)', providerDefault => lane(async f => {
    await admitted(f);
    await denied(await callback(f, 'model-admission', { operationId: 'caller-reasoning', context: modelContext,
      options: { maxTokens: 16, reasoning: 'high' } }), [403]);
    await denied(await modelAdmission(f));
    expect(await resolveProfile(f)).toEqual((await f.activity.getRuntimePlan())!.configuredSelection);
  }, true, false, { nativeProviderDefault: providerDefault }));

  it.each(['pi/config', 'pi/credentials', 'gateway', 'model-admission', 'model-fetch', 'inference'])(
    'retired %s cannot wake an assessment or access confirmed work after reconstruction', route => lane(async (f, store) => {
      await admitted(f);
      f.activity = f.restart();
      const snapshot = async () => {
        let values!: Map<string, unknown>;
        await f.mutateEvidence(async storage => { values = await storage.list({ prefix: 'dispatcher:' }); });
        return values;
      };
      const before = await snapshot();
      const result = await callback(f, route, { operation: 'read', providerId, operationId: 'original', context: modelContext });
      await denied(result);
      await f.drainBackground();
      expect(await snapshot()).toEqual(before);
      expect(f.childSubmissions).toEqual([]);
      expect(f.sent).toEqual([]);
      expect(store.touchedKeys.size).toBe(0);
      expect(store.escapedReads).toEqual([]);
    }, true, false, { loggingEnabled: false }));

  it.each(['bad status', 'unknown provider', 'unknown model', 'unsupported level', 'oversized', 'redirect'])(
    'REQ-OPERATOR-007: private profile refuses %s before login, remote admission or model I/O', fault => lane(async (f, store) => {
      await admitted(f);
      const original = (await f.activity.getRuntimePlan())!.configuredSelection;
      if (fault === 'bad status') store.override(() => new Response(canary, { status: 503 }));
      if (fault === 'oversized') store.override(() => new Response('x'.repeat(1024 * 1024 + 1)));
      if (fault === 'redirect') store.override(() => Response.redirect('https://other.invalid/private'));
      store.put(settingsKey, { defaultProvider: fault === 'unknown provider' ? 'missing' : providerId,
        defaultModel: fault === 'unknown model' ? 'missing' : fault === 'unsupported level' ? 'gpt-4o-mini' : logical.model,
        defaultThinkingLevel: 'low' });
      await expect(resolveProfile(f)).rejects.toThrow();
      expect((await f.activity.getRuntimePlan())!.configuredSelection).toEqual(original);
      expect(store.touchedKeys).toEqual(new Set([`/owner-bucket/${settingsKey}`]));
      expect(f.childSubmissions).toEqual([]);
      expect(f.ownerPortRequests).toEqual([]);
      expect(f.sent).toEqual([]);
    }));

  it('returns only SDK-derived auth to the trusted caller and denies configuration and credential callbacks', () => lane(async (f, store) => {
    await admitCredential(f);
    await denied(await config(f));
    await denied(await read(f));
    expect(store.touchedKeys).toEqual(new Set());
    expect(await privateCredential(f)).toEqual({ auth: { apiKey: oldOAuth.access } });
    expect(store.touchedKeys).toEqual(new Set([settingsKey, authKey].map(key => `/owner-bucket/${key}`)));
    expect(store.escapedReads).toEqual([]);
    expect(store.value(authKey)).toEqual({ [providerId]: oldOAuth, other });
  }));

  it.each([true, false])('REQ-OPERATOR-057: missing credentials reach the owner from a real model reservation (logging=%s)', loggingEnabled => lane(async (f, store) => {
    const profile = logical;
    store.put(settingsKey, { defaultProvider: profile.provider, defaultModel: profile.model, defaultThinkingLevel: profile.reasoningLevel });
    store.put(authKey, { other });
    await admitCredential(f, profile);
    await expect(generate(f)).rejects.toThrow();
    f.activity = f.restart();
    const authFailure = { code: 'PI_LOGIN_REQUIRED', reason: 'missing', provider: providerId };
    expect(await f.activity.getBrowserSummary(f.proof.ownerKey)).toMatchObject({ authFailure });
    expect(await f.activity.getBrowserDetail()).toMatchObject({ authFailure, result: null, collectionStatus: 'unavailable' });
    await expect(generate(f)).rejects.toThrow();
    expect(f.sent).toEqual([]);
    expect(f.ownerPortRequests).toEqual([]);
    expect(store.value(authKey)).toEqual({ other });
  }, true, false, { loggingEnabled }));

  it('withholds fresh request auth after model, session or selection changes on wake', () => lane(async (f, store) => {
    await admitCredential(f);
    const exchanges = oauthBoundary();
    expect(await privateCredential(f)).toEqual({ auth: { apiKey: oldOAuth.access } });
    const original = store.value(settingsKey);
    store.put(settingsKey, { ...original, defaultModel: 'different-model' });
    f.activity = f.restart();
    await expect(privateCredential(f)).rejects.toThrow();
    store.put(settingsKey, original);
    const aborted = new AbortController();
    aborted.abort();
    await expect(privateCredential(f, aborted.signal)).rejects.toThrow();
    f.revokeSession();
    await expect(privateCredential(f)).rejects.toThrow();
    expect(exchanges).toHaveLength(0);
    expect(store.value(authKey)).toEqual({ [providerId]: oldOAuth, other });
    expect(f.ownerPortRequests).toEqual([]);
  }));

  it('normal fresh OAuth does not force renewal or mutate the owner credential', () => lane(async (f, store) => {
    await admitCredential(f);
    const exchanges = oauthBoundary();
    const version = store.etag(authKey);
    expect(await privateCredential(f)).toEqual({ auth: { apiKey: oldOAuth.access } });
    expect(exchanges).toEqual([]);
    expect(store.value(authKey)).toEqual({ [providerId]: oldOAuth, other });
    expect(store.etag(authKey)).toBe(version);
  }));

  // Charge elapsed time at external authority/R2 boundaries, not at private
  // helpers. Shared state is plain data; no timer or pending Promise is captured
  // from the Activity and awaited by the metadata DO. Date-based production
  // deadline checks remain active, without making CI wait thirty real seconds.
  function credentialBoundaryLatency(f: DispatcherFixture, store: Store) {
    const clock = { now: Date.now() };
    const startedAt = clock.now;
    vi.spyOn(Date, 'now').mockImplementation(() => clock.now);
    const authorityReply = async () => {
      // Model aggregate boundary cost, not individual network timing: the
      // latest live request spent 30.9s across 203 registry resolutions.
      clock.now += 160;
      f.afterRegistryResolve(authorityReply);
    };
    f.afterRegistryResolve(authorityReply);
    const r2Fetch = store.fetcher;
    store.fetcher = async (input, init) => {
      clock.now += 25;
      return r2Fetch(input, init);
    };
    return { elapsed: () => clock.now - startedAt };
  }

  // Model finite external authorization/R2 latency and the platform timeout
  // signal on one clock. Date-only advances would not fire AbortSignal.timeout
  // and could accidentally certify a read that already spent its 30s budget.
  function configurationBoundaryClock(f: DispatcherFixture, store: Store, authorizationMs: number) {
    let now = Date.now();
    const startedAt = now;
    const timers: Array<{ at: number; controller: AbortController }> = [];
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(milliseconds => {
      const controller = new AbortController();
      timers.push({ at: now + milliseconds, controller });
      return controller.signal;
    });
    const advance = (milliseconds: number) => {
      now += milliseconds;
      for (const timer of timers) if (timer.at <= now && !timer.controller.signal.aborted) {
        timer.controller.abort(new DOMException('The operation timed out', 'TimeoutError'));
      }
    };
    const authorityReply = async () => {
      advance(authorizationMs);
      f.afterRegistryResolve(authorityReply);
    };
    f.afterRegistryResolve(authorityReply);
    const r2Fetch = store.fetcher;
    store.fetcher = async (input, init) => { advance(25); return r2Fetch(input, init); };
    return { advance, elapsed: () => now - startedAt };
  }

  it('REQ-OPERATOR-007/048: saved native configuration completes within the unchanged 30s budget and original deadline under finite authorization latency', () => lane(async (f, store) => {
    await admitted(f);
    const original = (await f.activity.getRuntimePlan())!;
    const settings = store.value(settingsKey);
    const auth = store.value(authKey);
    const versions = [store.etag(settingsKey), store.etag(authKey)];
    // One second per external current-grant resolution, not a delay charged to
    // private helpers or a prescribed number of authorization invocations.
    const clock = configurationBoundaryClock(f, store, 1000);
    expect(await resolveProfile(f)).toEqual(original.configuredSelection);
    expect(clock.elapsed()).toBeGreaterThan(0);
    expect(clock.elapsed()).toBeLessThan(30_000);
    expect(Date.now()).toBeLessThan(original.deadline);
    expect((await f.activity.getRuntimePlan())!.deadline).toBe(original.deadline);
    expect(store.value(settingsKey)).toEqual(settings);
    expect(store.value(authKey)).toEqual(auth);
    expect([store.etag(settingsKey), store.etag(authKey)]).toEqual(versions);
    expect(store.touchedKeys).toEqual(new Set([`/owner-bucket/${settingsKey}`]));
    expect(store.escapedReads).toEqual([]);
    expect(f.sent).toEqual([]);
  }));

  // REQ-048 AC5/6 + REQ-090 AC2/4 + REQ-091 AC6/7. These are Root
  // configuration refusals, not model, SDK or credential diagnoses. Inspect
  // actual private archive readback, not just a console label or an HTTP403.
  it.each((['incoming-abort', 'local-timeout', 'original-deadline'] as const).flatMap(category =>
    (['before-r2', 'response-body'] as const).flatMap(boundary => [true, false].map(loggingEnabled =>
      ({ category, boundary, loggingEnabled })))))('REQ-OPERATOR-048/090/091: configuration $category at $boundary retains closed private provenance with logging=$loggingEnabled before the same safe refusal', ({ category, boundary, loggingEnabled }) => lane(async (f, store) => {
    await admitted(f); await f.drainBackground();
    const original = (await f.activity.getRuntimePlan())!;
    const auth = store.value(authKey);
    const versions = [store.etag(settingsKey), store.etag(authKey)];
    if (category === 'original-deadline') f.setClock(original.deadline - 5000);
    const clock = configurationBoundaryClock(f, store, 0);
    const logs: Array<{ module?: string; message?: string; data: { value?: unknown; captureId?: string } }> = [];
    const output = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      if (typeof line === 'string') try { logs.push(JSON.parse(line)); } catch { /* Other logs. */ }
    });
    const abort = new AbortController();
    let reachedBoundary = false; let cancelled = false;
    const elapsedAtRefusal = category === 'local-timeout' ? 30_000 : category === 'original-deadline' ? 5000 : 250;
    const stop = () => {
      reachedBoundary = true;
      clock.advance(elapsedAtRefusal);
      if (category === 'incoming-abort') abort.abort(new DOMException(`${canary}_PRIVATE_ABORT_REASON`, 'AbortError'));
    };
    if (boundary === 'before-r2') vi.spyOn(regime, 'getRegimeState').mockImplementationOnce(async () => {
      stop(); return { status: 'ready', regime: 'plain', generation: 1 };
    });
    else store.override(path => path === `/owner-bucket/${settingsKey}` ? new Response(new ReadableStream<Uint8Array>({
      // HWM zero: the refusal occurs only after the protected GET returned
      // headers and the consumer started its body read. Abort must release it.
      pull() { stop(); }, cancel() { cancelled = true; },
    }, { highWaterMark: 0 }), { headers: { etag: store.etag(settingsKey), 'content-type': 'application/json' } }) : undefined);
    setLogLevel('info');
    try {
      const privateFailures: unknown[] = [];
      await f.mutateEvidence(async storage => {
        const binding = { ownerKey: f.proof.ownerKey, installationId: 'installation', releaseId: 'release',
          captureId: crypto.randomUUID(), scope: { kind: 'activity' as const, activityId: f.activityId, generation: 1 } };
        const archive = await createOwnerRawCaptureStorage(f.environment, storage, async () => {});
        const capture = createRawCapture({ binding, enabled: loggingEnabled, storage: async () => archive, schedule: f.waitUntil });
        await expect(resolveProfile(f, abort.signal, (stage, value) => capture.record(stage, () => value))).rejects.toMatchObject({
          status: 403, cause: { category, boundary },
        });
        const result = await capture.finish('failed');
        expect(result.status).toBe(loggingEnabled ? 'complete' : 'disabled');
        if (loggingEnabled) {
          const retained = await readRawCapture({ binding, storage: archive });
          for (const record of retained.records) if (record.stage === 'sdk-service-failure') privateFailures.push(record.value);
        }
      });
      const publicOutput = await config(f);
      await denied(publicOutput);
      expect(reachedBoundary).toBe(true);
      if (boundary === 'response-body') expect(cancelled).toBe(true);
      expect(store.touchedKeys).toEqual(new Set(boundary === 'before-r2' ? [] : [`/owner-bucket/${settingsKey}`]));
      await f.drainBackground();
      if (loggingEnabled) {
        // Intentional closed private liveness wire. No raw signal.reason,
        // credentials, arbitrary exception text or provider classification.
        expect(privateFailures).toContainEqual(expect.objectContaining({ status: 403, cause: {
          category, boundary, elapsedMs: expect.any(Number),
        } }));
        for (const failure of privateFailures as Array<{ cause?: { elapsedMs?: number } }>) {
          expect(failure.cause?.elapsedMs).toBeGreaterThanOrEqual(elapsedAtRefusal);
          expect(failure.cause?.elapsedMs).toBeLessThanOrEqual(clock.elapsed());
        }
      } else {
        expect(privateFailures).toEqual([]);
        expect(logs.filter(record => record.message === 'sdk-service-failure' || record.message === 'raw-capture-receipt')).toEqual([]);
      }
      expect(store.value(authKey)).toEqual(auth);
      expect([store.etag(settingsKey), store.etag(authKey)]).toEqual(versions);
      expect(store.escapedReads).toEqual([]);
      expect(f.sent).toEqual([]);
      // Immutable admission deadline remains evidence even when live execution
      // authority has expired and getRuntimePlan may no longer be available.
      await f.mutateEvidence(async storage => {
        const admission = await storage.get<{ intent: { deadline: number } }>('admission');
        expect(admission?.intent.deadline).toBe(original.deadline);
      });
      for (const evidence of [publicOutput, logs, privateFailures, await f.activity.getBrowserDetail(),
        await diagnosticTraversal(diagnosticsBrowser(f))]) {
        expect(inspect(evidence, { depth: null, maxStringLength: null, customInspect: false, getters: false })).not.toContain(canary);
      }
    } finally { abort.abort(); setLogLevel('silent'); output.mockRestore(); }
  }, true, false, { loggingEnabled }));

  it.each(['fresh', 'expired'] as const)(
    '%s OAuth resolves within the existing 30s credential budget under authority and R2 latency', state => lane(async (f, store) => {
      await admitCredential(f);
      const saved = { [providerId]: { ...oldOAuth,
        expires: state === 'fresh' ? Date.now() + 3_600_000 : 1 }, other };
      store.put(authKey, saved);
      oauthBoundary(async () => tokenReply());
      const clock = credentialBoundaryLatency(f, store);

      expect(await privateCredential(f)).toEqual({ auth: { apiKey: state === 'fresh' ? oldOAuth.access : renewedAccess } });
      expect(clock.elapsed()).toBeLessThan(30_000);
      if (state === 'fresh') expect(store.value(authKey)).toEqual(saved);
      else expect(store.value(authKey)).toEqual({ [providerId]: {
        type: 'oauth', access: renewedAccess, refresh: renewedRefresh, clientId: oldOAuth.clientId,
        scopes: ['openid', 'chatgpt.tokens.use.direct'], expires: expect.any(Number),
      }, other });
    }));

  it('revocation during OAuth refresh under boundary latency releases no auth or persisted rotation', () => lane(async (f, store) => {
    await admitCredential(f);
    const saved = { [providerId]: { ...oldOAuth, expires: 1 }, other };
    store.put(authKey, saved);
    let revoked = false;
    oauthBoundary(async () => {
      f.revokeGrant();
      revoked = true;
      return tokenReply();
    });
    const clock = credentialBoundaryLatency(f, store);

    await expect(privateCredential(f)).rejects.toThrow();
    expect(revoked).toBe(true);
    expect(clock.elapsed()).toBeLessThan(30_000);
    expect(store.value(authKey)).toEqual(saved);
  }));

  it('concurrent whole-file CAS under boundary latency preserves the winning credential file and releases no auth', () => lane(async (f, store) => {
    await admitCredential(f);
    const saved = { [providerId]: { ...oldOAuth, expires: 1 }, other };
    const winner = { ...saved, other: { type: 'api_key', key: `${canary}_concurrent_other` } };
    store.put(authKey, saved);
    store.beforeWrite(() => { store.put(authKey, winner); });
    oauthBoundary(async () => tokenReply());
    const clock = credentialBoundaryLatency(f, store);

    await expect(privateCredential(f)).rejects.toThrow();
    expect(clock.elapsed()).toBeLessThan(30_000);
    expect(store.value(authKey)).toEqual(winner);
  }));

  it('revocation after R2 headers but before body completion releases no credentials', () => lane(async (f, store) => {
    await admitCredential(f);
    const saved = store.value(authKey);
    let bodyConsumed = false;
    store.override(path => path === `/owner-bucket/${authKey}` ? new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        bodyConsumed = true;
        f.revokeGrant();
        controller.enqueue(new TextEncoder().encode(JSON.stringify(saved)));
        controller.close();
      },
    }, { highWaterMark: 0 }), { headers: { etag: store.etag(authKey), 'content-type': 'application/json' } }) : undefined);
    oauthBoundary();

    await expect(privateCredential(f)).rejects.toThrow();
    expect(bodyConsumed).toBe(true);
    expect(store.value(authKey)).toEqual(saved);
  }));

  it('a fresh concurrent login found under the SDK lock is returned without rewriting its R2 version', () => lane(async (f, store) => {
    await admitCredential(f);
    store.put(authKey, { [providerId]: { ...oldOAuth, expires: 1 }, other });
    const login = { ...oldOAuth, access: `${canary}_fresh_login`, refresh: `${canary}_fresh_login_refresh`,
      expires: Date.now() + 3_600_000 };
    let loginVersion: string | undefined;
    // Publish after the initial response snapshot, before the SDK's locked reread.
    const loginDuringRead = (path: string) => {
      if (path === `/owner-bucket/${authKey}`) {
        store.put(authKey, { [providerId]: login, other });
        loginVersion = store.etag(authKey);
      } else store.afterRead(loginDuringRead);
    };
    store.afterRead(loginDuringRead);
    oauthBoundary();
    expect(await privateCredential(f)).toEqual({ auth: { apiKey: login.access } });
    expect(loginVersion).toBeDefined();
    expect(store.etag(authKey)).toBe(loginVersion);
    expect(store.value(authKey)).toEqual({ [providerId]: login, other });
  }));

  it.each([false, true])('successive credential requests cross SDK freshness and persist the full renewed credential (SSE: %s)', sse => lane(async (f, store, metadataEnvironment) => {
    await admitCredential(f);
    f.advanceClock(0);
    if (sse) {
      metadataEnvironment.ENCRYPTION_KEY = btoa('a'.repeat(32));
      vi.spyOn(regime, 'getRegimeState').mockResolvedValue({ status: 'ready', regime: 'sse-c', generation: 1 });
      store.requireSse();
    }
    store.put(authKey, { [providerId]: { ...oldOAuth, expires: Date.now() + 301_000 }, other });
    const exchanges = oauthBoundary(async request => {
      // Intentional public OAuth wire contract; no manual token exchange implementation.
      expect(request.method).toBe('POST');
      expect(Object.fromEntries(new URLSearchParams(await request.text()))).toEqual({ grant_type: 'refresh_token',
        client_id: oldOAuth.clientId, refresh_token: oldOAuth.refresh, resource: 'https://api.openai.com/v1' });
      return tokenReply();
    });
    expect(await privateCredential(f)).toEqual({ auth: { apiKey: oldOAuth.access } });
    f.advanceClock(2000);
    expect(await privateCredential(f)).toEqual({ auth: { apiKey: renewedAccess } });
    expect(await privateCredential(f)).toEqual({ auth: { apiKey: renewedAccess } });
    expect(exchanges).toHaveLength(1);
    expect(store.value(authKey)).toEqual({ [providerId]: { type: 'oauth', access: renewedAccess,
      refresh: renewedRefresh, clientId: oldOAuth.clientId, scopes: ['openid', 'chatgpt.tokens.use.direct'],
      expires: expect.any(Number) }, other });
  }));

  it('REQ-OPERATOR-007: cannot use ambient OAuth when the private renewal path is unavailable', () => lane(async (f, store, metadata) => {
    await admitCredential(f);
    const saved = { [providerId]: { ...oldOAuth, expires: 1 }, other };
    store.put(authKey, saved);
    const ambient = oauthBoundary(async () => tokenReply());
    const previous = { KV: metadata.KV, EGRESS: metadata.EGRESS, ENTERPRISE_MODE: metadata.ENTERPRISE_MODE };
    try {
      Object.assign(metadata, { ENTERPRISE_MODE: 'active', EGRESS: undefined,
        KV: { get: async (key: string) => key === SETUP_KEYS.STRICT_EGRESS ? 'active' : null } });
      await expect(privateCredential(f)).rejects.toMatchObject({ status: 403, cause: { sdkStage: 'refresh' } });
      expect(store.touchedKeys.has(`/owner-bucket/${authKey}`)).toBe(true);
      expect(ambient).toHaveLength(0);
      expect(store.value(authKey)).toEqual(saved);
    } finally { Object.assign(metadata, previous); }
  }));

  it.each(['active', 'inactive', 'unbound', 'redirect', 'revoked', 'invalid', 'unavailable', 'policy changed'] as const)(
    'REQ-OPERATOR-007: private Pi renewal follows the selected transport without fallback or redirection (%s)', mode => lane(async (f, store, metadata) => {
      await admitCredential(f);
      const original = { [providerId]: { ...oldOAuth, expires: 1 }, other };
      store.put(authKey, original);
      const sends: Array<{ via: string; url: string; redirect: string }> = [];
      const send = (via: string) => async (request: Request) => {
        sends.push({ via, url: request.url, redirect: request.redirect });
        if (request.url !== tokenUrl) throw new Error('Unexpected refresh destination');
        expect(new URLSearchParams(await request.text()).get('refresh_token')).toBe(oldOAuth.refresh);
        return mode === 'redirect' ? new Response(null, { status: 307,
          headers: { location: 'https://other.invalid/token' } }) : tokenReply();
      };
      const saved = { KV: metadata.KV, EGRESS: metadata.EGRESS, ENTERPRISE_MODE: metadata.ENTERPRISE_MODE };
      const kv = f.environment.KV;
      const get = kv.get.bind(kv);
      let policyRead = false;
      vi.spyOn(kv, 'get').mockImplementation((async (key: string, ...args: unknown[]) => {
        if (key !== SETUP_KEYS.STRICT_EGRESS) return Reflect.apply(get, kv, [key, ...args]);
        const previousRead = policyRead;
        policyRead = true;
        if (mode === 'policy changed') return previousRead ? 'active' : 'inactive';
        if (mode === 'revoked') f.revokeSession();
        if (mode === 'unavailable') throw new Error('Policy unavailable');
        return mode === 'invalid' ? 'unknown' : mode === 'inactive' ? 'inactive' : 'active';
      }) as typeof kv.get);
      const transport = { KV: kv, ENTERPRISE_MODE: 'active', EGRESS: mode === 'unbound' ? undefined : { fetch: send('gateway') } };
      Object.assign(f.environment, transport);
      Object.assign(metadata, transport);
      oauthBoundary(send('direct'));
      try {
        const result = privateCredential(f);
        const noSend = ['unbound', 'invalid', 'unavailable', 'revoked', 'policy changed'].includes(mode);
        if (noSend || mode === 'redirect') {
          await expect(result).rejects.toThrow();
          expect(store.value(authKey)).toEqual(original);
        } else {
          expect(await result).toEqual({ auth: { apiKey: renewedAccess } });
          expect(store.value(authKey)).toMatchObject({ [providerId]: { refresh: renewedRefresh }, other });
        }
        expect(policyRead).toBe(true);
        expect(sends).toEqual(noSend ? [] : [{ via: mode === 'inactive' ? 'direct' : 'gateway',
          url: tokenUrl, redirect: 'manual' }]);
      } finally { Object.assign(metadata, saved); }
    }, true, true));

  it.each(['unbound', 'revoked', 'invalid', 'unavailable'] as const)(
    'REQ-OPERATOR-007: private Pi pre-send refusal is terminal and uncharged (%s)', fault => lane(async (f, store) => {
      const profile = logical;
      store.put(settingsKey, { defaultProvider: profile.provider, defaultModel: profile.model, defaultThinkingLevel: profile.reasoningLevel });
      const saved = { [providerId]: { ...oldOAuth, access: 'PRIVATE_ACCESS' }, other };
      store.put(authKey, saved);
      await admitCredential(f, profile);
      f.environment.ENTERPRISE_MODE = 'active';
      const sent: string[] = [];
      const send = async (request: Request) => { sent.push(request.url); throw new Error('Forbidden provider I/O'); };
      f.environment.EGRESS = fault === 'unbound' ? undefined : { fetch: send } as unknown as Env['EGRESS'];
      const get = f.environment.KV.get.bind(f.environment.KV);
      let observed = false;
      vi.spyOn(f.environment.KV, 'get').mockImplementation((async (key: string, ...args: unknown[]) => {
        if (key !== SETUP_KEYS.STRICT_EGRESS) return Reflect.apply(get, f.environment.KV, [key, ...args]);
        observed = true;
        if (fault === 'unavailable') throw new Error('Policy unavailable');
        if (fault === 'revoked') f.revokeSession();
        return fault === 'invalid' ? 'unexpected' : 'active';
      }) as typeof f.environment.KV.get);
      vi.stubGlobal('fetch', send);
      await expect(generate(f)).rejects.toThrow();
      expect(observed).toBe(true);
      f.activity = f.restart();
      await expect(generate(f)).rejects.toThrow();
      await f.mutateEvidence(async storage => {
        const entries = await storage.list({ prefix: 'dispatcher:operation:' });
        expect([...entries.values()]).toMatchObject([{ phase: 'completed', terminalOutcome: 'not-sent' }]);
        expect(await storage.get('dispatcher:journal')).toMatchObject({ count: 1, unresolved: 0 });
        expect((await storage.list({ prefix: 'dispatcher:response:' })).size).toBe(0);
      });
      expect(sent).toEqual([]);
      expect(store.value(authKey)).toEqual(saved);
    }, true, true));

  it('concurrent renewal reads again under metadata serialization and shares one rotation', () => lane(async (f, store) => {
    await admitCredential(f);
    store.put(authKey, { [providerId]: { ...oldOAuth, expires: 1 }, other });
    // Share state only across Activity/metadata contexts. Each waiter owns its
    // timer I/O, as in the post-claim authorization race fixture; a bare
    // notification promise can strand runInDurableObject's request context.
    let started = false; let released = false;
    const exchanges = oauthBoundary(async () => {
      started = true;
      while (!released) await new Promise<void>(resolve => setTimeout(resolve, 1));
      return tokenReply();
    });
    const requests: ReturnType<typeof privateCredential>[] = [];
    try {
      requests.push(privateCredential(f));
      await Promise.race([(async () => {
        while (!started && !released) await new Promise<void>(resolve => setTimeout(resolve, 1));
      })(), requests[0].then(() => {
        throw new Error('Credential released before OAuth completed');
      })]);
      // Launch the overlapping request while refresh is held. Metadata queues
      // the entire credential operation, so its R2 read must wait for release.
      requests.push(privateCredential(f));
      released = true;
      for (const result of await Promise.all(requests)) expect(await result).toEqual({ auth: { apiKey: renewedAccess } });
      expect(exchanges).toHaveLength(1);
      expect(store.value(authKey).other).toEqual(other);
      expect(store.value(authKey)[providerId].refresh).toBe(renewedRefresh);
    } finally {
      released = true;
      await Promise.allSettled(requests);
    }
  }));

  it.each(['login', 'other provider'] as const)('concurrent %s wins CAS without refresh retry or superseded auth', change => lane(async (f, store) => {
    await admitCredential(f);
    store.put(authKey, { [providerId]: { ...oldOAuth, expires: 1 }, other });
    const login = { ...oldOAuth, access: `${canary}_new_login`, refresh: `${canary}_new_login_refresh` };
    const changed = change === 'login' ? { [providerId]: login, other }
      : { [providerId]: { ...oldOAuth, expires: 1 }, other: { type: 'api_key', key: `${canary}_new_other` } };
    store.beforeWrite(() => { store.put(authKey, changed); });
    const exchanges = oauthBoundary(async () => tokenReply());
    await expect(privateCredential(f)).rejects.toThrow();
    expect(store.value(authKey)).toEqual(changed);
    expect(exchanges).toHaveLength(1);
    if (change === 'login') expect(await privateCredential(f)).toEqual({ auth: { apiKey: login.access } });
  }));

  it('rejected renewal with secret echoes has closed evidence and preserves saved auth', () => lane(async (f, store) => {
    const output: unknown[][] = [];
    const spies = (['log', 'warn', 'error'] as const).map(method => vi.spyOn(console, method)
      .mockImplementation((...args: unknown[]) => { output.push(args); }));
    setLogLevel('info');
    try {
      const profile = logical;
      store.put(settingsKey, { defaultProvider: profile.provider, defaultModel: profile.model, defaultThinkingLevel: profile.reasoningLevel });
      await admitCredential(f, profile);
      const saved = { [providerId]: { ...oldOAuth, expires: 1 }, other };
      store.put(authKey, saved);
      const vendorMessage = `PRIVATE_VENDOR_RENEWAL_MESSAGE ${canary} ${oldOAuth.refresh}`;
      const vendorCause = `PRIVATE_VENDOR_NESTED_CAUSE ${oldOAuth.access}`;
      oauthBoundary(async () => Response.json({ error: 'invalid_grant', error_description: vendorMessage,
        cause: { message: vendorCause, cause: { token: other.key } } }, { status: 400 }));
      await expect(generate(f)).rejects.toThrow();
      expect(store.value(authKey)).toEqual(saved);
      await f.drainBackground();
      f.activity = f.restart();
      const actionable = await diagnosticSummary(f);
      expect(actionable).toMatchObject({ diagnosis: { code: 'provider-failed', sdkService: {
        sdkCode: 'oauth', sdkStage: 'refresh', httpStatus: 400, oauthError: 'invalid_grant',
        exceptionCategory: 'error', requestAborted: false, wrapperStatus: 403 } } });
      const retained = await diagnosticTraversal(diagnosticsBrowser(f));
      const failed = retained.records.find(record => record.kind === 'event' && record.error
        && (record.error as { sdkService?: unknown }).sdkService);
      expect(failed).toMatchObject({ boundary: 'model', outcome: 'failed', error: {
        sdkService: { httpStatus: 400, wrapperStatus: 403, oauthError: 'invalid_grant' } } });
      const exported = await diagnosticTraversal(diagnosticsBrowser(f), '/diagnostics/v2/export');
      expect(exported.records).toContainEqual(expect.objectContaining({ id: failed!.id,
        error: expect.objectContaining({ sdkService: expect.objectContaining({ oauthError: 'invalid_grant' }) }) }));
      for (const evidence of [actionable, retained, exported, await f.activity.getBrowserDetail()]) {
        expect(inspect(evidence, { depth: null, maxStringLength: null })).not.toContain(canary);
      }
      const logged = inspect(output, { depth: null, maxStringLength: null, maxArrayLength: null,
        customInspect: false, getters: false, colors: false });
      // Intentional private error contract: the real metadata RPC failure is
      // reconstructed by the service and logged with only finite SDK classification.
      const failures = output.flatMap(args => args.flatMap(arg => {
        if (typeof arg !== 'string') return [];
        try {
          const record = JSON.parse(arg);
          return record.module === 'operator-execution' && record.message === 'sdk-service-failure'
            ? [record.data.value] : [];
        } catch { return []; }
      }));
      const failure = failures.find(value => value.message === 'SDK authentication unavailable (oauth)');
      expect(failure).toMatchObject({ status: 403, message: 'SDK authentication unavailable (oauth)' });
      // Exact closed cause excludes raw SDK messages and recursively retained causes.
      expect(failure?.cause).toEqual({ sdkCode: 'oauth', sdkStage: 'refresh', exceptionCategory: 'error',
        httpStatus: 400, oauthError: 'invalid_grant', requestAborted: false, abortReason: null });
      expect(logged).toContain('SDK authentication unavailable (oauth)');
      expect(logged).toContain('invalid_grant');
      expect(logged).not.toContain('PRIVATE_VENDOR_RENEWAL_MESSAGE');
      expect(logged).not.toContain('PRIVATE_VENDOR_NESTED_CAUSE');
      expect(logged).not.toContain(vendorMessage);
      expect(logged).not.toContain(vendorCause);
      for (const secret of [canary, oldOAuth.access, oldOAuth.refresh, other.key]) expect(logged).not.toContain(secret);
    } finally { setLogLevel('silent'); spies.forEach(spy => spy.mockRestore()); }
  }));

  // REQ-007 private OAuth failure wire + REQ-090 existing admitted capture:
  // public SDK refresh and real protected RPC, replacing only external HTTP.
  it.each([
    { label: 'HTTP403 vendor body', kind: 'http', httpStatus: 403, exceptionCategory: 'error' },
    { label: 'HTTP400 unknown OAuth error', kind: 'unknown-code', httpStatus: 400, exceptionCategory: 'error' },
    { label: 'HTTP400 malformed JSON', kind: 'malformed', httpStatus: 400, exceptionCategory: 'error' },
    { label: 'oversized JSON preserves HTTP status without parsing its body', kind: 'oversized', httpStatus: 400, exceptionCategory: 'error' },
    { label: 'oversized HTML preserves HTTP status without retaining its body', kind: 'oversized-html', httpStatus: 403, exceptionCategory: 'error' },
    { label: 'unknown thrown cause', kind: 'unknown', httpStatus: null, exceptionCategory: 'unknown' },
    { label: 'dangerous cause getters', kind: 'getter', httpStatus: null, exceptionCategory: 'unknown' },
    { label: 'uninspectable proxy cause', kind: 'proxy', httpStatus: null, exceptionCategory: 'error' },
    { label: 'SDK independent TimeoutError', kind: 'timeout', httpStatus: null, exceptionCategory: 'timeout' },
    { label: 'SDK independent AbortError', kind: 'abort', httpStatus: null, exceptionCategory: 'abort' },
  ])('closed private OAuth evidence: $label', test => lane(async (f, store) => {
    const output: unknown[][] = [];
    const spies = (['log', 'warn', 'error'] as const).map(method => vi.spyOn(console, method)
      .mockImplementation((...args: unknown[]) => { output.push(args); }));
    setLogLevel('info');
    try {
      await admitCredential(f);
      const saved = { [providerId]: { ...oldOAuth, expires: 1 }, other };
      store.put(authKey, saved);
      const version = store.etag(authKey);
      oauthBoundary(async () => {
        if (test.kind === 'http') return Response.json({ error: { code: 'vendor_account_blocked',
          message: `${canary}_VENDOR_BODY`, token: oldOAuth.refresh } }, { status: 403,
          headers: { 'x-private-vendor': `${canary}_HEADER` } });
        if (test.kind === 'unknown-code') return Response.json({ error: `${canary}_vendor_code` }, { status: 400 });
        if (test.kind === 'malformed') return new Response(`{${canary}`, { status: 400 });
        if (test.kind === 'oversized') return Response.json({ error: 'invalid_grant',
          error_description: `${'x'.repeat(8192)}${canary}` }, { status: 400 });
        if (test.kind === 'oversized-html') return new Response(`<!doctype html>${'x'.repeat(8192)}${canary}`,
          { status: 403, headers: { 'content-type': 'text/html' } });
        if (test.kind === 'timeout' || test.kind === 'abort') throw new DOMException(`${canary}_RAW_MESSAGE`,
          test.kind === 'timeout' ? 'TimeoutError' : 'AbortError');
        if (test.kind === 'getter') {
          const dangerous = Object.create(null);
          for (const key of ['message', 'cause', 'code', 'toJSON', 'name']) Object.defineProperty(dangerous, key,
            { get() { throw new Error(`${canary}_GETTER`); } });
          dangerous.toString = () => `${canary}_RAW_CAUSE`;
          throw dangerous;
        }
        if (test.kind === 'proxy') throw new Proxy(new Error(`${canary}_RAW_STACK`), {
          getOwnPropertyDescriptor() { throw new Error(`${canary}_PROXY`); },
        });
        throw `${canary}_UNKNOWN_CAUSE`;
      });
      const response = privateCredential(f);
      await expect(response).rejects.toMatchObject({ status: 403 });
      const responseText = await response.catch(error => inspect(error));
      const failures = output.flatMap(args => args.flatMap(arg => {
        if (typeof arg !== 'string') return [];
        try {
          const record = JSON.parse(arg);
          return record.module === 'operator-execution' && record.message === 'sdk-service-failure'
            ? [record.data.value] : [];
        } catch { return []; }
      }));
      const failure = failures.find(value => value.message === 'SDK authentication unavailable (oauth)');
      // Intentional private closed wire: every field is a bounded scalar, not raw evidence.
      expect(failure).toMatchObject({ status: 403 });
      expect(failure?.cause).toEqual({ sdkCode: 'oauth', sdkStage: 'refresh',
        exceptionCategory: test.exceptionCategory, httpStatus: test.httpStatus, oauthError: null,
        requestAborted: false, abortReason: null });
      expect(store.value(authKey)).toEqual(saved);
      expect(store.etag(authKey)).toBe(version);
      expect(store.escapedReads).toEqual([]);
      for (const evidence of [responseText, output, await f.activity.getBrowserDetail(),
        await diagnosticTraversal(diagnosticsBrowser(f))]) {
        const retained = inspect(decodeRetainedBytes(evidence), { depth: null, maxStringLength: null,
          maxArrayLength: null, customInspect: false, getters: false });
        for (const secret of [canary, oldOAuth.access, oldOAuth.refresh, other.key, 'vendor_account_blocked']) {
          expect(retained).not.toContain(secret);
        }
      }
    } finally { setLogLevel('silent'); spies.forEach(spy => spy.mockRestore()); }
  }));

  it('OAuth failure with admitted logging OFF remains a private 403 without raw emission', () => lane(async (f, store) => {
    const output: unknown[][] = [];
    const spies = (['log', 'warn', 'error'] as const).map(method => vi.spyOn(console, method)
      .mockImplementation((...args: unknown[]) => { output.push(args); }));
    setLogLevel('info');
    try {
      await admitCredential(f);
      const saved = { [providerId]: { ...oldOAuth, expires: 1 }, other };
      store.put(authKey, saved);
      oauthBoundary(async () => Response.json({ error: 'invalid_grant', error_description: canary }, { status: 400 }));
      await expect(privateCredential(f)).rejects.toMatchObject({ status: 403 });
      expect(store.value(authKey)).toEqual(saved);
      const logged = inspect(output, { depth: null, maxStringLength: null, customInspect: false, getters: false });
      expect(logged).not.toContain('sdk-service-failure');
      await f.drainBackground();
      expect(await diagnosticSummary(f)).not.toHaveProperty('diagnosis.sdkService');
      const retained = await diagnosticTraversal(diagnosticsBrowser(f));
      expect(inspect(retained, { depth: null })).not.toContain('invalid_grant');
      expect(logged).not.toContain(canary);
    } finally { setLogLevel('silent'); spies.forEach(spy => spy.mockRestore()); }
  }, true, false, { loggingEnabled: false }));

  it('credential PUT transport errors cannot retain secret-bearing request bodies', () => lane(async (f, store) => {
    const output: unknown[][] = [];
    const spies = (['log', 'warn', 'error'] as const).map(method => vi.spyOn(console, method)
      .mockImplementation((...args: unknown[]) => { output.push(args); }));
    setLogLevel('info');
    try {
      await admitCredential(f);
      const saved = { [providerId]: { ...oldOAuth, expires: 1 }, other };
      store.put(authKey, saved);
      oauthBoundary(async () => tokenReply());
      store.beforeWrite(() => { throw new Error(`Transport echoed ${renewedRefresh} ${other.key}`); });
      await expect(privateCredential(f)).rejects.toThrow();
      expect(store.value(authKey)).toEqual(saved);
      const logged = inspect(output, { depth: null, maxStringLength: null, maxArrayLength: null,
        customInspect: false, getters: false, colors: false });
      expect(logged).toContain('SDK credential persistence unavailable');
      // Storage causal failure keeps priority over the SDK's wrapping auth error.
      expect(logged).not.toContain('SDK authentication unavailable');
      expect(logged).not.toContain('sdkStage');
      expect(logged).not.toContain(canary);
      for (const evidence of [await f.activity.getBrowserDetail(), await diagnosticTraversal(diagnosticsBrowser(f))]) {
        expect(inspect(evidence, { depth: null, maxStringLength: null })).not.toContain(canary);
      }
    } finally { setLogLevel('silent'); spies.forEach(spy => spy.mockRestore()); }
  }));

  it('caller cancellation cannot authorize persistence when a started SDK exchange finishes late', () => lane(async (f, store) => {
    await admitCredential(f);
    const saved = { [providerId]: { ...oldOAuth, expires: 1 }, other };
    store.put(authKey, saved);
    // As in concurrent renewal, share only data across Activity/metadata DOs;
    // each waiter owns its timer I/O instead of fulfilling another DO's promise.
    let started = false; let released = false; let finished = false;
    oauthBoundary(async () => {
      started = true;
      while (!released) await new Promise<void>(resolve => setTimeout(resolve, 1));
      finished = true;
      return tokenReply();
    });
    const abort = new AbortController();
    const pending = privateCredential(f, abort.signal);
    try {
      await Promise.race([(async () => {
        while (!started && !released) await new Promise<void>(resolve => setTimeout(resolve, 1));
      })(), pending.then(() => {
        throw new Error('Credential read completed before the OAuth exchange started');
      })]);
      abort.abort(); released = true;
      await expect(pending).rejects.toThrow();
      while (!finished) await new Promise<void>(resolve => setTimeout(resolve, 1));
      expect(store.value(authKey)).toEqual(saved);
    } finally {
      released = true;
      await Promise.allSettled([pending]);
    }
  }));

  it.each([
    { provider: 'kimi-coding', model: 'kimi-for-coding', api: 'openai-completions', reasoningLevel: 'low' },
    { provider: 'github-copilot', model: 'gpt-4o', api: 'openai-completions', reasoningLevel: 'low' },
  ])('REQ-OPERATOR-007/047: preserves SDK $provider OAuth request metadata without flattening or credential mutation', selection => lane(async (f, store) => {
    store.put(settingsKey, { defaultProvider: selection.provider, defaultModel: selection.model, defaultThinkingLevel: selection.reasoningLevel });
    const saved = { [selection.provider]: oldOAuth, other };
    store.put(authKey, saved);
    await admitCredential(f, selection);
    const exchanges = oauthBoundary();
    const value = await privateCredential(f);
    if (selection.provider === 'kimi-coding') {
      expect(new Headers(value.auth.headers as Record<string, string>).get('authorization')).toBe(`Bearer ${oldOAuth.access}`);
      expect(value.auth).not.toHaveProperty('apiKey');
    } else {
      expect(value.auth.apiKey).toBe(oldOAuth.access);
      expect(value.auth.baseUrl).toMatch(/^https:\/\//);
    }
    expect(JSON.stringify(value)).not.toContain(oldOAuth.refresh);
    expect(JSON.stringify(value)).not.toContain(other.key);
    expect(exchanges).toEqual([]);
    expect(store.value(authKey)).toEqual(saved);
    for (const evidence of [await f.activity.getBrowserDetail(), await diagnosticTraversal(diagnosticsBrowser(f))]) {
      const visible = JSON.stringify(evidence);
      for (const secret of [oldOAuth.access, oldOAuth.refresh, other.key]) expect(visible).not.toContain(secret);
    }
  }, true, false));

  it('REQ-OPERATOR-007/047: preserves SDK-resolved API-key request environment without mutation or ambient fallback', () => lane(async (f, store) => {
    const secret = 'synthetic-provider-request-env';
    const saved = { [providerId]: { type: 'api_key', key: oldOAuth.access, env: { SDK_REQUEST_CONTEXT: secret } }, other };
    store.put(authKey, saved);
    await admitCredential(f);
    expect(await privateCredential(f)).toEqual({ auth: { apiKey: oldOAuth.access }, env: { SDK_REQUEST_CONTEXT: secret } });
    expect(store.value(authKey)).toEqual(saved);
    for (const evidence of [await f.activity.getBrowserDetail(), await diagnosticTraversal(diagnosticsBrowser(f))]) {
      const visible = JSON.stringify(evidence);
      for (const value of [secret, oldOAuth.access, other.key]) expect(visible).not.toContain(value);
    }
  }));

  it.each(['invalid', { REQUEST_SECRET: { invalid: 'nested' } }])(
    'REQ-OPERATOR-047: malformed saved API-key environment %j releases no auth', value => lane(async (f, store) => {
      const saved = { [providerId]: { type: 'api_key', key: oldOAuth.access, env: value }, other };
      store.put(authKey, saved);
      await admitCredential(f);
      await expect(privateCredential(f)).rejects.toThrow();
      expect(store.value(authKey)).toEqual(saved);
    }));

  it.each(['enterpriseUrl', 'tokenEndpoint', 'env'] as const)('untrusted OAuth %s cannot choose private exchange destinations', field => lane(async (f, store) => {
    await admitCredential(f);
    store.put(authKey, { [providerId]: { ...oldOAuth, expires: 1, [field]: 'https://127.0.0.1/private' }, other });
    const exchanges = oauthBoundary();
    await expect(privateCredential(f)).rejects.toThrow();
    expect(exchanges).toEqual([]);
  }));

  it.each([
    { selection: logical, credential: undefined, loggingEnabled: false },
    { selection: { provider: 'anthropic', model: 'claude-sonnet-4-5', api: 'anthropic-messages', reasoningLevel: 'low' }, credential: undefined, loggingEnabled: true },
    { selection: { provider: 'xai', model: 'grok-4', api: 'openai-completions', reasoningLevel: 'low' }, credential: 'not-a-credential-record', loggingEnabled: false },
    { selection: { provider: 'kimi-coding', model: 'kimi-k2.5', api: 'anthropic-messages', reasoningLevel: 'low' }, credential: undefined, loggingEnabled: false },
  ])('REQ-OPERATOR-057 AC5/6: missing $selection.provider credential returns closed recovery without session fallback', ({ selection, credential, loggingEnabled }) => lane(async (f, store) => {
    const saved = { ...(credential === undefined ? {} : { [selection.provider]: credential }), other };
    store.put(settingsKey, { defaultProvider: selection.provider, defaultModel: selection.model, defaultThinkingLevel: 'low' });
    store.put(authKey, saved);
    await admitCredential(f, selection);
    await expect(privateCredential(f)).rejects.toMatchObject({ authFailure: { code: 'PI_LOGIN_REQUIRED', reason: 'missing', provider: selection.provider } });
    expect(f.ownerPortRequests).toEqual([]);
    expect(f.sent).toEqual([]);
    expect(await f.activity.collectBrowserResult()).toEqual({ ok: false, reason: 'not-ready' });
    expect(store.value(authKey)).toEqual(saved);
    expect(JSON.stringify(await f.activity.getBrowserDetail())).not.toContain(canary);
  }, true, false, { loggingEnabled }));

  it('REQ-OPERATOR-057 AC6: an unavailable auth-file read is not diagnosed as missing native credentials', () => lane(async (f, store) => {
    await admitCredential(f);
    store.override(path => path.endsWith(authKey) ? new Response(null, { status: 403 }) : undefined);
    await expect(privateCredential(f)).rejects.toThrow();
    expect(await f.activity.getBrowserSummary(f.proof.ownerKey)).not.toHaveProperty('authFailure');
    expect(await f.activity.getBrowserDetail()).not.toHaveProperty('authFailure');
  }));

  it('returns only the selected SDK request key when metadata is absent', () => lane(async (f, store) => {
    const saved = { type: 'api_key', key: `${canary}_selected_api_key` };
    store.put(authKey, { [providerId]: saved, other });
    await admitCredential(f);
    expect(await privateCredential(f)).toEqual({ auth: { apiKey: saved.key } });
    expect(store.value(authKey)).toEqual({ [providerId]: saved, other });
    expect(store.escapedReads).toEqual([]);
  }));

  it.each(['other', 'missing', '../auth.json', 'openai/../../foreign'])(
    'denies nonselected or invalid credential provider %s without exporting another provider', requested => lane(async (f, store) => {
      await admitCredential(f);
      await denied(await credentials(f, { operation: 'read', providerId: requested }), [400, 403, 404]);
      expect(await privateCredential(f)).toEqual({ auth: { apiKey: oldOAuth.access } });
      expect(store.value(authKey)).toEqual({ [providerId]: oldOAuth, other });
      expect(store.escapedReads).toEqual([]);
    }));

  it.each(['list', 'begin', 'commit', 'abort'])(
    'denies abandoned credential %s operations without R2 access or persistence', operation => lane(async (f, store) => {
      await admitCredential(f);
      store.override(() => { throw new Error(`${canary}_FORBIDDEN_CREDENTIAL_OPERATION`); });
      await denied(await credentials(f, { operation, ...(operation === 'begin' ? { providerId } : {}),
        ...(['commit', 'abort'].includes(operation) ? { leaseId: 'unissued-lease' } : {}),
        ...(operation === 'commit' ? { credential: { type: 'api_key', key: `${canary}_rejected_write` } } : {}) }),
        [400, 403, 404]);
      expect(store.value(authKey)).toEqual({ [providerId]: oldOAuth, other });
      expect(store.touchedKeys).toEqual(new Set());
      expect(store.escapedReads).toEqual([]);
    }));

  it.each([false, true])('managed default needs no Pi R2 access (personal Pi permitted: %s)', allowed => lane(async (f, store) => {
    if (allowed) {
      const routes = await fixtureAccess.loadEnterpriseRouteConfig(f.environment, []);
      vi.spyOn(access, 'loadEnterpriseRouteConfig').mockResolvedValue({ ...routes,
        piDefaultSource: 'managed', allowPersonalPiProviders: true });
    }
    // Any R2 access returns a hostile canary, so native-disabled mode cannot quietly consume native files.
    store.override(() => { throw new Error(`${canary}_NATIVE_OFF_R2_READ`); });
    await admitted(f);
    const managed = await resolveProfile(f);
    expect(managed).toMatchObject({ source: 'managed', routeId: 'approved', model: 'approved', api: 'openai-completions' });
    expect(JSON.stringify(managed)).not.toMatch(/parent-only|PRIVATE_R2_SERVICES_CANARY/);
    expect(managed).not.toHaveProperty('token'); expect(managed).not.toHaveProperty('credentials');
    await denied(await gateway(f));
    await denied(await config(f));
    await denied(await read(f));
    await denied(await credentials(f, { operation: 'list' }));
    expect(JSON.stringify(await Promise.all(f.childSubmissions.map(request => request.clone().text())))).not.toContain(canary);
    // Native OFF's intentional storage wire allowlist is empty, not merely a redacted response.
    expect(store.touchedKeys).toEqual(new Set());
    expect(store.escapedReads).toEqual([]);
  }, false));

  it.each([undefined, 131072])('managed SDK metadata uses platform token limits without caller overrides (route window: %s)', contextWindow => lane(async (f, store) => {
    await admitted(f);
    const routes = await fixtureAccess.loadEnterpriseRouteConfig(f.environment, []);
    vi.spyOn(access, 'loadEnterpriseRouteConfig').mockResolvedValue({ ...routes,
      routeContextWindows: contextWindow === undefined ? {} : { approved: contextWindow } });
    store.override(() => { throw new Error(`${canary}_MANAGED_NATIVE_READ`); });
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      sent.push(await request.json());
      return new Response(managedSse, { headers: { 'content-type': 'text/event-stream' } });
    });
    expect((await generate(f)).stopReason).toBe('stop');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ model: 'dynamic/approved', stream: true });
    expect(sent[0].max_completion_tokens ?? sent[0].max_tokens).toBe(8192);
    expect(store.touchedKeys).toEqual(new Set());
    expect(store.escapedReads).toEqual([]);
  }, false, true));

  it('denies configuration writes without touching R2 or changing saved selection/auth', () => lane(async (f, store) => {
    await admitCredential(f);
    const settings = store.value(settingsKey);
    await denied(await callback(f, 'pi/config', { operation: 'write',
      settings: { defaultProvider: 'foreign', defaultModel: 'foreign' } }), [400, 403, 404]);
    expect(store.value(settingsKey)).toEqual(settings);
    expect(store.value(authKey)).toEqual({ [providerId]: oldOAuth, other });
    expect(store.touchedKeys).toEqual(new Set());
    expect(store.escapedReads).toEqual([]);
  }));

  it.each([
    { bucket: 'foreign-bucket' }, { owner: 'foreign@example.test' }, { endpoint: 'https://attacker.example.test' },
    { path: '../auth.json' }, { key: '../auth.json' }, { key: '.pi/agent/sessions/private.jsonl' },
    { key: '.pi/agent/settings.json?bucket=foreign-bucket' }, { key: authKey },
    { key: '.pi/agent/extensions/private.ts' }, { key: '.pi/agent/models.json' },
  ])('fixed-key wire allowlist refuses caller addressing %j without cross-owner I/O', attack => lane(async (f, store) => {
    await admitCredential(f);
    await denied(await callback(f, 'pi/config', { operation: 'read', ...attack }), [400, 403, 404]);
    expect(store.escapedReads).toEqual([]);
    expect(store.value(authKey)).toEqual({ [providerId]: oldOAuth, other });
    // A rejected addressing attempt must not poison subsequent exact owner reads.
    expect(await privateCredential(f)).toEqual({ auth: { apiKey: oldOAuth.access } });
  }));

  it.each([
    ['installation', { 'x-codeflare-operator-installation': 'foreign' }],
    ['activity', { 'x-codeflare-operator-activity': 'foreign' }],
    ['generation', { 'x-codeflare-operator-generation': '2' }],
    ['release', { 'x-codeflare-operator-release': 'foreign' }],
    ['revision', { 'x-codeflare-operator-connection-revision': '2' }],
    ['worker', { 'x-codeflare-operator-worker-version': 'foreign-sdk-worker' }],
    ['credential', { authorization: 'Bearer foreign' }],
  ] as const)('installed %s mismatch grants no R2 credentials', (_name, headers) => lane(async (f, store) => {
    await admitCredential(f);
    store.override(() => { throw new Error(`${canary}_UNAUTHORIZED_READ`); });
    await denied(await callback(f, 'pi/credentials', { operation: 'read', providerId }, headers));
  }));

  const fences: Array<[string, (f: DispatcherFixture) => void | Promise<unknown>]> = [
    ['Access', f => f.revokeSession()], ['grant', f => f.revokeGrant()], ['disabled', f => f.revoke()],
    ['installation revision', f => f.changeInferenceAuthority('installation')],
    ['release digest', f => f.changeInferenceAuthority('digest')], ['deadline', f => f.expire()],
    ['cancel', f => f.activity.cancelDrive()], ['retired generation', f => f.activity.interruptDrive(1)],
    ['source', async f => {
      const routes = await fixtureAccess.loadEnterpriseRouteConfig(f.environment, []);
      vi.spyOn(access, 'loadEnterpriseRouteConfig').mockResolvedValue({ ...routes, piDefaultSource: 'managed' });
    }],
    ['owner', () => { vi.spyOn(access, 'resolveBucketName').mockResolvedValue('foreign-bucket'); }],
  ];
  const configurationFences: typeof fences = [...fences,
    ['current source grant', async f => {
      const plan = (await f.activity.getRuntimePlan())!;
      if (!('selection' in plan.receipt)) throw new Error('Expected management receipt');
      const current = await f.environment.OPERATOR_REGISTRY!.getByName('registry')
        .resolveManagementExecution(plan.receipt.selection.installation.id);
      if (!current.ok) throw new Error('Expected current grants');
      current.value.installation.policy.inference!.allowedSources = ['managed'];
    }],
    ['owner metadata', async () => runInDurableObject(
      (env as unknown as Env).CONTAINER.getByName('bucket-owner:owner-bucket'), async (_instance, state) => {
        await state.storage.put('bucketOwnerEmail', 'foreign@example.test');
      })],
    ['migration', () => { vi.spyOn(regime, 'getRegimeState').mockResolvedValue({ status: 'migrating', regime: 'plain', generation: 1 }); }],
    ['regime', () => { vi.spyOn(regime, 'getRegimeState').mockResolvedValue({ status: 'ready', regime: 'sse-c', generation: 2 }); }],
    ['key', f => { f.environment.ENCRYPTION_KEY = btoa('b'.repeat(32)); }],
  ];
  it.each(configurationFences)('REQ-OPERATOR-007/048: %s change while the saved-settings R2 body is pending refuses configuration without credential reads, writes or effects', (name, fence) => lane(async (f, store) => {
    await admitted(f);
    const original = (await f.activity.getRuntimePlan())!;
    const originalEncryptionKey = f.environment.ENCRYPTION_KEY;
    const settings = store.value(settingsKey);
    const auth = store.value(authKey);
    const versions = [store.etag(settingsKey), store.etag(authKey)];
    configurationBoundaryClock(f, store, 100);
    let bodyConsumed = false;
    store.override(path => path === `/owner-bucket/${settingsKey}` ? new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        // Mutate the real public-fixture authority after headers, while the
        // consumer awaits saved settings. No late DTO may be declassified.
        bodyConsumed = true;
        await fence(f);
        controller.enqueue(new TextEncoder().encode(JSON.stringify(settings)));
        controller.close();
      },
    }, { highWaterMark: 0 }), { headers: { etag: store.etag(settingsKey), 'content-type': 'application/json' } }) : undefined);
    try {
      await expect(resolveProfile(f)).rejects.toThrow();
      await denied(await config(f));
      expect(bodyConsumed).toBe(true);
      expect(store.value(settingsKey)).toEqual(settings);
      expect(store.value(authKey)).toEqual(auth);
      expect([store.etag(settingsKey), store.etag(authKey)]).toEqual(versions);
      expect(store.touchedKeys).toEqual(new Set([`/owner-bucket/${settingsKey}`]));
      expect(store.escapedReads).toEqual([]);
      expect(f.sent).toEqual([]);
    } finally {
      if (name === 'key') f.environment.ENCRYPTION_KEY = originalEncryptionKey;
      if (name === 'owner metadata') await runInDurableObject(
        (env as unknown as Env).CONTAINER.getByName('bucket-owner:owner-bucket'), async (_instance, state) => {
          await state.storage.put('bucketOwnerEmail', original.executionContext.owner.email);
        });
    }
  }));

  it.each(fences)('%s fence during started SDK refresh grants no late write or auth', (_name, fence) => lane(async (f, store) => {
    await admitCredential(f);
    const saved = { [providerId]: { ...oldOAuth, expires: 1 }, other };
    store.put(authKey, saved);
    oauthBoundary(async () => { await fence(f); return tokenReply(); });
    await expect(privateCredential(f)).rejects.toThrow();
    expect(store.value(authKey)).toEqual(saved);
  }));

  it.each(['model', 'provider', 'reasoning', 'owner metadata', 'migration', 'key', 'regime'] as const)(
    '%s changes during SDK refresh fence persistence and return', change => lane(async (f, store, metadataEnvironment) => {
      await admitCredential(f);
      const originalOwner = (await f.activity.getRuntimePlan())!.executionContext.owner.email;
      const saved = { [providerId]: { ...oldOAuth, expires: 1 }, other };
      store.put(authKey, saved);
      oauthBoundary(async () => {
        if (change === 'reasoning') store.put(settingsKey, { ...store.value(settingsKey), defaultThinkingLevel: 'high' });
        if (change === 'model' || change === 'provider') store.put(settingsKey, {
          defaultProvider: change === 'provider' ? 'other' : providerId,
          defaultModel: change === 'model' ? 'different-model' : logical.model });
        if (change === 'owner metadata') await runInDurableObject(
          (env as unknown as Env).CONTAINER.getByName('bucket-owner:owner-bucket'), async (_instance, state) => {
            await state.storage.put('bucketOwnerEmail', 'foreign@example.test');
          });
        if (change === 'migration') vi.spyOn(regime, 'getRegimeState').mockResolvedValue({ status: 'migrating', regime: 'sse-c', generation: 1 });
        if (change === 'regime') vi.spyOn(regime, 'getRegimeState').mockResolvedValue({ status: 'ready', regime: 'sse-c', generation: 2 });
        if (change === 'key') metadataEnvironment.ENCRYPTION_KEY = btoa('b'.repeat(32));
        return tokenReply();
      });
      try {
        await expect(privateCredential(f)).rejects.toThrow();
        expect(store.value(authKey)).toEqual(saved);
      } finally {
        // The metadata DO outlives this case. Restore only after exercising the
        // foreign-owner denial, reacquiring its stub in the current I/O context.
        if (change === 'owner metadata') await runInDurableObject(
          (env as unknown as Env).CONTAINER.getByName('bucket-owner:owner-bucket'), async (_instance, state) => {
            await state.storage.put('bucketOwnerEmail', originalOwner);
          });
      }
    }));

  it.each(fences)('%s fence denies before R2 and after a late R2 read', (_name, fence) => lane(async (f, store) => {
    await admitCredential(f);
    store.afterRead(async () => { await fence(f); });
    await expect(privateCredential(f)).rejects.toThrow();
    store.override(() => { throw new Error(`${canary}_READ_AFTER_FENCE`); });
    await expect(resolveProfile(f)).rejects.toThrow(); await expect(privateCredential(f)).rejects.toThrow();
    await denied(await gateway(f));
    expect(store.value(authKey)).toEqual({ [providerId]: oldOAuth, other });
    expect(store.escapedReads).toEqual([]);
  }));

  it.each(['redirect', 'oversized', 'malformed'] as const)('bounded R2 %s is unavailable without private content', failure => lane(async (f, store) => {
    await admitCredential(f);
    store.override(() => failure === 'redirect' ? new Response(null, { status: 302,
      headers: { location: `https://attacker.example.test/${canary}` } }) : new Response(failure === 'oversized'
      ? JSON.stringify({ private: canary.repeat(100_000) }) : `${canary}{`, { headers: { 'content-type': 'application/json' } }));
    await expect(resolveProfile(f)).rejects.toThrow(); await expect(privateCredential(f)).rejects.toThrow();
    expect(store.escapedReads).toEqual([]);
  }));

  it('rejects oversized and unknown config request fields without touching private storage', () => lane(async (f, store) => {
    await admitCredential(f);
    store.override(() => { throw new Error(`${canary}_BAD_REQUEST_READ`); });
    await denied(await callback(f, 'pi/config', { operation: 'read', key: settingsKey, padding: 'x'.repeat(4097) }), [400, 403, 413]);
    await denied(await credentials(f, { operation: 'read', providerId, credentials: oldOAuth }), [400, 403]);
  }));

  it.each(['missing-key', 'migration', 'regime-change', 'key-change'] as const)('SSE %s fails closed around owner reads', failure => lane(async (f, store, metadataEnvironment) => {
    await admitCredential(f);
    vi.spyOn(regime, 'isR2SseDisabledForBucket').mockResolvedValue(false);
    store.requireSse();
    vi.spyOn(regime, 'getRegimeState').mockResolvedValue({ status: 'ready', regime: 'sse-c', generation: 1 });
    if (failure === 'missing-key') delete metadataEnvironment.ENCRYPTION_KEY;
    if (failure === 'migration') {
      vi.spyOn(regime, 'isBucketMigrating').mockResolvedValue(true);
      vi.spyOn(regime, 'getRegimeState').mockResolvedValue({ status: 'migrating', regime: 'sse-c', generation: 1 });
    }
    if (failure === 'regime-change') store.afterRead(() => {
      vi.spyOn(regime, 'getRegimeState').mockResolvedValue({ status: 'ready', regime: 'sse-c', generation: 2 });
    });
    if (failure === 'key-change') store.afterRead(() => {
      metadataEnvironment.ENCRYPTION_KEY = btoa('b'.repeat(32));
    });
    await expect(privateCredential(f)).rejects.toThrow();
    expect(store.value(authKey)).toEqual({ [providerId]: oldOAuth, other });
  }));

  it('ready SSE-C reads owner credentials without returning encryption key material', () => lane(async (f, store, metadataEnvironment) => {
    await admitCredential(f);
    vi.spyOn(regime, 'isR2SseDisabledForBucket').mockResolvedValue(false); store.requireSse();
    vi.spyOn(regime, 'getRegimeState').mockResolvedValue({ status: 'ready', regime: 'sse-c', generation: 1 });
    const response = await privateCredential(f);
    expect(response).toEqual({ auth: { apiKey: oldOAuth.access } });
    expect(JSON.stringify(response)).not.toContain(metadataEnvironment.ENCRYPTION_KEY);
  }));
});

// REQ-OPERATOR-057 AC3: the closed DTO reports rejection, not an account diagnosis.
describe('REQ-OPERATOR-057: trusted native authentication evidence', () => {
  it.each(['invalid_api_key', 'invalid_token', 'token_expired', 'authentication_error'])(
    'top-level and nested trusted %s produce only safe rejected recovery', code => {
      for (const evidence of [{ code }, { type: code }, { error: { code } }, { error: { type: code } }]) {
        const failure = nativePiAuthFailure(401, { ...evidence, message: canary, param: null,
          access_token: oldOAuth.access, refresh_token: oldOAuth.refresh }, providerId, logical.api);
        // Exact three-field wire is the intentional nonsecret DTO contract.
        expect(failure).toEqual({ code: 'PI_LOGIN_REQUIRED', reason: 'rejected', provider: providerId });
        expect(JSON.stringify(failure)).not.toContain(canary);
      }
    });

  it.each([
    [401, null], [401, {}], [401, { message: 'token_expired: please login' }],
    [401, { error: { message: 'invalid_api_key' } }],
    [401, { code: 'insufficient_quota' }], [429, { code: 'token_expired' }],
    [503, { error: { type: 'authentication_error' } }],
    [403, { code: 'OPERATOR_CAPABILITY_DENIED', reason: 'policy-denied' }],
  ])('HTTP %s without trusted authentication evidence has no login recovery: %j', (status, evidence) => {
    expect(nativePiAuthFailure(status as number, evidence, providerId, logical.api)).toBeUndefined();
  });
});

// REQ-OPERATOR-102: Native Dispatcher profile authority.
function nativeResponse(text = 'Release report') {
  const item = { type: 'message', id: 'msg_1', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', annotations: [], text }] };
  const events = [
    { type: 'response.created', response: { id: 'resp_1' } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
    { type: 'response.content_part.added', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } },
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: text },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_1', status: 'completed',
      usage: { input_tokens: 19, output_tokens: 7, total_tokens: 26, input_tokens_details: { cached_tokens: 0 } } } },
  ];
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } });
}

describe('REQ-OPERATOR-007/047/048: private Pi transport and journal', () => {
  it('REQ-OPERATOR-047/048: native zstd inspection denies malformed bodies and forwards original compressed bytes', () => lane(async f => {
    const { zstdCompressSync } = await import('node:zlib');
    const profile = { provider: 'openai-codex', model: 'gpt-6.1-sol', api: 'openai-codex-responses', reasoningLevel: 'low' };
    await admitCredential(f, profile);
    const plan = (await f.activity.getRuntimePlan())!;
    const encoded = (model: string) => new Uint8Array(zstdCompressSync(JSON.stringify({ model, reasoning: { effort: 'low' }, stream: true })));
    const sent: Request[] = [];
    const send = async (request: Request) => { sent.push(request.clone()); return new Response('compressed native response'); };
    vi.stubGlobal('fetch', send);
    const issue = (body: Uint8Array) => forwardDispatcherSdkHttp({ plan, current: async () => true, generation: 1,
      env: f.environment, selection: plan.configuredSelection!, ownerScope: { email: 'owner@example.test', bucket: 'owner-bucket' },
      operationId: `model-${'a'.repeat(64)}`, claimNative: async () => true,
      exports: { EgressController: () => ({ fetch: send }) as unknown as Fetcher },
      request: new Request('https://chatgpt.com/backend-api/codex/responses', { method: 'POST', headers: {
        'content-type': 'application/json', 'content-encoding': 'zstd', authorization: 'Bearer PRIVATE_CODEX' }, body }) });
    await expect(issue(new TextEncoder().encode('not a zstd frame'))).rejects.toThrow();
    await expect(issue(encoded('another-model'))).rejects.toThrow();
    expect(sent).toHaveLength(0);
    const bytes = encoded(profile.model);
    const { response } = await issue(bytes);
    expect(await response.text()).toBe('compressed native response');
    expect(sent).toHaveLength(1);
    expect(sent[0].headers.get('content-encoding')).toBe('zstd');
    expect(new Uint8Array(await sent[0].arrayBuffer())).toEqual(bytes);
  }, true, true));

  it('binds the Anthropic SDK messages endpoint to the selected native credential, including on refusal', () => lane(async (f, store) => {
    const model = 'claude-sonnet-4-6';
    store.put(settingsKey, { defaultProvider: 'anthropic', defaultModel: model });
    store.put(authKey, { anthropic: { type: 'api_key', key: 'PRIVATE_ANTHROPIC_KEY' }, [providerId]: oldOAuth });
    await admitted(f);
    const sent: Request[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      sent.push(request.clone());
      return Response.json({ error: { type: 'overloaded_error' } }, { status: 529 });
    });
    await expect(generate(f)).rejects.toThrow();
    f.activity = f.restart();
    await expect(generate(f)).rejects.toThrow();
    expect(sent).toHaveLength(1);
    const target = new URL(sent[0].url);
    expect(`${target.origin}${target.pathname}`).toBe('https://api.anthropic.com/v1/messages');
    expect(sent[0].headers.get('x-api-key')).toBe('PRIVATE_ANTHROPIC_KEY');
    expect(sent[0].redirect).toBe('manual');
    expect(await sent[0].json()).toMatchObject({ model, stream: true });
    expect(await f.activity.getBrowserDetail()).not.toHaveProperty('authFailure');
  }, true, true, { loggingEnabled: false }));

  it('uses the saved Codex subscription over SSE and never an ambient login, WebSocket or duplicate purchase', () => lane(async (f, store) => {
    const accountId = 'private-codex-owner';
    const access = `header.${btoa(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: accountId } }))}.sig`;
    store.put(settingsKey, { defaultProvider: 'openai-codex', defaultModel: 'gpt-6.1-sol', defaultThinkingLevel: 'low' });
    store.put(authKey, { 'openai-codex': { ...oldOAuth, access, accountId }, [providerId]: oldOAuth });
    await admitted(f);
    const sent: Request[] = [];
    vi.stubGlobal('fetch', async (request: Request) => { sent.push(request.clone()); return nativeResponse(); });
    const answer = await generate(f);
    expect(answer).toMatchObject({ stopReason: 'stop', content: [{ text: 'Release report' }] });
    f.activity = f.restart();
    expect(await generate(f)).toEqual(answer);
    expect(sent.map(request => request.url)).toEqual(['https://chatgpt.com/backend-api/codex/responses']);
    expect(sent[0].headers.get('authorization')).toBe(`Bearer ${access}`);
    expect(sent[0].headers.get('chatgpt-account-id')).toBe(accountId);
    expect(sent[0].headers.has('upgrade')).toBe(false);
    expect(sent[0].redirect).toBe('manual');
    expect(f.ownerPortRequests).toEqual([]);
    await f.mutateEvidence(async storage => {
      const journal = JSON.stringify([...await storage.list({ prefix: 'dispatcher:' })]);
      for (const secret of [access, oldOAuth.access, oldOAuth.refresh, accountId]) expect(journal).not.toContain(secret);
    });
  }, true, true, { loggingEnabled: false }));

  it.each(['active', 'inactive'] as const)('REQ-OPERATOR-007/047: verified Native generation, rotation and exact replay (%s)', mode => lane(async (f, store, metadata) => {
    await admitted(f);
    const saved = { [providerId]: { ...oldOAuth, expires: 1 }, other };
    store.put(authKey, saved);
    const recipients: Array<[string, string, string]> = [];
    const wire: Request[] = [];
    const send = (via: string) => async (request: Request) => {
      recipients.push([via, request.url, request.redirect]);
      if (request.url === tokenUrl) return tokenReply();
      wire.push(request.clone());
      return nativeResponse();
    };
    const previous = { ENTERPRISE_MODE: metadata.ENTERPRISE_MODE, KV: metadata.KV, EGRESS: metadata.EGRESS };
    const kv = f.environment.KV;
    const get = kv.get.bind(kv);
    vi.spyOn(kv, 'get').mockImplementation((async (key: string, ...args: unknown[]) =>
      key === SETUP_KEYS.STRICT_EGRESS ? mode : Reflect.apply(get, kv, [key, ...args])) as typeof kv.get);
    const settings = { EGRESS: { fetch: send('gateway') }, KV: kv, ENTERPRISE_MODE: 'active' };
    Object.assign(f.environment, settings);
    Object.assign(metadata, settings);
    vi.stubGlobal('fetch', send('direct'));
    try {
      const answer = await generate(f);
      expect(answer).toMatchObject({ stopReason: 'stop', content: [{ text: 'Release report' }], usage: { input: 19, output: 7 } });
      f.activity = f.restart();
      expect(await generate(f)).toEqual(answer);
      await expect(generate(f, 'Foreign input')).rejects.toThrow();
      store.put(settingsKey, { ...store.value(settingsKey), defaultModel: 'different-model' });
      await expect(generate(f)).rejects.toThrow();
      const via = mode === 'active' ? 'gateway' : 'direct';
      expect(recipients).toEqual([[via, tokenUrl, 'manual'], [via, 'https://api.openai.com/v1/responses', 'manual']]);
      expect(wire[0].headers.get('authorization')).toBe(`Bearer ${renewedAccess}`);
      expect(wire[0].headers.has('cf-aig-authorization')).toBe(false);
      expect(await wire[0].json()).toMatchObject({ model: logical.model, stream: true, reasoning: { effort: 'low' } });
      expect(store.value(authKey)).toMatchObject({ [providerId]: { refresh: renewedRefresh }, other });
      expect(f.ownerPortRequests).toEqual([]);
      await f.mutateEvidence(async storage => {
        expect(await storage.get('dispatcher:journal')).toMatchObject({ count: 1, unresolved: 0 });
        const retained = JSON.stringify([...await storage.list({ prefix: 'dispatcher:' })]);
        expect(retained).not.toContain(canary);
        expect(retained).not.toContain('Owner SDK transport input.');
      });
    } finally { Object.assign(metadata, previous); }
  }, true, true, { loggingEnabled: false }));

  it.each(['rejected', 'quota', 'forged', 'redirect'] as const)(
    'REQ-OPERATOR-057: real Pi native %s has only closed owner evidence and never buys a replay', fault => lane(async (f, store) => {
      const profile = logical;
      store.put(settingsKey, { defaultProvider: profile.provider, defaultModel: profile.model, defaultThinkingLevel: profile.reasoningLevel });
      store.put(authKey, { [providerId]: { type: 'api_key', key: 'PRIVATE_NATIVE_KEY' }, other });
      await admitCredential(f, profile);
      const sent: string[] = [];
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        sent.push(request.url);
        expect(request.headers.get('authorization')).toBe('Bearer PRIVATE_NATIVE_KEY');
        expect(request.headers.get('cf-aig-authorization')).toBeNull();
        expect(request.redirect).toBe('manual');
        if (fault === 'redirect') return new Response(null, { status: 307, headers: { location: 'https://other.invalid/private' } });
        return Response.json({ code: fault === 'forged' ? 'unknown' : 'token_expired', message: `${canary} PRIVATE_NATIVE_KEY` },
          { status: fault === 'quota' ? 429 : 401 });
      });
      await expect(generate(f)).rejects.toThrow();
      f.activity = f.restart();
      await expect(generate(f)).rejects.toThrow();
      expect(sent).toEqual(['https://api.openai.com/v1/responses']);
      const detail = await f.activity.getBrowserDetail();
      if (fault === 'rejected') expect(detail).toMatchObject({ authFailure: { code: 'PI_LOGIN_REQUIRED', reason: 'rejected', provider: providerId } });
      else expect(detail).not.toHaveProperty('authFailure');
      expect(JSON.stringify([detail, await diagnosticSummary(f)])).not.toMatch(/PRIVATE_|token_expired/);
      expect(f.ownerPortRequests).toEqual([]);
    }, true, true, { loggingEnabled: false }));

  it.each(['revoked', 'changed model', 'cancelled'] as const)(
    'REQ-OPERATOR-047: private Native generation refuses %s before provider I/O', fault => lane(async (f, store) => {
      await admitted(f);
      const saved = store.value(authKey);
      const sends: string[] = [];
      vi.stubGlobal('fetch', async (request: Request) => { sends.push(request.url); return nativeResponse(); });
      if (fault === 'revoked') f.revokeSession();
      if (fault === 'changed model') store.put(settingsKey, { ...store.value(settingsKey), defaultModel: 'gpt-5.5' });
      if (fault === 'cancelled') await f.activity.cancelDrive();
      f.activity = f.restart();
      await expect(generate(f)).rejects.toThrow();
      expect(sends).toEqual([]);
      expect(store.value(authKey)).toEqual(saved);
      expect(f.ownerPortRequests).toEqual([]);
      await f.mutateEvidence(async storage => {
        expect(await storage.get('dispatcher:journal')).toMatchObject({ count: 0, unresolved: 0 });
        expect((await storage.list({ prefix: 'dispatcher:response:' })).size).toBe(0);
      });
    }, true, true, { loggingEnabled: false }));

  it.each(['exact', 'declared-over', 'actual-over'] as const)(
    'REQ-OPERATOR-047: actual private provider response respects the admitted byte limit (%s)', size => lane(async f => {
      await admitted(f);
      const limit = 4096;
      const body = await nativeResponse('Réponse ✓').text();
      const padding = limit - new TextEncoder().encode(body).byteLength + (size === 'actual-over' ? 1 : 0);
      // SSE comments count on the wire, irrespective of how much text Pi extracts.
      const bytes = new TextEncoder().encode(`:${' '.repeat(padding - 3)}\n\n${body}`);
      const sent: string[] = [];
      let cancelled = false;
      vi.stubGlobal('fetch', async (request: Request) => {
        sent.push(request.url);
        const source = size === 'declared-over' ? new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } }) : bytes;
        return new Response(source, { headers: { 'content-type': 'text/event-stream',
          ...(size === 'declared-over' ? { 'content-length': String(limit + 1) } : {}) } });
      });
      if (size === 'exact') {
        expect(await generate(f)).toMatchObject({ stopReason: 'stop', content: [{ text: 'Réponse ✓' }] });
      } else {
        await expect(generate(f)).rejects.toThrow();
        if (size === 'declared-over') expect(cancelled).toBe(true);
        f.activity = f.restart();
        await expect(generate(f)).rejects.toThrow();
      }
      expect(sent).toEqual(['https://api.openai.com/v1/responses']);
    }, true, true, { inferenceRequestBytes: 4096, loggingEnabled: false }));

  it.each(['credential', 'truncated', 'authority', 'generation', 'delivery', 'profile', 'installation', 'grant'] as const)(
    'REQ-OPERATOR-222: %s failure after the send allows no receipt, auth diagnosis or repeat purchase', fault => lane(async (f, store) => {
      await admitted(f);
      const key = 'PRIVATE_PROVIDER_AUTH';
      store.put(authKey, { [providerId]: { type: 'api_key', key } });
      const recipients: string[] = [];
      vi.stubGlobal('fetch', async (request: Request) => {
        recipients.push(request.url);
        if (fault === 'credential') return nativeResponse(key);
        if (fault === 'truncated') return new Response('data: {"type":"response.created","response":{"id":"resp_1"}}\n\n',
          { headers: { 'content-type': 'text/event-stream' } });
        if (fault === 'authority') f.revokeSession();
        else if (fault === 'grant') f.revokeGrant();
        else if (fault === 'installation') {
          const live = await f.environment.OPERATOR_REGISTRY!.getByName('registry').resolveManagementExecution('installation');
          if (!live.ok) throw new Error('Missing fixture installation');
          live.value.installation.revision++;
        }
        else if (fault === 'profile') store.put(settingsKey, { ...store.value(settingsKey), defaultThinkingLevel: 'high' });
        else await f.mutateEvidence(async storage => {
          const lease = (await storage.get<Record<string, unknown>>('dispatcher:lease'))!;
          await storage.put('dispatcher:lease', { ...lease, ...(fault === 'generation' ? { generation: 2 }
            : { application: { delivery: { token: 'next', ordinal: 2 } } }) });
        });
        return nativeResponse();
      });
      await expect(generate(f)).rejects.toThrow();
      f.activity = f.restart();
      await expect(generate(f)).rejects.toThrow();
      expect(recipients).toEqual(['https://api.openai.com/v1/responses']);
      expect(await f.activity.getBrowserDetail()).not.toHaveProperty('authFailure');
      await f.mutateEvidence(async storage => {
        expect(await storage.get('dispatcher:journal')).toMatchObject({ count: 1, unresolved: 1 });
        expect((await storage.list({ prefix: 'dispatcher:response:' })).size).toBe(0);
        expect(JSON.stringify([...await storage.list()])).not.toContain(key);
      });
    }, true, true, { loggingEnabled: false }));

  it('refuses direct Native I/O if strict mode changes while claiming the model send', () => lane(async f => {
    await admitted(f);
    const plan = (await f.activity.getRuntimePlan())!;
    const sends: string[] = [];
    vi.stubGlobal('fetch', async (request: Request) => { sends.push(request.url); return nativeResponse(); });
    const kv = f.environment.KV;
    const get = kv.get.bind(kv);
    let mode = 'inactive';
    vi.spyOn(kv, 'get').mockImplementation((async (key: string, ...args: unknown[]) =>
      key === SETUP_KEYS.STRICT_EGRESS ? mode : Reflect.apply(get, kv, [key, ...args])) as typeof kv.get);
    await expect(forwardDispatcherSdkHttp({ plan, current: async () => true, generation: 1, env: f.environment,
      selection: plan.configuredSelection!, ownerScope: { email: 'owner@example.test', bucket: 'owner-bucket' },
      operationId: `model-${'a'.repeat(64)}`, claimNative: async () => { mode = 'active'; return true; },
      request: new Request('https://api.openai.com/v1/responses', { method: 'POST',
        body: JSON.stringify({ model: logical.model, reasoning: { effort: 'low' } }) }) })).rejects.toThrow();
    expect(mode).toBe('active');
    expect(sends).toEqual([]);
  }, true, true));

  it.each(['http://custom.example.test/native/stream', 'https://127.0.0.1/private', 'https://169.254.169.254/latest/meta-data',
    'https://api.anthropic.com/v1/messages', 'https://api.openai.com/v1/files'])(
    'SDK transport rejects unsafe destination %s before egress', url => lane(async f => {
      await admitted(f);
      const plan = (await f.activity.getRuntimePlan())!;
      const sends: string[] = [];
      const send = async (request: Request) => { sends.push(request.url); return nativeResponse(); };
      vi.stubGlobal('fetch', send);
      const claimNative = async () => true;
      await expect(forwardDispatcherSdkHttp({ plan, current: async () => true, generation: 1, env: f.environment,
        selection: plan.configuredSelection!, ownerScope: { email: 'owner@example.test', bucket: 'owner-bucket' },
        operationId: `model-${'a'.repeat(64)}`, claimNative,
        exports: { EgressController: () => ({ fetch: send }) as unknown as Fetcher },
        request: new Request(url, { method: 'POST', body: JSON.stringify({ model: logical.model, reasoning: { effort: 'low' } }) })
      })).rejects.toThrow();
      expect(sends).toEqual([]);
    }, true, true));
});

// REQ-OPERATOR-102: Native Dispatcher profile authority.
describe('REQ-OPERATOR-007/047/048: read-only credential non-retention', () => {
  it('SDK private files/auth never enter journal, jobs or exports; raw failures retain nonsecret detail only', () => lane(async (f, store) => {
    const output: unknown[][] = [];
    const spies = (['log', 'warn', 'error'] as const).map(method => vi.spyOn(console, method)
      .mockImplementation((...args: unknown[]) => { output.push(args); }));
    setLogLevel('info');
    try {
      await admitted(f);
      expect(await resolveProfile(f)).toMatchObject(logical);
      expect(await privateCredential(f)).toEqual({ auth: { apiKey: oldOAuth.access } });
      await denied(await callback(f, 'model-fetch', { operationId: 'stale', permitId: 'expired',
        request: { url: 'https://custom.example.test/native/stream' } }));
      store.override(() => { throw new Error('SDK_R2_READ_IO_FAILURE', { cause: { credentials: oldOAuth } }); });
      await expect(privateCredential(f)).rejects.toThrow();
      const exported = await diagnosticTraversal(diagnosticsBrowser(f));
      expect(JSON.stringify(exported)).not.toContain(canary);
      expect(JSON.stringify(await Promise.all(f.childSubmissions.map(request => request.clone().text())))).not.toContain(canary);
      expect(JSON.stringify(await f.activity.getBrowserDetail())).not.toContain(canary);
      await f.mutateEvidence(async storage => {
        // KV non-retention complements the supported Activity/export surfaces checked above.
        expect(JSON.stringify([...await storage.list()])).not.toContain(canary);
      });
      // Node inspection retains Error message/stack/cause, handles cycles, and
      // must not truncate a credential hidden deep inside a logged failure.
      const logged = inspect(output, { depth: null, maxStringLength: null, maxArrayLength: null,
        customInspect: false, getters: false, colors: false });
      expect(logged).not.toContain(canary);
      expect(logged).toContain('SDK_R2_READ_IO_FAILURE');
      expect(store.value(authKey)).toEqual({ [providerId]: oldOAuth, other });
    } finally { setLogLevel('silent'); spies.forEach(spy => spy.mockRestore()); }
  }));
});


describe('REQ-OPERATOR-047 AC3/7 /048 AC5 /061 AC3: delegated private SDK services', () => {
  it.each([false, true])('original delegation survives external logout without assuming an alternate owner (native=%s)', native => lane(async (f, store) => {
    await admitted(f);
    const plan = (await f.activity.getRuntimePlan())!;
    f.revokeSession();
    f.activity = f.restart();
    expect(await resolveProfile(f)).toEqual(plan.configuredSelection);
    const external: Request[] = [];
    vi.stubGlobal('fetch', async (request: Request) => {
      external.push(request.clone());
      return native ? nativeResponse() : new Response(managedSse, { headers: { 'content-type': 'text/event-stream' } });
    });
    const first = await generate(f);
    expect(await generate(f)).toEqual(first);
    expect(external).toHaveLength(1);
    if (native) {
      expect(external[0].url).toBe('https://api.openai.com/v1/responses');
      expect(external[0].headers.get('authorization')).toBe(`Bearer ${oldOAuth.access}`);
    } else {
      expect(new URL(external[0].url).hostname).toBe('api.cloudflare.com');
      expect(JSON.parse(external[0].headers.get('cf-aig-metadata')!)).toMatchObject({ user: 'owner@example.test', activity: f.activityId });
      expect(store.touchedKeys.size).toBe(0);
    }
    expect((await f.activity.getRuntimePlan())!.deadline).toBe(plan.deadline);
    expect(store.escapedReads).toEqual([]);
    expect(f.ownerPortRequests).toEqual([]);
  }, native, true, { delegated: true, loggingEnabled: false }));
  it.each(['installation', 'grant', 'role', 'expiry'] as const)(
    'delegated private SDK denies current local %s after logout', fault => lane(async f => {
      await admitted(f); f.revokeSession();
      if (fault === 'installation') f.revoke();
      if (fault === 'grant') f.revokeGrant();
      if (fault === 'role') f.environment.KV = { get: async () => '{"role":"user"}' } as unknown as KVNamespace;
      if (fault === 'expiry') f.expire();
      await expect(resolveProfile(f)).rejects.toThrow();
      await expect(generate(f)).rejects.toThrow();
      expect(f.sent).toEqual([]);
    }, true, false, { delegated: true }));
});
