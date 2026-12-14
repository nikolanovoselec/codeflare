import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crudRoutes from '../../routes/session/crud';
import lifecycleRoutes from '../../routes/session/lifecycle';
import type { Session } from '../../types';
import { MAX_SESSION_NAME_LENGTH } from '../../lib/constants';
import { createMockKV } from '../helpers/mock-kv';
import { createMockSessionD1 } from '../helpers/mock-session-d1';
import { hasOwningSessionContainer } from '../../lib/session-helpers';
import { createTestApp } from '../helpers/test-app';
import { createMockSessionStop } from '../helpers/mock-session-stop';

// Mock container
function createMockContainer(healthy = true) {
  return {
    fetch: vi.fn().mockImplementation((req: Request) => {
      const url = new URL(req.url);
      if (url.pathname === '/health') {
        return healthy
          ? Promise.resolve(new Response(JSON.stringify({ status: 'ok' }), { status: 200 }))
          : Promise.reject(new Error('Container not running'));
      }
      if (url.pathname === '/sessions' && req.method === 'GET') {
        return Promise.resolve(new Response(JSON.stringify({ sessions: [] }), { status: 200 }));
      }
      return Promise.resolve(new Response('', { status: 200 }));
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
    canQueueHermesShutdown: vi.fn().mockResolvedValue(false),
    stopSession: vi.fn<(input: { bucket: string; sessionId: string; generation: number }) => Promise<void>>(),
  };
}

// Shared mutable state - vi.hoisted ensures this runs before vi.mock factories
const testState = vi.hoisted(() => ({
  container: null as ReturnType<typeof createMockContainer> | null,
}));

// Mock getContainer from @cloudflare/containers at module level
vi.mock('@cloudflare/containers', () => ({
  getContainer: vi.fn(() => testState.container ?? createMockContainer()),
}));

describe('Session CRUD Routes / REQ-SESSION-001 (session creation with name + agent type) / REQ-SESSION-010 (session-status polling)', () => {
  let mockKV: ReturnType<typeof createMockKV>;

  beforeEach(() => {
    mockKV = createMockKV();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-15T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  function createCrudApp(bucketName = 'test-bucket') {
    return createTestApp({
      routes: [{ path: '/sessions', handler: crudRoutes }],
      mockKV,
      bucketName,
    });
  }

  it('REQ-SESSION-013: list and detail use D1 input time for a resumed running session', async () => {
    mockKV._set('session:test-bucket:resumedsession1234', {
      id: 'resumedsession1234', name: 'Resumed', userId: 'test-bucket', status: 'running',
      createdAt: '2024-01-15T09:00:00.000Z', lastAccessedAt: '2024-01-15T09:20:00.000Z',
      lastActiveAt: '2024-01-15T09:20:00.000Z', lastInputAt: '2024-01-15T09:58:00.000Z',
    });
    mockKV._set('session:test-bucket:stoppedsession1234', {
      id: 'stoppedsession1234', name: 'Stopped', userId: 'test-bucket', status: 'stopped',
      createdAt: '2024-01-15T08:00:00.000Z', lastAccessedAt: '2024-01-15T09:10:00.000Z',
      lastActiveAt: '2024-01-15T09:10:00.000Z', lastInputAt: '2024-01-15T09:59:00.000Z',
    });
    const app = createCrudApp();
    expect(await (await app.request('/sessions')).json()).toMatchObject({ sessions: [
      { id: 'resumedsession1234', lastActiveAt: '2024-01-15T09:58:00.000Z' },
      { id: 'stoppedsession1234', lastActiveAt: '2024-01-15T09:10:00.000Z' },
    ] });
    expect(await (await app.request('/sessions/resumedsession1234')).json()).toMatchObject({ session: {
      id: 'resumedsession1234', lastActiveAt: '2024-01-15T09:58:00.000Z',
    } });
    expect(await (await app.request('/sessions/stoppedsession1234')).json()).toMatchObject({ session: {
      id: 'stoppedsession1234', lastActiveAt: '2024-01-15T09:10:00.000Z',
    } });
  });

  it('REQ-SESSION-013: a restarted run without new input uses its current start rather than prior input', async () => {
    mockKV._set('session:test-bucket:restarted12345678', {
      id: 'restarted12345678', name: 'Restarted', userId: 'test-bucket', status: 'running',
      createdAt: '2024-01-15T08:00:00.000Z', lastAccessedAt: '2024-01-15T09:55:00.000Z',
      transitionedAt: '2024-01-15T09:55:00.000Z', lastActiveAt: '2024-01-15T09:20:00.000Z',
      lastInputAt: '2024-01-15T09:30:00.000Z', lifecycleGeneration: 2,
    });
    const app = createCrudApp();
    expect(await (await app.request('/sessions')).json()).toMatchObject({ sessions: [
      { id: 'restarted12345678', lastStartedAt: '2024-01-15T09:55:00.000Z', lastActiveAt: '2024-01-15T09:55:00.000Z' },
    ] });
    expect(await (await app.request('/sessions/restarted12345678')).json()).toMatchObject({ session: {
      id: 'restarted12345678', lastActiveAt: '2024-01-15T09:55:00.000Z',
    } });
  });

  it.each(['stopped', 'starting', 'running', 'unreachable', 'stopping'] as const)(
    'REQ-SESSION-010 AC2/3/5: list and detail project D1 %s with generation and revision', async (lifecycle) => {
      const id = 'lifecycle12345678';
      mockKV._set(`session:test-bucket:${id}`, {
        id, userId: 'test-bucket', name: 'Lifecycle', status: lifecycle,
        lifecycleGeneration: 7, responseRevision: 19,
        createdAt: '2024-01-15T09:00:00.000Z', lastAccessedAt: '2024-01-15T09:30:00.000Z',
      });
      const app = createCrudApp();
      const list = await app.request('/sessions');
      const detail = await app.request(`/sessions/${id}`);
      expect(list.status).toBe(200);
      expect(detail.status).toBe(200);
      const listed = (await list.json() as { sessions: Array<Record<string, unknown>> }).sessions.find(s => s.id === id);
      const fetched = (await detail.json() as { session: Record<string, unknown> }).session;
      for (const session of [listed, fetched]) {
        expect(session).toMatchObject({ id, status: lifecycle, lifecycle, generation: 7, revision: 19 });
      }
    },
  );

  describe('GET /sessions', () => {
    it('returns empty array when no sessions exist', async () => {
      const app = createCrudApp();

      const res = await app.request('/sessions');
      expect(res.status).toBe(200);

      const body = await res.json() as { sessions: Session[] };
      expect(body.sessions).toEqual([]);
    });

    it('returns sessions for the user', async () => {
      const app = createCrudApp();
      const session1: Session = {
        id: 'session1234567890ab',
        name: 'Session 1',
        userId: 'test-bucket',
        createdAt: '2024-01-15T09:00:00.000Z',
        lastAccessedAt: '2024-01-15T09:30:00.000Z',
      };
      const session2: Session = {
        id: 'session2234567890ab',
        name: 'Session 2',
        userId: 'test-bucket',
        createdAt: '2024-01-15T08:00:00.000Z',
        lastAccessedAt: '2024-01-15T10:00:00.000Z',
      };

      mockKV._set('session:test-bucket:session1234567890ab', session1);
      mockKV._set('session:test-bucket:session2234567890ab', session2);

      const res = await app.request('/sessions');
      expect(res.status).toBe(200);

      const body = await res.json() as { sessions: Session[] };
      expect(body.sessions).toHaveLength(2);
      // Sessions should be sorted by lastAccessedAt (most recent first)
      expect(body.sessions[0].id).toBe('session2234567890ab');
      expect(body.sessions[1].id).toBe('session1234567890ab');
    });

    it('keeps a running session running even when its metrics heartbeat is stale (no false downgrade)', async () => {
      const app = createCrudApp();
      // System time pinned to 2024-01-15T10:00:00Z; heartbeat 10 min earlier is stale.
      // KV status is authoritative (the container writes 'stopped' on exit), so a
      // stale heartbeat must NOT downgrade a live session - that was the false-kick bug.
      const staleU = '2024-01-15T09:50:00.000Z';
      const session: Session = {
        id: 'phantom1234567890ab',
        name: 'Live',
        userId: 'test-bucket',
        status: 'running',
        createdAt: '2024-01-15T08:00:00.000Z',
        lastAccessedAt: '2024-01-15T09:00:00.000Z',
        metrics: { cpu: '5%', mem: '128MB', hdd: '1GB', syncStatus: 'success', updatedAt: staleU },
      };
      mockKV._set('session:test-bucket:phantom1234567890ab', session);

      const res = await app.request('/sessions');
      const body = await res.json() as { sessions: Array<{ id: string; status?: string }> };
      expect(body.sessions[0].status).toBe('running');
    });

    it('keeps status running for a running session with a fresh metrics heartbeat', async () => {
      const app = createCrudApp();
      const freshU = '2024-01-15T09:59:30.000Z'; // 30s before pinned now
      const session: Session = {
        id: 'liverun1234567890ab',
        name: 'Live',
        userId: 'test-bucket',
        status: 'running',
        createdAt: '2024-01-15T08:00:00.000Z',
        lastAccessedAt: '2024-01-15T09:00:00.000Z',
        metrics: { cpu: '5%', mem: '128MB', hdd: '1GB', syncStatus: 'success', updatedAt: freshU },
      };
      mockKV._set('session:test-bucket:liverun1234567890ab', session);

      const res = await app.request('/sessions');
      const body = await res.json() as { sessions: Array<{ id: string; status?: string }> };
      expect(body.sessions[0].status).toBe('running');
    });

    it('reads every session record in chunked batches and returns all of them', async () => {
      const app = createCrudApp();
      // 45 sessions exercises >2 batches of 20.
      for (let i = 0; i < 45; i++) {
        const id = `batch${String(i).padStart(2, '0')}567890abcd`;
        mockKV._set(`session:test-bucket:${id}`, {
          id,
          name: `S${i}`,
          userId: 'test-bucket',
          createdAt: '2024-01-15T08:00:00.000Z',
          lastAccessedAt: `2024-01-15T09:${String(i % 60).padStart(2, '0')}:00.000Z`,
        });
      }

      const res = await app.request('/sessions');
      const body = await res.json() as { sessions: Session[] };
      expect(body.sessions).toHaveLength(45);
    });

    it('resolves missing and invalid historical terminal modes to classic', async () => {
      const app = createCrudApp();
      for (const [id, terminalMode] of [
        ['missingmode12345', undefined],
        ['invalidmode12345', 'future-mode'],
      ] as const) {
        mockKV._set(`session:test-bucket:${id}`, {
          id,
          name: id,
          userId: 'test-bucket',
          createdAt: '2024-01-15T09:00:00.000Z',
          lastAccessedAt: '2024-01-15T09:30:00.000Z',
          ...(terminalMode && { terminalMode }),
        });
      }

      const res = await app.request('/sessions');
      const body = await res.json() as { sessions: Session[] };
      expect(body.sessions.map((session) => session.terminalMode)).toEqual(['classic', 'classic']);
    });

    it('only returns sessions for the current user bucket', async () => {
      const app = createCrudApp('user-bucket');
      const mySession: Session = {
        id: 'mysession12345678',
        name: 'My Session',
        userId: 'user-bucket',
        createdAt: '2024-01-15T09:00:00.000Z',
        lastAccessedAt: '2024-01-15T09:30:00.000Z',
      };
      const otherSession: Session = {
        id: 'othersession12345',
        name: 'Other Session',
        userId: 'other-bucket',
        createdAt: '2024-01-15T08:00:00.000Z',
        lastAccessedAt: '2024-01-15T10:00:00.000Z',
      };

      mockKV._set('session:user-bucket:mysession12345678', mySession);
      mockKV._set('session:other-bucket:othersession12345', otherSession);

      const res = await app.request('/sessions');
      expect(res.status).toBe(200);

      const body = await res.json() as { sessions: Session[] };
      expect(body.sessions).toHaveLength(1);
      expect(body.sessions[0].id).toBe('mysession12345678');
    });
  });

  describe('POST /sessions', () => {
    it('creates a new session with default name', async () => {
      const app = createCrudApp();

      const res = await app.request('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      expect(res.status).toBe(201);
      const body = await res.json() as { session: Session };
      expect(body.session.name).toBe('Terminal');
      expect(body.session.userId).toBeUndefined();
      expect(body.session.terminalMode).toBe('classic');
      expect(body.session.id).toMatch(/^[a-f0-9]{24}$/);
      expect(mockKV.put).toHaveBeenCalled();
    });

    it('stamps Herdr only when the server preference is exactly true', async () => {
      mockKV._set('user-prefs:test-bucket', { herdrEnabled: true });
      const app = createCrudApp();
      const res = await app.request('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(201);
      const body = await res.json() as { session: Session };
      expect(body.session.terminalMode).toBe('herdr');
    });

    it('rejects client-selected terminal mode', async () => {
      const app = createCrudApp();
      const res = await app.request('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ terminalMode: 'herdr' }),
      });
      expect(res.status).toBe(400);
    });

    it('creates a new session with custom name', async () => {
      const app = createCrudApp();

      const res = await app.request('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'My Custom Session' }),
      });

      expect(res.status).toBe(201);
      const body = await res.json() as { session: Session };
      expect(body.session.name).toBe('My Custom Session');
    });

    it('trims session name', async () => {
      const app = createCrudApp();

      const res = await app.request('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '  Padded Name  ' }),
      });

      expect(res.status).toBe(201);
      const body = await res.json() as { session: Session };
      expect(body.session.name).toBe('Padded Name');
    });

    it('sanitizes dangerous characters from name', async () => {
      const app = createCrudApp();

      const res = await app.request('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '<script>alert("xss")</script>' }),
      });

      expect(res.status).toBe(201);
      const body = await res.json() as { session: Session };
      expect(body.session.name).not.toContain('<');
      expect(body.session.name).not.toContain('>');
      expect(body.session.name).not.toContain('"');
    });

    it('strips control characters from session name', async () => {
      const app = createCrudApp();

      const res = await app.request('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Test\x00Name\x0aWith\x1fControl' }),
      });

      expect(res.status).toBe(201);
      const body = await res.json() as { session: Session };
      // Control characters (\x00, \x0a, \x1f) should be stripped
      expect(body.session.name).not.toMatch(/[\x00-\x1f]/);
      expect(body.session.name).toBe('TestNameWithControl');
    });

    it('returns 400 when name exceeds max length', async () => {
      const app = createCrudApp();
      const longName = 'x'.repeat(MAX_SESSION_NAME_LENGTH + 1);

      const res = await app.request('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: longName }),
      });

      expect(res.status).toBe(400);
      const body = await res.json() as { error: string; code: string };
      expect(body.code).toBe('VALIDATION_ERROR');
    });

    it('stores session with correct key format', async () => {
      const app = createCrudApp('my-bucket');

      await app.request('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Test' }),
      });

      const putCalls = mockKV.put.mock.calls;
      // Find the session put call (rate limiter also puts to KV)
      const sessionPutCall = putCalls.find(
        (call) => typeof call[0] === 'string' && call[0].startsWith('session:')
      );
      expect(sessionPutCall).toBeDefined();
      expect(sessionPutCall![0]).toMatch(/^session:my-bucket:[a-f0-9]{24}$/);
    });
  });

  describe('GET /sessions/:id', () => {
    it('returns session when found', async () => {
      const app = createCrudApp();
      const session: Session = {
        id: 'existingsession1234',
        name: 'Existing Session',
        userId: 'test-bucket',
        createdAt: '2024-01-15T09:00:00.000Z',
        lastAccessedAt: '2024-01-15T09:30:00.000Z',
      };
      mockKV._set('session:test-bucket:existingsession1234', session);

      const res = await app.request('/sessions/existingsession1234');
      expect(res.status).toBe(200);

      const body = await res.json() as { session: Session };
      expect(body.session.id).toBe('existingsession1234');
      expect(body.session.name).toBe('Existing Session');
    });

    it('returns 404 when session not found', async () => {
      const app = createCrudApp();

      const res = await app.request('/sessions/nonexistent123456');
      expect(res.status).toBe(404);

      const body = await res.json() as { error: string; code: string };
      expect(body.code).toBe('NOT_FOUND');
    });
  });

  describe('PATCH /sessions/:id', () => {
    it('rejects terminal mode mutation', async () => {
      const app = createCrudApp();
      const session: Session = {
        id: 'sessiontoupdate123',
        name: 'Old Name',
        userId: 'test-bucket',
        terminalMode: 'classic',
        createdAt: '2024-01-15T09:00:00.000Z',
        lastAccessedAt: '2024-01-15T09:30:00.000Z',
      };
      mockKV._set('session:test-bucket:sessiontoupdate123', session);
      const res = await app.request('/sessions/sessiontoupdate123', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ terminalMode: 'herdr' }),
      });
      expect(res.status).toBe(400);
    });

    it('updates session name', async () => {
      const app = createCrudApp();
      const session: Session = {
        id: 'sessiontoupdate123',
        name: 'Old Name',
        userId: 'test-bucket',
        createdAt: '2024-01-15T09:00:00.000Z',
        lastAccessedAt: '2024-01-15T09:30:00.000Z',
      };
      mockKV._set('session:test-bucket:sessiontoupdate123', session);

      const res = await app.request('/sessions/sessiontoupdate123', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'New Name' }),
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { session: Session };
      expect(body.session.name).toBe('New Name');
    });

    it('updates session tab config', async () => {
      const app = createCrudApp();
      const session: Session = {
        id: 'sessiontoupdate123',
        name: 'Old Name',
        userId: 'test-bucket',
        createdAt: '2024-01-15T09:00:00.000Z',
        lastAccessedAt: '2024-01-15T09:30:00.000Z',
        terminalMode: 'herdr',
        tabConfig: [
          { id: '1', command: 'claude --dangerously-skip-permissions', label: 'claude' },
        ],
      };
      mockKV._set('session:test-bucket:sessiontoupdate123', session);

      const res = await app.request('/sessions/sessiontoupdate123', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tabConfig: [
            { id: '1', command: 'pi', label: 'pi' },
          ],
        }),
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { session: Session };
      expect(body.session.tabConfig).toEqual([
        { id: '1', command: 'pi', label: 'pi' },
      ]);
    });

    it('rejects extra terminal IDs in a Herdr session tab config', async () => {
      const app = createCrudApp();
      mockKV._set('session:test-bucket:sessiontoupdate123', {
        id: 'sessiontoupdate123',
        name: 'Herdr',
        userId: 'test-bucket',
        createdAt: '2024-01-15T09:00:00.000Z',
        lastAccessedAt: '2024-01-15T09:30:00.000Z',
        terminalMode: 'herdr',
      });

      const res = await app.request('/sessions/sessiontoupdate123', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tabConfig: [
            { id: '1', command: 'pi', label: 'pi' },
            { id: '2', command: '', label: 'Bash' },
          ],
        }),
      });

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'Herdr sessions require terminal ID 1 only' });
    });

    it('updates lastAccessedAt timestamp', async () => {
      const app = createCrudApp();
      const session: Session = {
        id: 'sessiontoupdate123',
        name: 'Test',
        userId: 'test-bucket',
        createdAt: '2024-01-15T09:00:00.000Z',
        lastAccessedAt: '2024-01-15T09:30:00.000Z',
      };
      mockKV._set('session:test-bucket:sessiontoupdate123', session);

      const res = await app.request('/sessions/sessiontoupdate123', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Updated' }),
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { session: Session };
      // Current time from vi.setSystemTime
      expect(body.session.lastAccessedAt).toBe('2024-01-15T10:00:00.000Z');
    });

    it('returns 404 when session not found', async () => {
      const app = createCrudApp();

      const res = await app.request('/sessions/nonexistent123456', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'New Name' }),
      });

      expect(res.status).toBe(404);
    });
  });

  describe('DELETE /sessions/:id', () => {
    it('REQ-SESSION-025 AC4: Delete retains the original provider failure and owned row without private log data', async () => {
      const key = 'session:test-bucket:sessiontodelete123';
      mockKV._set(key, { id: 'sessiontodelete123', userId: 'test-bucket', status: 'running', lifecycleGeneration: 7 });
      const payload = 'Bearer PRIVATE_DELETE_CANARY /private/delete-path transcript:PRIVATE_DELETE_TEXT';
      const failure = new Error(payload);
      const container = createMockContainer();
      container.destroy.mockRejectedValueOnce(failure);
      container.stopSession.mockImplementation(createMockSessionStop(mockKV, container.destroy));
      testState.container = container;
      const logger = await import('../../lib/logger');
      const entries: Array<{ message: string; data?: Record<string, unknown> }> = [];
      const capture = (line: unknown) => { entries.push(JSON.parse(String(line))); };
      const spies = [vi.spyOn(console, 'log').mockImplementation(capture),
        vi.spyOn(console, 'warn').mockImplementation(capture),
        vi.spyOn(console, 'error').mockImplementation(capture)];
      logger.setLogLevel('info');
      const app = createCrudApp();
      let observed: unknown;
      app.onError((error, c) => { observed = error; return c.json({ error: 'provider unavailable' }, 500); });
      try {
        const response = await app.request('/sessions/sessiontodelete123', { method: 'DELETE' });
        expect(response.status).toBe(500);
        expect(observed).toBe(failure);
        const retained = await mockKV.get(key, 'json');
        expect(retained).toMatchObject({ status: 'stopping', lifecycleGeneration: 7,
          terminationGeneration: 7, terminationIntentId: expect.any(String) });
        expect(entries).toContainEqual(expect.objectContaining({
          message: 'Could not confirm container destruction; preserving session for retry',
          data: expect.objectContaining({ errorClass: 'native_destroy_failed', containerId: expect.any(String) }),
        }));
        for (const value of ['PRIVATE_DELETE_CANARY', '/private/delete-path', 'PRIVATE_DELETE_TEXT']) {
          expect(JSON.stringify(entries)).not.toContain(value);
        }
        // A later explicit retry can still finish the same owned deletion.
        expect((await app.request('/sessions/sessiontodelete123', { method: 'DELETE' })).status).toBe(200);
        expect(await mockKV.get(key, 'json')).toBeNull();
      } finally {
        logger.setLogLevel('silent');
        for (const spy of spies) spy.mockRestore();
        testState.container = null;
      }
    });

    it('deletes session and returns confirmation', async () => {
      const app = createCrudApp();
      const session: Session = {
        id: 'sessiontodelete123',
        name: 'To Delete',
        userId: 'test-bucket',
        createdAt: '2024-01-15T09:00:00.000Z',
        lastAccessedAt: '2024-01-15T09:30:00.000Z',
      };
      mockKV._set('session:test-bucket:sessiontodelete123', session);

      const res = await app.request('/sessions/sessiontodelete123', {
        method: 'DELETE',
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { deleted: boolean; id: string };
      expect(body.deleted).toBe(true);
      expect(body.id).toBe('sessiontodelete123');
      expect(mockKV.delete).toHaveBeenCalledWith('session:test-bucket:sessiontodelete123');
    });

    it('returns 404 when session not found', async () => {
      const app = createCrudApp();

      const res = await app.request('/sessions/nonexistent123456', {
        method: 'DELETE',
      });

      expect(res.status).toBe(404);
    });
  });

  describe('POST /sessions/:id/touch', () => {
    it('updates lastAccessedAt timestamp', async () => {
      const app = createCrudApp();
      const session: Session = {
        id: 'sessiontotouch1234',
        name: 'Touch Me',
        userId: 'test-bucket',
        createdAt: '2024-01-15T09:00:00.000Z',
        lastAccessedAt: '2024-01-15T09:30:00.000Z',
      };
      mockKV._set('session:test-bucket:sessiontotouch1234', session);

      const res = await app.request('/sessions/sessiontotouch1234/touch', {
        method: 'POST',
      });

      expect(res.status).toBe(200);
      const body = await res.json() as { session: Session };
      expect(body.session.lastAccessedAt).toBe('2024-01-15T10:00:00.000Z');
    });

    it('returns 404 when session not found', async () => {
      const app = createCrudApp();

      const res = await app.request('/sessions/nonexistent123456/touch', {
        method: 'POST',
      });

      expect(res.status).toBe(404);
    });
  });
});

