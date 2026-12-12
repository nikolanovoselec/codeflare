import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../../types';
import { SETUP_KEYS } from '../../lib/kv-keys';
import { AGENTS_SEEDED_CONFIGS } from '../../lib/agent-seed.generated';
import { CONTAINER_POLL_BUDGET_MS } from '../../container/container-metrics';
import { createMockKV } from '../helpers/mock-kv';
import { createMockSessionD1 } from '../helpers/mock-session-d1';
import { D1SessionRepository } from '../../lib/session-repository';
import { setLogLevel } from '../../lib/logger';
import type { SetBucketNameCreds } from '../../container/container-env';
import { EgressController } from '../../egress-controller';
import { createR2Client } from '../../lib/r2-client';
import { githubOAuthEntrypoint } from '../../container/github-oauth-entrypoint.mjs';

const nativeDestroyByContext = vi.hoisted(() => new WeakMap<object, () => Promise<void>>());
const nativeStartByContext = vi.hoisted(() => new WeakMap<object, (env?: Record<string, string>, entrypoint?: string[]) => Promise<void>>());
const schedulesByContext = vi.hoisted(() => new WeakMap<object, Map<string, unknown>>());
const scheduleFailureByContext = vi.hoisted(() => new WeakMap<object, () => boolean>());
vi.mock('@cloudflare/containers', () => ({
  Container: class {
    constructor(public ctx: object, public env: unknown) {}
    deleteSchedules(method: string) { schedulesByContext.get(this.ctx)?.delete(method); }
    async schedule(_delay: number, method: string, payload: unknown) {
      if (scheduleFailureByContext.get(this.ctx)?.()) throw Error('exit reconciliation alarm unavailable');
      schedulesByContext.get(this.ctx)?.set(method, payload);
    }
    async startAndWaitForPorts({ startOptions }: { startOptions?: { envVars?: Record<string, string>; entrypoint?: string[] } } = {}) {
      await nativeStartByContext.get(this.ctx)?.(startOptions?.envVars ?? (this as { envVars?: Record<string, string> }).envVars,
        startOptions?.entrypoint);
      await (this as unknown as { onStart(): Promise<void> }).onStart();
    }
    async stop() {
      (this.ctx as { container?: { signal(): void } }).container?.signal();
    }
    async destroy() {
      const destroy = nativeDestroyByContext.get(this.ctx);
      if (!destroy) throw Error('Missing simulated native destruction');
      await destroy();
    }
  },
}));

import { container as SessionContainer } from '../../container/index';

