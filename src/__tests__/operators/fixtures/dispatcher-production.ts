/// <reference types="@cloudflare/vitest-plugin/types" />
import { expect, vi } from 'vitest';
import { createOwnerRawCaptureStorage, readRawCapture, discoverRawCaptures } from '../../../operators/raw-capture-storage';
import { env, runInDurableObject } from 'cloudflare:test';
import { Hono } from 'hono';
import * as access from '../../../lib/access';
import activityRoutes from '../../../routes/operator-activities';
import { AppError } from '../../../lib/error-types';
import { OperatorActivity, OperatorDispatcherCapability, createOperatorIntentDigest } from '../../../operators/activity';
import { driveDispatcherRuntime } from '../../../operators/runtime';
import { createOperatorExecutionContext } from '../../../operators/execution-context';
import { initializeDiagnostics } from '../../../operators/dispatcher-diagnostics-store';
import type { OperatorLoaderBinding } from '../../../operators/loader';
import type { DispatcherCapacityPolicy } from '../../../operators/dispatcher-capacity-limits';
import { parseOperatorManifest, type DispatcherApplication } from '../../../operators/distribution';
import type { Env } from '../../../types';
import { operatorOwnerKey } from '../../../operators/browser-activity';
import { LlmInterceptor } from '../../../llm-interceptor';
import { EgressController } from '../../../egress-controller';
import { GitHubInterceptor } from '../../../github-interceptor';
import { McpPortalInterceptor } from '../../../mcp-portal-interceptor';
import { CloudflareBrowserInterceptor } from '../../../cloudflare-browser-interceptor';
import { getBuiltInProfileRef } from '../../../lib/reasoning-profiles';
import { verifiedRoutingConfiguration } from '../../helpers/verified-routing';

// Controlled sink comparison: retain every console argument, then assert the
// complete raw operation alongside the unchanged production-path outcomes.
export async function withCollectedLargeLogs<T>(collect: boolean, run: (output: unknown[][]) => Promise<T>): Promise<T> {
  const output: unknown[][] = [];
  if (!collect) return run(output);
  const spies = (['log', 'warn', 'error'] as const).map(method => vi.spyOn(console, method)
    .mockImplementation((...args: unknown[]) => { output.push(args); }));
  try { return await run(output); }
  finally { spies.forEach(spy => spy.mockRestore()); }
}
export function collectedRawValues(output: unknown[][], stage: string): unknown[] {
  return output.flatMap(args => args.flatMap(arg => {
    if (typeof arg !== 'string') return [];
    try {
      const record = JSON.parse(arg);
      return record.module === 'operator-execution' && record.message === stage ? [record.data.value] : [];
    } catch { return []; }
  }));
}

let callerSessionCurrent = true;
let callerRoute = 'approved';
let callerReasoning = 'off';
let nativeProfileFiles = new Map<string, unknown>();
vi.mock('../../../lib/access', async original => ({ ...await original<typeof import('../../../lib/access')>(),
  resolveOperatorGroupIdentity: async (human: unknown) => human,
  observeOperatorAccessIdentity: async (human: { groups?: string[] }) => callerSessionCurrent
    ? { status: 'current' as const, groups: human.groups ?? [] } : { status: 'denied' as const },
  resolveBucketName: async () => 'owner-bucket',
  resolveSessionAccessGroup: async () => [],
  operatorAccessSessionCurrent: async () => callerSessionCurrent,
  loadEnterpriseRouteConfig: async () => ({ routeCatalog: [callerRoute], defaultRoute: callerRoute, defaultReasoning: callerReasoning,
    routeContextWindows: {}, routeReasoningLevels: {}, modelDisplayNames: {},
    ...(nativeProfileFiles.size ? { piDefaultSource: 'pi-native', allowPersonalPiProviders: true } : {}) }),
}));
vi.mock('../../../lib/aig-config', () => ({ getAigConfig: async () => ({ gatewayUrl: 'https://gateway.example.test', token: 'parent-only' }) }));
vi.mock('../../../lib/r2-client', async original => {
  const actual = await original<typeof import('../../../lib/r2-client')>();
  return { ...actual, createR2Client: (...args: Parameters<typeof actual.createR2Client>) => nativeProfileFiles.size
    ? { fetch: async (request: Request) => {
      const value = nativeProfileFiles.get(new URL(request.url).pathname);
      return value === undefined ? new Response(null, { status: 404 }) : Response.json(value);
    } } : actual.createR2Client(...args) };
});
vi.mock('../../../lib/r2-regime-state', async original => {
  const actual = await original<typeof import('../../../lib/r2-regime-state')>();
  return { ...actual,
    isBucketMigrating: (...args: Parameters<typeof actual.isBucketMigrating>) => nativeProfileFiles.size ? false : actual.isBucketMigrating(...args),
    isR2SseDisabledForBucket: (...args: Parameters<typeof actual.isR2SseDisabledForBucket>) => nativeProfileFiles.size ? true : actual.isR2SseDisabledForBucket(...args),
  };
});
/** Verified host routing data; the real interceptor owns routing and cancellation. */
function composedLlm(props: Record<string, unknown>, environment: Env, waitUntil: ExecutionContext['waitUntil'], routingKV?: KVNamespace) {
  const gatewayUrl = 'https://gateway.ai.cloudflare.com/v1/0123456789abcdef0123456789abcdef/gw';
  const configuration = verifiedRoutingConfiguration({ schemaVersion: 1, customProfileRevisions: [],
    routeAssignments: { approved: { activeProfile: getBuiltInProfileRef('openai-gpt-chat-tools-off') } },
    fallbackRouting: { enabled: true, routes: ['approved'], defaultRoute: 'approved', reasoning: 'off' },
  }, { gatewayUrl, token: 'parent-only' });
  const kv: Record<string, string> = { 'setup:reasoning_configuration': JSON.stringify(configuration),
    'setup:dynamic_routes': '["approved"]', 'setup:default_route': '{"route":"approved","reasoning":"off"}' };
  return new LlmInterceptor({ waitUntil, props: { ...props, gatewayUrl } } as unknown as ExecutionContext,
    { ...environment, KV: { get: async (key: string, type?: string) => type === 'json' && kv[key]
      ? JSON.parse(kv[key]) : kv[key] ?? routingKV?.get(key) ?? null } } as unknown as Env);
}

const bundle: DispatcherApplication = { schemaVersion: 3, sourceCommit: 'a'.repeat(40),
  compatibilityDate: '2026-09-10', compatibilityFlags: ['nodejs_compat'], mainModule: 'index.js',
  modules: { 'index.js': { js: 'export default { fetch: () => Response.json({ kind: "complete", checkpoint: null, result: {} }) }' } } };
