import { env as poolEnv } from 'cloudflare:test';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { Env } from '../../types';
import { D1SessionRepository } from '../../lib/session-repository';
import { setLogLevel } from '../../lib/logger';
import { SETUP_KEYS, getRegimeStateKey } from '../../lib/kv-keys';
import { createTestApp } from '../helpers/test-app';
// @ts-expect-error Vite raw-loader module used by the Workers test runtime.
import migration from '../../../migrations/usage/0002_runtime_sessions.sql?raw';
// @ts-expect-error Vite raw-loader module used only by the Workers test runtime.
import surfaceMigration from '../../../migrations/usage/0006_session_pi_surface.sql?raw';
// @ts-expect-error Workers test loader supports raw SQL fixtures.
import effectiveSurfaceMigration from '../../../migrations/usage/0007_session_effective_pi_surface.sql?raw';
// @ts-expect-error Workers test loader supports raw SQL fixtures.
import transcriptMigration from '../../../migrations/usage/0009_session_transcript_bytes.sql?raw';
// @ts-expect-error Vite raw-loader module used by the Workers test runtime.
import completion from '../../../migrations/usage/0003_complete_session_cutover.sql?raw';
// @ts-expect-error Vite raw-loader module used by the Workers test runtime.
import boundary from '../../../migrations/usage/0004_boundary_activity.sql?raw';

// Real routes, D1 and session/bucket coordinators. Replace only the platform
// namespace, Container SDK/native process and Host transport (no Miniflare proxy).
vi.mock('@cloudflare/containers', () => ({
  getContainer: (namespace: DurableObjectNamespace, name: string) => namespace.getByName(name),
  Container: class {
    constructor(public ctx: DurableObjectState, public env: Env) {}
    async startAndWaitForPorts() {
      const host = this as unknown as { envVars: Record<string, string>; onStart(): Promise<void> };
      const native = this.ctx.container as unknown as { start(options: { envVars: Record<string, string> }): Promise<void> } | undefined;
      await native?.start({ envVars: host.envVars });
      await host.onStart();
    }
    async destroy() { await this.ctx.container?.destroy(); }
    async stop(signal: string | number = 'SIGTERM') { this.ctx.container?.signal(signal === 'SIGTERM' ? 15 : Number(signal)); }
    async schedule(delay: number, callback: string) {
      return { taskId: crypto.randomUUID(), callback, type: 'delayed', time: Math.floor(Date.now() / 1000) + delay, delayInSeconds: delay };
    }
    deleteSchedules() {}
    renewActivityTimeout() {}
  },
}));

import { HERMES_MERGE_BUDGET_MS } from '../../container/hermes-shutdown';
import { container as SessionContainer } from '../../container/index';
import lifecycle from '../../routes/session/lifecycle';
import crud from '../../routes/session/crud';

// @ts-expect-error Vite raw-loader module used by the Workers test runtime.
import shutdown from '../../../migrations/usage/0005_session_shutdown.sql?raw';

const db = (poolEnv as unknown as Env).USAGE_DB;
const repository = new D1SessionRepository(db);
const snapshotId = 'a'.repeat(64);
const stamp = '2026-11-23T10:00:00.000Z';
const gates: Array<() => void> = [];

beforeAll(async () => {
  for (const source of [migration, completion, boundary, shutdown, surfaceMigration, effectiveSurfaceMigration, transcriptMigration]) {
    for (const statement of source.split(';').map((part: string) => part.trim()).filter(Boolean)) await db.prepare(statement).run();
  }
});
afterEach(() => { for (const release of gates.splice(0)) release(); });

function gate<T>(fallback: T) {
  let release!: (value: T) => void;
  const promise = new Promise<T>(resolve => { release = resolve; });
  gates.push(() => release(fallback));
  return { promise, release };
}

// The wait bound is test infrastructure, not a production queue ETA. Stop and
// Delete must acknowledge acceptance before the test releases the held Host.
async function bounded(request: Response | Promise<Response>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Shutdown request did not return while the Host was held')), 1_500);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function expectAccepted(request: Response | Promise<Response>) {
  expect((await bounded(request)).ok).toBe(true);
}