type StopRef = { bucket: string; sessionId: string; generation: number };
const ref: StopRef = { bucket: 'owner-bucket', sessionId: 'session12345678', generation: 7 };
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// Model the platform lifetime boundary: pending I/O is canceled on disconnect
// unless an unsettled waitUntil task still owns execution. Assert D1/runtime
// outcomes, not implementation calls or promise-registration counts.
async function fixture(initial: 'stopped' | 'starting' | 'running' | 'stopping' | 'unreachable' = 'running', generation = ref.generation,
  hermesFinalSyncStatus?: number, enterprise: boolean | 'onboarding' | 'saas' = false,
  existingStore?: 'pre-baseline' | 'baseline-capable') {
  const kv = createMockKV();
  const key = `session:${ref.bucket}:${ref.sessionId}`;
  kv._set(key, { id: ref.sessionId, userId: ref.bucket, name: 'Retained workspace',
    status: initial, lifecycleGeneration: generation, responseRevision: 4,
    ...(initial === 'stopping' ? { terminationIntentId: 'retained-intent', terminationGeneration: ref.generation } : {}) });
  const db = createMockSessionD1(kv);
  let confirmationUnavailable = false;
  let databaseUnavailable = false;
  const checkpoints = new Map<string, { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> }>();
  const pendingIO = new Set<ReturnType<typeof deferred>>();
  const pause = async (stage: string) => {
    const checkpoint = checkpoints.get(stage);
    if (!checkpoint) return;
    checkpoint.entered.resolve();
    pendingIO.add(checkpoint.release);
    try { await checkpoint.release.promise; }
    finally { pendingIO.delete(checkpoint.release); }
  };
  const prepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    if (databaseUnavailable) throw Error('D1 unavailable');
    const statement = prepare(sql);
    const bind = statement.bind.bind(statement);
    statement.bind = (...values: unknown[]) => {
      const bound = bind(...values);
      const run = bound.run.bind(bound);
      bound.run = (async () => {
        if (/SET\s+lifecycle_state='stopping'/.test(sql)) await pause('claim');
        if (/SET\s+lifecycle_state='stopped'/.test(sql)) await pause('confirmation');
        if (confirmationUnavailable && /SET\s+lifecycle_state='stopped'/.test(sql)) throw Error('D1 unavailable');
        return run();
      }) as typeof bound.run;
      return bound;
    };
    return statement;
  };
  const uploads = new Map<string, string>();
  const env = { USAGE_DB: db, KV: kv, R2_ACCOUNT_ID: 'test-account', R2_ENDPOINT: 'https://r2.test',
    ...(enterprise === true && { ENTERPRISE_MODE: 'active' }),
    ...(enterprise === 'onboarding' && { ONBOARDING_LANDING_PAGE: 'active' }),
    ...(enterprise === 'saas' && { SAAS_MODE: 'active' }),
    CONTAINER: { idFromName: (name: string) => ({ toString: () => name }),
      ...(hermesFinalSyncStatus !== undefined && { get: () => ({ admitHermesStore: async () => existingStore ? 'existing' : 'new',
        putHermesObject: async (bucket: string, writer: { sessionId: string; generation: number }, request: Request) => {
          if (bucket !== ref.bucket || writer.sessionId !== ref.sessionId || writer.generation !== generation + 1) {
            return new Response(null, { status: 403 });
          }
          uploads.set(request.url, await request.text());
          return new Response(null, { status: 200 });
        } }) }),
    } } as unknown as Env;
  const repository = new D1SessionRepository(db);
  let running = initial !== 'starting' && initial !== 'stopped';
  let startGate: ReturnType<typeof deferred> | undefined;
  const startEntered = deferred();
  let launched = false;
  let launchEnv: Record<string, string> | undefined;
  let launchEntrypoint: string[] | undefined;
  let draining = false;
  let teardownGate: ReturnType<typeof deferred> | undefined;
  let teardownEntered = deferred();
  const protectedWork = new Set<Promise<unknown>>();
  const workFailures: unknown[] = [];
  const storage = new Map<string, unknown>([['lifecycleGeneration', generation]]);
  if (existingStore || (enterprise && initial === 'running')) storage.set('hermes:direct-layout', true);
  if (existingStore === 'baseline-capable') storage.set('hermes:writer-generation', generation);
  const schedules = new Map<string, unknown>();
  const handlers = new Map<string, { fetch(request: Request): Promise<Response> }>();
  const requestOutbound = async (request: Request) => {
    const hostname = new URL(request.url).hostname;
    return [...handlers].find(([pattern]) => pattern === hostname || pattern === '*')?.[1].fetch(request) ?? null;
  };
  const sendOutbound = async (hostname: string) => (await requestOutbound(new Request(`https://${hostname}`)))?.text() ?? null;
  const configureStart = (bucket = ref.bucket) => {
    storage.set('bucketName', bucket);
    storage.set('_sessionId', ref.sessionId);
  };
  let scheduleUnavailable = false;
  let nativeForbidden = false;
  let rejectCatchAll = false;
  let rejectHermesHost = false;
  let useR2Egress = false;
  let piModeReply: Response | undefined;
  async function coordinator(asBucketOwner = false) {
    // Lifecycle proof survives reconstruction; operational identity remains absent.
    let ready: Promise<unknown> = Promise.resolve();
    const ctx = {
      id: asBucketOwner ? {
        equals: (candidate: { toString(): string }) => candidate.toString() === `bucket-owner:${ref.bucket}`,
        toString: () => `bucket-owner:${ref.bucket}`,
      } : { toString: () => `${ref.bucket}-${ref.sessionId}` },
      exports: Object.fromEntries(['LlmInterceptor', 'GitHubInterceptor', 'CloudflareBrowserInterceptor', 'McpPortalInterceptor', 'EgressController'].map(name =>
        [name, ({ props }: { props: object }) => name === 'EgressController' && useR2Egress
          ? new EgressController({ props } as unknown as ExecutionContext, env)
          : { fetch: async () => new Response(name) }])),
      container: initial === 'starting' || initial === 'stopped' || enterprise || piModeReply ? {
        get running() { return running; },
        signal() { running = false; },
        interceptOutboundHttps(pattern: string, handler: { fetch(request: Request): Promise<Response> }) {
          if ((pattern === '*' && rejectCatchAll) || (pattern === 'hermes-r2.internal' && rejectHermesHost)) {
            throw new Error('Interception unavailable');
          }
          handlers.set(pattern, handler);
        },
        getTcpPort: () => ({ fetch: async (input: Request | string, init?: RequestInit) => {
          const request = new Request(input, init);
          if (new URL(request.url).pathname === '/internal/pi-mode-receipt') {
            expect(request.headers.get('Authorization')).toBe('Bearer fixture-mode-token');
            if (!running || (await repository.getSession(ref.bucket, ref.sessionId))?.lifecycleState !== 'stopping') return new Response(null, { status: 409 });
            return piModeReply?.clone() ?? new Response(null, { status: 404 });
          }
          return Response.json({ synced: hermesFinalSyncStatus === 200 }, { status: hermesFinalSyncStatus ?? 503 });
        } }),
        monitor: () => new Promise<void>(() => {}),
      } : undefined,
      blockConcurrencyWhile: (fn: () => Promise<unknown>) => { ready = fn(); },
      waitUntil: (task: Promise<unknown>) => {
        protectedWork.add(task);
        void task.finally(() => protectedWork.delete(task)).catch(error => { workFailures.push(error); });
      },
      storage: {
        get: async (key: string) => storage.get(key),
        put: async (key: string | Record<string, unknown>, value?: unknown) => {
          if (typeof key !== 'string') {
            for (const [name, data] of Object.entries(key)) storage.set(name, data);
            return;
          }
          if (key === 'finalSyncAudit') await pause('audit');
          if (key === 'sleepAfter') await pause('configuration');
          storage.set(key, value);
        },
        delete: async (key: string | string[]) => typeof key === 'string'
          ? storage.delete(key)
          : key.reduce((count, name) => count + Number(storage.delete(name)), 0),
      },
    };
    Object.assign(ctx.storage, { transaction: async (work: (txn: typeof ctx.storage) => Promise<unknown>) => work(ctx.storage) });
    schedulesByContext.set(ctx, schedules);
    scheduleFailureByContext.set(ctx, () => scheduleUnavailable);
    nativeStartByContext.set(ctx, async (env, entrypoint) => {
      launchEnv = env ? { ...env } : undefined;
      launchEntrypoint = entrypoint;
      startEntered.resolve();
      // The SDK can already be committed to a native call when Stop arrives.
      // Model the callback arriving late even after cancellation was requested.
      await startGate?.promise;
      launched = true;
      running = true;
    });
    nativeDestroyByContext.set(ctx, async () => {
      if (nativeForbidden) throw Error('native destruction must not be repeated');
      if (draining) throw Error('duplicate concurrent teardown');
      draining = true;
      teardownEntered.resolve();
      try {
        await teardownGate?.promise;
        running = false; // positive destruction confirmation, including idempotent repeat
      } finally { draining = false; }
    });
    if (asBucketOwner) storage.set('bucketOwnerEmail', 'owner@example.test');
    const instance = new SessionContainer(ctx as unknown as DurableObjectState<Env>, env);
    await ready;
    return instance;
  }
  return { env, kv, key, repository, coordinator, workFailures, configureStart, sendOutbound, enteredStart: () => startEntered.promise,
    launched: () => launched, launchSyncMode: () => launchEnv?.SYNC_MODE, launchEnv: () => launchEnv,
    launchEntrypoint: () => launchEntrypoint,
    holdStart: () => { startGate = deferred(); return startGate; },
    forbidNative: () => { nativeForbidden = true; },
    failSchedule: (fail: boolean) => { scheduleUnavailable = fail; },
    reconcile: async (instance: Awaited<ReturnType<typeof coordinator>>) => {
      const payload = schedules.get('collectMetrics');
      if (!payload) throw Error('no exit reconciliation scheduled');
      schedules.delete('collectMetrics');
      await instance.collectMetrics(payload as Parameters<typeof instance.collectMetrics>[0]);
    },
    settleWork: async () => { while (protectedWork.size) await Promise.allSettled(protectedWork); },
    read: () => repository.getSession(ref.bucket, ref.sessionId),
    running: () => running,
    holdTeardown: () => { teardownGate = deferred(); teardownEntered = deferred(); return teardownGate; },
    enteredTeardown: () => teardownEntered.promise,
    holdIO: (stage: string) => {
      const checkpoint = { entered: deferred(), release: deferred() };
      checkpoints.set(stage, checkpoint);
      return { entered: checkpoint.entered.promise, resolve: checkpoint.release.resolve };
    },
    pause,
    disconnect: () => {
      if (protectedWork.size) return;
      startGate?.reject(Error('caller disconnected'));
      teardownGate?.reject(Error('caller disconnected'));
      for (const io of pendingIO) io.reject(Error('caller disconnected'));
    },
    requestOutbound, uploads,
    failHermesHost: () => { rejectHermesHost = true; },
    setPiModeReply: (response: Response) => {
      storage.set('containerAuthToken', 'fixture-mode-token');
      piModeReply = response;
    },
    useR2Egress: () => { useR2Egress = true; },
    failCatchAll: () => { rejectCatchAll = true; },
    failConfirmation: (fail: boolean) => { confirmationUnavailable = fail; },
    failDatabase: (fail: boolean) => { databaseUnavailable = fail; },
  };
}

function configureLaunch(instance: SessionContainer, generation: number, workspaceSyncEnabled = false, sessionMode?: 'advanced',
  r2?: Pick<SetBucketNameCreds, 'r2AccessKeyId' | 'r2SecretAccessKey' | 'remoteCurationActive'
    | 'remoteCurationReleaseDigest' | 'managedResourcePolicy' | 'managedResourcePathsDigest'> & { resolveGithubOAuthOnStart?: boolean }) {
  return instance.fetch(new Request('http://container/_internal/setBucketName', {
    method: 'POST', headers: { 'X-Codeflare-Start-Generation': String(generation) },
    body: JSON.stringify({ bucketName: ref.bucket, sessionId: ref.sessionId, sleepAfter: '1h', workspaceSyncEnabled, sessionMode, ...r2 }),
  }));
}