describe('POST /sessions/:id/stop', () => {
  let mockKV: ReturnType<typeof createMockKV>;

  beforeEach(() => {
    mockKV = createMockKV();
    testState.container = createMockContainer();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-15T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  function createLifecycleApp(bucketName = 'test-bucket') {
    testState.container!.stopSession.mockImplementation(createMockSessionStop(mockKV, () => testState.container!.destroy()));
    return createTestApp({
      routes: [{ path: '/sessions', handler: lifecycleRoutes }],
      mockKV,
      bucketName,
    });
  }

  it('REQ-SESSION-035: an RPC rejected before DO acceptance cannot leave a Worker-owned stopping claim', async () => {
    const app = createLifecycleApp();
    const id = 'sessiontostop12345';
    mockKV._set(`session:test-bucket:${id}`, { id, name: 'Retained', status: 'running', lifecycleGeneration: 7 });
    testState.container!.stopSession.mockRejectedValue(Error('request canceled before DO acceptance'));
    const response = await app.request(`/sessions/${id}/stop`, { method: 'POST' });
    expect(response.status).toBe(500);
    expect(await mockKV.get(`session:test-bucket:${id}`, 'json')).toMatchObject({ status: 'running', lifecycleGeneration: 7 });
  });

  it.each(['stopping', 'unreachable'] as const)('REQ-SESSION-035: the owner can retry Stop from persisted %s', async status => {
    const app = createLifecycleApp();
    const id = 'sessiontostop12345';
    mockKV._set(`session:test-bucket:${id}`, { id, name: 'Retained', status, lifecycleGeneration: 7,
      ...(status === 'stopping' ? { terminationIntentId: 'retained-intent', terminationGeneration: 7 } : {}) });
    const response = await app.request(`/sessions/${id}/stop`, { method: 'POST' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, stopped: true, id });
    expect(await mockKV.get(`session:test-bucket:${id}`, 'json')).toMatchObject({ name: 'Retained', status: 'stopped', lifecycleGeneration: 7 });
  });

  it('REQ-SESSION-035: Stop cannot borrow another owner\'s session identity', async () => {
    const app = createLifecycleApp();
    const id = 'sessiontostop12345';
    const foreign = { id, name: 'Foreign', status: 'running', lifecycleGeneration: 7 };
    mockKV._set(`session:other-owner:${id}`, foreign);
    const response = await app.request(`/sessions/${id}/stop`, { method: 'POST' });
    expect(response.status).toBe(404);
    expect(await mockKV.get(`session:other-owner:${id}`, 'json')).toEqual(foreign);
  });

  it('confirms the session stopped after container exit', async () => {
    const app = createLifecycleApp();
    const session: Session = {
      id: 'sessiontostop12345',
      name: 'To Stop',
      userId: 'test-bucket',
      createdAt: '2024-01-15T09:00:00.000Z',
      lastAccessedAt: '2024-01-15T09:30:00.000Z',
      status: 'running',
    };
    mockKV._set('session:test-bucket:sessiontostop12345', session);

    const res = await app.request('/sessions/sessiontostop12345/stop', {
      method: 'POST',
    });

    expect(res.status).toBe(200);

    // Verify KV was updated with 'stopped' status
    const putCalls = mockKV.put.mock.calls;
    const sessionPutCall = [...putCalls].reverse().find(
      (call: unknown[]) => typeof call[0] === 'string' && (call[0] as string).includes('sessiontostop12345')
    );
    expect(sessionPutCall).toBeDefined();
    const storedSession = JSON.parse(sessionPutCall![1] as string) as Session;
    expect(storedSession.status).toBe('stopped');
  });

  it('calls container.destroy()', async () => {
    const app = createLifecycleApp();
    const session: Session = {
      id: 'sessiontostop12345',
      name: 'To Stop',
      userId: 'test-bucket',
      createdAt: '2024-01-15T09:00:00.000Z',
      lastAccessedAt: '2024-01-15T09:30:00.000Z',
      status: 'running',
    };
    mockKV._set('session:test-bucket:sessiontostop12345', session);

    await app.request('/sessions/sessiontostop12345/stop', {
      method: 'POST',
    });

    expect(testState.container!.destroy).toHaveBeenCalled();
  });

  it('returns 200 after container.destroy() resolves (graceful shutdown handled inside the DO)', async () => {
    const app = createLifecycleApp();
    const session: Session = {
      id: 'sessiontostop12345',
      name: 'To Stop',
      userId: 'test-bucket',
      createdAt: '2024-01-15T09:00:00.000Z',
      lastAccessedAt: '2024-01-15T09:30:00.000Z',
      status: 'running',
    };
    mockKV._set('session:test-bucket:sessiontostop12345', session);

    const res = await app.request('/sessions/sessiontostop12345/stop', {
      method: 'POST',
    });

    expect(res.status).toBe(200);
    const body = await res.json() as { success: boolean; stopped: boolean };
    expect(body.success).toBe(true);
  });

  it('handles container.destroy() rejection gracefully', async () => {
    testState.container = createMockContainer(false);
    const app = createLifecycleApp();
    const session: Session = {
      id: 'sessiontostop12345',
      name: 'To Stop',
      userId: 'test-bucket',
      createdAt: '2024-01-15T09:00:00.000Z',
      lastAccessedAt: '2024-01-15T09:30:00.000Z',
      status: 'running',
    };
    mockKV._set('session:test-bucket:sessiontostop12345', session);

    // With unhealthy container, stop should still attempt destroy and respond
    const res = await app.request('/sessions/sessiontostop12345/stop', {
      method: 'POST',
    });

    // The endpoint should still return a response (200 or 500)
    expect([200, 500]).toContain(res.status);
  });
});


describe('GET /sessions/batch-status', () => {
  let mockKV: ReturnType<typeof createMockKV>;

  beforeEach(() => {
    mockKV = createMockKV();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-15T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  function createBatchStatusApp(bucketName = 'test-bucket') {
    return createTestApp({
      routes: [{ path: '/sessions', handler: lifecycleRoutes }],
      mockKV,
      bucketName,
    });
  }

  it('returns status for multiple sessions', async () => {
    const app = createBatchStatusApp();
    const session1: Session = {
      id: 'batchsession1234abc',
      name: 'Session 1',
      userId: 'test-bucket',
      createdAt: '2024-01-15T09:00:00.000Z',
      lastAccessedAt: '2024-01-15T09:30:00.000Z',
      status: 'running',
    };
    const session2: Session = {
      id: 'batchsession5678def',
      name: 'Session 2',
      userId: 'test-bucket',
      createdAt: '2024-01-15T08:00:00.000Z',
      lastAccessedAt: '2024-01-15T10:00:00.000Z',
      status: 'running',
    };

    mockKV._set('session:test-bucket:batchsession1234abc', session1);
    mockKV._set('session:test-bucket:batchsession5678def', session2);

    const res = await app.request('/sessions/batch-status');
    expect(res.status).toBe(200);

    const body = await res.json() as { statuses: Record<string, { status: string; lifecycle: string }> };
    // Both sessions should have entries in the statuses map
    expect(Object.keys(body.statuses)).toHaveLength(2);
    expect(body.statuses['batchsession1234abc']).toMatchObject({ status: 'running', lifecycle: 'running' });
    expect(body.statuses['batchsession5678def']).toMatchObject({ status: 'running', lifecycle: 'running' });
  });

  it('REQ-SESSION-013: batch status uses fresh D1 terminal input for the countdown without changing lifecycle', async () => {
    mockKV._set('session:test-bucket:resumedsession1234', {
      id: 'resumedsession1234', name: 'Resumed', userId: 'test-bucket', status: 'running',
      createdAt: '2024-01-15T09:00:00.000Z', lastAccessedAt: '2024-01-15T09:20:00.000Z',
      lastActiveAt: '2024-01-15T09:20:00.000Z', lastInputAt: '2024-01-15T09:58:00.000Z',
    });
    mockKV._set('session:test-bucket:stoppedsession1234', {
      id: 'stoppedsession1234', name: 'Stopped', userId: 'test-bucket', status: 'stopped',
      createdAt: '2024-01-15T08:00:00.000Z', lastAccessedAt: '2024-01-15T09:10:00.000Z',
      lastActiveAt: '2024-01-15T09:10:00.000Z', lastInputAt: '2024-01-15T09:59:00.000Z',
    });
    const response = await createBatchStatusApp().request('/sessions/batch-status');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ statuses: {
      'resumedsession1234': { status: 'running', lastActiveAt: '2024-01-15T09:58:00.000Z' },
      'stoppedsession1234': { status: 'stopped', lastActiveAt: '2024-01-15T09:10:00.000Z' },
    } });
  });

  it('REQ-SESSION-013: batch status uses the current start when a restarted run has no new input', async () => {
    mockKV._set('session:test-bucket:restarted12345678', {
      id: 'restarted12345678', name: 'Restarted', userId: 'test-bucket', status: 'running',
      createdAt: '2024-01-15T08:00:00.000Z', lastAccessedAt: '2024-01-15T09:55:00.000Z',
      transitionedAt: '2024-01-15T09:55:00.000Z', lastActiveAt: '2024-01-15T09:20:00.000Z',
      lastInputAt: '2024-01-15T09:30:00.000Z', lifecycleGeneration: 2,
    });
    expect(await (await createBatchStatusApp().request('/sessions/batch-status')).json()).toMatchObject({ statuses: {
      restarted12345678: { status: 'running', lastActiveAt: '2024-01-15T09:55:00.000Z' },
    } });
  });

  it('REQ-SESSION-035: old stopping remains owner-scoped and retains managed-mutation ownership without exit evidence', async () => {
    mockKV._set('session:test-bucket:expiredstop1234', {
      id: 'expiredstop1234', name: 'Expired stop', userId: 'test-bucket', status: 'stopping',
      createdAt: '2024-01-15T09:00:00.000Z', lastAccessedAt: '2024-01-15T09:30:00.000Z',
      transitionedAt: '2024-01-15T09:56:59.999Z', lifecycleGeneration: 2, responseRevision: 7,
      editorReady: true, editorReadyError: true,
      unreachableIncidentId: 'incident', unreachableFirstObservedAt: '2024-01-15T09:55:00.000Z', unreachableDeadlineMs: 60_000,
      terminationIntentId: 'intent', terminationGeneration: 2, terminationClaimedAt: '2024-01-15T09:56:59.999Z',
      terminationSignalAcceptedAt: '2024-01-15T09:57:00.000Z',
    });
    mockKV._set('session:test-bucket:recentstop12345', {
      id: 'recentstop12345', name: 'Recent stop', userId: 'test-bucket', status: 'stopping',
      createdAt: '2024-01-15T09:00:00.000Z', lastAccessedAt: '2024-01-15T09:30:00.000Z',
      transitionedAt: '2024-01-15T09:57:00.000Z', terminationIntentId: 'recent-intent',
    });
    mockKV._set('session:other-bucket:expiredstop5678', {
      id: 'expiredstop5678', name: 'Other owner', userId: 'other-bucket', status: 'stopping',
      createdAt: '2024-01-15T09:00:00.000Z', lastAccessedAt: '2024-01-15T09:30:00.000Z',
      transitionedAt: '2024-01-15T09:00:00.000Z', terminationIntentId: 'other-intent',
    });

    const res = await createBatchStatusApp().request('/sessions/batch-status');
    const body = await res.json() as { statuses: Record<string, { status: string; revision: number }> };

    expect(body.statuses.expiredstop1234).toMatchObject({ status: 'stopping', revision: 7 });
    expect(body.statuses.recentstop12345).toMatchObject({ status: 'stopping' });
    expect(body.statuses.expiredstop5678).toBeUndefined();
    const stored = await mockKV.get('session:test-bucket:expiredstop1234', 'json') as Record<string, unknown>;
    expect(stored).toMatchObject({
      status: 'stopping', responseRevision: 7, editorReady: true, editorReadyError: true,
      terminationIntentId: 'intent', terminationGeneration: 2,
      unreachableIncidentId: 'incident', unreachableDeadlineMs: 60_000,
    });
    expect(await hasOwningSessionContainer({ USAGE_DB: createMockSessionD1(mockKV) }, 'test-bucket')).toBe(true);
    expect(await mockKV.get('session:other-bucket:expiredstop5678', 'json')).toMatchObject({ status: 'stopping' });
  });

  it('returns empty statuses when no sessions exist', async () => {
    const app = createBatchStatusApp();

    const res = await app.request('/sessions/batch-status');
    expect(res.status).toBe(200);

    const body = await res.json() as { statuses: Record<string, unknown> };
    expect(body.statuses).toEqual({});
  });

});

describe('Session Rate Limiting', () => {
  let mockKV: ReturnType<typeof createMockKV>;

  beforeEach(() => {
    mockKV = createMockKV();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2024-01-15T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  function createRateLimitApp() {
    return createTestApp({
      routes: [{ path: '/sessions', handler: crudRoutes }],
      mockKV,
    });
  }

  it('includes rate limit headers in response', async () => {
    const app = createRateLimitApp();

    const res = await app.request('/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test' }),
    });

    expect(res.headers.get('X-RateLimit-Limit')).toBe('10');
    expect(res.headers.get('X-RateLimit-Remaining')).toBeDefined();
  });

  it('blocks requests after rate limit is exceeded', async () => {
    const app = createRateLimitApp();

    // Make 10 requests (the limit)
    for (let i = 0; i < 10; i++) {
      const res = await app.request('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `Session ${i}` }),
      });
      expect(res.status).toBe(201);
    }

    // 11th request should be rate limited
    const res = await app.request('/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Session 11' }),
    });

    expect(res.status).toBe(429);
    const body = await res.json() as { error: string; code: string };
    expect(body.code).toBe('RATE_LIMIT_ERROR');
  });

  it('allows requests after rate limit window resets', async () => {
    const app = createRateLimitApp();

    // Use up the limit
    for (let i = 0; i < 10; i++) {
      await app.request('/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: `Session ${i}` }),
      });
    }

    // Should be rate limited
    let res = await app.request('/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Blocked' }),
    });
    expect(res.status).toBe(429);

    // Advance time past the 1-minute window
    vi.advanceTimersByTime(61000);

    // Should be allowed again
    res = await app.request('/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Allowed' }),
    });
    expect(res.status).toBe(201);
  });
});