const bytes = new TextEncoder().encode(JSON.stringify(bundle));
const invocation = { repository: 'owner/repo', pullRequest: 17 };
export const genericWire = (path: string, body: unknown) => new Request(`https://operator.internal/v1/dispatcher/${path}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
/** Explicit owner-saved mutation scope; the public invocation is not an authorization input. */
export const writableApplication = { repositoryOnly: true,
  applicationConfiguration: { repository: 'another/service' }, applicationWriteRepositoriesPath: '/repository' };
export const modelResponse = () => new Response([
  { choices: [{ index: 0, delta: { role: 'assistant', content: 'Authorized' }, finish_reason: null }] },
  { choices: [{ index: 0, delta: { content: ' result' }, finish_reason: 'stop' }] },
  { choices: [], usage: { prompt_tokens: 18, completion_tokens: 4, total_tokens: 22 } },
].map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });

export const capacitySourceUrl = 'https://api.github.com/repos/another/service';
type SourceCaller = { capability: { fetch(request: Request): Promise<Response> } };
export const capacityReceipt = async (f: SourceCaller, operationId: string) => {
  const response = await f.capability.fetch(genericWire('receipt', { operationId }));
  expect(response.status).toBe(200);
  return await response.json() as { operationCount: number; operationLimit: number;
    requestDigest: string; responseDigest: string; phase: string };
};
export const fillCapacityReads = async (f: SourceCaller, count: number) => {
  for (let index = 0; index < count; index++) {
    const body = { operationId: `capacity-read-${index}`, url: capacitySourceUrl };
    const response = await f.capability.fetch(genericWire('source', body));
    expect(response.status).toBe(200);
    const value = await response.json() as { status: number; body: string };
    expect(value.status).toBe(200);
    expect(JSON.parse(value.body)).toMatchObject({ number: 17 });
  }
};
const guideExcerpt = 'To create a Dozzle agent, you need to run Dozzle with the `agent` subcommand.\n      - DOZZLE_REMOTE_AGENT=agent:7007';
const guideBlobSha = '9fd821c091950776b4aef53bdc5f55fc72df25af';
export async function digest(value: string | Uint8Array) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', typeof value === 'string'
    ? new TextEncoder().encode(value) : value)), b => b.toString(16).padStart(2, '0')).join('');
}

export async function fixture(test: (f: {
  activity: OperatorActivity; capability: OperatorDispatcherCapability; staleCapability: OperatorDispatcherCapability; environment: Env;
  ownerPortRequests: Array<{ url: string; loggingContext: unknown; body: unknown }>;
  setCurrentLogging: (enabled: boolean) => void;
  waitUntil: (promise: Promise<unknown>) => void;
  bundle: DispatcherApplication; artifactDigest: string; activityId: string; expire: () => void;
  advanceClock: (milliseconds: number) => void;
  setClock: (timestamp: number) => void;
  revoke: () => void; sent: Request[]; childSubmissions: Request[];
  readRemoteComments: () => Promise<unknown>;
  readRemoteMerge: () => unknown;
  mutateEvidence: (change: (storage: DurableObjectStorage) => Promise<void>) => Promise<void>;
  inOwnContext: <T>(action: () => Promise<T>) => Promise<T>;
  restart: () => OperatorActivity; drainBackground: () => Promise<void>;
  loseResponse: () => void; restoreTransport: () => void; throwTransport: () => void;
  emptyResponse: () => void; upstreamConflict: (enabled: boolean) => void; nextAlarm: () => Promise<number | null>;
  oversizedChecks: (count?: number, outputBytes?: number, overlap?: boolean) => void;
  input: unknown; revokeSession: () => void;
  genericReadback: (value: unknown) => void;
  sourceBody: (value: string) => void; files: (value: unknown[]) => void;
  compose: (value: Record<string, unknown>) => void;
  release: (value: unknown, status?: number) => void;
  guide: (value: unknown) => void; tag: (value: unknown) => void;
  annotatedTag: (value: unknown) => void;
  moveHeadAfterFiles: () => void;
  moveHeadAfterRelease: () => void; expireAfterRead: () => void;
  moveBaseAfterContents: () => void; moveBaseAfterGuide: () => void; exceedComposeDeadline: () => void;
  exceedReleaseDeadline: () => void; exceedGuideDeadline: () => void;
  proof: { installationId: string; ownerKey: string };
  revokeGrant: () => void;
  afterRegistryResolve: (action: () => Promise<void>) => void;
  afterBundleRead: (action: () => Promise<void>) => void;
  changeInferenceAuthority: (field: 'route' | 'installation' | 'digest') => void;
}) => Promise<void>, options: { delegated?: boolean; humanLifetimeSeconds?: number; repositoryOnly?: boolean;
  capabilities?: string[]; githubApiHost?: string;
  sourceLimits?: import('../../../operators/policy').OperatorSourceLimits;
  sourceResponseBytes?: number; installationSourceResponseBytes?: number; sourceBody?: string; sourceDelayMs?: number; inferenceBody?: string; inferenceRequestBytes?: number; inferenceMessageLimit?: number; operationLimit?: number; loggingEnabled?: boolean;
  capacityPolicy?: DispatcherCapacityPolicy;
  recovery?: boolean; receiptFixture?: boolean;
  inferenceTransport?: (request: Request, attempt: number) => Promise<Response>;
  nativeInference?: boolean; nativeProviderDefault?: boolean; managedProviderDefault?: boolean;
  applicationPlan?: (input: Record<string, unknown>, capability: Fetcher) => unknown | Promise<unknown>;
  applicationConfiguration?: Record<string, unknown>;
  applicationInput?: Record<string, unknown>;
  applicationId?: string;
  applicationWriteRepositoriesPath?: string;
  applicationRepositoryId?: number;
  principal?: { subject: string; email: string };
  registryAdapter?: (registry: object) => object;
  realInterceptors?: boolean | 'protected-tools'; sourceTransport?: (request: Request) => Promise<Response>; managedInference?: boolean;
  requiredCapabilities?: string[];
  preserveGlobalMocks?: boolean } = {}) {
  callerSessionCurrent = true;
  callerRoute = 'approved';
  callerReasoning = options.managedProviderDefault ? '' : 'off';
  nativeProfileFiles = new Map<string, unknown>(options.nativeInference ? [
    ['/owner-bucket/.pi/agent/settings.json', { defaultProvider: 'openai-codex', defaultModel: 'gpt-6.1-sol', defaultThinkingLevel: 'low' }],
    ['/owner-bucket/.pi/agent/auth.json', { 'openai-codex': { type: 'oauth', access: 'synthetic-native-access',
      refresh: 'synthetic-native-refresh', accountId: 'synthetic-account', expires: Date.now() + 120_000 } }],
    ['/owner-bucket/.pi/agent/models.json', { providers: {} }],
  ] : []);
  const fixtureInvocation = options.applicationInput ?? (options.repositoryOnly ? { repository: 'another/service' } : invocation);
  const fixtureBytes = bytes;
  const namespace = (env as unknown as { OPERATOR_ACTIVITY: DurableObjectNamespace }).OPERATOR_ACTIVITY;
  const objectName = `dispatcher-${crypto.randomUUID()}`;
  await runInDurableObject(namespace.getByName(objectName), async (instance, native) => {
    const activityId = `activity-${crypto.randomUUID()}`;
    const artifactDigest = await digest(fixtureBytes);
    const now = Date.now();
    const expiresAt = Math.floor(now / 1000) + (options.humanLifetimeSeconds ?? 300);
    const human = { subject: options.principal?.subject ?? 'owner', email: options.principal?.email ?? 'owner@example.test', issuer: 'https://access.example.test',
      audiences: ['audience'], issuedAt: Math.floor(now / 1000) - 1, expiresAt,
      ...(options.delegated ? { groups: [] } : {}) };
    const policy = { capabilities: options.capabilities ?? ['fetch', 'inference'], resourceProfileId: null,
      ...(options.nativeInference ? { inference: { allowedSources: ['pi-native'], routeIds: [], defaultRouteId: null,
        reasoningLevels: ['low'], defaultReasoningLevel: options.nativeProviderDefault ? null : 'low', inheritUserDefaults: false } }
        : options.managedInference || options.managedProviderDefault ? { inference: { allowedSources: ['managed'], routeIds: ['approved'], defaultRouteId: 'approved',
          reasoningLevels: ['off', 'low'], defaultReasoningLevel: options.managedProviderDefault ? null : 'off', inheritUserDefaults: false } } : {}),
      ...(options.sourceResponseBytes === undefined ? {} : { sourceResponseBytes: options.sourceResponseBytes }) };
    const fixtureOperatorId = options.applicationId ?? 'operator';
    const fixtureInstallationId = options.applicationId ? `${fixtureOperatorId}-installation` : 'installation';
    const fixtureReleaseId = options.applicationId ? `${fixtureOperatorId}-release` : 'release';
    let inferenceAttempts = 0;
    const selection = { controlsRevision: 1, ...(options.sourceLimits && { sourceLimits: options.sourceLimits }),
      installation: { id: fixtureInstallationId, operatorId: fixtureOperatorId, revision: 1,
      enabled: true, ...(options.nativeInference && !options.nativeProviderDefault ? { piReasoningOverride: 'low' } : {}),
      policy: options.installationSourceResponseBytes === undefined ? policy
        : { ...policy, sourceResponseBytes: options.installationSourceResponseBytes },
      configurationJson: options.applicationConfiguration ? JSON.stringify(options.applicationConfiguration) : '{}', releaseId: fixtureReleaseId },
    operator: { id: fixtureOperatorId, operatorId: fixtureOperatorId,
      repositoryId: options.applicationRepositoryId ?? 1380652724,
      repositoryUrl: 'https://github.com/nikolanovoselec/codeflare-operator-dispatcher',
      profile: 'dispatcher', revision: 1,
      invokers: { users: ['owner@example.test', 'foreign@example.test'], groups: [] },
      policy: { ...policy, ...options.capacityPolicy, ...(options.inferenceMessageLimit === undefined ? {} : { inferenceMessageLimit: options.inferenceMessageLimit }), ...(options.loggingEnabled === undefined ? {} : { loggingEnabled: options.loggingEnabled }), ...(options.operationLimit === undefined ? {} : { operationLimit: options.operationLimit }), ...(options.inferenceRequestBytes === undefined ? {} : { inferenceRequestBytes: options.inferenceRequestBytes }) } },
    release: { id: fixtureReleaseId, operatorId: fixtureOperatorId, bundleDigest: artifactDigest, sourceCommit: bundle.sourceCommit,
      requestedCapabilities: options.requiredCapabilities ?? ['fetch', 'inference'],
      applicationVersion: 3, manifestDigest: 'd'.repeat(64), provenance: { compilerCommit: 'c'.repeat(40) },
      intentVersion: '1', coreVersion: '1' },
    manifestJson: JSON.stringify({ schemaVersion: 1, interfaceVersion: 1,
      id: fixtureOperatorId, name: 'Configured application', description: 'Generic application fixture',
      coreVersion: '1', intentVersion: '1', profile: 'dispatcher', inputSchema: { type: 'object' },
      outputSchema: { type: 'object' }, application: { controlVersion: 1,
        ...(options.applicationWriteRepositoriesPath ? { githubWriteRepositoriesPath: options.applicationWriteRepositoriesPath } : {}) },
      requiredCapabilities: options.requiredCapabilities ?? ['fetch', 'inference'],
      artifact: { path: '/operator-bundle.json', sha256: artifactDigest } }) };
    // The acquisition owner persists normalized metadata with its derived GitHub URL.
    selection.manifestJson = JSON.stringify(parseOperatorManifest(selection.manifestJson, 'https://github.com/'));
    const proof = { installationId: fixtureInstallationId, ownerKey: await operatorOwnerKey(human) };
    let afterRegistryResolve: (() => Promise<void>) | undefined;
    let afterBundleRead: (() => Promise<void>) | undefined;
    let revoked = false;
    let uncertain = false;
    const genericComments: Array<{ id: number; body: string; user: { id: number } }> = [];
    let remoteMerge: unknown = null;
    let genericReadback: unknown;
    let sourceBody = options.sourceBody ?? 'Official migration guidance';
    let transportThrows = false;
    let emptyResponse = false;
    let upstreamConflict = false;
    let oversizedChecks: { count: number; outputBytes: number; overlap: boolean } | null = null;
    let changedFiles: unknown[] = [];
    let composeBodies: Record<string, unknown> = {};
    let releaseBody: unknown = { tag_name: 'v11.1.2', body: 'No configuration changes', html_url: 'https://github.com/amir20/dozzle/releases/tag/v11.1.2' };
    let releaseStatus = 200;
    let guideBody: unknown = composeBlob('docs/guide/agent.md', guideBlobSha, guideExcerpt);
    let tagRef: unknown = { ref: 'refs/tags/v11.1.2', object: { type: 'tag', sha: '3'.repeat(40) } };
    let annotatedTag: unknown = { tag: 'v11.1.2', object: { type: 'commit', sha: '1'.repeat(40) } };
    let headSha = 'b'.repeat(40);
    let baseSha = 'a'.repeat(40);
    let moveAfterContents = false;
    let moveBaseAfterGuide = false;
    let moveAfterFiles = false;
    let moveAfterRelease = false;
    let expireAfterRead = false;
    let exceedDeadline = false;
    let composeStartedAt: number | undefined;
    const sent: Request[] = [];
    const nativeTransport = (request: Request) => {
      sent.push(request.clone());
      return options.sourceTransport!(request);
    };
    const childSubmissions: Request[] = [];
    const pending: Promise<PromiseSettledResult<unknown>>[] = [];
    const trackBackground = (promise: Promise<unknown>) => {
      // Own the rejection now, not when a later drain first observes it.
      // Retain the original failure so neither drain nor teardown can hide it.
      pending.push(promise.then(value => ({ status: 'fulfilled' as const, value }),
        reason => ({ status: 'rejected' as const, reason })));
    };
    let drained = 0;
    const drainBackground = async () => {
      // Lifecycle bookkeeping only: include work enqueued by constructor callbacks/background work.
      // Do not substitute a fake concurrency fence or infer recovery from callback counts.
      const errors: unknown[] = [];
      while (drained < pending.length) {
        const batch = pending.slice(drained);
        drained = pending.length;
        for (const result of await Promise.all(batch)) {
          if (result.status === 'rejected') errors.push(result.reason);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, 'Fixture background work failed');
    };
    const blockConcurrencyWhile = native.blockConcurrencyWhile.bind(native);
    let activity: OperatorActivity;
    const protectedTools = options.realInterceptors === 'protected-tools';
    // Agent validates the native DurableObjectState brand and SQLite capability.
    // Keep that real owner while replacing only the fixture's child/interceptor seams.
    Object.defineProperties(native, {
      blockConcurrencyWhile: { configurable: true, value: <T>(callback: () => Promise<T>) => {
        const promise = blockConcurrencyWhile(callback);
        trackBackground(promise);
        return promise;
      } },
      exports: { configurable: true, value: {
        OperatorDispatcherCapability: ({ props }: { props: { activityId: string; generation: number } }) =>
          new OperatorDispatcherCapability({ props } as unknown as ExecutionContext,
            environment as unknown as ConstructorParameters<typeof OperatorDispatcherCapability>[1]),
        // Use the Activity's own props and environment verbatim, including an absent VPC binding.
        ...(protectedTools ? {
          McpPortalInterceptor: ({ props }: { props: Record<string, unknown> }) =>
            new McpPortalInterceptor({ props } as unknown as ExecutionContext, environment),
          CloudflareBrowserInterceptor: ({ props }: { props: Record<string, unknown> }) =>
            new CloudflareBrowserInterceptor({ props } as unknown as ExecutionContext, environment),
        } : {}),
        EgressController: ({ props }: { props: Record<string, unknown> }) => options.nativeInference || options.realInterceptors
          ? new EgressController({ props } as unknown as ExecutionContext, protectedTools ? environment : { ...environment,
            EGRESS: options.nativeInference
              ? environment.EGRESS ?? (options.sourceTransport ? { fetch: nativeTransport } : undefined)
              : options.sourceTransport ? { fetch: options.sourceTransport } : undefined } as unknown as Env)
          : ({ fetch: async () => {
          if (options.sourceDelayMs) await new Promise(resolve => setTimeout(resolve, options.sourceDelayMs));
          return new Response(sourceBody, {
            headers: { 'content-type': 'text/plain', etag: 'guide-v3', 'set-cookie': 'private-session' },
          });
        } }),
        GitHubInterceptor: ({ props }: { props: { bucket: string } }) => protectedTools
          ? new GitHubInterceptor({ props } as unknown as ExecutionContext, environment)
          : ({ fetch: async (request: Request) => {
          if (request.url.includes('/repos/community/compiler')) return Response.json({
            tag_name: 'v3.2.1', guidance: props.bucket === 'owner-bucket' ? 'Owned authenticated research' : 'Foreign private data',
          });
          sent.push(request);
          if (request.url.endsWith('/issues/17/comments') && request.method === 'POST') {
            const data = await request.json() as { body: string };
            genericComments.push({ id: 91 + (options.receiptFixture ? genericComments.length : 0), body: data.body, user: { id: 42 } });
            if (uncertain) throw new Error('Lost mutation response');
            return Response.json(options.receiptFixture ? genericComments.at(-1) : genericComments[0], { status: 201 });
          }
          if (request.url.endsWith('/issues/17/comments') && request.method === 'GET') return Response.json(genericReadback ?? genericComments);
          if (options.receiptFixture && request.url.endsWith('/pulls/17/merge') && request.method === 'PUT') {
            remoteMerge = { sha: '8'.repeat(40), merged: true, message: 'Pull Request successfully merged' };
            if (uncertain) throw new Error('Lost mutation response');
            return Response.json(remoteMerge);
          }
          if (transportThrows) throw new Error('private transport failure');
          if (emptyResponse) return new Response(null, { status: 200 });
          if (uncertain) return Response.json({ error: 'lost response' }, { status: 502 });
          if (upstreamConflict) return Response.json({ error: 'upstream-conflict' }, { status: 409 });
          if (request.url.includes('/releases/tags/')) {
            if (moveAfterRelease) headSha = 'c'.repeat(40);
            if (exceedDeadline) vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 9000);
            return Response.json(releaseBody, { status: releaseStatus });
          }
          if (request.url.includes('/git/ref/tags/')) return Response.json(tagRef);
          if (request.url.includes('/git/tags/')) return Response.json(annotatedTag);
          if (request.url.includes('/contents/docs/guide/agent.md')) {
            if (moveAfterRelease) headSha = 'c'.repeat(40);
            if (moveBaseAfterGuide) baseSha = 'c'.repeat(40);
            if (exceedDeadline) vi.spyOn(Date, 'now').mockReturnValue(now + 19_000);
            return guideBody instanceof Response ? guideBody : Response.json(guideBody);
          }
          if (request.url.includes('/contents/')) {
            const url = new URL(request.url);
            const key = `${url.searchParams.get('ref')}:${decodeURIComponent(url.pathname.split('/contents/')[1])}`;
            const body = composeBodies[key];
            if (composeStartedAt !== undefined) vi.spyOn(Date, 'now').mockReturnValue(composeStartedAt + 1500);
            if (moveAfterContents) baseSha = 'c'.repeat(40);
            return body instanceof Response ? body : body ? Response.json(body)
              : Response.json({ message: 'Missing' }, { status: 404 });
          }
          if (request.url.includes('/pulls/17/files')) {
            if (moveAfterFiles) headSha = 'c'.repeat(40);
            return Response.json(changedFiles);
          }
          const checks = oversizedChecks;
          if (checks && request.url.includes('/check-runs?')) {
            const url = new URL(request.url);
            const perPage = Number(url.searchParams.get('per_page'));
            const page = Number(url.searchParams.get('page'));
            const first = (page - 1) * perPage;
            const count = Math.max(0, Math.min(perPage, checks.count - first));
            return Response.json({ total_count: checks.count,
              check_runs: Array.from({ length: count }, (_, index) => ({ id: checks.overlap && first > 0 && index === 0
                ? first - 1 : first + index, name: `check-${first + index}`,
                conclusion: 'success', output: 'x'.repeat(checks.outputBytes) })) }, {
              headers: first + count < checks.count ? { link: '<https://api.github.com/next>; rel="next"' } : {},
            });
          }
          if (expireAfterRead) vi.spyOn(Date, 'now').mockReturnValue(expiresAt * 1000 + 1);
          return Response.json({ number: 17, body: 'inline-secret',
            user: { login: 'fork-specific-bot[bot]', id: 42, type: 'Bot' },
            base: { sha: baseSha }, head: { sha: headSha } });
        } }),
        LlmInterceptor: ({ props }: { props: Record<string, unknown> }) => options.realInterceptors
          ? composedLlm(props, environment, trackBackground, protectedTools ? environment.KV : undefined)
          : ({ fetch: async (request: Request) => {
          sent.push(request); inferenceAttempts++;
          if (options.inferenceTransport) return await options.inferenceTransport(request, inferenceAttempts);
          if (uncertain) return Response.json({ error: 'lost response' }, { status: 502 });
          return new Response(options.inferenceBody ?? 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
        } }),
      } },
      waitUntil: { configurable: true, value: trackBackground },
    });
    const context = native;
    const encryption = { ENCRYPTION_KEY: btoa('a'.repeat(32)) };
    const registry = { getManagementControls: async () => ({ revision: 1, managers: { users: [], groups: [] } }),
      getManagementBundle: async () => {
      const action = afterBundleRead; afterBundleRead = undefined;
      await action?.();
      return fixtureBytes;
    },
      resolveManagementExecution: async () => {
        const action = afterRegistryResolve; afterRegistryResolve = undefined;
        await action?.();
        return revoked ? { ok: false, reason: 'disabled' } : { ok: true, value: selection };
      },
      admitManagement: async (input: unknown) => ({ ok: true, value: { ...input as object, admittedAt: now, selection } }),
      upsertOwnedActivity: async () => {},
      getOwnedActivity: async (ownerKey: string, requestedId: string) =>
        requestedId === activityId ? activity.getBrowserSummary(ownerKey) : null,
    };
    const ownerPortRequests: Array<{ url: string; loggingContext: unknown; body: unknown }> = [];
    const environment = { ...encryption, ENTERPRISE_MODE: 'active', GITHUB_API_HOST: options.githubApiHost,
      KV: { get: async (key: string) => key === 'setup:strict_egress' ? 'active'
        : options.delegated && key === 'user:owner@example.test' ? '{"role":"admin"}' : null },
      CONTAINER: { getByName: (name: string) => {
        ownerPortRequests.push({ url: name, loggingContext: undefined, body: undefined });
        throw new Error('Dispatcher may not open a user Host');
      } },
      ...(options.nativeInference ? { R2_ACCESS_KEY_ID: 'synthetic-scoped-id', R2_SECRET_ACCESS_KEY: 'synthetic-scoped-secret',
        R2_ACCOUNT_ID: 'synthetic-r2-account', R2_ENDPOINT: 'https://r2.example.test',
        KV: { get: async (key: string) => key === 'setup:strict_egress' ? 'active'
          : options.delegated && key === `user:${human.email.trim().toLowerCase()}` ? '{"role":"admin"}' : null },
        EGRESS: { fetch: nativeTransport } } : {}),
      OPERATOR_REGISTRY: { getByName: () => options.registryAdapter ? options.registryAdapter(registry) : registry },
      OPERATOR_ACTIVITY: { getByName: () => activity, idFromName: () => native.id },
      LOADER: { load: code => {
        if (code.globalOutbound !== null || Object.keys(code.env).join(',') !== 'OPERATOR') throw Error('Unexpected child authority');
        return { getEntrypoint: () => ({ fetch: async (request: Request) => {
          childSubmissions.push(request.clone());
          const body = await request.json<Record<string, unknown>>();
          const result = options.applicationPlan ? await options.applicationPlan(body, code.env.OPERATOR!)
            : { kind: 'complete', checkpoint: null, result: {} };
          return result instanceof Response ? result : Response.json(result);
        } }) as unknown as Fetcher };
      } } satisfies OperatorLoaderBinding,
    } as unknown as Env;
    const activityEnvironment = environment as unknown as ConstructorParameters<typeof OperatorActivity>[1];
    activity = new OperatorActivity(context, activityEnvironment);
    // Native alarms target the pool-created instance, not the fixture's owner.
    // A long drive must re-enter the same writer with the same Registry and grants.
    const wake = vi.spyOn(instance as unknown as OperatorActivity, 'reconcileDispatcherLease')
      .mockImplementation(expected => activity.reconcileDispatcherLease(expected));
    await drainBackground();
    const invocationJson = JSON.stringify(fixtureInvocation);
    const execution = await createOperatorExecutionContext({ activityId, operatorId: fixtureOperatorId, artifactDigest,
      policyDigest: await digest(JSON.stringify(selection.installation.policy)), human, accessJwt: 'private.jwt',
      ...(options.delegated ? { delegation: { version: 1 as const, routingGroups: [] } } : {}) }, encryption);
    const preparation = { activityId, operatorId: fixtureOperatorId, installationId: fixtureInstallationId,
      intentDigest: await createOperatorIntentDigest(fixtureOperatorId, activityId, invocationJson),
      expectedRevision: 1, expectedInstallationRevision: 1, expectedControlsRevision: 1,
      deadline: expiresAt * 1000 - (options.registryAdapter ? 157 : 0), startExpiresAt: expiresAt * 1000, startVerifier: await digest('s'.repeat(43)) };
    expect(await activity.prepareAuthorized(preparation, execution, invocationJson)).toEqual({ ok: true, phase: 'prepared' });
    expect(await activity.start('s'.repeat(43))).toEqual({ ok: true, phase: 'queued' });
    const capability = new OperatorDispatcherCapability({ props: { activityId, generation: 1 } } as unknown as ExecutionContext,
      environment as unknown as ConstructorParameters<typeof OperatorDispatcherCapability>[1]);
    const staleCapability = new OperatorDispatcherCapability({ props: { activityId, generation: 2 } } as unknown as ExecutionContext,
      environment as unknown as ConstructorParameters<typeof OperatorDispatcherCapability>[1]);
    const failures: unknown[] = [];
    try {
      await test({ activity, capability, staleCapability, environment, bundle, artifactDigest, activityId,
        ownerPortRequests, setCurrentLogging: enabled => { selection.operator.policy.loggingEnabled = enabled; },
        waitUntil: native.waitUntil.bind(native),
        afterBundleRead: action => { afterBundleRead = action; },
        sent, childSubmissions,
        input: fixtureInvocation, revokeSession: () => { callerSessionCurrent = false; },
        proof,
        afterRegistryResolve: action => { afterRegistryResolve = action; },
        changeInferenceAuthority: field => {
          if (field === 'route') callerRoute = 'replacement';
          else if (field === 'installation') selection.installation.revision++;
          else selection.release.bundleDigest = 'e'.repeat(64);
        },
        revokeGrant: () => { selection.operator.invokers.users = []; },
        sourceBody: value => { sourceBody = value; },
        files: value => { changedFiles = value; }, compose: value => { composeBodies = value; },
        release: (value, status = 200) => { releaseBody = value; releaseStatus = status; },
        guide: value => { guideBody = value; }, tag: value => { tagRef = value; },
        annotatedTag: value => { annotatedTag = value; },
        moveHeadAfterFiles: () => { moveAfterFiles = true; },
        moveHeadAfterRelease: () => { moveAfterRelease = true; },
        expireAfterRead: () => { expireAfterRead = true; },
        moveBaseAfterContents: () => { moveAfterContents = true; },
        exceedComposeDeadline: () => {
          // Anchor the simulated read delay after admission, not fixture setup.
          composeStartedAt = Date.now();
          vi.spyOn(Date, 'now').mockReturnValue(composeStartedAt);
        },
        moveBaseAfterGuide: () => { moveBaseAfterGuide = true; },
        exceedReleaseDeadline: () => {
          // Measure the nine-second upstream delay from this read, not fixture
          // creation: admission/setup time must not shorten the simulated delay.
          vi.spyOn(Date, 'now').mockReturnValue(Date.now());
          exceedDeadline = true;
        },
        exceedGuideDeadline: () => { exceedDeadline = true; },
        expire: () => { vi.spyOn(Date, 'now').mockReturnValue(expiresAt * 1000 + 1); },
        advanceClock: milliseconds => { vi.spyOn(Date, 'now').mockReturnValue(now + milliseconds); },
        setClock: timestamp => { vi.spyOn(Date, 'now').mockReturnValue(timestamp); },
        revoke: () => { revoked = true; },
        restart: () => (activity = new OperatorActivity(context, activityEnvironment)),
        drainBackground,
        readRemoteMerge: () => structuredClone(remoteMerge),
        mutateEvidence: change => change(native.storage),
        // Retain only the name; acquire the I/O stub in the current caller's context.
        inOwnContext: action => runInDurableObject(namespace.getByName(objectName), () => action()),
        readRemoteComments: async () => {
          // Independent remote readback: bypass the Activity journal/capability so a
          // cached parent response cannot conceal duplicate repository effects.
          const remote = (native as unknown as { exports: {
            GitHubInterceptor: (options: { props: { bucket: string } }) => Fetcher;
          } }).exports.GitHubInterceptor({ props: { bucket: 'owner-bucket' } });
          const repository = (fixtureInvocation as { repository: string }).repository;
          return (await remote.fetch(new Request(`https://${options.githubApiHost ?? 'api.github.com'}/repos/${repository}/issues/17/comments`))).json();
        },
        loseResponse: () => { uncertain = true; },
        restoreTransport: () => { uncertain = false; transportThrows = false; },
        genericReadback: value => { genericReadback = value; },
        throwTransport: () => { transportThrows = true; },
        emptyResponse: () => { emptyResponse = true; },
        upstreamConflict: enabled => { upstreamConflict = enabled; },
        oversizedChecks: (count = 76, outputBytes = 3000, overlap = false) => {
          oversizedChecks = { count, outputBytes, overlap };
        },
        nextAlarm: () => native.storage.getAlarm(),
      });
    } catch (error) { failures.push(error); }
    finally {
      try { await activity.cancelDrive(); }
      catch (error) { failures.push(error); }
      finally {
        wake.mockRestore();
        if (!options.preserveGlobalMocks) {
          vi.restoreAllMocks();
          vi.unstubAllGlobals();
        }
        try { await drainBackground(); }
        catch (error) { failures.push(error); }
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, 'Fixture callback or teardown failed');
  });
}
export function diagnosticReport(body: unknown = { stage: 'fetch-rejected' }, path = '/v1/dispatcher/diagnostic', method = 'POST') {
  const url = `https://operator.internal${path}`;
  if (method === 'GET') return new Request(url, { method: 'GET' });
  return new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
function composeBlob(path: string, sha: string, content: string) {
  return { path, sha, type: 'file', size: new TextEncoder().encode(content).byteLength,
    encoding: 'base64', content: btoa(content) };
}
export function read(operationId = 'read-1', extra = {}) {
  return new Request('https://operator.internal/v1/dispatcher/github/read', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operationId, resource: 'pull-request', ...extra }) });
}
/** Component seam for tests of the child-facing operation, not admission.
 * Start a real generation and open only one private invocation. Full admission,
 * lost-ACK and continuation tests live in application-execution.test.ts. */