it.each([
  { stored: 'herdr', requested: 'classic' },
  { stored: 'classic', requested: 'herdr' },
  { stored: 'herdr', requested: 'herdr' },
] as const)('REQ-AGENT-272 AC1: the DO refuses a handoff Start with $stored stored and $requested requested', async ({ stored, requested }) => {
  const generation = 6;
  const f = await fixture('stopped', generation);
  f.kv._set(f.key, { ...await f.read(), id: ref.sessionId, userId: ref.bucket, status: 'stopped',
    agentType: 'pi', workspace: 'terminal', terminalMode: stored });
  f.configureStart();
  const instance = await f.coordinator();
  const response = await instance.fetch(new Request('http://container/_internal/setBucketName', {
    method: 'POST', headers: { 'X-Codeflare-Start-Generation': String(generation) },
    body: JSON.stringify({ bucketName: ref.bucket, sessionId: ref.sessionId, sessionWorkspace: 'terminal',
      tabConfig: [{ id: '1', command: 'pi', label: 'Terminal 1' }], terminalMode: requested, surface: 'chat' }),
  }));
  await f.settleWork();
  expect(response.status).toBe(412);
  expect(response.headers.get('X-Codeflare-Start-Claim')).toBeNull();
  expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: generation, terminalMode: stored });
  expect(f.launched()).toBe(false);
});

it.each([
  ['current', () => Response.json({ generation: 7, sequence: 1, surface: 'chat' }), 'chat'],
  ['stale', () => Response.json({ generation: 6, sequence: 1, surface: 'chat' }), 'terminal'],
  ['missing', () => new Response(null, { status: 404 }), 'terminal'],
] as const)('restores the confirmed Pi mode after normal Stop with a %s Host receipt', async (_label, response, surface) => {
  const f = await fixture();
  f.kv._set(f.key, { id: ref.sessionId, userId: ref.bucket, status: 'running', lifecycleGeneration: 7,
    agentType: 'pi', workspace: 'terminal', terminalMode: 'classic', piSurface: 'terminal' });
  f.configureStart();
  f.setPiModeReply(response());
  const instance = await f.coordinator();
  expect((await instance.forwardExisting(new Request('http://container/internal/pi-mode-receipt'))).status).toBe(404);
  expect(await instance.stopSession(ref)).toBe(true);
  expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', piSurface: surface });

  const claim = await instance.fetch(new Request('http://container/_internal/setBucketName', {
    method: 'POST', headers: { 'X-Codeflare-Start-Generation': '7' },
    body: JSON.stringify({ bucketName: ref.bucket, sessionId: ref.sessionId, sessionWorkspace: 'terminal',
      tabConfig: [{ id: '1', command: 'pi', label: 'Terminal' }], terminalMode: 'classic', surface: 'terminal', sleepAfter: '1h' }),
  }));
  expect(claim.headers.get('X-Codeflare-Start-Claim')).toBe('8');
  await instance.startSession({ ...ref, generation: 8 });
  expect(f.launchEnv()?.CODEFLARE_PI_SURFACE).toBe(surface);
  expect(await f.read()).toMatchObject({ piSurface: surface, effectivePiSurface: surface });
});

it('records ordinary Code for the launched generation without replacing the saved Vibe mode', async () => {
  const f = await fixture('stopped', 6);
  f.kv._set(f.key, { id: ref.sessionId, userId: ref.bucket, status: 'stopped', lifecycleGeneration: 6,
    agentType: 'pi', workspace: 'terminal', terminalMode: 'classic', piSurface: 'chat' });
  f.configureStart();
  const instance = await f.coordinator();
  expect((await configureLaunch(instance, 6)).headers.get('X-Codeflare-Start-Claim')).toBe('7');
  await instance.startSession(ref);
  expect(f.launchEnv()?.CODEFLARE_PI_SURFACE).toBeUndefined();
  expect(await f.read()).toMatchObject({ lifecycleState: 'running', lifecycleGeneration: 7,
    piSurface: 'chat', effectivePiSurface: 'terminal' });
});

describe('REQ-MEM-043: remote Curation Hermes admission', () => {
  it.each([false, true])('admits only a matching restored adapter identity (%s)', async matches => {
    const f = await fixture('starting');
    Object.assign(f.env, { R2_ACCESS_KEY_ID: 'fixture-key', R2_SECRET_ACCESS_KEY: 'fixture-secret' });
    const key = '.pi/agent/extensions/hermes-memory-runtime.ts';
    const currentAdapter = AGENTS_SEEDED_CONFIGS.find(file => file.key === key && file.modes.includes('advanced'));
    if (!currentAdapter) throw new Error('Current managed Hermes adapter missing');
    const requests: string[] = [];
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = new Request(input);
      const url = new URL(request.url);
      requests.push(`${request.method} ${url.pathname}${url.search}`);
      if (request.method === 'GET' && url.pathname === `/${ref.bucket}/${key}`) {
        return new Response(matches ? currentAdapter.content : 'older signed adapter bytes');
      }
      if (request.method === 'GET' && url.searchParams.get('prefix') === 'Vault/Memory/Sessions/') {
        return new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>');
      }
      throw new Error('Unexpected Hermes R2 request');
    });
    try {
      const owner = await f.coordinator(true);
      const result = await owner.admitHermesStore(ref.bucket, ref, true, Date.now() + CONTAINER_POLL_BUDGET_MS);
      expect(result).toBe(matches ? 'new' : 'deferred');
      expect(requests.some(url => url.includes('list-type='))).toBe(matches);
      expect(requests.some(url => url.startsWith('DELETE '))).toBe(false);
    } finally { upstream.mockRestore(); }
  });
});