function rig(enterprise: boolean | 'onboarding' | 'saas' = true, workspaceSyncEnabled = true, preRolloutRetry = false, holdRetryDestroy = false, raceMonitor: false | 'audit first' | 'exit first' | 'stale audit' | 'stale successful audit' = false) {
  const owner = `shutdown-${crypto.randomUUID()}`;
  const other = `shutdown-${crypto.randomUUID()}`;
  const states = new Map<string, { ready: Promise<void>; instance: SessionContainer; restoreExit: (evidence: object, withoutRetryMarker: boolean, failCleanup: boolean | 'settlement') => void }>();
  const processes = new Map<string, ReturnType<typeof processFixture>>();
  const retained = new Map<string, Record<string, { generation: number }>>();
  const tokenReads = new Map<string, { entered: ReturnType<typeof gate<void>>; resume: ReturnType<typeof gate<void>> }>();
  let heldRetention: { entered: ReturnType<typeof gate<void>>; resume: ReturnType<typeof gate<void>> } | undefined;
  const evictAtLaunch = new Set<string>();
  const trace: string[] = [];
  const alarms = new Set<string>();
  let lastWriterWork: Promise<unknown> | undefined;
  let publishDelayedAudit: (() => void) | undefined;
  const cleanup = raceMonitor ? { reached: gate<void>(undefined), resume: gate<void>(undefined) } : undefined;

  const audits = new Map<string, unknown>();

  function processFixture(label: string, initiallyRunning: boolean, hasSnapshot: boolean, directGeneration: boolean, idle: boolean, legacyBaselineAbsent: boolean, legacyStore: boolean) {
    let running = initiallyRunning;
    // Model exit confirmation independently of the running hint. The fixture
    // uses awaited native destroy as its source of positive exit evidence.
    const monitorExit = raceMonitor ? gate<Error | undefined>(undefined) : undefined;
    const monitor = monitorExit?.promise.then(error => { if (error) throw error; }) ?? new Promise<void>(() => {});
    const save = gate<'saved' | 'failed' | 'ambiguous' | 'timed-out' | 'pi-shutdown-unconfirmed' | 'pi-shutdown-timeout'
      | 'missing-reason' | 'not-started' | 'disk-refused' | 'disk-without-dispatch-proof' | { disabledGeneration: number }>('saved');
    let firstSave = true;
    let disabledAtStartup = false;
    const exit = gate<void | 'failed'>(undefined);
    const merge = gate<'skipped' | 'merged' | 'legacy-merged' | 'pending' | 'default-model' | 'invalid-verdict' | 'uncertain' | 'http-504' | 'host-lost'>('skipped');
    const retryResult = gate<'merged' | 'pending' | 'skipped' | 'http-504' | 'default-model'>('pending');
    const retryDestroy = holdRetryDestroy ? gate<void>(undefined) : undefined;
    let retrying = false;
    let retrySnapshot: string | undefined;
    let retryLaunch: { attemptGeneration?: string; sourceGeneration?: string } | undefined;
    let snapshotLookupUnavailable = false;
    let savedSnapshotAvailable = hasSnapshot;
    let mergeRequest: { intent: string; snapshotId: string; deadline: number; allowPersonalPiProviders: boolean } | undefined;
    let token = `fixture-token-${label}`;
    const native = {
      get running() { return running; },
      monitor: () => retrying ? new Promise<void>(() => {}) : monitor,
      interceptOutboundHttps: () => {},
      start: async ({ envVars }: { envVars: Record<string, string> }) => {
        retryLaunch = { attemptGeneration: envVars.CODEFLARE_HERMES_GENERATION,
          sourceGeneration: envVars.CODEFLARE_HERMES_RETRY_SOURCE_GENERATION };
        expect(retryLaunch.sourceGeneration).toBe('1');
        retrySnapshot = envVars.CODEFLARE_HERMES_RETRY_SNAPSHOT;
        token = envVars.CONTAINER_AUTH_TOKEN;
        retrying = true;
        trace.push(`${label}:headless-start`);
        running = true;
      },
      signal: () => { trace.push(`${label}:sigterm`); running = false; },
      destroy: async () => {
        if (retrying && retryDestroy) {
          trace.push(`${label}:retry-destroy`);
          await retryDestroy.promise;
        }
        if (await exit.promise === 'failed') throw new Error('Native destroy acknowledgment unavailable');
        trace.push(`${label}:exit`);
        running = false;
      },
      getTcpPort: () => ({ fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname;
        if (path === '/health') return Response.json({ healthy: true });
        if (request.headers.get('Authorization') !== `Bearer ${token}`) return Response.json({ error: 'Unauthenticated' }, { status: 401 });
        if (path === '/internal/agent-events/drain') {
          const input = await request.json() as { final?: unknown };
          if (input?.final === true) trace.push(`${label}:final-events`);
          return Response.json({ events: [] });
        }
        if (idle && path === '/internal/runtime-observation') return Response.json({
          lastInputAt: Date.now() - 30 * 60_000, observedAt: new Date().toISOString(),
        });
        if (path === '/internal/final-sync') {
          trace.push(`${label}:save`);
          const result = firstSave ? await save.promise : 'saved';
          firstSave = false;
          if (typeof result === 'object') {
            disabledAtStartup = true;
            return Response.json({ synced: false, reason: 'hermes-disabled-at-startup', generation: result.disabledGeneration }, { status: 409 });
          }
          if (result === 'timed-out' || result === 'not-started') {
            trace.push(`${label}:save-failed`);
            return result === 'timed-out' ? Response.json({ synced: false, reason: 'timeout' }, { status: 504 })
              : Response.json({ synced: false, reason: 'hermes-save-not-started' }, { status: 503 });
          }
          if (result === 'disk-refused' || result === 'disk-without-dispatch-proof') {
            trace.push(`${label}:save-failed`);
            return Response.json({ synced: false, reason: 'disk-space-blocked',
              ...(result === 'disk-refused' ? { syncDispatched: false } : {}),
            }, { status: 409 });
          }
          if (result === 'pi-shutdown-unconfirmed' || result === 'pi-shutdown-timeout' || result === 'missing-reason') {
            trace.push(`${label}:save-failed`);
            return Response.json({ synced: false, ...(result !== 'missing-reason' && { reason: result }) }, { status: 503 });
          }
          if (disabledAtStartup || result === 'failed' || result === 'ambiguous') {
            if (disabledAtStartup) expect(request.headers.get('x-codeflare-hermes-merge')).toBeNull();
            trace.push(`${label}:save-failed`);
            return Response.json({ synced: false, reason: disabledAtStartup || result === 'failed' ? 'bisync-failed' : 'unexpected' }, { status: 500 });
          }
          trace.push(`${label}:saved`);
          expect(request.headers.get('x-codeflare-hermes-merge')).toBe(directGeneration && !disabledAtStartup ? '1' : null);
          return Response.json({ synced: true, ...(hasSnapshot && { snapshotId }), ...(legacyBaselineAbsent && { reason: 'hermes-legacy-baseline-absent', generation: 1 }) });
        }
        if (path === '/internal/hermes-saved-snapshot') {
          trace.push(`${label}:saved-snapshot`);
          if (snapshotLookupUnavailable) return new Response(null, { status: 503 });
          const saved = savedSnapshotAvailable && !disabledAtStartup ? snapshotId : null;
          if (retrying && saved) retrySnapshot = saved;
          return Response.json({ snapshotId: saved });
        }
        if (path === '/internal/hermes-merge') {
          const body = mergeRequest = await request.json() as typeof mergeRequest & {};
          if (retrying && (!retrySnapshot || retrySnapshot !== body.snapshotId)) {
            return Response.json({ error: 'No matching confirmed save' }, { status: 409 });
          }
          trace.push(`${label}:merge`);
          const status = await (retrying ? retryResult.promise : merge.promise);
          if (status === 'http-504') return new Response(null, { status: 504 });
          if (status === 'host-lost') throw new Error('Host disconnected during consolidation');
          const sessionId = label.split(':').at(-1)!;
          const legacy = status === 'legacy-merged';
          return Response.json({ status: legacy ? 'merged' : status === 'default-model' || status === 'invalid-verdict' ? 'pending' : status,
            ...(status === 'default-model' && { diagnostic: 'inference:default-model' }),
            ...(status === 'invalid-verdict' && { diagnostic: 'inference-verify:verdict-json-invalid' }), ...((legacy || status === 'merged') && { receipt: {
            ...(legacy && { revision: 'old-master-revision' }),
            source: { owner: label.startsWith('other:') ? other : owner, sessionId, generation: 1, intent: body.intent, snapshotId: body.snapshotId },
          } }) });
        }
        return Response.json({ error: `Unexpected fixture Host path ${path}` }, { status: 404 });
      } }),
    };
    const crash = () => { running = false; monitorExit!.release(new Error('container exited with unexpected exit code: 137')); };
    return { native, monitorExit, crash, makeSavedSnapshotAvailable: () => { savedSnapshotAvailable = true; }, makeSnapshotLookupUnavailable: () => { snapshotLookupUnavailable = true; }, directGeneration, idle, legacyStore, get token() { return token; }, save, exit, merge, retryResult, retryDestroy, get mergeRequest() { return mergeRequest; }, get retryLaunch() { return retryLaunch; } };
  }

  const idFromName = (name: string) => ({ toString: () => name, equals: (id: DurableObjectId) => id.toString() === name });
  function getByName(address: string) {
    if (!states.has(address)) {
      const process = processes.get(address);
      const first = address.lastIndexOf('-');
      const records = new Map<string, unknown>(process ? [
        ['bucketName', address.slice(0, first)], ['_sessionId', address.slice(first + 1)],
        ['lifecycleGeneration', 1], ['containerAuthToken', process.token], ['workspaceSyncEnabled', workspaceSyncEnabled],
        ['sessionMode', 'advanced'], ['hermes:direct-layout', true],
        ...(process.legacyStore ? [['hermes:pre-baseline-store', true] as const] : []),
        ...(process.idle ? [['sleepAfter', '15m'] as const] : []),
        ...(process.directGeneration ? [['hermes:direct-generation', 1] as const] : []),
        ...(process.directGeneration && !preRolloutRetry ? [['hermes:writer-generation', 1] as const] : []),
        ['userEmail', 'test@example.com'], ['userGroups', ['shutdown-fixture']],
        ...(raceMonitor === 'stale audit' || raceMonitor === 'stale successful audit' ? [['finalSyncAudit', {
          sessionId: address.slice(first + 1), lifecycleGeneration: 1, terminationIntentId: 'prior-stop',
          outcome: raceMonitor === 'stale successful audit' ? 'completed' : 'errored',
        }] as const] : []),
      ] : []);
      let failExitCleanup: boolean | 'settlement' = false;
      const retentionOwner = address.startsWith('bucket-owner:') ? address.slice('bucket-owner:'.length) : undefined;
      if (retentionOwner) records.set('bucketOwnerEmail', 'test@example.com');
      const storage = {
        get: async (key: string | string[]) => {
          if (Array.isArray(key)) return new Map(key.filter(item => records.has(item)).map(item => [item, structuredClone(records.get(item))]));
          if (retentionOwner && key === 'hermes:retention') {
            if (retentionOwner === owner && heldRetention) {
              const check = heldRetention;
              heldRetention = undefined;
              check.entered.release();
              await check.resume.promise;
            }
            return structuredClone({ stores: retained.get(retentionOwner) ?? {} });
          }
          const held = key === 'containerAuthToken' ? tokenReads.get(address) : undefined;
          if (held) {
            tokenReads.delete(address);
            held.entered.release();
            await held.resume.promise;
          }
          return structuredClone(records.get(key));
        },
        put: async (key: string | Record<string, unknown>, value?: unknown) => {
          for (const [item, data] of Object.entries(typeof key === 'string' ? { [key]: value } : key)) {
            if (raceMonitor === 'stale successful audit' && item === 'finalSyncAudit') {
              publishDelayedAudit = () => records.set(item, structuredClone(data));
              throw new Error('Current teardown audit unavailable');
            }
            const retryLaunch = typeof key !== 'string' && Object.hasOwn(key, 'hermes:direct-generation');
            if (retryLaunch && item === 'hermes:retry-generation') {
              const sessionId = address.slice(first + 1);
              if (evictAtLaunch.delete(sessionId)) delete retained.get(address.slice(0, first))![sessionId];
            }
            if (preRolloutRetry && item === 'hermes:retry-generation') {
              if (retryLaunch) continue;
              if (holdRetryDestroy) throw new Error('Retry provenance storage unavailable');
            }
            records.set(item, structuredClone(data));
            if (item === 'finalSyncAudit') audits.set(address, data);
          }
        },
        delete: async (key: string | string[]) => {
          if (cleanup && Array.isArray(key) && key.includes('review:boundary-input')) {
            cleanup.reached.release();
            await cleanup.resume.promise;
          }
          if (key === 'monitoredExitGeneration' && failExitCleanup === true) {
            failExitCleanup = false;
            throw new Error('Exit cleanup interrupted');
          }
          return Array.isArray(key) ? key.filter(item => records.delete(item)).length : records.delete(key);
        },
        list: async ({ prefix = '' } = {}) => new Map([...records].filter(([key]) => key.startsWith(prefix))),
        transaction: async <T>(work: (txn: unknown) => Promise<T>): Promise<T> => {
          const pending = new Map<string, unknown>();
          const removed = new Set<string>();
          const get = (key: string) => removed.has(key) ? undefined
            : structuredClone(pending.has(key) ? pending.get(key) : records.get(key));
          const result = await work({ ...storage,
            get: async (key: string | string[]) => Array.isArray(key)
              ? new Map(key.flatMap(name => {
                const value = get(name);
                return value === undefined ? [] : [[name, value] as const];
              })) : get(key),
            put: async (key: string | Record<string, unknown>, value?: unknown) => {
              for (const [name, data] of Object.entries(typeof key === 'string' ? { [key]: value } : key)) {
                if (name === 'hermes:settled-generation' && failExitCleanup === 'settlement') {
                  failExitCleanup = false;
                  throw new Error('Settlement interrupted');
                }
                removed.delete(name);
                pending.set(name, structuredClone(data));
              }
            },
            delete: async (key: string | string[]) => {
              const keys = typeof key === 'string' ? [key] : key;
              if (keys.includes('monitoredExitGeneration') && failExitCleanup === true) {
                failExitCleanup = false;
                throw new Error('Exit cleanup interrupted');
              }
              for (const name of keys) { pending.delete(name); removed.add(name); }
            },
          });
          for (const key of removed) records.delete(key);
          for (const [key, value] of pending) records.set(key, value);
          return result;
        },
        setAlarm: async () => { alarms.add(address); }, deleteAlarm: async () => { alarms.delete(address); },
      };
      let ready = Promise.resolve();
      const instance = new SessionContainer({ id: idFromName(address), container: process?.native, storage,
        // Native startup wires both mandatory Enterprise transports. This fixture
        // stops at the Host boundary; any use of those transports is unexpected.
        exports: Object.fromEntries(['OperatorOwnerInferenceAuthority', 'LlmInterceptor'].map(name =>
          [name, () => ({ fetch: () => { throw new Error(`Unexpected ${name} call`); } })])),
        blockConcurrencyWhile: (work: () => Promise<void>) => { ready = ready.then(work); return ready; },
        waitUntil: (work: Promise<unknown>) => {
          if (raceMonitor && process) lastWriterWork = work;
          void work.catch(() => {});
        },
      } as unknown as DurableObjectState<Env>, envOverrides as Env);
      states.set(address, { ready, instance, restoreExit: (evidence, withoutRetryMarker, failCleanup) => {
        failExitCleanup = failCleanup;
        if (withoutRetryMarker) records.delete('hermes:retry-generation');
        records.set('monitoredExitGeneration', evidence);
      } });
    }
    const { ready, instance } = states.get(address)!;
    return new Proxy(instance, { get(target, key, receiver) {
      const value: unknown = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? async (...args: unknown[]) => { await ready; return value.apply(target, args); } : value;
    } });
  }
  const envOverrides: Partial<Env> = {
    USAGE_DB: db,
    R2_ACCOUNT_ID: 'fixture', R2_ENDPOINT: 'https://r2.shutdown.invalid',
    ...(enterprise === true && { ENTERPRISE_MODE: 'active' }),
    ...(enterprise === 'onboarding' && { ONBOARDING_LANDING_PAGE: 'active' }),
    ...(enterprise === 'saas' && { SAAS_MODE: 'active' }),
    KV: (poolEnv as unknown as Env).KV,
    CONTAINER: { idFromName, getByName, get: (id: DurableObjectId) => getByName(id.toString()) } as unknown as Env['CONTAINER'],
  };
  const app = (bucketName = owner) => createTestApp({ bucketName, mockKV: envOverrides.KV,
    envOverrides, routes: [{ path: '/api/sessions', handler: lifecycle }, { path: '/api/sessions', handler: crud }] });
  const path = (id: string) => `/api/sessions/${id}`;
  async function create(id: string, { bucket = owner, running = true, holdMerge = false, hasSnapshot = true, directGeneration = true, personalProviders = true, idle = false, legacyBaselineAbsent = false, legacyStore = false }: {
    bucket?: string; running?: boolean; holdMerge?: boolean; hasSnapshot?: boolean; directGeneration?: boolean; personalProviders?: boolean; idle?: boolean; legacyBaselineAbsent?: boolean; legacyStore?: boolean;
  } = {}) {
    await envOverrides.KV!.put(getRegimeStateKey(bucket), JSON.stringify({ status: 'ready', regime: 'plain', generation: 1 }));
    await envOverrides.KV!.put('r2token:test@example.com', JSON.stringify({ bucketName: bucket, accessKeyId: 'fixture-key', secretAccessKey: 'fixture-secret' }));
    await envOverrides.KV!.put(SETUP_KEYS.REASONING_CONFIGURATION, JSON.stringify({ schemaVersion: 1, customProfileRevisions: [], routeAssignments: {} }));
    await envOverrides.KV!.put(SETUP_KEYS.GROUP_ROUTING, JSON.stringify({ 'shutdown-fixture': {
      routes: [], defaultRoute: '', reasoning: 'off', allowPersonalPiProviders: personalProviders, piDefaultSource: 'pi-native',
    } }));
    await repository.create({ ownerKey: bucket, sessionId: id, name: id, agentType: 'bash',
      createdAt: stamp, lastAccessedAt: stamp, workspace: 'terminal', terminalMode: 'classic' });
    if (running) {
      await repository.start(bucket, id, stamp);
      await repository.project(bucket, id, 1, 0, { lifecycleState: 'running', observedAt: stamp });
    }
    const process = processFixture(bucket === owner ? id : `other:${id}`, running, hasSnapshot, directGeneration, idle, legacyBaselineAbsent, legacyStore);
    if (!holdMerge) process.merge.release('skipped');
    processes.set(`${bucket}-${id}`, process);
    if (!retained.has(bucket)) retained.set(bucket, {});
    if (directGeneration) retained.get(bucket)![id] = { generation: 1 };
    return process;
  }
  async function batch(bucket = owner) {
    const response = await app(bucket).request('/api/sessions/batch-status');
    expect(response.status).toBe(200);
    const { statuses } = await response.json() as { statuses: Record<string, {
      status: string; shutdownPhase?: string; pendingDelete?: boolean; snapshotUnavailable?: boolean; generation: number;
    }> };
    return statuses;
  }
  const stop = (id: string, bucket = owner, signal?: AbortSignal) => app(bucket).request(`${path(id)}/stop`, { method: 'POST', signal });
  const remove = (id: string) => app().request(path(id), { method: 'DELETE' });
  const kill = (id: string) => app().request(`${path(id)}/kill`, { method: 'POST' });
  const retry = (id: string, bucket = owner) => app(bucket).request(`${path(id)}/retry-memory-consolidation`, { method: 'POST' });
  const session = (id: string) => getByName(`${owner}-${id}`);
  const idleTick = (id: string) => session(id).collectMetrics({ ownerKey: owner, sessionId: id, generation: 1 });
  const deliverQueueAlarm = async () => {
    const address = `storage:${owner}`;
    if (!alarms.delete(address)) throw new Error('No scheduled shutdown queue alarm');
    await getByName(address).alarm();
  };
  const replayExit = async (id: string, generation: number, terminationIntentId: string, withoutRetryMarker = false, failCleanup: boolean | 'settlement' = false) => {
    states.get(`${owner}-${id}`)!.restoreExit({ owner, session: id, generation, terminationIntentId }, withoutRetryMarker, failCleanup);
    await session(id).collectMetrics({ ownerKey: owner, sessionId: id, generation });
  };
  return { owner, other, app, path, create, batch, stop, remove, kill, retry, trace, audit: (id: string) => audits.get(`${owner}-${id}`), replayExit, idleTick, deliverQueueAlarm, cleanup, latestWriterWork: () => lastWriterWork!,
    publishDelayedAudit: () => publishDelayedAudit!(), wake: () => getByName(`storage:${owner}`).wakeHermesShutdownQueue(owner), session,
    holdNextTokenRead: (id: string) => {
      const hold = { entered: gate<void>(undefined), resume: gate<void>(undefined) };
      tokenReads.set(`${owner}-${id}`, hold);
      return hold;
    },
    holdNextRetentionRead: () => (heldRetention = { entered: gate<void>(undefined), resume: gate<void>(undefined) }),
    evictSnapshot: (id: string) => { delete retained.get(owner)![id]; },
    evictWhilePreparingRetry: (id: string) => { evictAtLaunch.add(id); } };
}