export async function openApplicationStep(f: DispatcherFixture, settled = false) {
  const plan = (await f.activity.getRuntimePlan())!;
  const drive = await f.activity.beginDrive();
  if (!drive.ok) throw Error(`Unable to open application step: ${drive.reason}`);
  const { generation } = drive.state;
  const { activityId, artifactDigest } = f;
  const inputDigest = plan.receipt.intentDigest;
  const delivery = crypto.randomUUID();
  const step = { activityId, generation, inputDigest, artifactDigest, scope: 'application', delivery, call: crypto.randomUUID() };
  await f.mutateEvidence(async storage => {
    const binding = { generation, inputDigest, artifactDigest };
    const admission = await storage.get<Record<string, unknown>>('admission');
    await initializeDiagnostics(storage, binding);
    await storage.put({ admission: { ...admission, diagnosticsVersion: 1, diagnosticBinding: binding },
      'dispatcher:journal': { generation, count: 0, nextOrdinal: 0, unresolved: 0 },
      'dispatcher:lease': { hosting: 'application', generation, artifactDigest, inputDigest, expiresAt: plan.deadline,
        status: 'running', applicationCall: step.call, application: { version: 1, context: null, checkpointDigest: await digest('null'),
          delivery: { token: delivery, ordinal: settled ? 2 : 1 },
          ...(settled ? { settlement: { status: 'answered', assessment: { quote: 'verified' } } } : {}) } } });
  });
  const capability = (generation: number) => new OperatorDispatcherCapability({ props: { activityId, generation,
    step: { ...step, generation } } } as unknown as ExecutionContext,
    f.environment as unknown as ConstructorParameters<typeof OperatorDispatcherCapability>[1]);
  f.capability = capability(generation);
  f.staleCapability = capability(generation + 1);
  return drive;
}