describe('REQ-GITHUB-006: expiring OAuth App tokens at native Start', () => {
  const key = `deploy-github:${ref.bucket}`;
  const configureOAuth = (instance: SessionContainer, generation: number) =>
    configureLaunch(instance, generation, false, undefined, { resolveGithubOAuthOnStart: true });

  it.each(['renewed', 'expired during preparation', 'unavailable', 'grant read failed', 'changed provider'] as const)(
    'starts with only a usable OAuth bearer (%s)', async scenario => {
      const f = await fixture('stopped', 6);
      f.configureStart();
      Object.assign(f.env, { OAUTH_CLIENT_ID: 'oauth-id', OAUTH_CLIENT_SECRET: 'oauth-secret',
        ...(scenario === 'changed provider' && { GITHUB_APP_CLIENT_ID: 'app-id', GITHUB_APP_CLIENT_SECRET: 'app-secret' }) });
      let now = Date.now();
      const stored = { githubToken: 'expired', githubTokenSource: scenario === 'changed provider' ? 'app' : 'oauth',
        githubRefreshToken: 'old-refresh', githubTokenExpiresAt: now - 1000 };
      f.kv._set(key, stored);
      const instance = await f.coordinator();
      const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
      const exchange = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        expect(new URL(String(input)).pathname).toBe('/login/oauth/access_token');
        expect(JSON.parse(String(init?.body))).toMatchObject({ client_id: 'oauth-id', grant_type: 'refresh_token', refresh_token: 'old-refresh' });
        return scenario === 'unavailable' ? new Response(null, { status: 503 })
          : Response.json({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 1 });
      });
      const get = f.kv.get.getMockImplementation()!;
      let storedRotation = false;
      const put = f.kv.put.getMockImplementation()!;
      f.kv.put.mockImplementation(async (...args) => {
        await put(...args);
        if (args[0] === key) storedRotation = true;
      });
      f.kv.get.mockImplementation(async (name, type) => {
        if (scenario === 'expired during preparation' && storedRotation && name === SETUP_KEYS.MCP_PORTALS) now += 1_000;
        if (scenario === 'grant read failed' && name === key && type === 'text') throw new Error('GitHub credential unavailable');
        return get(name, type);
      });
      try {
        expect((await configureOAuth(instance, 6)).headers.get('X-Codeflare-Start-Claim')).toBe('7');
        await instance.startSession(ref);
        expect(f.running()).toBe(true);
        expect(f.launchEnv()?.GH_TOKEN).toBe(scenario === 'renewed' ? 'fresh' : undefined);
        expect(f.launchEnv()?.CODEFLARE_GITHUB_OAUTH_EXPIRES_AT_MS).toBe(scenario === 'renewed' ? String(now + 1000) : undefined);
        expect(f.launchEntrypoint()).toEqual(scenario === 'renewed' ? githubOAuthEntrypoint : undefined);
        expect(exchange.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(
          scenario === 'changed provider' || scenario === 'grant read failed' ? [] : ['/login/oauth/access_token']);
        const rotated = scenario === 'renewed' || scenario === 'expired during preparation';
        expect(await f.kv.get(key, 'json')).toMatchObject(rotated
          ? { githubToken: 'fresh', githubTokenSource: 'oauth', githubRefreshToken: 'rotated' } : stored);
      } finally { exchange.mockRestore(); clock.mockRestore(); }
    });

  it.each([
    ['stopSession', 'during exchange'], ['killSession', 'during exchange'],
    ['stopSession', 'before exchange'], ['killSession', 'before exchange'],
  ] as const)('settles %s while OAuth renewal is pending (%s)', async (terminate, phase) => {
    const f = await fixture('stopped', 6);
    f.configureStart();
    Object.assign(f.env, { OAUTH_CLIENT_ID: 'oauth-id', OAUTH_CLIENT_SECRET: 'oauth-secret' });
    const stored = { githubToken: 'expired', githubTokenSource: 'oauth', githubRefreshToken: 'old-refresh',
      githubTokenExpiresAt: Date.now() - 1000 };
    f.kv._set(key, stored);
    const instance = await f.coordinator();
    const entered = deferred();
    const reply = deferred();
    if (phase === 'before exchange') {
      const get = f.kv.get.getMockImplementation()!;
      f.kv.get.mockImplementation(async (name, type) => {
        if (name === key && type === 'text') {
          entered.resolve();
          await reply.promise;
        }
        return get(name, type);
      });
    }
    const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      entered.resolve();
      await reply.promise;
      return Response.json({ access_token: 'fresh', refresh_token: 'rotated', expires_in: 3600 });
    });
    vi.useFakeTimers();
    try {
      expect((await configureOAuth(instance, 6)).headers.get('X-Codeflare-Start-Claim')).toBe('7');
      const launch = instance.startSession(ref).catch(error => error);
      await entered.promise;
      const stop = instance[terminate](ref).catch(error => error);
      await vi.advanceTimersByTimeAsync(CONTAINER_POLL_BUDGET_MS);
      expect(await stop).toBe(terminate === 'stopSession' ? true : undefined);
      expect(await launch).toBeInstanceOf(Error);
      expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7 });
      expect(f.launched()).toBe(false);
      reply.resolve();
      await f.settleWork();
      expect(await f.kv.get(key, 'json')).toMatchObject(phase === 'during exchange'
        ? { githubToken: 'fresh', githubRefreshToken: 'rotated' } : stored);
      if (phase === 'before exchange') expect(provider).not.toHaveBeenCalled();
      expect(f.launched()).toBe(false);
    } finally {
      reply.resolve();
      await f.settleWork();
      provider.mockRestore();
      vi.useRealTimers();
    }
  });

  it('does not renew or change a grant on repeat or unclaimed Start', async () => {
    const f = await fixture('stopped', 6);
    f.configureStart();
    Object.assign(f.env, { OAUTH_CLIENT_ID: 'oauth-id', OAUTH_CLIENT_SECRET: 'oauth-secret' });
    const instance = await f.coordinator();
    const stored = { githubToken: 'expired', githubTokenSource: 'oauth', githubRefreshToken: 'old-refresh',
      githubTokenExpiresAt: Date.now() - 1000 };
    f.kv._set(key, stored);
    const exchange = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Unexpected provider request'));
    try {
      expect((await configureOAuth(instance, 5)).status).toBe(412);
      expect(await f.kv.get(key, 'json')).toEqual(stored);
      expect((await configureLaunch(instance, 6)).headers.get('X-Codeflare-Start-Claim')).toBe('7');
      await instance.startSession(ref);
      const originalEnv = f.launchEnv();
      const repeat = await configureOAuth(instance, 7);
      expect([200, 409]).toContain(repeat.status);
      expect(repeat.headers.get('X-Codeflare-Start-Claim')).toBeNull();
      await instance.startSession(ref);
      expect(f.running()).toBe(true);
      expect(f.launchEnv()).toEqual(originalEnv);
      expect(await f.read()).toMatchObject({ lifecycleState: 'running', lifecycleGeneration: 7 });
      expect(exchange).not.toHaveBeenCalled();
      expect(await f.kv.get(key, 'json')).toEqual(stored);
    } finally { exchange.mockRestore(); }
  });
});

describe('REQ-SESSION-018 AC4: pending Start cannot outlive its Stop', () => {
  it.each(['stopSession', 'killSession'] as const)('cancels a Start delayed in preparation before %s finishes', async terminate => {
    const f = await fixture('stopped', 6);
    f.configureStart();
    const instance = await f.coordinator();
    const preparation = f.holdIO('preparation');
    const get = f.kv.get.getMockImplementation()!;
    f.kv.get.mockImplementation(async (key, type) => {
      if (key === SETUP_KEYS.MCP_PORTALS) await f.pause('preparation');
      return get(key, type);
    });
    expect((await configureLaunch(instance, 6)).headers.get('X-Codeflare-Start-Claim')).toBe('7');
    const launch = instance.startSession(ref).catch(error => error);
    try {
      await preparation.entered;
      const stop = instance[terminate](ref);
      await vi.waitFor(async () => expect(await f.read()).toMatchObject({ lifecycleState: 'stopping' }));
      preparation.resolve();
      expect(await launch).toBeInstanceOf(Error);
      await stop;
      expect(f.launched()).toBe(false);
      expect(f.running()).toBe(false);
      expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7 });
    } finally { preparation.resolve(); }
  });

  it('keeps ownership when the pending startup has not settled by the shutdown check', async () => {
    vi.useFakeTimers();
    try {
      const f = await fixture('stopped', 6);
      f.configureStart();
      const instance = await f.coordinator();
      const gate = f.holdStart();
      expect((await configureLaunch(instance, 6)).headers.get('X-Codeflare-Start-Claim')).toBe('7');
      const launch = instance.startSession(ref).catch(error => error);
      try {
        await f.enteredStart();
        const stop = instance.stopSession(ref).catch(error => error);
        await vi.advanceTimersByTimeAsync(CONTAINER_POLL_BUDGET_MS);
        expect(await stop).toBeInstanceOf(Error);
        expect(await f.read()).toMatchObject({ lifecycleState: 'stopping', lifecycleGeneration: 7 });
        expect(await f.repository.start(ref.bucket, ref.sessionId, new Date().toISOString())).toBeNull();
        gate.resolve();
        expect(await launch).toBeInstanceOf(Error);
        await instance.stopSession(ref);
        expect(f.running()).toBe(false);
        expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7 });
      } finally { gate.resolve(); }
    } finally { vi.useRealTimers(); }
  });

  it.each(['stopSession', 'killSession'] as const)('quiesces a late native launch before %s can release ownership', async terminate => {
    const f = await fixture('stopped', 6);
    f.configureStart();
    const instance = await f.coordinator();
    const launch = f.holdStart();
    expect((await configureLaunch(instance, 6)).headers.get('X-Codeflare-Start-Claim')).toBe('7');
    const start = instance.startSession(ref).catch(error => error);
    await f.enteredStart();
    const stop = instance[terminate](ref);
    await vi.waitFor(async () => expect(await f.read()).toMatchObject({ lifecycleState: 'stopping' }));
    expect(await f.repository.start(ref.bucket, ref.sessionId, new Date().toISOString())).toBeNull();
    launch.resolve();
    expect(await start).toBeInstanceOf(Error);
    await stop;
    expect(f.running()).toBe(false);
    await expect(instance.startSession(ref)).rejects.toThrow();
    expect(f.running()).toBe(false);
    expect((await configureLaunch(instance, 7)).headers.get('X-Codeflare-Start-Claim')).toBe('8');
    await instance.startSession({ ...ref, generation: 8 });
    expect(f.running()).toBe(true);
    expect(await f.read()).toMatchObject({ lifecycleState: 'running', lifecycleGeneration: 8 });
  });
});