const a = 'sessionaaa1';
const b = 'sessionbbb1';
const c = 'sessionccc1';

it.each(['idle', 'manual'] as const)('REQ-SESSION-043: %s Stop shares one save, consolidation and exit with the other trigger', async first => {
  const f = rig();
  const process = await f.create(a, { idle: true, holdMerge: true });
  const entries: Array<{ message: string; data?: Record<string, unknown> }> = [];
  const logs = vi.spyOn(console, 'log').mockImplementation(line => {
    if (typeof line === 'string' && line.startsWith('{')) entries.push(JSON.parse(line));
  });
  setLogLevel('info');
  try {
    if (first === 'idle') await f.idleTick(a);
    else await expectAccepted(f.stop(a));
    await vi.waitFor(() => expect(f.trace).toEqual([`${a}:final-events`, `${a}:save`]));
    if (first === 'idle') expect((await f.stop(a)).status).toBe(202);
    await f.idleTick(a);
    expect(f.trace).toEqual([`${a}:final-events`, `${a}:save`]);
    process.save.release('saved');
    await vi.waitFor(() => expect(process.mergeRequest).toMatchObject({ snapshotId }));
    expect((await f.batch())[a]).toMatchObject({ shutdownPhase: 'consolidating', pendingDelete: false });
    process.merge.release('merged');
    await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ shutdownPhase: 'finishing' }));
    expect(f.trace).not.toContain(`${a}:exit`);
    process.exit.release();
    await vi.waitFor(async () => expect(await repository.getSession(f.owner, a)).toMatchObject({
      lifecycleState: 'stopped', shutdown: { phase: 'merged', mergeVerified: true },
    }));
    expect(f.trace).toEqual([`${a}:final-events`, `${a}:save`, `${a}:saved`, `${a}:merge`, `${a}:sigterm`, `${a}:exit`]);
    const reason = first === 'idle' ? 'idle' : 'user';
    await vi.waitFor(() => expect(entries.filter(entry => entry.data?.sessionId === a && (
      entry.message === 'Final sync audit (teardown)' || entry.message === 'process_exit_confirmed'
    ))).toEqual([
      expect.objectContaining({ message: 'Final sync audit (teardown)', data: expect.objectContaining({ reason, lifecycleGeneration: 1 }) }),
      expect.objectContaining({ message: 'process_exit_confirmed', data: expect.objectContaining({ reason, lifecycleGeneration: 1 }) }),
    ]));
  } finally {
    setLogLevel('silent');
    logs.mockRestore();
  }
});

it('REQ-SESSION-043: the shutdown queue alarm advances idle Stop after acceptance acknowledgement is lost', async () => {
  const f = rig();
  const process = await f.create(a, { idle: true });
  const updateShutdown = D1SessionRepository.prototype.updateShutdown;
  const loseAcknowledgement = vi.spyOn(D1SessionRepository.prototype, 'updateShutdown')
    .mockImplementationOnce(async function (this: D1SessionRepository, ...args) {
      if (!await updateShutdown.apply(this, args)) throw new Error('Fixture did not commit Stop');
      throw new Error('Queue acceptance acknowledgement lost');
    });
  try {
    await f.idleTick(a);
    expect((await f.batch())[a]).toMatchObject({ shutdownPhase: 'queued', pendingDelete: false });
    expect(f.trace).toEqual([]);
    process.save.release('saved');
    process.exit.release();
    await f.deliverQueueAlarm();
    await vi.waitFor(async () => expect((await f.batch())[a]?.status).toBe('stopped'));
    expect(f.trace).toEqual([`${a}:final-events`, `${a}:save`, `${a}:saved`, `${a}:merge`, `${a}:sigterm`, `${a}:exit`]);
  } finally { loseAcknowledgement.mockRestore(); }
});

it('REQ-SESSION-043: idle Stop retries a refused final save within the original shutdown', async () => {
  const f = rig();
  const process = await f.create(a, { idle: true });
  process.save.release('not-started');
  process.exit.release();
  await f.idleTick(a);
  await vi.waitFor(async () => expect((await f.batch())[a]?.status).toBe('stopped'));
  expect(f.trace).toEqual([`${a}:final-events`, `${a}:save`, `${a}:save-failed`,
    `${a}:save`, `${a}:saved`, `${a}:merge`, `${a}:sigterm`, `${a}:exit`]);
});

it.each([true, false])('REQ-SESSION-043: accepts overlapping Stop/Delete in owner order across client reload without duplicating a generation or blocking another owner (workspace sync %s)', async workspaceSyncEnabled => {
  const f = rig(true, workspaceSyncEnabled);
  const [A, B, C, otherA] = await Promise.all([f.create(a), f.create(b), f.create(c), f.create(a, { bucket: f.other })]);
  const originalClient = new AbortController();
  await expectAccepted(f.stop(a, f.owner, originalClient.signal));
  originalClient.abort();
  await vi.waitFor(() => expect(f.trace).toEqual([`${a}:final-events`, `${a}:save`]));

  const waitingDelete = f.remove(b);
  const repeatedHead = f.stop(a);
  await expectAccepted(waitingDelete);
  await expectAccepted(repeatedHead);
  await expectAccepted(f.stop(c));
  await expectAccepted(f.remove(b));
  const reloaded = await f.batch();
  expect(reloaded[b]).toMatchObject({ shutdownPhase: 'queued', pendingDelete: true, generation: 1 });
  expect(reloaded[c]).toMatchObject({ shutdownPhase: 'queued', generation: 1 });
  const catalog = await f.app().request('/api/sessions');
  expect(await catalog.json()).toMatchObject({ sessions: expect.arrayContaining([
    expect.objectContaining({ id: b, shutdownPhase: 'queued', pendingDelete: true }),
    expect.objectContaining({ id: c, shutdownPhase: 'queued' }),
  ]) });
  expect(f.trace).toEqual([`${a}:final-events`, `${a}:save`]);

  otherA.save.release('saved'); otherA.exit.release();
  await expectAccepted(f.stop(a, f.other));
  await vi.waitFor(async () => expect((await f.batch(f.other))[a]?.status).toBe('stopped'));
  expect((await f.batch())[b]?.shutdownPhase).toBe('queued');

  A.save.release('saved'); A.exit.release();
  await vi.waitFor(() => expect(f.trace).toContain(`${b}:save`));
  B.save.release('saved'); B.exit.release();
  await vi.waitFor(() => expect(f.trace).toContain(`${c}:save`));
  C.save.release('saved'); C.exit.release();
  await vi.waitFor(async () => {
    const settled = await f.batch();
    expect(settled[a]?.status).toBe('stopped');
    expect(settled[b]).toBeUndefined();
    expect(settled[c]?.status).toBe('stopped');
  });
  // The Host final-save boundary and positive native exit are ordered effects,
  // including one save for a duplicated generation, not helper call counts.
  expect(f.trace.filter(event => !event.startsWith('other:') && /:(save|exit)$/.test(event))).toEqual([
    `${a}:save`, `${a}:exit`, `${b}:save`, `${b}:exit`, `${c}:save`, `${c}:exit`,
  ]);
});

it('REQ-SESSION-043: batch status serves new metrics during consolidation and the last sample after the Stop claim', async () => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true });
  A.save.release('saved');
  await expectAccepted(f.stop(a));
  try {
    await vi.waitFor(() => expect(f.trace).toContain(`${a}:merge`));
    for (const [sequence, cpu] of [[1, '7%'], [2, '18%']] as const) {
      expect(await repository.project(f.owner, a, 1, sequence, {
        lifecycleState: 'running', observedAt: stamp, cpu, memory: '1.2G', disk: '3.1G',
      })).toBe(true);
      expect((await f.batch())[a]).toMatchObject({ lifecycle: 'running', shutdownPhase: 'consolidating',
        metrics: { cpu, mem: '1.2G', hdd: '3.1G' } });
    }
    A.merge.release('merged');
    await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ lifecycle: 'stopping',
      shutdownPhase: 'finishing', metrics: { cpu: '18%', mem: '1.2G', hdd: '3.1G' } }));
    expect(await repository.project(f.owner, a, 1, 3, { lifecycleState: 'running', observedAt: stamp, cpu: '99%' })).toBe(false);
  } finally {
    A.merge.release('merged');
    A.exit.release();
  }
  await vi.waitFor(async () => expect((await f.batch())[a]?.status).toBe('stopped'));
});

it.each(['Stop', 'Delete'] as const)('REQ-SESSION-043: %s after definitive Hermes startup disable completes ordinary teardown and releases the queue', async action => {
  const f = rig(true, false);
  const [A, B] = await Promise.all([f.create(a), f.create(b)]);
  expect((await bounded(action === 'Delete' ? f.remove(a) : f.stop(a))).status).toBe(202);
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:save`));
  expect((await bounded(f.stop(b))).status).toBe(202);
  expect((await f.batch())[b]?.shutdownPhase).toBe('queued');

  // Startup resolves after the first action has already been accepted.
  A.save.release({ disabledGeneration: 1 });
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:sigterm`));
  expect((await f.app().request(f.path(a))).status).toBe(200);
  expect((await f.batch())[a]).toMatchObject({ status: 'stopping', shutdownPhase: 'finishing' });
  expect((await f.batch())[b]?.shutdownPhase).toBe('queued');
  A.exit.release();
  B.save.release('saved'); B.exit.release();
  await vi.waitFor(async () => {
    const settled = await f.batch();
    expect(settled[b]?.status).toBe('stopped');
    if (action === 'Delete') expect(settled[a]).toBeUndefined();
    else {
      expect(settled[a]?.status).toBe('stopped');
      expect(settled[a]?.shutdownPhase).toBeUndefined();
      expect((await repository.getSession(f.owner, a))?.mergedSnapshotId).toBeUndefined();
    }
  });
  expect(f.trace.filter(event => event.startsWith(`${a}:`))).toEqual([
    `${a}:final-events`, `${a}:save`, `${a}:save`, `${a}:save-failed`, `${a}:sigterm`, `${a}:exit`,
  ]);
});

it.each(['Stop', 'Delete'] as const)('REQ-SESSION-043: a running predecessor without a direct generation keeps ordinary %s', async action => {
  const f = rig(true, false);
  const A = await f.create(a, { directGeneration: false });
  A.save.release('saved');
  const response = action === 'Delete' ? f.remove(a) : f.stop(a);
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:sigterm`));
  expect((await f.app().request(f.path(a))).status).toBe(200);
  A.exit.release();
  expect((await bounded(response)).status).toBe(200);
  const settled = (await f.batch())[a];
  if (action === 'Delete') expect(settled).toBeUndefined();
  else expect(settled).toMatchObject({ status: 'stopped' });
  expect(f.trace).toEqual([`${a}:final-events`, `${a}:save`, `${a}:saved`, `${a}:sigterm`, `${a}:exit`]);
});

it('REQ-SESSION-043: an unbound Hermes startup result cannot certify a save', async () => {
  const f = rig(true, false);
  const A = await f.create(a);
  A.exit.release();
  await expectAccepted(f.stop(a));
  A.save.release({ disabledGeneration: 0 });
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
    status: 'stopped', pendingDelete: false, shutdownPhase: 'memory-not-merged',
  }));
  expect(f.trace).not.toContain(`${a}:merge`);
  expect((await f.app().request(f.path(a))).status).toBe(200);
});

it.each(['ambiguous', 'timed-out', 'pi-shutdown-unconfirmed', 'pi-shutdown-timeout', 'missing-reason', 'disk-without-dispatch-proof'] as const)('REQ-SESSION-043: unconfirmed final sync (%s) uses the saved snapshot without replay', async outcome => {
  const f = rig(true, false);
  const A = await f.create(a, { holdMerge: true });
  const B = await f.create(b);
  await expectAccepted(f.remove(a));
  await expectAccepted(f.stop(b));
  A.save.release(outcome);
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:merge`));
  expect(A.mergeRequest?.snapshotId).toBe(snapshotId);
  expect(f.trace.filter(event => event === `${a}:save`)).toHaveLength(1);
  expect((await f.batch())[b]?.shutdownPhase).toBe('queued');
  A.merge.release('merged'); A.exit.release(); B.save.release('saved'); B.exit.release();
  await vi.waitFor(async () => {
    const settled = await f.batch();
    expect(settled[a]).toBeUndefined();
    expect(settled[b]?.status).toBe('stopped');
  });
  expect(f.audit(a)).toMatchObject({ outcome: 'incomplete', reason: 'final-save-unconfirmed' });
});