export async function start(f: Parameters<Parameters<typeof fixture>[0]>[0], lifetimeMs = 25_000) {
  return driveDispatcherRuntime({ activity: f.activity, deadline: Date.now() + lifetimeMs,
    bundle: f.bundle, artifactDigest: f.artifactDigest, invocation: f.input });
}

export async function discoverRetained(f: DispatcherFixture) {
  const archives: Array<Awaited<ReturnType<typeof readRawCapture>>> = [];
  await f.mutateEvidence(async native => {
    const scope = { ownerKey: f.proof.ownerKey, scope: { kind: 'activity' as const, activityId: f.activityId, generation: 1 } };
    const storage = await createOwnerRawCaptureStorage(f.environment, native, async () => {});
    let cursor: string | null = null;
    do {
      const page = await discoverRawCaptures({ scope, storage, cursor: cursor ?? undefined, authorize: async requested => {
        if (requested.ownerKey !== f.proof.ownerKey || requested.scope.kind !== 'activity'
          || requested.scope.activityId !== f.activityId || requested.scope.generation !== 1) throw new Error('Foreign scope');
      } });
      expect(page.status).toBe('complete');
      for (const binding of page.bindings) archives.push(await readRawCapture({ binding, storage }));
      cursor = page.cursor;
    } while (cursor);
  });
  return archives;
}