describe('REQ-SESSION-008: startup configuration uses the admitted run and bucket', () => {
  it.each([false, true])('REQ-ENTERPRISE-016: Resume keeps dedicated handlers with strict catch-all failure %s', async failCatchAll => {
    const f = await fixture('stopped', ref.generation, undefined, true);
    f.kv._store.set(SETUP_KEYS.STRICT_EGRESS, 'active');
    await f.kv.put(SETUP_KEYS.MCP_PORTALS, JSON.stringify([{ name: 'test-portal', url: 'https://portal.example/mcp' }]));
    if (failCatchAll) f.failCatchAll();
    f.configureStart();
    const instance = await f.coordinator();
    const execution = { ...ref, generation: ref.generation + 1 };
    expect((await configureLaunch(instance, ref.generation, false, undefined, {
      r2AccessKeyId: 'resumed-access', r2SecretAccessKey: 'resumed-secret',
    })).headers.get('X-Codeflare-Start-Claim')).toBe(String(execution.generation));
    await instance.startSession(execution);
    expect(await f.sendOutbound('api.github.com')).toBe('GitHubInterceptor');
    expect(await f.sendOutbound('api.cloudflare.com')).toBe('CloudflareBrowserInterceptor');
    expect(await f.sendOutbound('portal.example')).toBe('McpPortalInterceptor');
    expect(await f.sendOutbound('example.com')).toBe(failCatchAll ? null : 'EgressController');
    expect(instance.enableInternet).toBe(false);
    expect(await f.read()).toMatchObject({ lifecycleState: 'running', lifecycleGeneration: execution.generation });
  });

  it('REQ-ENTERPRISE-311/027: stopped Resume uses the replacement pair and protected R2 policy', async () => {
    const f = await fixture('stopped', ref.generation, undefined, true);
    f.kv._store.set(SETUP_KEYS.STRICT_EGRESS, 'active');
    f.env.R2_ENDPOINT = 'https://test-account.r2.cloudflarestorage.com';
    f.useR2Egress();
    f.configureStart();
    const instance = await f.coordinator();
    await instance.setBucketName(ref.bucket, { sessionId: ref.sessionId,
      r2AccessKeyId: 'prior-access', r2SecretAccessKey: 'prior-secret', managedResourcePolicy: 'mutable' });
    const releaseDigest = 'a'.repeat(64);
    const policy = new TextEncoder().encode(`${JSON.stringify({ schemaVersion: 1, releaseDigest, resourcePolicy: 'immutable',
      paths: ['.codeflare/managed-extensions.json', '.codeflare/managed-paths.json'], resourceRoots: [] })}\n`);
    const pathsDigest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', policy)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const r2AccessKeyId = 'resumed-access', r2SecretAccessKey = 'resumed-secret';
    const execution = { ...ref, generation: ref.generation + 1 };
    expect((await configureLaunch(instance, ref.generation, false, undefined, {
      r2AccessKeyId, r2SecretAccessKey, remoteCurationActive: true, remoteCurationReleaseDigest: releaseDigest,
      managedResourcePolicy: 'immutable', managedResourcePathsDigest: pathsDigest,
    })).headers.get('X-Codeflare-Start-Claim')).toBe(String(execution.generation));
    await instance.startSession(execution);

    const root = `${f.env.R2_ENDPOINT}/${ref.bucket}/`;
    const managed = `${root}.codeflare/managed-extensions.json`;
    const personal = `${root}Vault/personal.md`;
    const policyUrl = `${root}.codeflare/managed-paths.json`;
    const outgoing: Request[] = [];
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async input => {
      const request = input as Request;
      outgoing.push(request);
      if (request.url === policyUrl) return new Response(policy);
      if (request.url === personal) return new Response('personal note');
      return new Response('Unexpected R2 destination', { status: 500 });
    });
    try {
      const denied = await f.requestOutbound(new Request(managed, { method: 'DELETE' }));
      expect(denied?.status).toBe(403);
      expect(await denied?.text()).toContain('<Code>AccessDenied</Code>');
      expect(await (await f.requestOutbound(new Request(personal)))?.text()).toBe('personal note');
      expect(outgoing.some(request => request.url === policyUrl)).toBe(true);
      expect(outgoing.some(request => request.url === managed)).toBe(false);
      const signer = createR2Client({ R2_ACCESS_KEY_ID: r2AccessKeyId, R2_SECRET_ACCESS_KEY: r2SecretAccessKey });
      for (const request of outgoing) {
        const headers = new Headers(request.headers);
        const signature = headers.get('authorization');
        headers.delete('authorization');
        const signed = await signer.sign(request.url, { method: request.method, headers,
          aws: { datetime: headers.get('x-amz-date')! } });
        expect(signature).toContain(`Credential=${r2AccessKeyId}/`);
        expect(signature).toBe(signed.headers.get('authorization'));
      }
    } finally { upstream.mockRestore(); }
  });

  it.each([true, 'onboarding', 'saas'] as const)('REQ-SESSION-043: relaunch enrolls a workspace-sync-off predecessor for Hermes shutdown (%s)', async mode => {
    const f = await fixture('running', ref.generation, 200, mode);
    f.configureStart();
    const predecessor = await f.coordinator();
    expect(await predecessor.canQueueHermesShutdown(ref)).toBe(false);
    await predecessor.stopSession(ref);
    expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: ref.generation });
    const instance = await f.coordinator();
    const execution = { ...ref, generation: ref.generation + 1 };
    expect((await configureLaunch(instance, ref.generation, false, 'advanced')).headers.get('X-Codeflare-Start-Claim'))
      .toBe(String(execution.generation));
    await instance.startSession(execution);
    expect(f.launchEnv()).toMatchObject({ SESSION_MODE: 'advanced', SYNC_MODE: 'none', CODEFLARE_HERMES_PERSISTENCE: 'new', CODEFLARE_HERMES_CONSOLIDATION: 'active' });
    expect(await f.read()).toMatchObject({ lifecycleState: 'running', lifecycleGeneration: execution.generation });
    expect(await (await f.coordinator()).canQueueHermesShutdown(execution)).toBe(true);
  });

  it.each(['pre-baseline', 'baseline-capable'] as const)('REQ-SESSION-043: existing-store relaunch authorizes save-only teardown only for pre-baseline stores (%s)', async existingStore => {
    const f = await fixture('stopped', ref.generation, 200, 'saas', existingStore);
    f.configureStart();
    const instance = await f.coordinator();
    const execution = { ...ref, generation: ref.generation + 1 };
    expect((await configureLaunch(instance, ref.generation, false, 'advanced')).headers.get('X-Codeflare-Start-Claim'))
      .toBe(String(execution.generation));
    await instance.startSession(execution);
    expect(f.launchEnv()).toMatchObject({ CODEFLARE_HERMES_PERSISTENCE: 'existing', CODEFLARE_HERMES_CONSOLIDATION: 'active' });
    expect(f.launchEnv()?.CODEFLARE_HERMES_PRE_BASELINE_STORE).toBe(existingStore === 'pre-baseline' ? '1' : undefined);
    expect(await (await f.coordinator()).canQueueHermesShutdown(execution)).toBe(true);
  });

  it.each([false, true])('REQ-MEM-042 AC6: a fresh Advanced launch writes through its configured R2 transport (strict %s)', async strict => {
    const f = await fixture('stopped', ref.generation, 200, true);
    f.configureStart(); f.useR2Egress();
    f.kv._store.set(SETUP_KEYS.STRICT_EGRESS, strict ? 'active' : 'inactive');
    const instance = await f.coordinator();
    const execution = { ...ref, generation: ref.generation + 1 };
    await configureLaunch(instance, ref.generation, false, 'advanced', { r2AccessKeyId: 'scoped', r2SecretAccessKey: 'secret' });
    await instance.startSession(execution);
    const key = `${ref.bucket}/Vault/Memory/Sessions/${ref.sessionId}/global/MEMORY.md`;
    const result = await f.requestOutbound(new Request(`${f.launchEnv()?.CODEFLARE_HERMES_UPLOAD_ENDPOINT}/${key}`, {
      method: 'PUT', body: 'session fact',
    }));
    expect(result?.status).toBe(200);
    expect(f.uploads.get(`${f.env.R2_ENDPOINT}/${key}`)).toBe('session fact');
  });

  it.each([false, true])('REQ-MEM-042: unavailable upload wiring defers Hermes without stopping Advanced startup (strict %s)', async strict => {
    const f = await fixture('stopped', ref.generation, 200, true);
    f.configureStart();
    f.kv._store.set(SETUP_KEYS.STRICT_EGRESS, strict ? 'active' : 'inactive');
    if (strict) f.failCatchAll(); else f.failHermesHost();
    const instance = await f.coordinator();
    const execution = { ...ref, generation: ref.generation + 1 };
    await configureLaunch(instance, ref.generation, false, 'advanced');
    await instance.startSession(execution);
    expect(await f.read()).toMatchObject({ lifecycleState: 'running' });
    expect(f.launchEnv()?.CODEFLARE_HERMES_PERSISTENCE).toBe('deferred');
    expect(f.launchEnv()?.CODEFLARE_HERMES_UPLOAD_ENDPOINT).toBeUndefined();
  });

  it('REQ-MEM-042 AC3: unavailable memory admission defers persistence without stopping Advanced startup', async () => {
    // The ordinary start fixture has no reachable bucket-owner RPC. The native
    // launch environment is the contract consumed by the entrypoint.
    const f = await fixture('stopped');
    f.configureStart();
    const instance = await f.coordinator();
    const response = await configureLaunch(instance, ref.generation, true, 'advanced');
    const generation = ref.generation + 1;
    expect(response.headers.get('X-Codeflare-Start-Claim')).toBe(String(generation));
    await instance.startSession({ ...ref, generation });
    expect(await f.read()).toMatchObject({ lifecycleState: 'running', lifecycleGeneration: generation });
    expect(f.launchEnv()).toMatchObject({ SESSION_MODE: 'advanced', SYNC_MODE: 'full', CODEFLARE_HERMES_PERSISTENCE: 'deferred' });
  });

  it.each([200, 504])('REQ-MEM-042 AC3: final-sync status %s governs eviction after the stopped session row is deleted', async status => {
    const f = await fixture('stopped', ref.generation, status);
    f.configureStart();
    const started = await f.coordinator();
    const generation = ref.generation + 1;
    expect((await configureLaunch(started, ref.generation, true, 'advanced')).headers.get('X-Codeflare-Start-Claim')).toBe(String(generation));
    const execution = { ...ref, generation };
    await started.startSession(execution);
    expect(f.launchEnv()?.CODEFLARE_HERMES_PERSISTENCE).toBe('new');
    const writer = { sessionId: ref.sessionId, generation };
    expect(await started.hermesWriterExited(ref.bucket, writer)).toBe(false);
    expect(await started.hermesWriterSettled(ref.bucket, writer)).toBe(false);
    await started.stopSession(execution);
    expect(await started.hermesWriterExited(ref.bucket, writer)).toBe(true);
    expect(await started.hermesWriterSettled(ref.bucket, writer)).toBe(status === 200);
    expect(await f.repository.deleteConfirmed(ref.bucket, ref.sessionId, generation)).toBe(true);
    const reopened = await f.coordinator();
    expect(await f.read()).toBeNull();
    expect(await reopened.hermesWriterSettled(ref.bucket, writer)).toBe(status === 200);
    expect(await reopened.hermesWriterSettled(ref.bucket, { ...writer, generation: generation + 1 })).toBe(false);
  });

  it('only the winning configuration can claim and launch the stopped session', async () => {
    const f = await fixture('stopped');
    f.configureStart();
    const instance = await f.coordinator();
    const gate = f.holdIO('configuration');
    const native = f.holdStart();
    const configure = (workspaceSyncEnabled: boolean) => configureLaunch(instance, 7, workspaceSyncEnabled);
    const winner = configure(true);
    try {
      await gate.entered;
      expect((await configure(false)).status).toBe(412);
      gate.resolve();
      expect((await winner).headers.get('X-Codeflare-Start-Claim')).toBe('8');
      expect((await configure(false)).status).toBe(412);
      await f.enteredStart();
      f.disconnect();
      native.resolve();
      await f.settleWork();
      expect(f.launchSyncMode()).toBe('full');
      expect(await f.read()).toMatchObject({ lifecycleState: 'running', lifecycleGeneration: 8 });
    } finally { gate.resolve(); native.resolve(); }
  });

  it('an unfenced HTTP request cannot change a running replacement', async () => {
    const f = await fixture('running', 8);
    f.configureStart();
    const instance = await f.coordinator();
    const response = await instance.fetch(new Request('http://container/_internal/setBucketName', {
      method: 'POST', body: JSON.stringify({ bucketName: ref.bucket, sessionId: ref.sessionId, workspaceSyncEnabled: true }),
    }));
    expect(response.status).toBe(412);
    expect(instance.envVars?.SYNC_MODE).toBe('none');
    expect(f.running()).toBe(true);
    expect(await f.read()).toMatchObject({ lifecycleState: 'running', lifecycleGeneration: 8 });
  });

  it('an unpinned callback cannot adopt a fresh claim', async () => {
    const f = await fixture('starting');
    f.configureStart();
    const instance = await f.coordinator();
    await expect(instance.onStart()).rejects.toThrow('D1 start claim required');
    expect(await f.read()).toMatchObject({ lifecycleState: 'starting', lifecycleGeneration: 7 });
  });

  it.each(['stale generation', 'different bucket'] as const)('rejects %s without changing the configured identity', async conflict => {
    const f = await fixture('stopped');
    const storedBucket = conflict === 'different bucket' ? 'earlier-bucket' : ref.bucket;
    f.configureStart(storedBucket);
    const instance = await f.coordinator();
    const response = await instance.fetch(new Request('http://container/_internal/setBucketName', {
      method: 'POST', headers: { 'X-Codeflare-Start-Generation': conflict === 'stale generation' ? '6' : '7' },
      body: JSON.stringify({ bucketName: ref.bucket, sessionId: ref.sessionId, sleepAfter: '1h' }),
    }));
    expect(response.status).toBe(412);
    const configured = await instance.fetch(new Request('http://container/_internal/getBucketName'));
    expect(await configured.json()).toMatchObject({ bucketName: storedBucket });
    expect(f.running()).toBe(false);
    expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7 });
  });
});