it('REQ-SESSION-043: an expired save failure releases the queue without replay or implied Delete', async () => {
  const f = rig();
  const A = await f.create(a, { hasSnapshot: false });
  const row = (await repository.getSession(f.owner, a))!;
  expect(await repository.updateShutdown(row, { phase: 'queued', delete: false, intent: 'expired-save' })).toBe(true);
  const queued = (await repository.getSession(f.owner, a))!;
  expect(await repository.updateShutdown(queued, { ...queued.shutdown!, phase: 'save-failed', deadline: Date.now() - 1 })).toBe(true);
  A.exit.release();
  await f.wake();
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
    status: 'stopped', shutdownPhase: 'memory-not-merged', pendingDelete: false, mergeFailure: 'no-snapshot',
  }));
  expect(f.trace).toContain(`${a}:saved-snapshot`);
  expect(f.trace).not.toContain(`${a}:save`);
  expect(f.trace).not.toContain(`${a}:merge`);
  expect(await repository.shutdownHead(f.owner)).toBeNull();
});

it.each(['failed', 'not-started', 'disk-refused'] as const)('REQ-SESSION-043: final save automatically retries a definitive %s', async outcome => {
  const f = rig();
  const A = await f.create(a);
  A.save.release(outcome);
  A.exit.release();
  await expectAccepted(f.stop(a));
  await vi.waitFor(async () => expect((await f.batch())[a]?.status).toBe('stopped'));
  expect(f.trace.filter(event => event === `${a}:save`)).toHaveLength(2);
});

it('REQ-MEM-044: a legacy Host receipt cannot authorize fixed-master success', async () => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true });
  await expectAccepted(f.stop(a));
  A.save.release('saved');
  A.merge.release('legacy-merged');
  A.exit.release();
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
    status: 'stopped', shutdownPhase: 'memory-not-merged', pendingDelete: false,
  }));
  expect((await repository.getSession(f.owner, a))?.mergedSnapshotId).toBeUndefined();
});

it.each(['no restart', 'restart wins'] as const)('REQ-SESSION-006 AC5: Delete after concurrent Stop confirms exit (%s)', async outcome => {
  const f = rig(true, false);
  const process = await f.create(a, { directGeneration: false });
  process.save.release('saved');
  process.exit.release();
  const getSession = D1SessionRepository.prototype.getSession;
  const finishStopBeforeDelete = vi.spyOn(D1SessionRepository.prototype, 'getSession')
    .mockImplementationOnce(async function (this: D1SessionRepository, ...args) {
      const observed = await getSession.apply(this, args);
      expect(observed).toMatchObject({ lifecycleState: 'running', lifecycleGeneration: 1 });
      expect((await f.stop(a)).status).toBe(200);
      return observed;
    });
  const deleteConfirmed = D1SessionRepository.prototype.deleteConfirmed;
  const restart = outcome === 'restart wins' ? vi.spyOn(D1SessionRepository.prototype, 'deleteConfirmed')
    .mockImplementationOnce(async function (this: D1SessionRepository, ...args) {
      expect(await repository.start(f.owner, a, stamp, 1)).toMatchObject({ lifecycleGeneration: 2 });
      return deleteConfirmed.apply(this, args);
    }) : undefined;
  try {
    const deleted = await f.remove(a);
    if (outcome === 'restart wins') {
      expect(deleted.status).toBe(409);
      expect(await deleted.json()).toEqual({ error: 'Session shutdown authority changed' });
      expect(await repository.getSession(f.owner, a)).toMatchObject({ lifecycleState: 'starting', lifecycleGeneration: 2 });
    } else {
      expect(deleted.status).toBe(200);
      expect(await deleted.json()).toMatchObject({ deleted: true, id: a });
      expect((await f.app().request(f.path(a))).status).toBe(404);
    }
    expect(f.trace).toEqual([`${a}:final-events`, `${a}:save`, `${a}:saved`, `${a}:sigterm`, `${a}:exit`]);
  } finally {
    restart?.mockRestore();
    finishStopBeforeDelete.mockRestore();
  }
});

it('REQ-SESSION-043: Delete requeues a recovered session and retries a refused save', async () => {
  const f = rig();
  const process = await f.create(a);
  const incident = 'delete-route-read';
  expect(await repository.observeUnreachable(f.owner, a, 1, 1, incident, Date.now())).not.toBeNull();
  process.save.release('disk-refused');
  process.exit.release();
  const claimStop = D1SessionRepository.prototype.claimStop;
  const restoreBeforeClaim = vi.spyOn(D1SessionRepository.prototype, 'claimStop')
    .mockImplementationOnce(async function (this: D1SessionRepository, ...args) {
      expect(await repository.recoverUnreachable(f.owner, a, 1, 2, incident, stamp)).toBe(true);
      return claimStop.apply(this, args);
    });
  try {
    await expectAccepted(f.remove(a));
    await vi.waitFor(async () => expect((await f.batch())[a]).toBeUndefined());
    expect(f.trace).toEqual([`${a}:final-events`, `${a}:save`, `${a}:save-failed`, `${a}:save`, `${a}:saved`, `${a}:merge`, `${a}:sigterm`, `${a}:exit`]);
  } finally { restoreBeforeClaim.mockRestore(); }
});

it('REQ-SESSION-043: retains an accepted Delete through finishing and removes the row only after confirmed exit', async () => {
  const f = rig();
  const A = await f.create(a);
  await expectAccepted(f.remove(a));
  A.save.release('saved');
  await vi.waitFor(async () => {
    expect((await f.batch())[a]).toMatchObject({ status: 'stopping', shutdownPhase: 'finishing', pendingDelete: true });
  });
  expect(f.trace).toContain(`${a}:saved`);
  const retained = await f.app().request(f.path(a));
  expect(retained.status).toBe(200);
  expect((await f.batch())[a]?.status).not.toBe('stopped');
  A.exit.release();
  await vi.waitFor(async () => expect((await f.app().request(f.path(a))).status).toBe(404));
  expect(f.trace).toContain(`${a}:exit`);
});

it('REQ-SESSION-043: Kill removes queued Delete work immediately without a final save or implicit deletion', async () => {
  const f = rig();
  const [A, B, C] = await Promise.all([f.create(a), f.create(b), f.create(c)]);
  await expectAccepted(f.stop(a));
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:save`));
  await expectAccepted(f.remove(b));
  await expectAccepted(f.stop(c));
  expect((await f.batch())[b]).toMatchObject({ shutdownPhase: 'queued', pendingDelete: true });
  B.exit.release();
  expect((await bounded(f.kill(b))).status).toBe(200);
  expect((await f.batch())[b]).toMatchObject({ status: 'stopped', generation: 1 });
  expect(f.trace).not.toContain(`${a}:saved`);
  A.save.release('saved'); A.exit.release();
  C.save.release('saved'); C.exit.release();
  await vi.waitFor(async () => expect((await f.batch())[c]?.status).toBe('stopped'));
  expect(f.trace.filter(event => event.startsWith(`${b}:`))).toEqual([`${b}:exit`]);
  expect((await f.app().request(f.path(b))).status).toBe(200);
});

it('REQ-MEM-044: Resume after an unconfirmed master transfer keeps the saved snapshot without a merge receipt', async () => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true });
  A.save.release('saved');
  A.exit.release();
  await expectAccepted(f.stop(a));
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:merge`));
  A.merge.release('uncertain');
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged' }));
  const saved = await repository.getSession(f.owner, a);
  const resumed = await repository.start(f.owner, a, stamp, saved!.lifecycleGeneration, saved!.shutdown);
  expect(resumed).toMatchObject({ lifecycleState: 'starting', lifecycleGeneration: 2 });
  expect((await f.batch())[a]?.shutdownPhase).toBeUndefined();
  expect(resumed?.mergedSnapshotId).toBeUndefined();
  expect(await repository.shutdownHead(f.owner)).toBeNull();
});

it('REQ-MEM-044: a carried-forward legacy receipt cannot authorize reseeding', async () => {
  const f = rig();
  await f.create(a, { running: false });
  // The predecessor promoted a bare snapshot into this column and cleared shutdown_json.
  await db.prepare('UPDATE runtime_sessions SET hermes_merged_snapshot=?3 WHERE owner_key=?1 AND session_id=?2')
    .bind(f.owner, a, snapshotId).run();
  const started = await repository.start(f.owner, a, stamp);
  expect(started?.lifecycleState).toBe('starting');
  expect(started?.mergedSnapshotId).toBeUndefined();
});

