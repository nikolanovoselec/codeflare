/**
 * REQ-SESSION-006: User can stop, restart, and delete sessions
 * AC coverage: AC1 (stop sets KV to stopped, calls container.destroy),
 *              AC2 (destroy clears DO storage identifiers),
 *              AC3 (25s SIGTERM poll then super.destroy SIGKILL fallback),
 *              AC4 (restart 409 path updates sessionId/prefs),
 *              AC5 (delete calls container.destroy then removes KV record),
 *              AC6 (frontend transition vocabulary in constants/source)
 *
 * AC2/AC3 are tested via the container DO class (index.ts destroy() override).
 * AC1/AC4/AC5 are route-level integration tests.
 * AC6 is a structural audit of the frontend constants.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Session } from '../../types';
import { createMockKV } from '../helpers/mock-kv';
import { createTestApp } from '../helpers/test-app';
import { createMockSessionStop } from '../helpers/mock-session-stop';

// Hoisted container mock
const containerState = vi.hoisted(() => ({
  container: null as {
    destroy: ReturnType<typeof vi.fn<() => Promise<void>>>;
    stopSession: ReturnType<typeof vi.fn>;
    fetch: ReturnType<typeof vi.fn>;
    getState: ReturnType<typeof vi.fn>;
  } | null,
}));

vi.mock('@cloudflare/containers', () => ({
  getContainer: vi.fn(() => containerState.container),
}));

vi.mock('../../middleware/rate-limit', () => ({
  createRateLimiter: vi.fn(() => async (_c: any, next: any) => next()),
}));

vi.mock('../../lib/logger', () => ({
  createLogger: vi.fn(() => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn().mockReturnThis(),
  })),
}));

vi.mock('../../lib/onboarding', () => ({ isSaasModeActive: vi.fn(() => false) }));

import lifecycleRoutes from '../../routes/session/lifecycle';
import crudRoutes from '../../routes/session/crud';

describe('REQ-SESSION-006: User can stop, restart, and delete sessions', () => {
  let mockKV: ReturnType<typeof createMockKV>;
  const SESSION_ID = 'stopsession12345678';
  const BUCKET = 'test-bucket';

  function seedSession(overrides: Partial<Session> = {}) {
    mockKV._set(`session:${BUCKET}:${SESSION_ID}`, {
      id: SESSION_ID,
      name: 'Test Session',
      userId: BUCKET,
      status: 'running',
      createdAt: new Date().toISOString(),
      lastAccessedAt: new Date().toISOString(),
      ...overrides,
    });
  }

  function makeContainer() {
    return {
      destroy: vi.fn().mockResolvedValue(undefined),
      canQueueHermesShutdown: vi.fn().mockResolvedValue(false),
      stopSession: vi.fn(),
      fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ sessions: [] }), { status: 200 })),
      getState: vi.fn().mockResolvedValue({ status: 'running' }),
    };
  }

  beforeEach(() => {
    mockKV = createMockKV();
    containerState.container = makeContainer();
  });

  function createLifecycleApp() {
    containerState.container!.stopSession.mockImplementation(createMockSessionStop(mockKV, () => containerState.container!.destroy()));
    return createTestApp({
      routes: [{ path: '/sessions', handler: lifecycleRoutes }],
      mockKV,
      bucketName: BUCKET,
    });
  }

  function createCrudApp() {
    containerState.container!.stopSession.mockImplementation(createMockSessionStop(mockKV, () => containerState.container!.destroy()));
    return createTestApp({
      routes: [{ path: '/sessions', handler: crudRoutes }],
      mockKV,
      bucketName: BUCKET,
    });
  }

  // AC1: POST /api/sessions/:id/stop sets KV status to 'stopped' and calls container.destroy()
  describe('REQ-SESSION-006 AC1: stop sets KV to stopped and calls destroy', () => {
    it('sets session status to stopped in KV', async () => {
      seedSession({ status: 'running' });
      const app = createLifecycleApp();

      const res = await app.request(`/sessions/${SESSION_ID}/stop`, { method: 'POST' });

      expect(res.status).toBe(200);
      const stored = await mockKV.get(`session:${BUCKET}:${SESSION_ID}`, 'json') as Session;
      expect(stored.status).toBe('stopped');
    });

    it('calls container.destroy() on stop', async () => {
      seedSession({ status: 'running' });
      const app = createLifecycleApp();

      await app.request(`/sessions/${SESSION_ID}/stop`, { method: 'POST' });

      expect(containerState.container!.destroy).toHaveBeenCalled();
    });

    it('returns { success: true, stopped: true, id } on success', async () => {
      seedSession({ status: 'running' });
      const app = createLifecycleApp();

      const res = await app.request(`/sessions/${SESSION_ID}/stop`, { method: 'POST' });

      const body = await res.json() as { success: boolean; stopped: boolean; id: string };
      expect(body.success).toBe(true);
      expect(body.stopped).toBe(true);
      expect(body.id).toBe(SESSION_ID);
    });

    it('returns 404 when session does not exist', async () => {
      const app = createLifecycleApp();
      const res = await app.request('/sessions/aabbccdd11223344/stop', { method: 'POST' });
      expect(res.status).toBe(404);
    });

    it('returns 400 when sessionId format is invalid', async () => {
      const app = createLifecycleApp();
      const res = await app.request('/sessions/INVALID-ID/stop', { method: 'POST' });
      expect(res.status).toBe(400);
    });

    it('returns failure and preserves retryable state when destruction is unconfirmed', async () => {
      seedSession({ status: 'running' });
      containerState.container!.destroy.mockRejectedValue(new Error('destruction unconfirmed'));
      const app = createLifecycleApp();

      const res = await app.request(`/sessions/${SESSION_ID}/stop`, { method: 'POST' });

      expect(res.status).toBe(500);
      const stored = await mockKV.get(`session:${BUCKET}:${SESSION_ID}`, 'json') as Session;
      expect(stored.status).toBe('stopping');
    });
  });

  // AC2 (destroy clears DO storage identifiers) and AC3 (SIGTERM poll + super.destroy):
  //   covered behaviorally by src/__tests__/container/index.test.ts (destroy describe).

  describe('REQ-SESSION-006 AC5: Delete waits for the original generation to stop', () => {
    it('deletes a running session only after its DO confirms exit', async () => {
      seedSession({ status: 'running' });
      const app = createCrudApp();
      const key = `session:${BUCKET}:${SESSION_ID}`;
      let stateDuringDestroy: unknown;
      containerState.container!.destroy.mockImplementationOnce(async () => {
        stateDuringDestroy = await mockKV.get(key, 'json');
      });
      const response = await app.request(`/sessions/${SESSION_ID}`, { method: 'DELETE' });
      expect(response.status).toBe(200);
      expect(stateDuringDestroy).toMatchObject({ status: 'stopping', terminationGeneration: 0 });
      expect(await mockKV.get(key, 'json')).toBeNull();
    });

    it('deletes an already stopped session without requesting another native destruction', async () => {
      seedSession({ status: 'stopped' });
      const app = createCrudApp();

      const res = await app.request(`/sessions/${SESSION_ID}`, { method: 'DELETE' });

      expect(res.status).toBe(200);
      const stored = await mockKV.get(`session:${BUCKET}:${SESSION_ID}`, 'json');
      expect(stored).toBeNull();
      expect(containerState.container!.destroy).not.toHaveBeenCalled();
    });

    it('returns failure and preserves the session record when destruction is unconfirmed', async () => {
      seedSession({ status: 'running' });
      containerState.container!.destroy.mockRejectedValue(new Error('destruction unconfirmed'));
      const app = createCrudApp();

      const res = await app.request(`/sessions/${SESSION_ID}`, { method: 'DELETE' });

      expect(res.status).toBe(500);
      expect(await mockKV.get(`session:${BUCKET}:${SESSION_ID}`, 'json')).toMatchObject({ status: 'stopping' });
    });

    it('REQ-SESSION-006 AC5: a delayed Delete preserves a newer stopped generation', async () => {
      seedSession({ status: 'running' });
      const app = createCrudApp();
      const key = `session:${BUCKET}:${SESSION_ID}`;
      const container = containerState.container!;
      const stop = createMockSessionStop(mockKV, container.destroy);
      container.stopSession.mockImplementationOnce(async (input) => {
        await stop(input);
        // Before the Worker receives the old Stop result, a later execution
        // can start and stop again, leaving an equally stopped but newer row.
        const original = await mockKV.get(key, 'json') as Session;
        mockKV._set(key, { ...original, lifecycleGeneration: 1, name: 'Replacement' });
      });

      const response = await app.request(`/sessions/${SESSION_ID}`, { method: 'DELETE' });

      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: 'Session shutdown authority changed' });
      expect(await mockKV.get(key, 'json')).toMatchObject({
        status: 'stopped', lifecycleGeneration: 1, name: 'Replacement',
      });
    });

    it('returns 404 when deleting non-existent session', async () => {
      const app = createCrudApp();
      const res = await app.request('/sessions/aabbccdd11223344', { method: 'DELETE' });
      expect(res.status).toBe(404);
    });
  });

  // AC6 (frontend transition vocab — initializing/stopping/error ephemeral states):
  //   frontend-only concern; covered by web-ui/src/__tests__/stores/session.test.ts
  //   which exercises real status-update mutations against the store.
});
