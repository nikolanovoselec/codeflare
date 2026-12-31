import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMockKV } from '../helpers/mock-kv';
import { createMockSessionD1 } from '../helpers/mock-session-d1';
import { D1SessionRepository } from '../../lib/session-repository';
import { onStart, type LifecycleHost } from '../../container/container-lifecycle';
import { FINAL_SYNC_AUDIT_KEY } from '../../container/container-metrics';
import { buildEnvVars } from '../../container/container-env';

// Shared, hoisted call-order log so the mocked base Container can record when
// super.startAndWaitForPorts() runs relative to interceptOutboundHttps() — used
// by the REQ-ENTERPRISE-004 pre-start interception-ordering test below.
const { callOrder } = vi.hoisted(() => ({ callOrder: [] as string[] }));

/**
 * Container DO class tests.
 *
 * The container class (src/container/index.ts) extends Cloudflare's Container<Env>
 * base class. Idle detection is owned by collectMetrics (polls /activity every 60s
 * and explicitly calls stop('SIGTERM') when idleMs > idleTimeoutPref). The SDK's
 * sleepAfter field is pinned to '24h' and plays no role in idle decisions.
 *
 * What we CAN test in isolation:
 * - Constructor initialization (bucketName loading, envVars population)
 * - Internal route dispatch table structure
 * - onStart/onStop lifecycle (KV timestamp updates)
 * - destroy() cleanup
 * - idleTimeoutPref persistence and loading
 *
 * What we CANNOT test without full Container runtime:
 * - setBucketName persistence (calls ctx.storage.put)
 * - The full fetch override (calls super.fetch for non-internal routes)
 */

// Mock dependencies before importing the container class
vi.mock('../../lib/r2-config', () => ({
  getR2Config: vi.fn().mockResolvedValue({ accountId: 'test-account', endpoint: 'https://r2.test' }),
}));

vi.mock('../../lib/logger', () => ({
  createLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn().mockReturnThis(),
  })),
}));

// Mock the @cloudflare/containers module
vi.mock('@cloudflare/containers', () => ({
  Container: class MockContainer {
    ctx: any;
    env: any;
    envVars?: Record<string, string>;
    defaultPort?: number;
    sleepAfter?: string;

    constructor(ctx: any, env: any) {
      this.ctx = ctx;
      this.env = env;
    }

    async fetch(_request: Request): Promise<Response> {
      return new Response('base fetch', { status: 200 });
    }

    async destroy(): Promise<void> {}
    async getState(): Promise<{ status: string }> {
      return { status: 'running' };
    }
    async getActivityInfo(): Promise<any> {
      return null;
    }
    async schedule(_seconds: number, _method: string): Promise<void> {}
    deleteSchedules(_method: string): void {}
    renewActivityTimeout(): void {}
    async stop(_signal: string): Promise<void> {}
    onStart(): void {}
    onStop(): void {}
    onError(_error: unknown): void {}
    onActivityExpired(): void {}
    async startAndWaitForPorts(..._args: any[]): Promise<void> {
      callOrder.push('super.startAndWaitForPorts');
    }
  },
}));

// Now import the container class after mocks are set up
import { container as ContainerClass, validateBucketNameInput } from '../../container/index';
import { dispatchInternalRoute } from '../../container/container-router';
import type { ContainerHost } from '../../container/container-config';

// Test configuration-handler behavior after independent Start admission.
function invokeConfigurationHandler(instance: ContainerClass, request: Request): Promise<Response> {
  return dispatchInternalRoute(instance as unknown as ContainerHost, request)!;
}

// REQ-SESSION-019: Final-sync drain endpoint authentication
// REQ-ENTERPRISE-017: AI Gateway Configured in the Setup Wizard
// REQ-ENTERPRISE-023: Strict Gateway Egress Controller Transport
// REQ-OPS-010: Graceful container shutdown preserves data
// REQ-OPS-016: sleepAfter preference persistence and lifecycle
// REQ-SESSION-006: User can stop, restart, and delete sessions
// REQ-SESSION-008: Container restart preserves R2 bucket