it('REQ-MEM-044: a failed restore does not consume the saved merge receipt', async () => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true });
  A.save.release('saved'); A.exit.release();
  await expectAccepted(f.stop(a));
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:merge`));
  A.merge.release('merged');
  await vi.waitFor(async () => {
    expect((await f.batch())[a]?.status).toBe('stopped');
    expect((await f.batch())[a]?.shutdownPhase).toBeUndefined();
  });
  const saved = (await repository.getSession(f.owner, a))!;
  const first = await repository.start(f.owner, a, stamp, saved.lifecycleGeneration, saved.shutdown);
  expect(first?.mergedSnapshotId).toBe(snapshotId);
  await repository.project(f.owner, a, 2, 0, { lifecycleState: 'running', observedAt: stamp });
  const stopped = await repository.claimStop(f.owner, a, 'failed-restore-stop', stamp, 2);
  expect(stopped).not.toBeNull();
  await repository.confirmStopped(f.owner, a, 2, 'failed-restore-stop', stamp);
  const second = await repository.start(f.owner, a, stamp, 2);
  expect(second?.mergedSnapshotId).toBe(snapshotId);
  const observation = { lifecycleState: 'running' as const, observedAt: stamp, hermesRestoredSnapshot: snapshotId };
  expect(await repository.project(f.owner, a, 2, 1, observation)).toBe(false);
  expect((await repository.getSession(f.owner, a))?.mergedSnapshotId).toBe(snapshotId);
  expect(await repository.project(f.owner, a, 3, 0, {
    ...observation, cpu: '17%', hermesRestoredSnapshot: 'b'.repeat(64),
  })).toBe(true);
  const beforeReplay = await repository.getSession(f.owner, a);
  expect(beforeReplay).toMatchObject({ mergedSnapshotId: snapshotId, observationSequence: 0, cpu: '17%' });
  expect(await repository.project(f.owner, a, 3, 0, { ...observation, cpu: '99%' })).toBe(false);
  // An equal-sequence replay cannot change the metrics, revision, or receipt.
  expect(await repository.getSession(f.owner, a)).toEqual(beforeReplay);
  expect(await repository.project(f.owner, a, 3, 1, { ...observation, cpu: '21%' })).toBe(true);
  expect(await repository.getSession(f.owner, a)).toMatchObject({ observationSequence: 1, cpu: '21%' });
  expect((await repository.getSession(f.owner, a))?.mergedSnapshotId).toBeUndefined();
});

it('REQ-SESSION-043: rejects headless Retry for an active session or a different owner without starting work', async () => {
  const f = rig();
  await f.create(a);
  const own = await f.retry(a);
  expect(own.status).toBe(409);
  expect((await f.retry(a, f.other)).status).toBe(404);
  expect((await f.batch())[a]).toMatchObject({ status: 'running', generation: 1 });
  expect(f.trace).toEqual([]);
});

it.each([false, true])('REQ-SESSION-043: an evicted snapshot cannot start Retry (already queued %s)', async queued => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true });
  A.save.release('saved'); A.exit.release(); A.merge.release('pending');
  await expectAccepted(f.stop(a));
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged' }));
  if (queued) {
    const B = await f.create(b);
    await expectAccepted(f.stop(b));
    await vi.waitFor(() => expect(f.trace).toContain(`${b}:save`));
    await expectAccepted(f.retry(a));
    f.evictSnapshot(a);
    B.save.release('saved'); B.exit.release();
    await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
      status: 'stopped', shutdownPhase: 'memory-not-merged', snapshotUnavailable: true, pendingDelete: false, generation: 1,
    }));
    expect(f.trace).not.toContain(`${a}:headless-start`);
  } else {
    f.evictSnapshot(a);
  }
  const response = await f.retry(a);
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: 'Saved memory is no longer available for consolidation' });
  expect((await f.batch())[a]).toMatchObject({ status: 'stopped', generation: 1, pendingDelete: false,
    shutdownPhase: 'memory-not-merged', snapshotUnavailable: true });
  expect(f.trace).not.toContain(`${a}:headless-start`);
});

it('REQ-SESSION-043: Retry refused at launch leaves the stopped row intact', async () => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true });
  A.save.release('saved'); A.exit.release(); A.merge.release('pending');
  await expectAccepted(f.stop(a));
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged' }));
  f.evictWhilePreparingRetry(a);
  await expectAccepted(f.retry(a));
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
    status: 'stopped', shutdownPhase: 'memory-not-merged', snapshotUnavailable: true, pendingDelete: false,
  }));
  expect(f.trace).not.toContain(`${a}:headless-start`);
});

it.each([true, false])('REQ-SESSION-043: failed headless acknowledgment reports only confirmed snapshot loss (evicted %s)', async evicted => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true });
  A.save.release('saved'); A.exit.release(); A.merge.release('pending');
  await expectAccepted(f.stop(a));
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged' }));
  await expectAccepted(f.retry(a));
  await vi.waitFor(() => expect(f.trace.filter(event => event === `${a}:merge`)).toHaveLength(2));
  if (evicted) f.evictSnapshot(a);
  const read = f.holdNextRetentionRead();
  A.retryResult.release('http-504');
  try {
    await vi.waitFor(async () => expect((await repository.getSession(f.owner, a))?.shutdown).toMatchObject({
      phase: 'consolidating', mergeDiagnostic: 'merge-acknowledgement:failed',
    }));
    await read.entered.promise;
  } finally { read.resume.release(); }
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
    status: 'stopped', generation: 2, pendingDelete: false, shutdownPhase: 'memory-not-merged',
  }));
  expect((await repository.getSession(f.owner, a))?.shutdown?.mergeDiagnostic).toBe('merge-acknowledgement:failed');
  expect((await f.batch())[a]?.snapshotUnavailable).toBe(evicted ? true : undefined);
});

it.each([true, 'onboarding', 'saas'] as const)('REQ-SESSION-043: Retry launches only the headless runtime with the same confirmed snapshot (%s)', async mode => {
  const f = rig(mode);
  const A = await f.create(a, { holdMerge: true });
  A.save.release('saved');
  A.exit.release();
  await expectAccepted(f.stop(a));
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:merge`));
  const first = A.mergeRequest;
  if (mode !== true) {
    expect(first?.allowPersonalPiProviders).toBe(true);
    expect(first).not.toHaveProperty('gateway');
  }
  A.merge.release('pending');
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged' }));
  await expectAccepted(f.retry(a));
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:headless-start`));
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ retryingMemory: true, shutdownPhase: 'consolidating' }));
  const terminal = await f.session(a).fetch(new Request('http://container/terminal', { headers: { upgrade: 'websocket' } }));
  expect(terminal.status).toBe(409);
  await vi.waitFor(() => expect(f.trace.filter(event => event === `${a}:merge`)).toHaveLength(2));
  expect(A.mergeRequest).toMatchObject({ intent: first?.intent, snapshotId });
  A.retryResult.release('merged');
  await vi.waitFor(async () => {
    const settled = (await f.batch())[a];
    expect(settled).toMatchObject({ status: 'stopped', generation: 2 });
    expect(settled?.shutdownPhase).toBeUndefined();
  });
  expect(f.trace.filter(event => event === `${a}:save`)).toHaveLength(1);
  expect(f.audit(a)).toMatchObject({ outcome: 'not-applicable', lifecycleGeneration: 2 });
});

it.each([false, true])('REQ-MEM-042 AC3: headless Retry preserves settlement of the saved writer after Delete (pre-rollout %s)', async preRolloutRetry => {
  const f = rig(true, true, preRolloutRetry);
  const A = await f.create(a, { holdMerge: true });
  const writer = { sessionId: a, generation: 1 };
  const session = f.session(a);
  A.save.release('saved');
  A.exit.release();
  A.merge.release('pending');
  await expectAccepted(f.stop(a));
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged' }));
  expect(await session.hermesWriterSettled(f.owner, writer)).toBe(false);
  A.retryResult.release('merged');
  await expectAccepted(f.retry(a));
  await vi.waitFor(async () => {
    expect((await f.batch())[a]).toMatchObject({ status: 'stopped', generation: 2 });
    expect((await f.batch())[a]?.shutdownPhase).toBeUndefined();
  });
  expect((await f.remove(a)).status).toBe(200);
  expect((await f.app().request(f.path(a))).status).toBe(404);
  expect(await session.hermesWriterSettled(f.owner, writer)).toBe(true);
  expect(await session.hermesWriterSettled(f.owner, { ...writer, generation: 2 })).toBe(false);
});

it.each([false, true])('REQ-MEM-042 AC3: late exit replay after a skipped pre-rollout Retry preserves the saved writer (monitor first %s)', async monitorFirst => {
  const f = rig(true, true, true, monitorFirst);
  const A = await f.create(a, { holdMerge: true });
  A.save.release('saved');
  A.exit.release();
  A.merge.release('pending');
  await expectAccepted(f.stop(a));
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged' }));
  const intent = (await repository.getSession(f.owner, a))!.shutdown!.intent;
  A.retryResult.release('skipped');
  await expectAccepted(f.retry(a));
  if (monitorFirst) {
    await vi.waitFor(() => expect(f.trace).toContain(`${a}:retry-destroy`));
    await f.replayExit(a, 2, intent);
    expect(await repository.getSession(f.owner, a)).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 2 });
    A.retryDestroy!.release();
  }
  await vi.waitFor(async () => {
    const row = await repository.getSession(f.owner, a);
    expect(row).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 2 });
    expect(row?.shutdown).toBeUndefined();
  });
  // Both the Retry job and the marker can be absent after an old-version teardown.
  await f.replayExit(a, 2, intent, true);
  expect((await f.remove(a)).status).toBe(200);
  const session = f.session(a);
  expect(await session.hermesWriterSettled(f.owner, { sessionId: a, generation: 1 })).toBe(true);
  expect(await session.hermesWriterSettled(f.owner, { sessionId: a, generation: 2 })).toBe(false);
});

it('REQ-MEM-042 AC3: replay settles the admitted writer after interrupted exit cleanup', async () => {
  const f = rig();
  const A = await f.create(a);
  A.save.release('saved');
  await expectAccepted(f.stop(a));
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:sigterm`));
  const row = await repository.getSession(f.owner, a);
  expect(row?.terminationIntentId).toBeTruthy();
  await f.replayExit(a, 1, row!.terminationIntentId!, false, true);
  expect(await repository.getSession(f.owner, a)).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 1 });
  const session = f.session(a);
  await session.collectMetrics({ ownerKey: f.owner, sessionId: a, generation: 1 });
  // The monitor, not the outstanding destroy call, supplied exit evidence.
  A.exit.release('failed');
  await vi.waitFor(async () => {
    await f.wake();
    expect((await f.batch())[a]?.shutdownPhase).toBeUndefined();
  });
  expect((await f.remove(a)).status).toBe(200);
  expect(await session.hermesWriterSettled(f.owner, { sessionId: a, generation: 1 })).toBe(true);
});