// REQ-OPERATOR-081 public v2 wire helpers. This uses the real Activity/SQLite and
// the existing owner browser adapter, never a stubbed diagnostic-method result.
export type DiagnosticRecord = Record<string, unknown> & { kind: 'event' | 'operation'; id: string;
  sequence?: number; generation: number; boundary?: string; code?: string; outcome?: string;
  correlation?: Record<string, unknown>; capsuleId?: string };
export type DiagnosticPage = { version: number; activityId: string; capturedAt: number; consistency: string;
  binding: { generation: number; artifactDigest: string; inputDigest: string };
  highWater: { events: number | null; operations: number | null };
  health: { status: string; sdkImport: string; gaps: string[]; sdkImportReason?: 'retirement-tail-unwitnessed' };
  retention: { epoch: number | null; firstSequence: number | null; lastSequence: number | null;
    routineLimit: number; failureLimit: number; terminalLimit: number; evictedRoutine: number | null;
    droppedFailure: number | null; droppedTerminal: number | null; oversized: number | null; rejected: number | null };
  records: DiagnosticRecord[]; nextCursor: string | null; pageStatus: string; retainedStatus: string;
  sourceOrder: string; snapshotDigest?: string; partDigest?: string };
type DiagnosticSummary = Omit<DiagnosticPage, 'records' | 'nextCursor' | 'pageStatus' | 'retainedStatus' | 'sourceOrder'> & {
  capture: string; provenance: Record<string, string | null>; capabilities: Array<Record<string, string>>;
  sdkBinding: { status: string; rootDigest?: string; submissionDigest?: string; attemptDigest?: string; reason?: string };
  fence: null | { generation: number; timestamp: number; boundary: string; code: string; uncertain: boolean };
  diagnosis: { state: string; code: string; lastConfirmedId: string | null; failedId: string | null; nextCheck: string } };