describe('REQ-SESSION-035: caller-independent Stop and manual recovery', () => {
  it('finishes the claimed Stop after caller loss and erased operational identity, preserving the session for restart', async () => {
    const f = await fixture();
    const instance = await f.coordinator();
    const gate = f.holdTeardown();
    const stop = instance.stopSession(ref);
    await vi.waitFor(async () => expect((await f.read())?.lifecycleState).toBe('stopping'));
    f.disconnect();
    gate.resolve();
    await stop;
    expect(f.running()).toBe(false);
    expect(await f.read()).toMatchObject({ name: 'Retained workspace', lifecycleState: 'stopped', lifecycleGeneration: 7 });
    expect(await f.repository.start(ref.bucket, ref.sessionId, new Date().toISOString())).toMatchObject({ lifecycleState: 'starting', lifecycleGeneration: 8 });
  });

  it.each(['stopping', 'unreachable'] as const)('reconstructs and finishes an owner retry from %s without operational keys', async status => {
    const f = await fixture(status);
    const instance = await f.coordinator();
    await instance.stopSession(ref);
    expect(f.running()).toBe(false);
    expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7, terminationIntentId: undefined });
  });

  it.each(['claim', 'boundary', 'confirmation'] as const)(
    'protects the entire Stop when the caller disconnects during %s I/O', async stage => {
      const f = await fixture();
      if (stage === 'boundary') {
        f.kv._set(f.key, { id: ref.sessionId, status: 'running', lifecycleGeneration: 7, boundaryActivityId: 'pending-activity' });
        f.env.OPERATOR_ACTIVITY = { getByName: () => ({
          getBoundaryStartBinding: async () => ({ session: ref }),
          cancelBoundaryStart: async () => { await f.pause('boundary'); return { ok: true }; },
        }) } as unknown as Env['OPERATOR_ACTIVITY'];
      }
      const instance = await f.coordinator();
      const checkpoint = f.holdIO(stage);
      const stop = instance.stopSession(ref);
      await checkpoint.entered;
      f.disconnect();
      checkpoint.resolve();
      await stop;
      expect(f.running()).toBe(false);
      expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7,
        terminationIntentId: undefined, boundaryActivityId: undefined });
    },
  );

  it('rejects a termination intent pinned to a different generation without changing ownership', async () => {
    const f = await fixture('stopping');
    f.kv._set(f.key, { id: ref.sessionId, status: 'stopping', lifecycleGeneration: 7,
      terminationIntentId: 'retained-intent', terminationGeneration: 6 });
    const before = await f.read();
    await expect((await f.coordinator()).stopSession(ref)).rejects.toThrow();
    expect(await f.read()).toEqual(before);
    expect(f.running()).toBe(true);
  });

  it('retains the same intent while retrying a reconstructed stopping generation', async () => {
    const f = await fixture('stopping');
    const instance = await f.coordinator();
    const gate = f.holdTeardown();
    const stop = instance.stopSession(ref);
    await f.enteredTeardown();
    expect((await f.read())?.terminationIntentId).toBe('retained-intent');
    gate.resolve();
    await stop;
    expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7 });
  });

  it('retains stopping when D1 confirmation fails and completes after recovery with a new coordinator', async () => {
    const f = await fixture();
    f.failConfirmation(true);
    await expect((await f.coordinator()).stopSession(ref)).rejects.toThrow();
    expect(f.running()).toBe(false);
    const retained = await f.read();
    expect(retained).toMatchObject({ lifecycleState: 'stopping', lifecycleGeneration: 7 });
    expect(retained?.terminationIntentId).toBeTruthy();
    f.failConfirmation(false);
    await (await f.coordinator()).stopSession(ref);
    expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7, terminationIntentId: undefined });
  });

  it('allows retry on the same coordinator after a transient D1 confirmation failure', async () => {
    const f = await fixture();
    const instance = await f.coordinator();
    f.failConfirmation(true);
    await expect(instance.stopSession(ref)).rejects.toThrow();
    f.failConfirmation(false);
    await instance.stopSession(ref);
    expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7 });
  });

  it('coalesces concurrent requests for the same generation without concurrent teardown', async () => {
    const f = await fixture();
    const instance = await f.coordinator();
    const gate = f.holdTeardown();
    const first = instance.stopSession(ref);
    await vi.waitFor(async () => expect((await f.read())?.lifecycleState).toBe('stopping'));
    const retry = instance.stopSession(ref);
    gate.resolve();
    await Promise.all([first, retry]);
    expect(f.running()).toBe(false);
    expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7 });
  });

  it('treats a retry after a lost successful response as already completed', async () => {
    const f = await fixture();
    await (await f.coordinator()).stopSession(ref);
    const before = await f.read();
    await (await f.coordinator()).stopSession(ref);
    expect(await f.read()).toEqual(before);
  });

  it('does not claim or destroy on a D1 outage before the claim and permits retry after recovery', async () => {
    const f = await fixture();
    const instance = await f.coordinator();
    f.failDatabase(true);
    await expect(instance.stopSession(ref)).rejects.toThrow();
    expect(f.running()).toBe(true);
    f.failDatabase(false);
    expect(await f.read()).toMatchObject({ lifecycleState: 'running', terminationIntentId: undefined });
    await instance.stopSession(ref);
    expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7 });
  });

  it('keeps an unconfirmed destruction stopping and lets the owner retry it', async () => {
    const f = await fixture();
    const instance = await f.coordinator();
    const gate = f.holdTeardown();
    const stop = instance.stopSession(ref);
    await vi.waitFor(async () => expect((await f.read())?.lifecycleState).toBe('stopping'));
    gate.reject(Error('destruction unconfirmed'));
    await expect(stop).rejects.toThrow('destruction unconfirmed');
    expect(f.running()).toBe(true);
    expect(await f.read()).toMatchObject({ lifecycleState: 'stopping', lifecycleGeneration: 7 });
    f.holdTeardown().resolve();
    await instance.stopSession(ref);
    expect(f.running()).toBe(false);
    expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7 });
  });

  it('rejects a stale retry without terminating a replacement generation', async () => {
    const f = await fixture();
    await expect((await f.coordinator()).stopSession({ ...ref, generation: 6 })).rejects.toThrow();
    expect(f.running()).toBe(true);
    expect(await f.read()).toMatchObject({ lifecycleState: 'running', lifecycleGeneration: 7, terminationIntentId: undefined });
  });

  it('rejects an owner/session address mismatch without claiming or terminating either session', async () => {
    const f = await fixture();
    f.kv._set(`session:other-owner:${ref.sessionId}`, { id: ref.sessionId, status: 'running', lifecycleGeneration: 7 });
    await expect((await f.coordinator()).stopSession({ ...ref, bucket: 'other-owner' })).rejects.toThrow();
    expect(f.running()).toBe(true);
    expect(await f.read()).toMatchObject({ lifecycleState: 'running', terminationIntentId: undefined });
    expect(await f.repository.getSession('other-owner', ref.sessionId)).toMatchObject({ lifecycleState: 'running', terminationIntentId: undefined });
  });

  it('does not destroy while a pending Protected Action cancellation is unconfirmed', async () => {
    const f = await fixture();
    f.kv._set(f.key, { id: ref.sessionId, status: 'running', lifecycleGeneration: 7, boundaryActivityId: 'pending-activity' });
    await expect((await f.coordinator()).stopSession(ref)).rejects.toThrow();
    expect(f.running()).toBe(true);
    expect(await f.read()).toMatchObject({ lifecycleState: 'stopping', boundaryActivityId: 'pending-activity' });
  });
});