it.each([true, false])('REQ-MEM-042 AC3: settlement rollback allows replay after queued Delete of a pre-rollout writer (matching intent %s)', async matchingIntent => {
  const f = rig(true, true, true);
  const A = await f.create(a);
  A.save.release('saved');
  await expectAccepted(f.remove(a));
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:sigterm`));
  const row = await repository.getSession(f.owner, a);
  expect(row?.terminationIntentId).toBeTruthy();
  await f.replayExit(a, 1, row!.terminationIntentId!, false, 'settlement');
  expect(await repository.getSession(f.owner, a)).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 1 });
  A.exit.release('failed');
  await vi.waitFor(async () => {
    await f.wake();
    expect(await repository.getSession(f.owner, a)).toBeNull();
  });
  const session = f.session(a);
  const writer = { sessionId: a, generation: 1 };
  expect(await session.hermesWriterSettled(f.owner, writer)).toBe(false);
  if (matchingIntent) await session.collectMetrics({ ownerKey: f.owner, sessionId: a, generation: 1 });
  else await f.replayExit(a, 1, crypto.randomUUID());
  expect(await session.hermesWriterSettled(f.owner, writer)).toBe(matchingIntent);
});

it.each(['audit first', 'exit first', 'stale audit', 'stale successful audit'] as const)('REQ-MEM-042 AC3: a monitored writer exit settles across graceful teardown cleanup (%s)', async order => {
  const f = rig(true, true, false, false, order);
  const auditFirst = order === 'audit first';
  const failsAudit = order === 'stale successful audit';
  const A = await f.create(a);
  const confirmReached = gate<void>(undefined);
  const confirmResume = gate<void>(undefined);
  const confirmStopped = D1SessionRepository.prototype.confirmStopped;
  const spy = vi.spyOn(D1SessionRepository.prototype, 'confirmStopped').mockImplementation(async function (this: D1SessionRepository, ...args) {
    if (args[0] === f.owner && args[1] === a) {
      confirmReached.release();
      await confirmResume.promise;
    }
    return confirmStopped.apply(this, args);
  });
  try {
    A.save.release('saved');
    // Keep the stopped row when testing stale success so D1 exit alone could otherwise pass.
    await expectAccepted(failsAudit ? f.stop(a) : f.remove(a));
    await bounded(f.cleanup!.reached.promise.then(() => new Response()));
    A.monitorExit!.release(undefined);
    await bounded(confirmReached.promise.then(() => new Response()));
    if (auditFirst) {
      f.cleanup!.resume.release();
      await vi.waitFor(() => expect(f.trace).toContain(`${a}:sigterm`));
    }
    confirmResume.release();
    await f.latestWriterWork();
    expect((await f.batch())[a]?.status).toBe('stopped');
    if (!auditFirst) f.cleanup!.resume.release();
    A.exit.release('failed');
    await vi.waitFor(async () => {
      await f.wake();
      const row = await repository.getSession(f.owner, a);
      if (failsAudit) {
        expect(row).toMatchObject({ lifecycleState: 'stopped', lifecycleGeneration: 1 });
        expect(row?.shutdown).toBeUndefined();
      } else expect(row).toBeNull();
    });
    const writer = { sessionId: a, generation: 1 };
    const session = f.session(a);
    if (failsAudit) {
      expect(await session.hermesWriterSettled(f.owner, writer)).toBe(false);
      f.publishDelayedAudit();
    }
    expect(await session.hermesWriterSettled(f.owner, writer)).toBe(true);
  } finally {
    spy.mockRestore();
  }
});

function captureExitLogs(sessionId: string) {
  const exits: Array<Record<string, unknown>> = [];
  const logs = vi.spyOn(console, 'log').mockImplementation(line => {
    if (typeof line !== 'string' || !line.startsWith('{')) return;
    const entry = JSON.parse(line);
    if (entry.message === 'process_exit_confirmed' && entry.data?.sessionId === sessionId) exits.push(entry.data);
  });
  setLogLevel('info');
  return { exits, restore: () => { setLogLevel('silent'); logs.mockRestore(); } };
}

it.each(['idle', 'user'] as const)('REQ-SESSION-025 AC2: monitor exit before SIGTERM records %s Stop separately from the exit reason', async stopTrigger => {
  const f = rig(true, true, false, false, 'exit first');
  const process = await f.create(a, { idle: true });
  const { exits, restore } = captureExitLogs(a);
  try {
    process.save.release('saved');
    if (stopTrigger === 'idle') await f.idleTick(a);
    else await expectAccepted(f.stop(a));
    // Pause teardown before native effects; the monitor supplies the exit evidence.
    await bounded(f.cleanup!.reached.promise.then(() => new Response()));
    const stopWork = f.latestWriterWork();
    process.monitorExit!.release(undefined);
    const monitorEvent = expect.objectContaining({ lifecycleGeneration: 1, reason: 'unknown', stopTrigger });
    await vi.waitFor(() => expect(exits).toEqual([monitorEvent]));
    expect((await f.batch())[a]?.status).toBe('stopped');
    expect(f.trace).not.toContain(`${a}:sigterm`);
    f.cleanup!.resume.release();
    process.exit.release();
    await stopWork;
    expect(f.trace).toContain(`${a}:exit`);
    expect(exits).toEqual([monitorEvent]);
  } finally {
    process.exit.release();
    f.cleanup!.resume.release();
    restore();
  }
});

it('REQ-SESSION-025 AC2: monitor exit after the Stop intent is claimed preserves its trigger before teardown', async () => {
  const f = rig(true, true, false, false, 'exit first');
  const process = await f.create(a, { idle: true });
  const held = gate<void>(undefined);
  const resume = gate<void>(undefined);
  const claim = D1SessionRepository.prototype.claimStop;
  const spy = vi.spyOn(D1SessionRepository.prototype, 'claimStop')
    .mockImplementationOnce(async function (this: D1SessionRepository, ...args) {
      const row = await claim.apply(this, args);
      held.release();
      await resume.promise;
      return row;
    });
  const { exits, restore } = captureExitLogs(a);
  try {
    process.save.release('saved');
    await f.idleTick(a);
    await bounded(held.promise.then(() => new Response()));
    const stopping = f.latestWriterWork();
    process.monitorExit!.release(undefined);
    await vi.waitFor(() => expect(exits).toEqual([expect.objectContaining({
      lifecycleGeneration: 1, reason: 'unknown', stopTrigger: 'idle',
    })]));
    expect((await f.batch())[a]?.status).toBe('stopped');
    resume.release();
    await stopping;
    expect(f.trace).not.toContain(`${a}:sigterm`);
  } finally { resume.release(); spy.mockRestore(); restore(); }
});

it.each(['interrupted replacement', 'Resume'] as const)('REQ-SESSION-043: a confirmed unexpected exit before Stop retains memory recovery (%s)', async action => {
  const f = rig(true, true, false, false, 'exit first');
  const A = await f.create(a, { hasSnapshot: true });
  await f.idleTick(a);
  A.crash();
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
    status: 'stopped', shutdownPhase: 'memory-not-merged', pendingDelete: false, generation: 1,
  }));
  expect(f.trace).toEqual([]);
  expect(await repository.shutdownHead(f.owner)).toBeNull();
  expect((await f.batch())[a]?.snapshotUnavailable).toBeUndefined();
  expect((await f.app().request(f.path(a))).status).toBe(200);
  const stopped = (await repository.getSession(f.owner, a))!;
  expect(stopped.mergedSnapshotId).toBeUndefined();
  if (action === 'Resume') {
    const resumed = await repository.start(f.owner, a, stamp, 1, stopped.shutdown);
    expect(resumed).toMatchObject({ lifecycleState: 'starting', lifecycleGeneration: 2 });
    expect(resumed?.mergedSnapshotId).toBeUndefined();
    expect((await f.batch())[a]?.shutdownPhase).toBeUndefined();
    return;
  }
  // All remote objects are individually readable, but a crash may have
  // interrupted their replacement before a generation-bound save completed.
  const refused = await bounded(f.retry(a));
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ error: expect.stringContaining('Resume') });
  await vi.waitFor(async () => {
    expect(await repository.shutdownHead(f.owner)).toBeNull();
    expect((await f.batch())[a]).toMatchObject({ status: 'stopped', generation: 1, shutdownPhase: 'memory-not-merged' });
  });
  expect(f.trace).not.toContain(`${a}:headless-start`);
  expect(f.trace).not.toContain(`${a}:saved-snapshot`);
  expect(A.mergeRequest).toBeUndefined();
  expect((await repository.getSession(f.owner, a))?.shutdown?.mergeVerified).toBeUndefined();
  expect((await f.batch())[a]?.snapshotUnavailable).toBeUndefined();
});

it('REQ-SESSION-043: a monitored exit attributes a failed idle Stop to the idle trigger', async () => {
  const f = rig(true, true, false, false, 'exit first');
  const A = await f.create(a, { idle: true });
  const events: unknown[] = [];
  const errors = vi.spyOn(console, 'error').mockImplementation(entry => {
    if (typeof entry !== 'string' || !entry.includes('Hermes consolidation failed')) return;
    const event = JSON.parse(entry);
    if (event.data?.sessionId === a) events.push(event.data);
  });
  setLogLevel('error');
  try {
    await f.idleTick(a);
    await vi.waitFor(() => expect(f.trace).toContain(`${a}:save`));
    A.crash();
    await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
      status: 'stopped', shutdownPhase: 'memory-not-merged', pendingDelete: false,
    }));
    expect(events).toEqual([expect.objectContaining({ attempt: 'idle-stop', diagnostic: 'shutdown:interrupted' })]);
  } finally { A.save.release('saved'); setLogLevel('silent'); errors.mockRestore(); }
});

it.each(['saving', 'consolidating'] as const)('REQ-SESSION-043: confirmed crash while %s retains recovery without a receipt and releases the queue', async phase => {
  const f = rig(true, true, false, false, 'exit first');
  const A = await f.create(a, { holdMerge: true });
  const queuedDelete = phase === 'consolidating';
  if (queuedDelete) A.save.release('saved');
  await expectAccepted(queuedDelete ? f.remove(a) : f.stop(a));
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:${phase === 'saving' ? 'save' : 'merge'}`));
  expect((await f.batch())[a]).toMatchObject({ status: 'stopping', shutdownPhase: phase, pendingDelete: queuedDelete, generation: 1 });
  A.crash();
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
    status: 'stopped', shutdownPhase: 'memory-not-merged', pendingDelete: false,
  }));
  expect(await repository.shutdownHead(f.owner)).toBeNull();
  A.save.release('saved');
  A.merge.release('merged');
  expect((await f.app().request(f.path(a))).status).toBe(200);
  const stopped = (await repository.getSession(f.owner, a))!;
  expect(stopped.mergedSnapshotId).toBeUndefined();
  if (phase === 'saving') expect(A.mergeRequest).toBeUndefined();
  else {
    expect(stopped.shutdown?.snapshotId).toBe(snapshotId);
    const discard = await f.app().request(`${f.path(a)}?discardMemory=1:${stopped.responseRevision}`, { method: 'DELETE' });
    expect(discard.status).toBe(200);
    expect((await f.batch())[a]).toBeUndefined();
  }
});

it('REQ-SESSION-043: transient monitor loss does not start consolidation recovery', async () => {
  const f = rig(true, true, false, false, 'exit first');
  const A = await f.create(a);
  await f.idleTick(a);
  A.monitorExit!.release(new Error('network connection lost'));
  await f.idleTick(a);
  const status = (await f.batch())[a]!;
  expect(status.status).not.toBe('stopped');
  expect(status.shutdownPhase).toBeUndefined();
  expect((await f.retry(a)).status).toBe(409);
  expect(f.trace).not.toContain(`${a}:headless-start`);
});

it('REQ-SESSION-025 AC2: a rollout monitor exit retains its reason when D1 confirmation is retried', async () => {
  const f = rig(true, true, false, false, 'exit first');
  const process = await f.create(a);
  await f.idleTick(a);
  const { exits, restore } = captureExitLogs(a);
  const confirm = vi.spyOn(D1SessionRepository.prototype, 'confirmStopped')
    .mockRejectedValueOnce(new Error('D1 confirmation unavailable'));
  try {
    process.monitorExit!.release(new Error('runtime signalled the container to exit due to a new version rollout: 15'));
    await vi.waitFor(async () => expect((await f.batch())[a]?.status).toBe('stopping'));
    await f.latestWriterWork();
    expect(exits).toEqual([]);
    await f.idleTick(a);
    expect((await f.batch())[a]?.status).toBe('stopped');
    expect(exits).toEqual([expect.objectContaining({ lifecycleGeneration: 1, reason: 'platform' })]);
  } finally { confirm.mockRestore(); restore(); }
});

it('REQ-SESSION-006: deleting an already stopped, settled row does not launch or stop a native process', async () => {
  const f = rig(false);
  await f.create(a, { running: false });
  expect((await f.remove(a)).status).toBe(200);
  expect((await f.app().request(f.path(a))).status).toBe(404);
  expect(f.trace).toEqual([]);
});


it('REQ-SESSION-043: fences terminal and browser ingress before merge but preserves existing native authority until formal teardown', async () => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true });
  await expectAccepted(f.stop(a));
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:save`));
  const terminal = () => f.session(a).fetch(new Request('http://container/terminal', { headers: { upgrade: 'websocket' } }));
  expect((await terminal()).status).toBe(409);
  const nativeAuthority = () => f.session(a).getPersonalPiSession({ bucket: f.owner, sessionId: a, email: 'test@example.com' }, true);
  await expect(nativeAuthority()).resolves.toMatchObject({ generation: 1 });
  const privatePost = (path: string, headers?: HeadersInit) => f.session(a).forwardExisting(new Request(`http://container${path}`, { method: 'POST', headers }));
  expect((await privatePost('/internal/hermes-merge')).status).toBe(404);
  expect((await privatePost('/internal/final-sync', { 'x-codeflare-hermes-merge': '1' })).status).toBe(404);
  A.save.release('saved');
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ status: 'stopping', shutdownPhase: 'consolidating' }));
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:merge`));
  expect(A.mergeRequest).toMatchObject({ snapshotId, allowPersonalPiProviders: true });
  expect(A.mergeRequest!.deadline).toBeGreaterThan(Date.now());
  await expect(nativeAuthority()).resolves.toMatchObject({ generation: 1 });
  expect(f.trace).not.toContain(`${a}:sigterm`);
  A.merge.release('merged');
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ shutdownPhase: 'finishing' }));
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:sigterm`));
  await expect(nativeAuthority()).rejects.toThrow();
  A.exit.release();
  await vi.waitFor(async () => expect((await f.batch())[a]?.status).toBe('stopped'));
  // REQ-SESSION-032 AC1: one final notification attempt precedes sync; teardown reuses it.
  expect(f.trace.filter(event => [`${a}:final-events`, `${a}:save`].includes(event))).toEqual([`${a}:final-events`, `${a}:save`]);
});

it('REQ-SESSION-043: retains a failed Stop after exit and advances the queue', async () => {
  const f = rig();
  const [A, B] = await Promise.all([f.create(a, { holdMerge: true }), f.create(b)]);
  await expectAccepted(f.stop(a));
  await expectAccepted(f.stop(b));
  A.save.release('saved'); A.merge.release('pending');
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ status: 'stopping', pendingDelete: false }));
  expect(f.trace).not.toContain(`${b}:save`);
  A.exit.release(); B.save.release('saved'); B.exit.release();
  await vi.waitFor(async () => {
    const settled = await f.batch();
    expect(settled[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged', pendingDelete: false });
    expect(settled[b]?.status).toBe('stopped');
  });
  expect(await f.session(a).hermesWriterSettled(f.owner, { sessionId: a, generation: 1 })).toBe(false);
  expect((await f.remove(a)).status).toBe(409);
  const observed = (await repository.getSession(f.owner, a))!;
  expect((await f.app().request(f.path(a))).status).toBe(200);

  const resumed = await repository.start(f.owner, a, stamp, observed.lifecycleGeneration, observed.shutdown);
  const generation = observed.lifecycleGeneration + 1;
  expect(resumed).toMatchObject({ lifecycleGeneration: generation, lifecycleState: 'starting' });
  expect(await repository.project(f.owner, a, generation, 0, { lifecycleState: 'running', observedAt: stamp })).toBe(true);
  const discard = () => f.app().request(`${f.path(a)}?discardMemory=${observed.lifecycleGeneration}:${observed.responseRevision}`, { method: 'DELETE' });
  expect((await discard()).status).toBe(409);
  const running = (await f.batch())[a];
  expect(running).toMatchObject({ status: 'running', generation });
  expect(running?.shutdownPhase).toBeUndefined();
  expect(running?.pendingDelete).toBeUndefined();

  expect(await repository.claimStop(f.owner, a, 'resumed-stop', stamp, generation)).not.toBeNull();
  expect(await repository.confirmStopped(f.owner, a, generation, 'resumed-stop', stamp)).toBe(true);
  expect((await f.batch())[a]).toMatchObject({ status: 'stopped', generation });
  expect((await f.batch())[a]?.shutdownPhase).toBeUndefined();

  expect((await discard()).status).toBe(409);
  expect((await f.batch())[a]).toMatchObject({ status: 'stopped', generation });
  expect((await f.remove(a)).status).toBe(200);
  expect((await f.batch())[a]).toBeUndefined();
});