describe('container DO class / REQ-SESSION-002 (one container per session) / REQ-SESSION-019', () => {
  let mockStorage: {
    get: ReturnType<typeof vi.fn<(key: string) => Promise<unknown>>>;
    put: ReturnType<typeof vi.fn<(key: string, value: unknown) => Promise<void>>>;
    delete: ReturnType<typeof vi.fn>;
    deleteAll: ReturnType<typeof vi.fn>;
    setAlarm: ReturnType<typeof vi.fn>;
    deleteAlarm: ReturnType<typeof vi.fn>;
    transaction: ReturnType<typeof vi.fn>;
  };
  let mockTcpPortFetch: ReturnType<typeof vi.fn>;
  let mockContainerRuntime: {
    running: boolean;
    getTcpPort: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    destroy: ReturnType<typeof vi.fn>;
    monitor: ReturnType<typeof vi.fn>;
    signal: ReturnType<typeof vi.fn>;
  };
  let mockCtx: {
    storage: typeof mockStorage;
    id: { toString: () => string };
    blockConcurrencyWhile: ReturnType<typeof vi.fn>;
    container: typeof mockContainerRuntime;
  };
  let mockEnv: any;
  let sessionKV: ReturnType<typeof createMockKV>;

  beforeEach(() => {
    sessionKV = createMockKV();
    sessionKV._set('session:test-bucket:sess123', {
      id: 'sess123', userId: 'test-bucket', name: 'Test', status: 'starting',
      createdAt: '2027-01-01T00:00:00.000Z', lastAccessedAt: '2027-01-01T00:00:00.000Z',
    });
    mockStorage = {
      get: vi.fn<(key: string) => Promise<unknown>>().mockResolvedValue(null),
      put: vi.fn<(key: string, value: unknown) => Promise<void>>().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
      deleteAll: vi.fn().mockResolvedValue(undefined),
      setAlarm: vi.fn().mockResolvedValue(undefined),
      deleteAlarm: vi.fn().mockResolvedValue(undefined),
      transaction: vi.fn(async (work: (tx: {
        get: (key: string) => Promise<unknown>; put: typeof mockStorage.put; delete: typeof mockStorage.delete;
      }) => Promise<unknown>) => await work({
        get: async key => (await mockStorage.get(key)) ?? undefined,
        put: mockStorage.put, delete: mockStorage.delete,
      })),
    };
    mockTcpPortFetch = vi.fn();
    mockContainerRuntime = {
      running: true,
      getTcpPort: vi.fn().mockReturnValue({ fetch: mockTcpPortFetch }),
      start: vi.fn(),
      destroy: vi.fn(),
      monitor: vi.fn(),
      signal: vi.fn(),
    };
    mockCtx = {
      storage: mockStorage,
      id: { toString: () => 'test-do-id-hex' },
      blockConcurrencyWhile: vi.fn(async (fn: () => Promise<void>) => fn()),
      container: mockContainerRuntime,
    };
    mockEnv = {
      R2_ACCOUNT_ID: 'test-account',
      R2_ENDPOINT: 'https://r2.test',
      R2_ACCESS_KEY_ID: 'test-key',
      R2_SECRET_ACCESS_KEY: 'test-secret',
      KV: sessionKV,
      USAGE_DB: createMockSessionD1(sessionKV),
    };
  });

  describe('onStart lifecycle', () => {
    it('onStart never projects lifecycle timestamps to session KV', async () => {
      const mockKvPut = vi.fn().mockResolvedValue(undefined);
      mockEnv.KV = { get: vi.fn(), put: mockKvPut };
      mockStorage.get.mockImplementation(async (key: string) => key === 'bucketName' ? 'test-bucket' : key === '_sessionId' ? 'sess123' : null);
      const instance = new ContainerClass(mockCtx as any, mockEnv);
      (instance as any)._bucketName = 'test-bucket';
      (instance as any)._sessionId = 'sess123';
      await onStart(instance as unknown as LifecycleHost, { ownerKey: 'test-bucket', sessionId: 'sess123', generation: 0 });
      expect(mockKvPut).not.toHaveBeenCalled();
    });

    it('uses D1 only when a reconstructed session identity is available', async () => {
      mockStorage.get.mockImplementation(async (key: string) => key === 'bucketName' ? 'test-bucket' : key === '_sessionId' ? 'sess123' : null);
      const instance = new ContainerClass(mockCtx as any, mockEnv);
      (instance as any)._bucketName = 'test-bucket';
      (instance as any)._sessionId = 'sess123';
      await onStart(instance as unknown as LifecycleHost, { ownerKey: 'test-bucket', sessionId: 'sess123', generation: 0 });
      expect(mockCtx.storage.put).toHaveBeenCalledWith('lifecycleGeneration', 0);
    });

    // REQ-SESSION-018 AC5: a fresh start clears any stale deliberate-stop marker
    // a prior destroy() left in storage, so a later transient false-stopped on
    // this run can self-heal instead of being mistaken for a deliberate stop.
    it('onStart clears the persisted shutdown marker', async () => {
      mockStorage.get.mockImplementation(async (key: string) => {
        if (key === 'bucketName') return 'test-bucket';
        if (key === '_sessionId') return 'sess123';
        return null;
      });

      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => {
        expect(mockStorage.get).toHaveBeenCalledWith('bucketName');
      });

      (instance as any)._bucketName = 'test-bucket';
      (instance as any)._sessionId = 'sess123';
      await onStart(instance as unknown as LifecycleHost, { ownerKey: 'test-bucket', sessionId: 'sess123', generation: 0 });

      expect(mockStorage.delete).toHaveBeenCalledWith('shutdownRequested');
    });

    it('onStart re-populates envVars from stored bucketName', async () => {
      mockStorage.get.mockImplementation(async (key: string) => {
        if (key === 'bucketName') return 'test-bucket';
        return null;
      });

      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => {
        expect(mockStorage.get).toHaveBeenCalledWith('bucketName');
      });

      await expect(instance.onStart()).rejects.toThrow('Session identity unavailable');
      expect(instance.envVars).toBeDefined();
      expect(instance.envVars?.R2_BUCKET_NAME).toBe('test-bucket');
    });

    it('onStart without bucketName does not update KV', async () => {
      const mockKvPut = vi.fn().mockResolvedValue(undefined);
      mockEnv.KV = { get: vi.fn(), put: mockKvPut };

      mockStorage.get.mockImplementation(async () => null);

      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => {
        expect(mockCtx.blockConcurrencyWhile).toHaveBeenCalled();
      });

      await expect(instance.onStart()).rejects.toThrow('Session identity unavailable');
      expect(mockKvPut).not.toHaveBeenCalled();
    });
  });

  describe('onStop lifecycle', () => {
    it('onStop never projects lifecycle state to session KV', async () => {
      const mockKvPut = vi.fn().mockResolvedValue(undefined);
      mockEnv.KV = { get: vi.fn(), put: mockKvPut };
      const instance = new ContainerClass(mockCtx as any, mockEnv);
      instance.onStop();
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(mockKvPut).not.toHaveBeenCalled();
    });

    // REQ-SESSION-018 AC3: onError defers the stopped decision to the
    // collectMetrics confirmation window instead of writing stopped on a single
    // not-running reading. The SDK calls onError for transient errors too
    // (deploy-roll, monitor blip) where the container is actually alive; an
    // immediate stopped write there sticks (the metrics loop refuses to correct
    // it) and the session hangs falsely-stopped. So onError opens the window and
    // re-arms a collectMetrics tick rather than writing stopped itself.
    it('onError opens the not-running confirmation window and re-arms instead of writing stopped', async () => {
      const mockKvPut = vi.fn().mockResolvedValue(undefined);
      const mockKvGet = vi.fn().mockResolvedValue({
        id: 'sess123',
        status: 'running',
        name: 'Test',
      });
      mockEnv.KV = { get: mockKvGet, put: mockKvPut };

      const records = new Map<string, unknown>([
        ['bucketName', 'test-bucket'], ['_sessionId', 'sess123'],
        ['lifecycleGeneration', 0], ['observationSequence', -1],
      ]);
      mockStorage.get.mockImplementation(async key => records.get(key));
      mockStorage.put.mockImplementation(async (key: string, value: unknown) => { records.set(key, value); });
      mockStorage.delete.mockImplementation(async (key: string) => { records.delete(key); });

      // Container reads not-running when the error fires.
      mockContainerRuntime.running = false;

      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => {
        expect(mockStorage.get).toHaveBeenCalledWith('bucketName');
      });
      const scheduleSpy = vi.spyOn(instance, 'schedule' as any);

      await instance.onError(new Error('Container error'));

      await new Promise(resolve => setTimeout(resolve, 50));
      // No immediate stopped write to KV: the window owns that decision now.
      expect(mockKvPut).not.toHaveBeenCalled();
      // Confirmation window opened in DO storage.
      expect(mockStorage.put).toHaveBeenCalledWith('metricsNotRunningSince', expect.any(Number));
      // A collectMetrics tick is re-armed so the window gets evaluated.
      expect(scheduleSpy).toHaveBeenCalledWith(60, 'collectMetrics', {
        ownerKey: 'test-bucket', sessionId: 'sess123', generation: 0,
      });
    });

    it('onError does NOT write stopped while the container is still running (startup error guard)', async () => {
      // A transient error during startup can fire onError while the container
      // is still coming up. The !running guard must keep a live session from
      // being flipped to 'stopped'; collectMetrics is the 60s catch-all.
      const mockKvPut = vi.fn().mockResolvedValue(undefined);
      const mockKvGet = vi.fn().mockResolvedValue({
        id: 'sess123',
        status: 'running',
        name: 'Test',
      });
      mockEnv.KV = { get: mockKvGet, put: mockKvPut };

      mockStorage.get.mockImplementation(async (key: string) => {
        if (key === 'bucketName') return 'test-bucket';
        if (key === '_sessionId') return 'sess123';
        return null;
      });

      // Container is still running when the error fires.
      mockContainerRuntime.running = true;

      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => {
        expect(mockStorage.get).toHaveBeenCalledWith('bucketName');
      });

      await instance.onError(new Error('Transient startup error'));

      await new Promise(resolve => setTimeout(resolve, 50));
      expect(mockKvPut).not.toHaveBeenCalled();
    });

    // CF-044
    // Remaining onError branch: container NOT running but the identifiers were
    // already cleared by a prior destroy(). Post-REQ-SESSION-018-AC3, onError no
    // longer writes stopped itself - it opens the confirmation window and re-arms
    // collectMetrics, which re-reads sessionId/bucketName and (with both absent)
    // bails as a zombie DO without a KV write. Either way, onError must not
    // resurrect the destroyed KV record.
    // REQ-SESSION-009: a post-destroy path must not resurrect the session.
    it('onError after destroy does NOT write to KV when identifiers are cleared (resurrection guard)', async () => {
      const mockKvPut = vi.fn().mockResolvedValue(undefined);
      const mockKvGet = vi.fn().mockResolvedValue({
        id: 'sess123',
        status: 'running',
        name: 'Test',
      });
      mockEnv.KV = { get: mockKvGet, put: mockKvPut };

      // Identifiers already gone (post-destroy): storage returns null for both
      // bucketName and _sessionId, and _bucketName on the instance is null.
      mockStorage.get.mockImplementation(async () => null);

      // An SDK not-running observation after destroy must not assert exit or
      // recreate a session whose identifiers were already cleared.
      mockContainerRuntime.running = false;

      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => {
        expect(mockCtx.blockConcurrencyWhile).toHaveBeenCalled();
      });

      await instance.onError(new Error('Unexpected exit after destroy'));

      await new Promise(resolve => setTimeout(resolve, 50));
      // No identifiers or verified process monitor exit -> no lifecycle write.
      expect(mockKvPut).not.toHaveBeenCalled();
    });

    it('onStop does NOT set tombstone', async () => {
      mockStorage.get.mockImplementation(async (key: string) => {
        if (key === 'bucketName') return 'test-bucket';
        return null;
      });

      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => {
        expect(mockStorage.get).toHaveBeenCalledWith('bucketName');
      });

      mockStorage.put.mockClear();
      instance.onStop();

      await new Promise(resolve => setTimeout(resolve, 50));
      expect(mockStorage.put).not.toHaveBeenCalledWith('_destroyed', true);
    });

    it('onStop does NOT delete alarm', async () => {
      mockStorage.get.mockImplementation(async (key: string) => {
        if (key === 'bucketName') return 'test-bucket';
        return null;
      });

      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => {
        expect(mockStorage.get).toHaveBeenCalledWith('bucketName');
      });

      mockStorage.deleteAlarm.mockClear();
      instance.onStop();

      await new Promise(resolve => setTimeout(resolve, 50));
      expect(mockStorage.deleteAlarm).not.toHaveBeenCalled();
    });
  });

  describe('constructor without tombstones', () => {
    it('constructor does NOT check _destroyed flag', async () => {
      mockStorage.get.mockImplementation(async (key: string) => {
        if (key === 'bucketName') return 'test-bucket';
        return null;
      });

      new ContainerClass(mockCtx as any, mockEnv);

      await vi.waitFor(() => {
        expect(mockCtx.blockConcurrencyWhile).toHaveBeenCalled();
      });

      const getCallArgs = mockStorage.get.mock.calls.map((c: unknown[]) => c[0]);
      expect(getCallArgs).not.toContain('_destroyed');
    });

    it('constructor loads bucketName and calls updateEnvVars', async () => {
      mockStorage.get.mockImplementation(async (key: string) => {
        if (key === 'bucketName') return 'test-bucket';
        return null;
      });

      const instance = new ContainerClass(mockCtx as any, mockEnv);

      await vi.waitFor(() => {
        expect(instance.envVars).toBeDefined();
        expect(instance.envVars?.R2_BUCKET_NAME).toBe('test-bucket');
      });
    });
  });

  describe('idleTimeoutPref', () => {
    // Naming boundary clarified:
    //   - In-memory field holding the user preference: idleTimeoutPref (new)
    //   - SDK.sleepAfter: pinned to '24h', no role in idle decisions
    //   - setBucketName wire-protocol field: sleepAfter (unchanged, backwards compat)
    //   - DO storage key:                    sleepAfter (unchanged, backwards compat)
    // The wire + storage names are intentionally preserved so existing clients
    // and persisted DOs keep working across the refactor.

    it('defaults to 12h when not in storage (fail-safe per REQ-OPS-006 AC8)', () => {
      const instance = new ContainerClass(mockCtx as any, mockEnv);
      expect(instance.idleTimeoutPref).toBe('12h');
    });

    it.each(['1h', '8h', '12h'])('loads %s from DO storage on construction (storage key: sleepAfter)', async duration => {
      mockStorage.get.mockImplementation(async (key: string) => {
        if (key === 'sleepAfter') return duration;
        return null;
      });

      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => {
        expect(instance.idleTimeoutPref).toBe(duration);
      });
    });

    it('rejects invalid values from storage and falls back to fail-safe 12h default', async () => {
      mockStorage.get.mockImplementation(async (key: string) => {
        if (key === 'sleepAfter') return 'invalid';
        return null;
      });

      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => {
        expect(mockCtx.blockConcurrencyWhile).toHaveBeenCalled();
      });
      expect(instance.idleTimeoutPref).toBe('12h');
    });

    it('persists to DO storage on initial setBucketName', async () => {
      const instance = new ContainerClass(mockCtx as any, mockEnv);

      const request = new Request('http://container/_internal/setBucketName', {
        method: 'POST',
        body: JSON.stringify({ bucketName: 'test-bucket', sleepAfter: '1h' }),
        headers: { 'Content-Type': 'application/json' },
      });

      const response = await invokeConfigurationHandler(instance, request);
      expect(response.status).toBe(200);
      expect(mockStorage.put).toHaveBeenCalledWith('sleepAfter', '1h');
      expect(instance.idleTimeoutPref).toBe('1h');
    });

    it('persists to DO storage on restart (409 path)', async () => {
      mockStorage.get.mockImplementation(async (key: string) => {
        if (key === 'bucketName') return 'existing-bucket';
        return null;
      });

      const instance = new ContainerClass(mockCtx as any, mockEnv);

      const request = new Request('http://container/_internal/setBucketName', {
        method: 'POST',
        body: JSON.stringify({ bucketName: 'existing-bucket', sleepAfter: '2h' }),
        headers: { 'Content-Type': 'application/json' },
      });

      const response = await invokeConfigurationHandler(instance, request);
      expect(response.status).toBe(409);
      expect(mockStorage.put).toHaveBeenCalledWith('sleepAfter', '2h');
      expect(instance.idleTimeoutPref).toBe('2h');
    });

    it('REQ-SESSION-008 AC5: strict graph survives a wake and clears on the next disabled start', async () => {
      const durable = new Map<string, unknown>();
      (mockCtx as any).waitUntil = vi.fn();
      mockStorage.get.mockImplementation(async key => durable.get(key) ?? null);
      mockStorage.put.mockImplementation(async (key, value) => { durable.set(key, value); });
      const load = async () => {
        const instance = new ContainerClass(mockCtx as any, mockEnv);
        await mockCtx.blockConcurrencyWhile.mock.results.at(-1)!.value;
        return instance;
      };
      const configure = (instance: ContainerClass, strictGraphValidation: unknown) => invokeConfigurationHandler(instance,
        new Request('http://container/_internal/setBucketName', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bucketName: 'test-bucket', strictGraphValidation }),
        }));
      const first = await load();
      expect((await configure(first, 'true')).status).toBe(400);
      expect((await configure(first, true)).status).toBe(200);
      expect(first.envVars?.CODEFLARE_STRICT_GRAPH_VALIDATION).toBe('true');
      const restored = await load();
      expect(restored.envVars?.CODEFLARE_STRICT_GRAPH_VALIDATION).toBe('true');
      await configure(restored, false);
      expect(restored.envVars).not.toHaveProperty('CODEFLARE_STRICT_GRAPH_VALIDATION');
      expect((await load()).envVars).not.toHaveProperty('CODEFLARE_STRICT_GRAPH_VALIDATION');
    });

    it('REQ-SESSION-008 AC5: same-container restart applies idle timeout, fast-start, and session mode together', async () => {
      const durable = new Map<string, unknown>([['bucketName', 'existing-bucket'], ['sleepAfter', '1h'], ['fastStartEnabled', true]]);
      mockStorage.get.mockImplementation(async key => durable.get(key) ?? null);
      mockStorage.put.mockImplementation(async (key, value) => { durable.set(key, value); });
      (mockCtx as any).waitUntil = vi.fn();
      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => expect(instance.envVars?.R2_BUCKET_NAME).toBe('existing-bucket'));
      expect(instance.envVars?.FAST_CLI_START).toBe('true');
      expect(instance.envVars?.SESSION_MODE).toBe('default');

      const response = await invokeConfigurationHandler(instance, new Request('http://container/_internal/setBucketName', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bucketName: 'existing-bucket', sleepAfter: '2h', fastStartEnabled: false, sessionMode: 'advanced' }),
      }));

      expect(response.status).toBe(409);
      expect(instance.idleTimeoutPref).toBe('2h');
      expect(durable.get('sleepAfter')).toBe('2h');
      expect(durable.get('fastStartEnabled')).toBe(false);
      expect(instance.envVars?.FAST_CLI_START).toBe('false');
      expect(instance.envVars?.SESSION_MODE).toBe('advanced');
      expect(instance.envVars?.R2_BUCKET_NAME).toBe('existing-bucket');
    });

    it('warm restart ignores obsolete provider fields and retains current authority', async () => {
      mockStorage.get.mockImplementation(async key => key === 'bucketName' ? 'existing-bucket' : null);
      (mockCtx as any).waitUntil = vi.fn();
      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => expect(instance.envVars?.CONTAINER_AUTH_TOKEN).toEqual(expect.any(String)));
      const post = (keys: Record<string, unknown>) => invokeConfigurationHandler(instance, new Request('http://container/_internal/setBucketName', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bucketName: 'existing-bucket', ...keys }),
      }));
      expect((await post({ openaiApiKey: 'old-openai', geminiApiKey: 'old-gemini', encryptionKey: 'immutable' })).status).toBe(409);
      const beforeRevocation = instance.envVars;
      if (!beforeRevocation) throw new Error('Warm restart did not emit an environment');
      expect(beforeRevocation.CODEFLARE_OPENAI_API_KEY).toBeUndefined();
      expect(beforeRevocation.CODEFLARE_GEMINI_API_KEY).toBeUndefined();
      const auth = beforeRevocation.CONTAINER_AUTH_TOKEN;
      expect(auth).toEqual(expect.any(String));
      expect((await post({ openaiApiKey: null, geminiApiKey: null })).status).toBe(409);
      const afterRevocation = instance.envVars;
      if (!afterRevocation) throw new Error('Credential revocation did not emit an environment');
      expect(afterRevocation.CODEFLARE_OPENAI_API_KEY).toBeUndefined();
      expect(afterRevocation.CODEFLARE_GEMINI_API_KEY).toBeUndefined();
      expect(afterRevocation.CONTAINER_AUTH_TOKEN).toBe(auth);
      expect(afterRevocation.ENCRYPTION_KEY).toBe('immutable');
    });

    it.each(['stopSession', 'killSession'] as const)(
      'REQ-AGENT-029 AC6: completed authorized %s followed by legacy reuse does not re-emit an old OAuth account', async teardown => {
        const sessionId = 'abcdef1234567890';
        const browserAccountA = 'a'.repeat(32);
        const oauthAccountB = 'b'.repeat(32);
        sessionKV._set(`session:test-bucket:${sessionId}`, {
          id: sessionId, userId: 'test-bucket', name: 'OAuth session', status: 'running',
          lifecycleGeneration: 0, createdAt: '2027-01-01T00:00:00.000Z',
        });
        const durable = new Map<string, unknown>([
          ['bucketName', 'test-bucket'], ['_sessionId', sessionId], ['lifecycleGeneration', 0],
        ]);
        mockStorage.get.mockImplementation(async key => durable.get(key) ?? null);
        mockStorage.put.mockImplementation(async (key, value) => { durable.set(key, value); });
        mockStorage.delete.mockImplementation(async (keys: string | string[]) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) durable.delete(key);
        });
        mockEnv.CONTAINER = { idFromName: () => ({ toString: () => 'test-do-id-hex' }) };
        (mockCtx as any).waitUntil = vi.fn();
        // Do not wait on the SDK running hint; graceful teardown still drains.
        mockContainerRuntime.running = false;
        mockTcpPortFetch.mockImplementation(async (url: string) => {
          if (url.endsWith('/internal/agent-events/drain')) return Response.json({ hostNow: Date.now(), events: [] });
          if (url.endsWith('/internal/final-sync')) return Response.json({ synced: true });
          throw new Error('Unexpected teardown request');
        });
        const instance = new ContainerClass(mockCtx as any, mockEnv);
        await vi.waitFor(() => expect(instance.envVars?.CONTAINER_AUTH_TOKEN).toEqual(expect.any(String)));
        const configure = (body: Record<string, unknown>) => invokeConfigurationHandler(instance, new Request('http://container/_internal/setBucketName', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bucketName: 'test-bucket', ...body }),
        }));
        expect((await configure({ sessionId, cloudflareAccountId: browserAccountA, cloudflareOauthAccountId: oauthAccountB })).status).toBe(409);
        expect(instance.envVars?.CLOUDFLARE_OAUTH_ACCOUNT_ID).toBe(oauthAccountB);

        await instance[teardown]({ bucket: 'test-bucket', sessionId, generation: 0 });
        expect((await new D1SessionRepository(mockEnv.USAGE_DB).getSession('test-bucket', sessionId))?.lifecycleState).toBe('stopped');
        if (teardown === 'stopSession') expect(durable.get(FINAL_SYNC_AUDIT_KEY)).toMatchObject({ outcome: 'completed' });
        expect(instance.envVars).not.toHaveProperty('CLOUDFLARE_OAUTH_ACCOUNT_ID');

        // An old sender omits OAuth metadata when this same coordinator is reused.
        expect((await configure({ cloudflareAccountId: browserAccountA })).status).toBe(200);
        expect(instance.envVars?.CLOUDFLARE_ACCOUNT_ID).toBe(browserAccountA);
        expect(instance.envVars).not.toHaveProperty('CLOUDFLARE_OAUTH_ACCOUNT_ID');
      },
    );

    it.each(['delete', 'transaction'] as const)('REQ-SESSION-009: rejected KILL %s revokes warm credentials and keeps the termination claim retryable', async failure => {
      mockStorage.get.mockImplementation(async key => key === 'bucketName' ? 'test-bucket' : null);
      mockEnv.CONTAINER = { idFromName: () => ({ toString: () => 'test-do-id-hex' }) };
      (mockCtx as any).waitUntil = vi.fn();
      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => expect(instance.envVars?.CONTAINER_AUTH_TOKEN).toEqual(expect.any(String)));
      expect((await invokeConfigurationHandler(instance, new Request('http://container/_internal/setBucketName', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bucketName: 'test-bucket', sessionMode: 'advanced' }),
      }))).status).toBe(409);
      expect(buildEnvVars(instance as any, mockEnv).SESSION_MODE).toBe('advanced');
      const warm = instance as any;
      warm._githubToken = 'old-secret'; warm._containerAuthToken = 'old-auth';
      warm.envVars = { GH_TOKEN: 'old-secret' };
      mockStorage[failure].mockRejectedValueOnce(new Error('persistent deletion unavailable'));
      mockStorage.get.mockImplementation(async key => key === 'lifecycleGeneration' ? 0 : null);
      await expect(instance.killSession({ bucket: 'test-bucket', sessionId: 'sess123', generation: 0 })).rejects.toThrow('persistent deletion unavailable');
      expect(warm._githubToken).toBeNull(); expect(warm._containerAuthToken).toBeNull();
      // REQ-SESSION-009 AC2: even rejected persistent cleanup must not emit advanced mode on reuse.
      expect(buildEnvVars(instance as any, mockEnv).SESSION_MODE).toBe('default');
      expect(warm.envVars).toEqual({});
      const retained = await sessionKV.get('session:test-bucket:sess123', 'json') as any;
      expect(retained.status).toBe('stopping');
      expect(retained.terminationIntentId).toEqual(expect.any(String));
      expect(retained.terminationGeneration).toBe(0);
    });

    it('REQ-SESSION-009: deletion rejection clears warm secrets but retains durable retry authority and reports failure', async () => {
      const durable = new Map<string, unknown>([['bucketName', 'test-bucket'], ['_sessionId', 'sess123'], ['containerAuthToken', 'old-auth'], ['lifecycleGeneration', 7]]);
      mockStorage.get.mockImplementation(async key => durable.get(key) ?? null);
      mockStorage.put.mockImplementation(async (key, value) => { durable.set(key, value); });
      mockStorage.delete.mockImplementation(async key => {
        if (key === 'bucketName') throw new Error('persistent deletion unavailable');
        durable.delete(key);
      });
      mockContainerRuntime.running = false;
      mockTcpPortFetch.mockResolvedValue(new Response('{}'));
      (mockCtx as any).waitUntil = vi.fn();
      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => expect(instance.envVars?.CONTAINER_AUTH_TOKEN).toEqual(expect.any(String)));
      expect((await invokeConfigurationHandler(instance, new Request('http://container/_internal/setBucketName', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bucketName: 'test-bucket', sessionMode: 'advanced' }),
      }))).status).toBe(409);
      expect(buildEnvVars(instance as any, mockEnv).SESSION_MODE).toBe('advanced');
      const warm = instance as any;
      for (const key of ['_githubToken', '_cloudflareApiToken', '_encryptionKey', '_r2SecretAccessKey']) warm[key] = 'old-secret';
      warm.envVars = { GH_TOKEN: 'old-secret', ENCRYPTION_KEY: 'old-secret' };
      await expect(instance.destroy()).rejects.toThrow('Operational storage cleanup incomplete');
      expect(buildEnvVars(instance as any, mockEnv).SESSION_MODE).toBe('default');
      expect(warm.envVars).toEqual({});
      for (const key of ['_githubToken', '_cloudflareApiToken', '_encryptionKey', '_r2SecretAccessKey', '_containerAuthToken', '_bucketName', '_sessionId']) expect(warm[key]).toBeNull();
      expect(durable.get('lifecycleGeneration')).toBe(7);
      expect(durable.get('shutdownRequested')).toBeDefined();
      // A retry still reaches the owning persistent cleanup, rather than certifying it completed.
      mockStorage.delete.mockImplementation(async key => { durable.delete(key); });
      await instance.destroy();
      expect(durable.has('bucketName')).toBe(false);
    });

    it('REQ-SESSION-032 AC1/AC4-AC5: destroy preserves credentials, drains before sync, and clears storage', async () => {
      mockStorage.get.mockImplementation(async (key: string) => {
        if (key === 'bucketName') return 'test-bucket';
        if (key === '_sessionId') return 'sess123';
        if (key === 'containerAuthToken') return 'destroy-agent-token';
        return null;
      });
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      mockTcpPortFetch.mockImplementation(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        if (url.includes('/internal/agent-events/drain')) {
          return new Response(JSON.stringify({ hostNow: Date.now(), events: [] }), { status: 200 });
        }
        if (url.includes('/internal/final-sync')) {
          return new Response(JSON.stringify({ synced: true }), { status: 200 });
        }
        return new Response(null, { status: 404 });
      });
      // Ensure destroy()'s SIGTERM polling exits immediately rather than
      // running the full 135s budget (which exceeds vitest's timeout).
      mockContainerRuntime.running = false;

      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => expect(mockStorage.get).toHaveBeenCalledWith('containerAuthToken'));
      await instance.destroy();

      expect(mockStorage.delete).toHaveBeenCalledWith('sleepAfter');
      const eventIndex = calls.findIndex((call) => call.url.includes('/internal/agent-events/drain'));
      const syncIndex = calls.findIndex((call) => call.url.includes('/internal/final-sync'));
      expect(eventIndex).toBeGreaterThanOrEqual(0);
      expect(syncIndex).toBeGreaterThan(eventIndex);
      const eventCall = calls[eventIndex]!;
      expect((eventCall.init!.headers as Record<string, string>).Authorization).toBe('Bearer destroy-agent-token');
      expect(JSON.parse(eventCall.init!.body as string)).toEqual({ ackEventIds: [], final: true });
    });

    it('REQ-SESSION-032 AC5: event delivery consumes teardown time but leaves the full final-sync window', async () => {
      const durable = new Map<string, unknown>([
        ['bucketName', 'test-bucket'], ['_sessionId', 'sess123'], ['containerAuthToken', 'destroy-agent-token'],
      ]);
      mockStorage.get.mockImplementation(async key => durable.get(key) ?? null);
      mockStorage.put.mockImplementation(async (key, value) => { durable.set(key, value); });
      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => expect(instance.envVars?.CONTAINER_AUTH_TOKEN).toBe('destroy-agent-token'));
      let syncStartedAt: number | undefined;
      let stoppedAt: number | undefined;
      let settled = false;
      vi.spyOn(instance, 'stop').mockImplementation(async () => {
        stoppedAt = Date.now();
        mockContainerRuntime.running = false;
      });
      vi.useFakeTimers();
      vi.setSystemTime(1_800_000_000_000);
      // Bind the platform abort clock to the same virtual time as destroy's deadline.
      const abortClock = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), ms);
        return controller.signal;
      });
      const startedAt = Date.now();
      mockTcpPortFetch.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/internal/agent-events/drain')) {
          await new Promise(resolve => setTimeout(resolve, 9_000));
          return Response.json({ hostNow: Date.now(), events: [] });
        }
        if (url.endsWith('/internal/final-sync')) {
          syncStartedAt = Date.now();
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('sync deadline reached')), { once: true });
          });
        }
        throw new Error(`Unexpected teardown request: ${url}`);
      });
      try {
        const pending = instance.destroy().then(() => { settled = true; });
        await vi.advanceTimersByTimeAsync(9_000);
        expect(syncStartedAt).toBe(startedAt + 9_000);
        await vi.advanceTimersByTimeAsync(119_999);
        expect(settled).toBe(false);
        expect(stoppedAt).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toBe(true);
        await pending;
        expect(stoppedAt).toBe(startedAt + 129_000);
        expect(durable.get(FINAL_SYNC_AUDIT_KEY)).toMatchObject({ outcome: 'errored', reason: 'final-sync-failed', at: startedAt + 129_000 });
      } finally {
        abortClock.mockRestore();
        vi.restoreAllMocks();
        vi.useRealTimers();
      }
    });

    it('does not persist invalid values from setBucketName', async () => {
      const instance = new ContainerClass(mockCtx as any, mockEnv);

      const request = new Request('http://container/_internal/setBucketName', {
        method: 'POST',
        body: JSON.stringify({ bucketName: 'test-bucket', sleepAfter: 'invalid' }),
        headers: { 'Content-Type': 'application/json' },
      });

      await invokeConfigurationHandler(instance, request);

      const sleepAfterPuts = mockStorage.put.mock.calls.filter(
        (c: unknown[]) => c[0] === 'sleepAfter'
      );
      expect(sleepAfterPuts).toHaveLength(0);
      // Class-field default is now 12h (fail-safe per REQ-OPS-006 AC8) - the
      // invalid input was correctly rejected and the default preserved.
      expect(instance.idleTimeoutPref).toBe('12h');
    });

    it('SDK.sleepAfter stays pinned to 24h regardless of user preference', async () => {
      const instance = new ContainerClass(mockCtx as any, mockEnv);

      const request = new Request('http://container/_internal/setBucketName', {
        method: 'POST',
        body: JSON.stringify({ bucketName: 'test-bucket', sleepAfter: '2h' }),
        headers: { 'Content-Type': 'application/json' },
      });

      await invokeConfigurationHandler(instance, request);
      expect(instance.sleepAfter).toBe('24h');
      expect(instance.idleTimeoutPref).toBe('2h');
    });
  });

  describe('setBucketName error path uses structured logger (M7)', () => {
    it('setBucketName error path uses structured logger, not console.error', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const instance = new ContainerClass(mockCtx as any, mockEnv);

      // Send a request with invalid JSON to trigger the catch block
      const request = new Request('http://container/_internal/setBucketName', {
        method: 'POST',
        body: 'not-valid-json',
        headers: { 'Content-Type': 'application/json' },
      });

      const response = await invokeConfigurationHandler(instance, request);
      expect(response.status).toBe(500);
      // console.error should NOT be called directly - logger.error is used instead
      expect(consoleSpy).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('setSessionId error path uses structured logger, not console.error', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const instance = new ContainerClass(mockCtx as any, mockEnv);

      // Send a request with invalid JSON to trigger the catch block
      const request = new Request('http://container/_internal/setSessionId', {
        method: 'PUT',
        body: 'not-valid-json',
        headers: { 'Content-Type': 'application/json' },
      });

      const response = await instance.fetch(request);
      expect(response.status).toBe(500);
      expect(consoleSpy).not.toHaveBeenCalled();
      consoleSpy.mockRestore();
    });

    it('setSessionId stores a valid sessionId and returns success', async () => {
      const instance = new ContainerClass(mockCtx as any, mockEnv);
      const request = new Request('http://container/_internal/setSessionId', {
        method: 'PUT',
        body: JSON.stringify({ sessionId: 'sess-123' }),
        headers: { 'Content-Type': 'application/json' },
      });

      const response = await instance.fetch(request);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ success: true });
      expect(mockStorage.put).toHaveBeenCalledWith('_sessionId', 'sess-123');
    });

    it('setSessionId rejects a non-string sessionId with 400 and does not store it', async () => {
      const instance = new ContainerClass(mockCtx as any, mockEnv);
      const request = new Request('http://container/_internal/setSessionId', {
        method: 'PUT',
        body: JSON.stringify({ sessionId: 123 }),
        headers: { 'Content-Type': 'application/json' },
      });

      const response = await instance.fetch(request);
      expect(response.status).toBe(400);
      expect(mockStorage.put).not.toHaveBeenCalledWith('_sessionId', expect.anything());
    });

    it('setSessionId treats an absent sessionId as a successful no-op', async () => {
      const instance = new ContainerClass(mockCtx as any, mockEnv);
      const request = new Request('http://container/_internal/setSessionId', {
        method: 'PUT',
        body: JSON.stringify({}),
        headers: { 'Content-Type': 'application/json' },
      });

      const response = await instance.fetch(request);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ success: true });
      expect(mockStorage.put).not.toHaveBeenCalledWith('_sessionId', expect.anything());
    });
  });

  describe('validateBucketNameInput (L10)', () => {
    it('rejects empty string', () => {
      expect(validateBucketNameInput({ bucketName: '' })).toBe('bucketName must be a non-empty string');
    });

    it('rejects non-string input', () => {
      expect(validateBucketNameInput({ bucketName: 123 })).toBe('bucketName must be a non-empty string');
      expect(validateBucketNameInput({ bucketName: null })).toBe('bucketName must be a non-empty string');
      expect(validateBucketNameInput({ bucketName: undefined })).toBe('bucketName must be a non-empty string');
    });

    it('accepts valid bucket name', () => {
      expect(validateBucketNameInput({ bucketName: 'my-bucket' })).toBeNull();
    });

    it('rejects empty r2AccessKeyId', () => {
      expect(validateBucketNameInput({ bucketName: 'b', r2AccessKeyId: '' }))
        .toBe('r2AccessKeyId must be a non-empty string when provided');
    });

    it('rejects invalid r2Endpoint URL', () => {
      expect(validateBucketNameInput({ bucketName: 'b', r2Endpoint: 'not-a-url' }))
        .toBe('r2Endpoint must be a valid URL');
    });

    it('accepts valid r2Endpoint URL', () => {
      expect(validateBucketNameInput({ bucketName: 'b', r2Endpoint: 'https://r2.example.com' })).toBeNull();
    });

    it('rejects non-boolean workspaceSyncEnabled', () => {
      expect(validateBucketNameInput({ bucketName: 'b', workspaceSyncEnabled: 'true' }))
        .toBe('workspaceSyncEnabled must be a boolean when provided');
    });
  });

  // Note: the onActivityExpired() override was removed when sleepAfter was
  // pinned to '24h'. collectMetrics() owns all idle-stop decisions now.

  describe('collectMetrics idle-stop behavior', () => {
    // Helper to create a running container instance with KV mocks
    async function createRunningInstance(storedSleepAfter?: string) {
      const mockKvPut = vi.fn().mockResolvedValue(undefined);
      const mockKvGet = vi.fn().mockResolvedValue({
        id: 'sess123',
        status: 'running',
        name: 'Test',
        metrics: {},
      });
      mockEnv.KV = { get: mockKvGet, put: mockKvPut };

      const records = new Map<string, unknown>([
        ['bucketName', 'test-bucket'], ['_sessionId', 'sess123'],
        ['sleepAfter', storedSleepAfter], ['lifecycleGeneration', 0],
        ['observationSequence', -1], ['containerStartedAt', Date.now()],
      ]);
      mockStorage.get.mockImplementation(async key => records.get(key));
      mockStorage.put.mockImplementation(async (key: string, value: unknown) => { records.set(key, value); });
      mockStorage.delete.mockImplementation(async (key: string) => { records.delete(key); });

      const instance = new ContainerClass(mockCtx as any, mockEnv);
      await vi.waitFor(() => {
        expect(mockStorage.get).toHaveBeenCalledWith('bucketName');
      });

      mockContainerRuntime.running = true;

      // Mock schedule to prevent re-arm error
      vi.spyOn(instance, 'schedule' as any).mockResolvedValue(undefined);

      // Trigger onStart to set containerStartedAt.
      (instance as any)._bucketName = 'test-bucket';
      (instance as any)._sessionId = 'sess123';
      vi.spyOn(instance, 'deleteSchedules' as any).mockImplementation(() => {});
      await onStart(instance as unknown as LifecycleHost, { ownerKey: 'test-bucket', sessionId: 'sess123', generation: 0 });

      return instance;
    }

    it('does NOT stop when lastInputAt is fresh (within idleTimeoutPref)', async () => {
      const instance = await createRunningInstance();
      const now = Date.now();

      // /activity returns a recent lastInputAt (60s old, well under 5m default)
      mockTcpPortFetch
        .mockResolvedValueOnce(new Response(JSON.stringify({
          hasActiveConnections: true,
          connectedClients: 1,
          lastInputAt: now - 60_000,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ cpu: '5%', mem: '100M' }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        }));

      const stopSpy = vi.spyOn(instance, 'stop' as any).mockResolvedValue(undefined);

      await instance.collectMetrics();

      expect(stopSpy).not.toHaveBeenCalled();
    });

    it('stops with SIGTERM when lastInputAt exceeds idleTimeoutPref', async () => {
      const instance = await createRunningInstance('5m');
      // Set pref to 5m explicitly (class-field default is now 12h fail-safe per
      // REQ-OPS-006 AC8 - so just an idle duration won't do, we need to set
      // the user-configured pref low to exercise the boundary).
      instance.idleTimeoutPref = '5m';
      const now = Date.now();

      // /activity returns lastInputAt 10 minutes old (exceeds 5m configured pref)
      mockTcpPortFetch.mockResolvedValueOnce(new Response(JSON.stringify({
        hasActiveConnections: true,
        connectedClients: 1,
        lastInputAt: now - 600_000,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

      const stopSpy = vi.spyOn(instance, 'stop' as any).mockResolvedValue(undefined);

      await instance.collectMetrics();

      expect(stopSpy).toHaveBeenCalledWith('SIGTERM');
    });

    it('stops with SIGTERM when lastInputAt is null and containerStartedAt is old', async () => {
      const instance = await createRunningInstance('5m');
      instance.idleTimeoutPref = '5m'; // explicit short pref, otherwise 12h default never trips

      // Age the durable fallback reference and clear the cache, as on DO reconstruction.
      await mockStorage.put('containerStartedAt', Date.now() - 600_000);
      instance.containerStartedAt = 0;

      mockTcpPortFetch.mockResolvedValueOnce(new Response(JSON.stringify({
        hasActiveConnections: true,
        connectedClients: 0,
        lastInputAt: null,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

      const stopSpy = vi.spyOn(instance, 'stop' as any).mockResolvedValue(undefined);

      await instance.collectMetrics();

      expect(stopSpy).toHaveBeenCalledWith('SIGTERM');
    });

    it('honors user-configured idleTimeoutPref (2h) before stopping', async () => {
      const instance = await createRunningInstance('2h');
      instance.idleTimeoutPref = '2h'; // public field, no cast needed
      const now = Date.now();

      // lastInputAt 10m old — would stop at 5m default, but 2h pref keeps it alive
      mockTcpPortFetch
        .mockResolvedValueOnce(new Response(JSON.stringify({
          hasActiveConnections: true,
          connectedClients: 1,
          lastInputAt: now - 600_000,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ cpu: '5%', mem: '100M' }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        }));

      const stopSpy = vi.spyOn(instance, 'stop' as any).mockResolvedValue(undefined);

      await instance.collectMetrics();

      expect(stopSpy).not.toHaveBeenCalled();
    });

    it('does NOT stop on non-OK /activity response (fail-open)', async () => {
      const instance = await createRunningInstance();

      // /activity returns 500
      mockTcpPortFetch
        .mockResolvedValueOnce(new Response('error', { status: 500 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ cpu: '5%', mem: '100M' }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        }));

      const stopSpy = vi.spyOn(instance, 'stop' as any).mockResolvedValue(undefined);

      await instance.collectMetrics();

      expect(stopSpy).not.toHaveBeenCalled();
    });
  });

  describe('mock contract verification (FIX-53)', () => {
    /**
     * Verify that the mock Container base class used in these tests has the
     * same method signatures as the real @cloudflare/containers Container class.
     * If the real class adds new methods, this test will catch the drift.
     */
    it('mock Container has all expected base class methods', () => {
      const instance = new ContainerClass(mockCtx as any, mockEnv);

      // Core lifecycle methods that the container class overrides or relies on
      expect(typeof instance.fetch).toBe('function');
      expect(typeof instance.destroy).toBe('function');
      expect(typeof instance.onStart).toBe('function');
      expect(typeof instance.onStop).toBe('function');
      expect(typeof instance.onError).toBe('function');

      // Custom methods
      expect(typeof instance.getBucketName).toBe('function');

      // Properties set by the class
      expect(instance.defaultPort).toBe(8080);
      expect(instance.sleepAfter).toBe('24h');
      expect(instance.idleTimeoutPref).toBe('12h');
    });
  });

  // Browser/OAuth registration outcomes are exercised with real registered
  // entrypoints in browser-interception.test.ts (rather than mocked wiring).

  describe('operator context composition (REQ-OPERATOR-005)', () => {
    const operatorProfile = {
      schemaVersion: 1 as const, activityId: 'activity-1', operatorId: 'operator-1', sessionId: 'session-1', ownerBucket: 'owner-bucket',
      policyDigest: 'b'.repeat(64), deadline: Date.now() + 500_000,
      outputPrefix: 'Operators/', human: { subject: 'human-1', email: 'owner@example.test', issuer: 'https://issuer.example.test/', audiences: ['aud-1'] },
      policy: { schemaVersion: 1 as const, networkHosts: ['allowed.example.test'],
        github: { repositories: [], methods: [] }, storage: { readPrefixes: ['input/'], writePrefixes: ['output/'] },
        inference: { routeIds: ['route-1'], defaultRouteId: 'route-1', reasoningLevels: ['medium'],
          defaultReasoningLevel: 'medium', inheritUserDefaults: false } },
      jwtPolicy: { mode: 'off' as const, destinations: [] as [] },
      piProfile: { provider: 'anthropic', model: 'approved', thinkingLevel: 'medium',
        systemPrompt: 'Approved operator context', tools: ['read'] },
    };
    const authority = { accessJwt: 'signed-access-jwt', human: { ...operatorProfile.human, issuedAt: 1,
      expiresAt: Math.floor(Date.now() / 1000) + 600 } };

    it('exposes parent-only configure/rebind RPCs and publishes env only after durable profile commit', async () => {
      const instance = new ContainerClass(mockCtx as any, { ...mockEnv, ENTERPRISE_MODE: 'active' });
      await vi.waitFor(() => expect(mockStorage.get).toHaveBeenCalledWith('vaultKey'));
      (instance as any)._bucketName = 'owner-bucket';
      (instance as any)._sessionId = 'session-1';
      await instance.configureOperatorContext(operatorProfile, authority);
      expect(mockStorage.put).toHaveBeenCalledWith('operatorContainerProfile', expect.objectContaining({ activityId: 'activity-1' }));
      expect((instance as any)._operatorPolicy.networkHosts).toEqual(['allowed.example.test']);
      expect((instance as any)._jwtStamping).toEqual({ mode: 'off', destinations: [] });
      expect((instance as any)._jwtAuthority.accessJwt).toBe('signed-access-jwt');
      expect(instance.envVars!.CODEFLARE_OPERATOR_SESSION).toBe('true');
      expect((instance as any).enableInternet).toBe(false);
      expect(() => instance.bindOperatorAuthority({ ...authority,
        human: { ...authority.human, subject: 'other' } })).toThrow(/authority/i);
    });

    it('restores restrictions before startup without restoring raw authority', async () => {
      mockStorage.get.mockImplementation(async (key: string) => {
        if (key === 'bucketName') return 'owner-bucket';
        if (key === '_sessionId') return 'session-1';
        if (key === 'operatorContainerProfile') return structuredClone(operatorProfile);
        return null;
      });
      const instance = new ContainerClass(mockCtx as any, { ...mockEnv, ENTERPRISE_MODE: 'active' });
      await vi.waitFor(() => expect(instance.envVars?.CODEFLARE_OPERATOR_SESSION).toBe('true'));
      expect((instance as any)._operatorPolicy.networkHosts).toEqual(['allowed.example.test']);
      expect((instance as any)._jwtAuthority).toBeUndefined();
      expect((instance as any).enableInternet).toBe(false);
    });
  });
});