// Conditional contract: REQ-SESSION-011 AC5, 018 AC4/7, 026 AC1/2,
// 035 AC2/4 and 042 AC1/3. Only the already-dispatched native operation's
// positive completion may release its captured Stop intent after the deadline.
describe('ordinary Stop late native exit confirmation', () => {
  async function lateStop(stage: 'provider' | 'audit' = 'provider') {
    const f = await fixture();
    const instance = await f.coordinator();
    const native = f.holdTeardown();
    const audit = stage === 'audit' ? f.holdIO('audit') : undefined;
    const result = instance.stopSession(ref).then(() => 'resolved', (error: Error) => error.message);
    if (audit) await audit.entered;
    else await f.enteredTeardown();
    f.disconnect();
    await vi.advanceTimersByTimeAsync(135_000);
    expect(await result).toBe('teardown deadline exceeded');
    await f.enteredTeardown();
    audit?.resolve();
    expect(f.running()).toBe(true);
    expect(await f.read()).toMatchObject({ lifecycleState: 'stopping', lifecycleGeneration: 7 });
    return { f, instance, native };
  }

  it.each(['provider', 'audit'] as const)('confirms only positive late native success after the shared deadline is exhausted at %s', async stage => {
    vi.useFakeTimers();
    try {
      const { f, native } = await lateStop(stage);
      native.resolve();
      await f.settleWork();
      await vi.advanceTimersByTimeAsync(0);
      await f.settleWork();
      expect(f.running()).toBe(false);
      expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7, terminationIntentId: undefined });
      expect(await f.repository.start(ref.bucket, ref.sessionId, new Date().toISOString()))
        .toMatchObject({ lifecycleState: 'starting', lifecycleGeneration: 8 });
    } finally { vi.useRealTimers(); }
  });

  it('retains stopping without positive native completion and after a late native failure', async () => {
    vi.useFakeTimers();
    try {
      const { f, native } = await lateStop();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(await f.read()).toMatchObject({ lifecycleState: 'stopping', lifecycleGeneration: 7 });
      native.reject(Error('native destruction failed'));
      await vi.advanceTimersByTimeAsync(0);
      await f.settleWork();
      expect(f.running()).toBe(true);
      expect(await f.read()).toMatchObject({ lifecycleState: 'stopping', lifecycleGeneration: 7 });
      expect(await f.repository.start(ref.bucket, ref.sessionId, new Date().toISOString())).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it.each(['alarm', 'reconstruction'] as const)('reuses durable positive exit after a D1 outage via %s without another native attempt', async recovery => {
    vi.useFakeTimers();
    const exits: Record<string, unknown>[] = [];
    const logs = vi.spyOn(console, 'log').mockImplementation(line => {
      if (typeof line !== 'string' || !line.startsWith('{')) return;
      const entry = JSON.parse(line);
      if (entry.message === 'process_exit_confirmed' && entry.data?.sessionId === ref.sessionId) exits.push(entry.data);
    });
    setLogLevel('info');
    try {
      const { f, native, instance } = await lateStop();
      f.failConfirmation(true);
      native.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await f.settleWork();
      expect(f.running()).toBe(false);
      expect(await f.read()).toMatchObject({ lifecycleState: 'stopping', lifecycleGeneration: 7 });
      f.failConfirmation(false);
      f.forbidNative();
      if (recovery === 'alarm') await f.reconcile(instance);
      else await f.coordinator();
      expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7 });
      expect(exits).toEqual([expect.objectContaining({ lifecycleGeneration: 7, reason: 'user' })]);
    } finally {
      setLogLevel('silent');
      logs.mockRestore();
      vi.useRealTimers();
    }
  });

  it('retains positive exit and propagates terminal alarm failure for reconstruction recovery', async () => {
    vi.useFakeTimers();
    try {
      const { f, native } = await lateStop();
      f.failConfirmation(true);
      f.failSchedule(true);
      native.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await f.settleWork();
      expect(f.workFailures.some(error => error instanceof Error && error.message === 'exit reconciliation alarm unavailable')).toBe(true);
      expect(await f.read()).toMatchObject({ lifecycleState: 'stopping', lifecycleGeneration: 7 });
      f.failSchedule(false);
      f.failConfirmation(false);
      f.forbidNative();
      await f.coordinator();
      expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7 });
    } finally { vi.useRealTimers(); }
  });

  it.each(['generation', 'intent', 'other-owner'] as const)('does not release replacement %s authority from late native success', async replacement => {
    vi.useFakeTimers();
    try {
      const { f, native } = await lateStop();
      const otherKey = `session:other-owner:${ref.sessionId}`;
      f.kv._set(otherKey, { id: ref.sessionId, status: 'stopping', lifecycleGeneration: 7,
        terminationIntentId: 'other-intent', terminationGeneration: 7 });
      if (replacement !== 'other-owner') {
        f.kv._set(f.key, { id: ref.sessionId, status: replacement === 'generation' ? 'running' : 'stopping',
          lifecycleGeneration: replacement === 'generation' ? 8 : 7,
          ...(replacement === 'intent' ? { terminationIntentId: 'replacement-intent', terminationGeneration: 7 } : {}) });
      }
      const before = await f.read();
      const otherBefore = await f.repository.getSession('other-owner', ref.sessionId);
      native.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await f.settleWork();
      if (replacement !== 'other-owner') expect(await f.read()).toEqual(before);
      else expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 7 });
      expect(await f.repository.getSession('other-owner', ref.sessionId)).toEqual(otherBefore);
    } finally { vi.useRealTimers(); }
  });

  it('keeps positive exit pending until Protected Action cancellation is confirmed', async () => {
    vi.useFakeTimers();
    try {
      const { f, native, instance } = await lateStop();
      const retained = await f.kv.get(f.key, 'json') as Record<string, unknown>;
      f.kv._set(f.key, { ...retained, boundaryActivityId: 'pending-activity' });
      native.resolve();
      await vi.advanceTimersByTimeAsync(0);
      await f.settleWork();
      expect(await f.read()).toMatchObject({ lifecycleState: 'stopping', boundaryActivityId: 'pending-activity' });
      f.env.OPERATOR_ACTIVITY = { getByName: () => ({
        getBoundaryStartBinding: async () => ({ session: ref }),
        cancelBoundaryStart: async () => ({ ok: true }),
      }) } as unknown as Env['OPERATOR_ACTIVITY'];
      f.forbidNative();
      await f.reconcile(instance);
      expect(await f.read()).toMatchObject({ lifecycleState: 'stopped', boundaryActivityId: undefined });
    } finally { vi.useRealTimers(); }
  });
});