export function diagnosticsBrowser(f: DispatcherFixture) {
  vi.spyOn(access, 'requireOperatorHumanContext').mockImplementation(async (_request, _env, email) => {
    // This fixture replaces JWT/principal verification, including its current-session denial.
    if (!callerSessionCurrent) throw new AppError('FORBIDDEN', 403, 'Authentication rejected');
    return { human: { subject: email === 'owner@example.test' ? 'owner' : 'foreign', email,
      issuer: 'https://access.example.test', audiences: ['audience'], issuedAt: Math.floor(Date.now() / 1000),
      expiresAt: Math.floor(Date.now() / 1000) + 600 }, accessJwt: 'PRIVATE_BROWSER_JWT' };
  });
  const app = new Hono<{ Bindings: Env }>();
  app.onError((error, c) => error instanceof AppError
    ? c.json({ code: error.code }, error.statusCode as 400) : c.json({ code: 'INTERNAL_ERROR' }, 500));
  app.route('/api/operator-activities', activityRoutes);
  return (suffix = '/diagnostics/v2', email = 'owner@example.test', method = 'GET', activityId = f.activityId) =>
    app.request(`/api/operator-activities/${activityId}${suffix}`, { method, headers: {
      'cf-access-authenticated-user-email': email, 'X-Requested-With': 'XMLHttpRequest',
    } }, f.environment);
}
export async function diagnosticJson<T>(response: Response, status = 200): Promise<T> {
  // Unknown baseline v2 routes fail HERE (404 versus 200), before accessing wire fields.
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const text = await response.text();
  expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(65536);
  expect(text).not.toMatch(/PRIVATE_|private\.jwt|parent-only|fixture-incarnation|fixture-stream-incarnation/);
  return JSON.parse(text) as T;
}
export async function diagnosticSummary(f: DispatcherFixture) {
  return diagnosticJson<DiagnosticSummary>(await diagnosticsBrowser(f)());
}
export async function diagnosticTraversal(get: ReturnType<typeof diagnosticsBrowser>, route = '/diagnostics/v2/history',
  first?: DiagnosticPage) {
  const pages: DiagnosticPage[] = [];
  let page = first ?? await diagnosticJson<DiagnosticPage>(await get(route));
  const seenCursors = new Set<string>();
  for (;;) {
    expect(page).toMatchObject({ version: 2, consistency: 'stable-binding',
      sourceOrder: 'diagnostic-sequence-then-operation-storage-key' });
    expect(page.records.length).toBeLessThanOrEqual(32);
    expect(page.retainedStatus).not.toBe('unavailable');
    for (const value of Object.values(page.highWater)) expect(value === null || Number.isSafeInteger(value) && value >= 0).toBe(true);
    for (const record of page.records) {
      expect(Number.isSafeInteger(record.generation) && record.generation >= 0).toBe(true);
      if (record.kind === 'operation') {
        expect(record.id).toMatch(/^o-(0|[1-9][0-9]*)-[a-f0-9]{64}$/);
        expect(record.sequence).toBeUndefined();
      } else {
        expect(record.kind).toBe('event');
        expect(record.id).toBe(`e-${record.sequence}`);
        expect(Number.isSafeInteger(record.sequence) && record.sequence! >= 0).toBe(true);
        expect(typeof record.timestamp === 'number' && Number.isSafeInteger(record.timestamp) && record.timestamp >= 0).toBe(true);
        expect(['host', 'sdk', 'producer', 'platform', 'recorder']).toContain(record.owner);
        expect(['artifact', 'admission', 'construction', 'submission', 'scheduling', 'delivery', 'model',
          'inference-response', 'canonical-commit', 'tool', 'effect', 'recovery', 'settlement', 'continuation',
          'fence', 'release', 'platform', 'recorder']).toContain(record.boundary);
        expect(['started', 'accepted', 'applied', 'committed', 'completed', 'failed', 'recovered', 'unknown',
          'released', 'suppressed']).toContain(record.outcome);
        expect(['none', 'unclassified', 'artifact-unavailable', 'artifact-mismatch', 'admission-denied',
          'authority-expired', 'authority-denied', 'stale-drive', 'startup-failed', 'submission-failed',
          'sse-json-invalid', 'provider-failed', 'stream-failed', 'response-unusable', 'canonical-append-failed',
          'tool-failed', 'effect-unknown', 'settlement-failed', 'journal-unaccounted', 'continuation-not-ready', 'cancelled',
          'deadline-expired', 'cleanup-failed', 'capacity-exhausted', 'recorder-unavailable',
          'platform-evidence-required', 'model-input-invalid', 'tool-json-invalid', 'journal-read-denied', 'profile-unavailable']).toContain(record.code);
        expect(['observed', 'unavailable']).toContain(record.evidence);
        expect(['originating', 'catching', 'state-transition']).toContain(record.origin);
        expect(new TextEncoder().encode(JSON.stringify(record)).byteLength).toBeLessThanOrEqual(4096);
        expect(record.correlation).toEqual(expect.any(Object));
        for (const [key, value] of Object.entries(record.correlation!)) {
          expect(['taskId', 'toolCallDigest', 'logicalOrdinal', 'hostAttemptIndex', 'chargedOrdinal', 'sdkAttemptDigest', 'submissionDigest',
            'deliveryDigest', 'requestDigest', 'responseDigest', 'rootDigest', 'streamIncarnationDigest',
            'sdkBatchSequence', 'sdkProducerEpoch', 'sdkProducerSequence', 'sdkRecordIndex']).toContain(key);
          if (value !== null) {
            if (key.endsWith('Digest')) expect(value).toMatch(/^[a-f0-9]{64}$/);
            else expect(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0).toBe(true);
          }
        }
      }
    }
    pages.push(page);
    expect(pages.length).toBeLessThanOrEqual(200);
    if (page.nextCursor === null) { expect(page.pageStatus).toBe('complete'); break; }
    expect(page.pageStatus).toBe('more');
    expect(page.records.length).toBeGreaterThan(0);
    expect(page.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(new TextEncoder().encode(page.nextCursor).byteLength).toBeLessThanOrEqual(4096);
    expect(seenCursors.has(page.nextCursor)).toBe(false);
    seenCursors.add(page.nextCursor);
    const next = await diagnosticJson<DiagnosticPage>(await get(`${route}?cursor=${encodeURIComponent(page.nextCursor)}`));
    expect(next.binding).toEqual(page.binding);
    expect(next.highWater).toEqual(page.highWater);
    expect(next.retention.epoch).toBe(page.retention.epoch);
    page = next;
  }
  const records = pages.flatMap(page => page.records);
  expect(new Set(records.map(record => record.id)).size).toBe(records.length);
  const sequences = records.filter(record => record.kind === 'event').map(record => record.sequence!);
  expect(sequences).toEqual([...sequences].sort((a, b) => a - b));
  const firstOperation = records.findIndex(record => record.kind === 'operation');
  if (firstOperation >= 0) expect(records.slice(firstOperation).every(record => record.kind === 'operation')).toBe(true);
  return { pages, records };
}
// Test-side view of the proposed owner wire: no future production schema/type imports.
type PreparationEvent = DiagnosticRecord & { preparation?: { step: string; failureClass: string; route: string;
  byteLimit?: number; observedBytesLowerBound?: number } };
export async function preparationFailures(f: DispatcherFixture): Promise<PreparationEvent[]> {
  await f.drainBackground();
  const { records } = await diagnosticTraversal(diagnosticsBrowser(f));
  return records.filter(record => record.owner === 'host' && record.outcome === 'failed'
    && (record.boundary === 'tool' || record.boundary === 'admission'));
}
export const invalidPreparationRefusal = async (response: Response) => {
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ code: 'OPERATOR_CAPABILITY_DENIED', reason: 'request-invalid', disposition: 'operation-local' });
};