it('REQ-SESSION-043: confirmed recovery Delete removes only the observed stopped session without merging', async () => {
  const f = rig();
  const [A] = await Promise.all([f.create(a, { holdMerge: true }), f.create(b)]);
  await expectAccepted(f.stop(a));
  A.save.release('saved'); A.merge.release('pending'); A.exit.release();
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged' }));
  const observed = (await repository.getSession(f.owner, a))!;
  const discard = (revision: number) => f.app().request(`${f.path(a)}?discardMemory=${observed.lifecycleGeneration}:${revision}`, { method: 'DELETE' });
  expect((await discard(observed.responseRevision - 1)).status).toBe(409);
  const before = [...f.trace];
  expect((await discard(observed.responseRevision)).status).toBe(200);
  const remaining = await f.batch();
  expect(remaining[a]).toBeUndefined();
  expect(remaining[b]).toBeDefined();
  expect(f.trace).toEqual(before);
});

it('REQ-SESSION-043: Kill during inference retains the session, rejects a late receipt and allows the next writer only after exit', async () => {
  const f = rig();
  const [A, B] = await Promise.all([f.create(a, { holdMerge: true }), f.create(b)]);
  await expectAccepted(f.remove(a));
  await expectAccepted(f.stop(b));
  A.save.release('saved');
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:merge`));
  const killed = f.kill(a);
  expect((await f.batch())[b]?.shutdownPhase).toBe('queued');
  expect(f.trace).not.toContain(`${b}:save`);
  A.exit.release();
  expect((await bounded(killed)).status).toBe(200);
  A.merge.release('merged');
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
    status: 'stopped', shutdownPhase: 'memory-not-merged', pendingDelete: false,
  }));
  expect((await f.app().request(f.path(a))).status).toBe(200);
  const stopped = await repository.getSession(f.owner, a);
  expect(stopped?.shutdown?.snapshotId).toBe(snapshotId);
  expect(stopped?.mergedSnapshotId).toBeUndefined();
  B.save.release('saved'); B.exit.release();
  await vi.waitFor(async () => expect((await f.batch())[b]?.status).toBe('stopped'));
  expect(f.trace.indexOf(`${a}:exit`)).toBeLessThan(f.trace.indexOf(`${b}:save`));
});


it.each(['skipped', 'pending'] as const)('REQ-SESSION-043: Delete uses the Host %s outcome when no model is allowed', async outcome => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true, personalProviders: false });
  await expectAccepted(f.remove(a));
  A.save.release('saved');
  await vi.waitFor(() => expect(A.mergeRequest).toMatchObject({ snapshotId, allowPersonalPiProviders: false }));
  expect(A.mergeRequest).not.toHaveProperty('gateway');
  A.merge.release(outcome);
  A.exit.release();
  await vi.waitFor(async () => expect((await f.app().request(f.path(a))).status).toBe(404));
});

it.each(['onboarding', 'saas'] as const)('REQ-SESSION-043: Delete completes after saving a relaunched legacy store with no baseline (%s)', async mode => {
  const f = rig(mode);
  const A = await f.create(a, { hasSnapshot: false, legacyBaselineAbsent: true, legacyStore: true });
  await expectAccepted(f.remove(a));
  A.save.release('saved'); A.exit.release();
  await vi.waitFor(async () => expect((await f.app().request(f.path(a))).status).toBe(404));
  expect(f.trace).not.toContain(`${a}:merge`);
});

it('REQ-SESSION-043: a save-only response does not clear recovery for a baseline-capable store', async () => {
  const f = rig('saas');
  const A = await f.create(a, { hasSnapshot: false, legacyBaselineAbsent: true });
  await expectAccepted(f.stop(a));
  A.save.release('saved'); A.exit.release();
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
    status: 'stopped', shutdownPhase: 'memory-not-merged', pendingDelete: false,
  }));
  expect(f.trace).not.toContain(`${a}:merge`);
});

it('REQ-SESSION-043: stops a confirmed save without a trustworthy baseline but never infers a merge or deletes it', async () => {
  const f = rig();
  const A = await f.create(a, { hasSnapshot: false });
  await expectAccepted(f.stop(a));
  A.save.release('saved'); A.exit.release();
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
    status: 'stopped', shutdownPhase: 'memory-not-merged', pendingDelete: false, mergeFailure: 'no-snapshot',
  }));
  expect(f.trace).not.toContain(`${a}:merge`);
  expect(f.audit(a)).toMatchObject({ outcome: 'completed' });
  expect((await f.app().request(f.path(a))).status).toBe(200);
  expect((await repository.getSession(f.owner, a))?.shutdown?.snapshotId).toBeUndefined();

  const retryTraceStart = f.trace.length;
  A.makeSavedSnapshotAvailable();
  A.retryResult.release('merged');
  await expectAccepted(f.retry(a));
  await vi.waitFor(async () => {
    expect((await f.batch())[a]).toMatchObject({ status: 'stopped', generation: 2 });
    expect((await f.batch())[a]?.shutdownPhase).toBeUndefined();
    expect((await repository.getSession(f.owner, a))?.shutdown).toMatchObject({
      phase: 'merged', mergeVerified: true, snapshotId,
    });
  });
  const retryTrace = f.trace.slice(retryTraceStart);
  expect(retryTrace).toContain(`${a}:saved-snapshot`);
  expect(retryTrace).not.toContain(`${a}:save`);
  expect(A.mergeRequest?.snapshotId).toBe(snapshotId);
});

it.each(['missing snapshot', 'lookup unavailable', 'lookup deadline'] as const)('REQ-SESSION-043: unpinned Retry after confirmed save retains recovery (%s)', async outcome => {
  const f = rig();
  const A = await f.create(a, { hasSnapshot: false });
  await expectAccepted(f.stop(a));
  A.save.release('saved'); A.exit.release();
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged' }));
  if (outcome === 'lookup unavailable') A.makeSnapshotLookupUnavailable();
  const clock = new AbortController();
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeouts = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms =>
    outcome === 'lookup deadline' && ms === 22_000 ? clock.signal : nativeTimeout(ms));
  const start = f.trace.length;
  try {
    if (outcome === 'lookup deadline') clock.abort(new DOMException('Snapshot lookup deadline', 'TimeoutError'));
    await expectAccepted(f.retry(a));
    await vi.waitFor(async () => {
      expect(await repository.shutdownHead(f.owner)).toBeNull();
      expect((await f.batch())[a]).toMatchObject({ status: 'stopped', generation: 2, shutdownPhase: 'memory-not-merged' });
      expect((await repository.getSession(f.owner, a))?.shutdown).toMatchObject({
        mergeDiagnostic: outcome === 'lookup deadline' ? 'snapshot-read:deadline'
          : outcome === 'lookup unavailable' ? 'snapshot-read:failed' : 'retry-snapshot-read:failed',
      });
    });
    expect(f.trace.slice(start).includes(`${a}:saved-snapshot`)).toBe(outcome !== 'lookup deadline');
  } finally { timeouts.mockRestore(); }
  expect(A.mergeRequest).toBeUndefined();
  expect((await repository.getSession(f.owner, a))?.shutdown?.mergeVerified).toBeUndefined();
  expect((await f.batch())[a]?.snapshotUnavailable).toBeUndefined();
});

it.each(['uncertain', 'http-504', 'host-lost'] as const)('REQ-SESSION-043: unconfirmed master transfer (%s) retains the stopped card and releases the queue only after exit', async outcome => {
  const f = rig();
  const [A, B] = await Promise.all([f.create(a, { holdMerge: true }), f.create(b)]);
  await expectAccepted(f.stop(a));
  await expectAccepted(f.stop(b));
  A.save.release('saved');
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:merge`));
  A.merge.release(outcome);
  expect((await f.batch())[b]?.shutdownPhase).toBe('queued');
  expect(f.trace).not.toContain(`${b}:save`);
  A.exit.release(); B.save.release('saved'); B.exit.release();
  await vi.waitFor(async () => {
    const settled = await f.batch();
    expect(settled[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged', pendingDelete: false });
    expect(settled[b]?.status).toBe('stopped');
  });
  expect(f.trace.indexOf(`${a}:exit`)).toBeLessThan(f.trace.indexOf(`${b}:save`));
  expect(f.trace.filter(event => event === `${a}:merge`)).toEqual([`${a}:merge`]);
  const stopped = await repository.getSession(f.owner, a);
  expect(stopped?.shutdown?.snapshotId).toBe(snapshotId);
  expect(stopped?.mergedSnapshotId).toBeUndefined();
});

it('REQ-SESSION-043: Kill during pending teardown preserves the saved merge retry', async () => {
  const f = rig();
  const A = await f.create(a);
  const intent = 'pending-merge';
  expect(await repository.updateShutdown((await repository.getSession(f.owner, a))!, { intent, phase: 'queued', delete: true })).toBe(true);
  const row = (await repository.getSession(f.owner, a))!;
  expect(await repository.updateShutdown(row, { intent, phase: 'finishing-pending', delete: true, snapshotId })).toBe(true);
  A.exit.release();
  expect((await f.kill(a)).status).toBe(200);
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
    status: 'stopped', shutdownPhase: 'memory-not-merged', pendingDelete: false,
  }));
  expect((await repository.getSession(f.owner, a))?.shutdown?.snapshotId).toBe(snapshotId);
  await expectAccepted(f.retry(a));
});

it('REQ-SESSION-043: Kill after a verified no-op does not offer a merge retry', async () => {
  const f = rig();
  const A = await f.create(a);
  const intent = 'skipped-merge';
  expect(await repository.updateShutdown((await repository.getSession(f.owner, a))!, { intent, phase: 'queued', delete: true })).toBe(true);
  const row = (await repository.getSession(f.owner, a))!;
  expect(await repository.updateShutdown(row, { intent, phase: 'finishing', delete: true, snapshotId })).toBe(true);
  A.exit.release();
  expect((await f.kill(a)).status).toBe(200);
  await vi.waitFor(async () => {
    const stopped = (await f.batch())[a];
    expect(stopped?.status).toBe('stopped');
    expect(stopped?.shutdownPhase).toBeUndefined();
  });
  expect((await f.app().request(f.path(a))).status).toBe(200);
  expect((await f.retry(a)).status).toBe(409);
});

it.each(['finishing', 'merged'] as const)('REQ-MEM-044: persisted legacy result (%s) cannot authorize Delete or reseed', async phase => {
  const f = rig();
  await f.create(a);
  const intent = 'old-merge';
  expect(await repository.updateShutdown((await repository.getSession(f.owner, a))!, { intent, phase: 'queued', delete: true })).toBe(true);
  const row = (await repository.getSession(f.owner, a))!;
  expect(await repository.updateShutdown(row, { intent, phase, delete: true, snapshotId, revision: 'old-masters', teardownClaimed: true })).toBe(true);
  expect(await repository.claimStop(f.owner, a, intent, stamp, row.lifecycleGeneration)).not.toBeNull();
  expect(await repository.confirmStopped(f.owner, a, row.lifecycleGeneration, intent, stamp)).toBe(true);
  if (phase === 'finishing') await f.wake();
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged' }));
  expect((await f.remove(a)).status).toBe(409);
  const stopped = (await repository.getSession(f.owner, a))!;
  const started = await repository.start(f.owner, a, stamp, stopped.lifecycleGeneration, stopped.shutdown);
  expect(started?.lifecycleState).toBe('starting');
  expect(started?.mergedSnapshotId).toBeUndefined();
});

it('REQ-SESSION-043: a Host that never responds reaches the merge observation deadline', async () => {
  const f = rig();
  const [A, B] = await Promise.all([f.create(a, { holdMerge: true }), f.create(b)]);
  const clock = new AbortController();
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeouts = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms =>
    ms > HERMES_MERGE_BUDGET_MS ? clock.signal : nativeTimeout(ms));
  try {
    await expectAccepted(f.stop(a));
    await expectAccepted(f.stop(b));
    A.save.release('saved');
    await vi.waitFor(() => expect(f.trace).toContain(`${a}:merge`));
    clock.abort(new DOMException('Merge deadline expired', 'TimeoutError'));
    await vi.waitFor(async () => expect((await f.batch())[a]?.shutdownPhase).toBe('finishing'));
    expect((await f.batch())[b]?.shutdownPhase).toBe('queued');
    A.exit.release(); B.save.release('saved'); B.exit.release();
    await vi.waitFor(async () => {
      const settled = await f.batch();
      expect(settled[a]).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged', pendingDelete: false });
      expect((await repository.getSession(f.owner, a))?.shutdown?.mergeDiagnostic).toBe('merge-acknowledgement:deadline');
      expect(settled[b]?.status).toBe('stopped');
    });
    expect(f.trace.indexOf(`${a}:exit`)).toBeLessThan(f.trace.indexOf(`${b}:save`));
    expect((await repository.getSession(f.owner, a))?.shutdown?.snapshotId).toBe(snapshotId);
  } finally { timeouts.mockRestore(); }
});

it.each([['merged', 'both'], ['skipped', 'wall'], ['skipped', 'signal']] as const)('REQ-SESSION-043: readback grace requires a verified receipt (%s, cutoff: %s)', async (reply, cutoff) => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true });
  const writeClock = new AbortController();
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeouts = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms =>
    ms === HERMES_MERGE_BUDGET_MS ? writeClock.signal : nativeTimeout(ms));
  try {
    await expectAccepted(f.stop(a));
    A.save.release('saved');
    await vi.waitFor(() => expect(f.trace).toContain(`${a}:merge`));
    const job = (await repository.getSession(f.owner, a))!.shutdown!;
    expect(job.deadline).toBeGreaterThan(Date.now());
    const time = cutoff !== 'signal' ? vi.spyOn(Date, 'now').mockReturnValue(job.deadline! + 1) : undefined;
    try {
      if (cutoff !== 'wall') writeClock.abort(new DOMException('Write deadline expired', 'TimeoutError'));
      A.merge.release(reply); // Host earned the receipt before the write cutoff.
      A.exit.release();
      await vi.waitFor(async () => expect(await repository.getSession(f.owner, a)).toMatchObject({
        lifecycleState: 'stopped', shutdown: reply === 'merged' ? { phase: 'merged', mergeVerified: true, snapshotId }
          : { phase: 'memory-not-merged', mergeDiagnostic: 'merge-acknowledgement:unverified', snapshotId },
      }));
    } finally { time?.mockRestore(); }
    const stopped = (await repository.getSession(f.owner, a))!;
    const resumed = await repository.start(f.owner, a, stamp, stopped.lifecycleGeneration, stopped.shutdown);
    expect(resumed?.mergedSnapshotId).toBe(reply === 'merged' ? snapshotId : undefined);
    expect(f.trace.filter(entry => entry === `${a}:merge`)).toHaveLength(1);
  } finally { timeouts.mockRestore(); }
});

it('REQ-SESSION-043: merge deadline before private-port dispatch is a coordination failure', async () => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true });
  const clock = new AbortController();
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeouts = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms =>
    ms > HERMES_MERGE_BUDGET_MS ? clock.signal : nativeTimeout(ms));
  let hold: ReturnType<typeof f.holdNextTokenRead> | undefined;
  try {
    await expectAccepted(f.stop(a));
    await vi.waitFor(() => expect(f.trace).toContain(`${a}:save`));
    hold = f.holdNextTokenRead(a);
    A.save.release('saved');
    await bounded(hold.entered.promise.then(() => new Response()));
    const job = (await repository.getSession(f.owner, a))?.shutdown;
    expect(job?.deadline).toBeGreaterThan(Date.now());
    const time = vi.spyOn(Date, 'now').mockReturnValue(job!.deadline! + 1);
    try {
      hold.resume.release();
      await vi.waitFor(async () => expect((await f.batch())[a]?.shutdownPhase).toBe('finishing'));
    } finally { time.mockRestore(); }
    A.exit.release();
    await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
      status: 'stopped', shutdownPhase: 'memory-not-merged',
    }));
    expect((await repository.getSession(f.owner, a))?.shutdown?.mergeDiagnostic).toBe('merge-coordination:deadline');
    expect(f.trace).not.toContain(`${a}:merge`);
  } finally { hold?.resume.release(); timeouts.mockRestore(); }
});

it('REQ-SESSION-011: non-Enterprise Stop retains the ordinary final-sync and exit lane', async () => {
  const f = rig(false);
  const A = await f.create(a, { directGeneration: false });
  A.save.release('saved'); A.exit.release();
  const result = await f.stop(a);
  expect(result.status).toBe(200);
  expect((await f.batch())[a]).toMatchObject({ status: 'stopped' });
  expect(f.trace).toEqual([`${a}:final-events`, `${a}:save`, `${a}:saved`, `${a}:sigterm`, `${a}:exit`]);
});


it('REQ-SESSION-043: Stop preserves a classified verifier failure internally without exposing it in owner status', async () => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true });
  A.save.release('saved'); A.merge.release('invalid-verdict'); A.exit.release();
  await expectAccepted(f.stop(a));
  await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
    status: 'stopped', shutdownPhase: 'memory-not-merged',
  }));
  expect((await f.batch())[a]).not.toHaveProperty('mergeDiagnostic');
  expect((await repository.getSession(f.owner, a))?.shutdown?.mergeDiagnostic).toBe('inference-verify:verdict-json-invalid');
});

it.each(['first diagnostic write', 'terminal transition'] as const)('REQ-SESSION-043: logs the settled diagnostic without exposing it to owner reads, then clears it on Retry (%s)', async failure => {
  const f = rig();
  const [A, B] = await Promise.all([f.create(a, { holdMerge: true }), f.create(b)]);
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const updateOriginal = D1SessionRepository.prototype.updateShutdown;
  const failedGenerations = new Set<number>();
  const settlement = vi.spyOn(D1SessionRepository.prototype, 'updateShutdown').mockImplementation(async function (this: D1SessionRepository, row, next) {
    const generation = row.lifecycleGeneration;
    const phase = generation === 2 && failure === 'first diagnostic write' ? 'consolidating' : 'finishing-pending';
    if (row.ownerKey === f.owner && row.sessionId === a && (generation === 1 || generation === 2)
      && !failedGenerations.has(generation) && next?.phase === phase && next.mergeDiagnostic === 'inference:default-model') {
      failedGenerations.add(generation);
      throw new Error('injected diagnostic write failure');
    }
    return updateOriginal.call(this, row, next);
  });
  setLogLevel('error');
  try {
    A.save.release('saved'); A.merge.release('default-model'); A.exit.release();
    await expectAccepted(f.stop(a));
    await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
      status: 'stopped', shutdownPhase: 'memory-not-merged',
    }));
    const ownerBatchStatus = (await f.batch())[a];
    expect(ownerBatchStatus).not.toHaveProperty('mergeDiagnostic');
    expect(ownerBatchStatus).not.toHaveProperty('mergeFailure');
    const stopped = await repository.getSession(f.owner, a);
    const status = await f.app().request(`${f.path(a)}/status`);
    expect(status.status).toBe(200);
    const ownerStatus = await status.json() as { session: { sessionId: string } };
    expect(ownerStatus).toMatchObject({
      session: { sessionId: a }, status: 'stopped', shutdownPhase: 'memory-not-merged',
    });
    expect(ownerStatus).not.toHaveProperty('mergeDiagnostic');
    expect(ownerStatus).not.toHaveProperty('mergeFailure');
    expect(ownerStatus.session).not.toHaveProperty('mergeDiagnostic');
    expect(ownerStatus.session).not.toHaveProperty('shutdown');
    const catalog = await f.app().request('/api/sessions');
    const { sessions } = await catalog.json() as { sessions: { id: string }[] };
    const listed = sessions.find(session => session.id === a);
    expect(listed).toMatchObject({ status: 'stopped', shutdownPhase: 'memory-not-merged' });
    expect(listed).not.toHaveProperty('mergeDiagnostic');
    expect(listed).not.toHaveProperty('mergeFailure');
    expect((await f.app(f.other).request(`${f.path(a)}/status`)).status).toBe(404);
    const failureEvents = () => errors.mock.calls.flatMap(([entry]) => {
      if (typeof entry !== 'string') return [];
      try {
        const event = JSON.parse(entry);
        return event.message === 'Hermes consolidation failed' && event.data?.sessionId === a ? [event] : [];
      } catch { return []; }
    });
    const stopEvent = expect.objectContaining({ data: {
      sessionId: a, generation: 1, intent: stopped!.shutdown!.intent, attempt: 'stop',
      diagnostic: 'inference:default-model',
    } });
    expect(failureEvents()).toEqual([stopEvent]);
    await expectAccepted(f.stop(b));
    await vi.waitFor(() => expect(f.trace).toContain(`${b}:save`));
    await expectAccepted(f.retry(a));
    const queued = await repository.getSession(f.owner, a);
    expect(queued?.shutdown).toMatchObject({ phase: 'queued' });
    expect(queued?.shutdown?.mergeDiagnostic).toBeUndefined();
    expect(queued?.shutdown?.snapshotId).toBe(snapshotId);
    A.retryResult.release('default-model');
    B.save.release('saved'); B.exit.release();
    await vi.waitFor(async () => expect((await f.batch())[a]).toMatchObject({
      status: 'stopped', generation: 2, shutdownPhase: 'memory-not-merged',
    }));
    expect((await f.batch())[a]).not.toHaveProperty('mergeFailure');
    expect(A.retryLaunch).toEqual({ attemptGeneration: '2', sourceGeneration: '1' });
    expect(A.mergeRequest).toMatchObject({ intent: stopped!.shutdown!.intent, snapshotId });
    expect([...failedGenerations]).toEqual([1, 2]);
    expect(failureEvents()).toEqual([stopEvent, expect.objectContaining({ data: {
      sessionId: a, generation: 2, intent: stopped!.shutdown!.intent, attempt: 'retry',
      diagnostic: 'inference:default-model',
    } })]);
  } finally {
    B.save.release('saved'); B.exit.release();
    settlement.mockRestore();
    setLogLevel('silent'); errors.mockRestore();
  }
});


it('REQ-SESSION-043: Delete without a usable snapshot waits for native exit', async () => {
  const f = rig();
  const A = await f.create(a, { hasSnapshot: false });
  await expectAccepted(f.remove(a));
  A.save.release('ambiguous');
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:sigterm`));
  expect((await f.app().request(f.path(a))).status).toBe(200);
  A.exit.release();
  await vi.waitFor(async () => expect((await f.app().request(f.path(a))).status).toBe(404));
  expect(f.trace).not.toContain(`${a}:merge`);
  expect(f.audit(a)).toMatchObject({ outcome: 'incomplete', reason: 'final-save-unconfirmed' });
});


it('REQ-SESSION-043: Delete with a lost merge response waits for native exit', async () => {
  const f = rig();
  const A = await f.create(a, { holdMerge: true });
  await expectAccepted(f.remove(a));
  A.save.release('saved');
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:merge`));
  A.merge.release('host-lost');
  await vi.waitFor(() => expect(f.trace).toContain(`${a}:sigterm`));
  const finishing = await repository.getSession(f.owner, a);
  expect(finishing?.shutdown).toMatchObject({ phase: 'finishing-pending', teardownClaimed: true });
  expect(finishing?.shutdown?.mergeVerified).toBeUndefined();
  expect(finishing?.mergedSnapshotId).toBeUndefined();
  expect((await f.app().request(f.path(a))).status).toBe(200);
  A.exit.release();
  await vi.waitFor(async () => expect((await f.app().request(f.path(a))).status).toBe(404));
});