export type FixtureDiagnosticIndex = { version: number; generation: number; artifactDigest: string; inputDigest: string;
  nextSequence: number; firstSequence: number; epoch: number; routineIds: string[]; failureIds: string[];
  terminalIds: string[]; pinnedEventIds: string[]; evictedRoutine: number; droppedFailure: number;
  droppedTerminal: number; oversized: number; rejected: number; sdkImport: string };
export const diagnosticIndexKey = 'dispatcher:diagnostics:index';
const diagnosticEventKey = (sequence: number) => `dispatcher:diagnostics:event:${String(sequence).padStart(16, '0')}`;
export async function seedDiagnosticSnapshot(f: DispatcherFixture, records: DiagnosticRecord[] = [],
  patch: Partial<FixtureDiagnosticIndex> = {}) {
  const old = await f.activity.getDispatcherDiagnostics(f.proof.ownerKey);
  const binding = { generation: 1, artifactDigest: f.artifactDigest, inputDigest: old!.parent.lease!.inputDigest };
  const sequences = records.map(record => record.sequence!);
  const index: FixtureDiagnosticIndex = { version: 1, ...binding,
    nextSequence: sequences.length ? Math.max(...sequences) + 1 : 1,
    firstSequence: sequences.length ? Math.min(...sequences) : 1, epoch: 0,
    routineIds: records.map(record => record.id), failureIds: [], terminalIds: [], pinnedEventIds: [],
    evictedRoutine: 0, droppedFailure: 0, droppedTerminal: 0, oversized: 0, rejected: 0, sdkImport: 'legacy', ...patch };
  await f.mutateEvidence(async storage => {
    const admission = await storage.get<Record<string, unknown>>('admission');
    await storage.put('admission', { ...admission, diagnosticsVersion: 1 });
    for (const record of records) await storage.put(diagnosticEventKey(record.sequence!), record);
    // A complete synthetic v2 snapshot includes the same atomically initialized health
    // contract as production; a real missing health value is corruption, never legacy.
    await storage.put('dispatcher:diagnostics:health', { version: 1, gaps: [] });
    await storage.put(diagnosticIndexKey, index);
  });
  return { index, binding };
}
export function maximalDiagnosticEvent(sequence: number, verifyBudget = true): DiagnosticRecord {
  const hash = 'd'.repeat(64);
  const record: DiagnosticRecord = { kind: 'event', id: `e-${sequence}`, sequence, generation: 1,
    timestamp: 1_900_000_000_000, owner: 'host', boundary: 'model', outcome: 'completed', code: 'none',
    evidence: 'observed', origin: 'state-transition', correlation: {
      logicalOrdinal: Number.MAX_SAFE_INTEGER, hostAttemptIndex: Number.MAX_SAFE_INTEGER,
      chargedOrdinal: Number.MAX_SAFE_INTEGER, sdkAttemptDigest: hash, submissionDigest: hash,
      deliveryDigest: hash, requestDigest: hash, responseDigest: hash, rootDigest: hash,
      streamIncarnationDigest: hash, sdkBatchSequence: Number.MAX_SAFE_INTEGER,
      sdkProducerEpoch: Number.MAX_SAFE_INTEGER, sdkProducerSequence: Number.MAX_SAFE_INTEGER,
      sdkRecordIndex: Number.MAX_SAFE_INTEGER,
    }, source: { package: 'codeflare', boundary: 'model', baseVersion: null, patchSetDigest: hash, status: 'partial',
      frames: Array.from({ length: 4 }, (_, index) => ({ repository: 'nikolanovoselec/codeflare', commit: bundle.sourceCommit,
        path: `src/synthetic-frame-${index}.ts`, line: 1, column: 0, kind: 'patch-boundary' })) },
    error: { kind: 'SyntaxError', publicCode: null, messageDigest: hash, stackDigest: hash,
      causes: Array.from({ length: 3 }, () => ({ kind: 'Error', messageDigest: hash, stackDigest: hash })),
      loss: ['message-truncated', 'stack-truncated', 'cause-depth'], fingerprintScope: 'bounded' },
  };
  const frames = (record.source as { frames: Array<{ path: string }> }).frames;
  let next = 0;
  while (new TextEncoder().encode(JSON.stringify(record)).byteLength < 4096) {
    frames[next++ % 4].path += 's';
  }
  // Intentional admissibility guard for the exact 4096-byte public-event budget.
  if (verifyBudget) expect(new TextEncoder().encode(JSON.stringify(record)).byteLength).toBe(4096);
  return record;
}

export const denyDiagnosticWrites = async (f: DispatcherFixture) => f.mutateEvidence(async storage => {
    const denied = (key: unknown) => typeof key === 'string' ? key.startsWith('dispatcher:diagnostics:')
      : !!key && typeof key === 'object' && Object.keys(key).some(value => value.startsWith('dispatcher:diagnostics:'));
    const put = storage.put.bind(storage);
    vi.spyOn(storage, 'put').mockImplementation((async (key: string | Record<string, unknown>, value?: unknown) => {
      if (denied(key)) throw new Error('PRIVATE_OPTIONAL_RECORDER_WRITE_FAILURE');
      return put(key as string, value);
    }) as typeof storage.put);
    const transaction = storage.transaction.bind(storage);
    vi.spyOn(storage, 'transaction').mockImplementation(callback => transaction(tx => callback(new Proxy(tx, {
      get(target, property) {
        const member = Reflect.get(target, property);
        if (property === 'put') return (...args: unknown[]) => {
          if (denied(args[0])) throw new Error('PRIVATE_OPTIONAL_RECORDER_WRITE_FAILURE');
          return Reflect.apply(member, target, args);
        };
        return typeof member === 'function' ? member.bind(target) : member;
      },
    }))));
  });

export function sourceRead(operationId: string, url: string, extra = {}) {
  return new Request('https://operator.internal/v1/dispatcher/source', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operationId, url, ...extra }) });
}

// Instrumented production Activity/Fetcher boundary only; compiled connected acceptance is separate.
export type DispatcherFixture = Parameters<Parameters<typeof fixture>[0]>[0];
export const remoteMutations = (f: DispatcherFixture) => f.sent.filter(request => request.method !== 'GET');
