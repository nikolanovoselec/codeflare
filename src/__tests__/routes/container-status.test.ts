import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import statusRoutes from '../../routes/container/status';
import { createMockKV } from '../helpers/mock-kv';
import { createTestApp } from '../helpers/test-app';

// ---------------------------------------------------------------------------
// Mock container stub
// ---------------------------------------------------------------------------
function createMockContainer() {
  const fetch = vi.fn().mockResolvedValue(new Response('', { status: 200 }));
  return {
    fetch,
    forwardExisting: fetch,
    destroy: vi.fn().mockResolvedValue(undefined),
    getState: vi.fn().mockResolvedValue({ status: 'running' }),
    startAndWaitForPorts: vi.fn().mockResolvedValue(undefined),
  };
}

// Shared mutable state - vi.hoisted ensures this runs before vi.mock factories
const testState = vi.hoisted(() => ({
  container: null as ReturnType<typeof createMockContainer> | null,
}));

// ---------------------------------------------------------------------------
// Module-level mocks
// ---------------------------------------------------------------------------
vi.mock('@cloudflare/containers', () => ({
  getContainer: vi.fn(() => testState.container),
}));

// Mock circuit breakers to be pass-through
const passThroughCB = { execute: (fn: () => Promise<unknown>) => fn(), reset: vi.fn() };
vi.mock('../../lib/circuit-breakers', () => ({
  getContainerHealthCB: () => passThroughCB,
  getContainerInternalCB: () => passThroughCB,
  getContainerSessionsCB: () => passThroughCB,
}));

// REQ-SESSION-017: Container health and startup-status API
describe('Container Status Routes', () => {
  let mockKV: ReturnType<typeof createMockKV>;

  beforeEach(() => {
    mockKV = createMockKV();
    mockKV._set('session:test-bucket:abcdef1234567890abcdef12', {
      id: 'abcdef1234567890abcdef12', name: 'Session', status: 'running', lifecycleGeneration: 1,
    });
    testState.container = createMockContainer();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function createStatusApp(bucketName = 'test-bucket') {
    return createTestApp({
      routes: [{ path: '/container', handler: statusRoutes }],
      mockKV,
      bucketName,
    });
  }

  // Helper: build a session ID query string
  const sessionQuery = '?sessionId=abcdef1234567890abcdef12';

  // =========================================================================
  // GET /container/health
  // =========================================================================
  describe('GET /container/health', () => {
    it('returns healthy status when container is healthy', async () => {
      const app = createStatusApp();
      const healthData = { status: 'ok', cpu: '15%', mem: '256MB', hdd: '1.2GB' };
      testState.container!.fetch.mockResolvedValue(
        new Response(JSON.stringify(healthData), { status: 200 })
      );

      const res = await app.request(`/container/health${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { success: boolean; container: typeof healthData };
      expect(body.success).toBe(true);
      expect(body.container.status).toBe('ok');
      expect(body.container.cpu).toBe('15%');
    });

    it('reports live sync health without requesting workspace inventory', async () => {
      const app = createStatusApp();
      testState.container!.fetch.mockImplementation(async (request: Request) => new URL(request.url).searchParams.get('inventory') === 'defer'
        ? Response.json({ status: 'healthy', syncStatus: 'syncing' })
        : new Response('Workspace inventory unavailable', { status: 503 }));
      const response = await app.request(`/container/health${sessionQuery}&inventory=defer`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ success: true, container: { syncStatus: 'syncing' } });
    });

    it('reports deferred health as unavailable when the private-port deadline expires', async () => {
      const app = createStatusApp();
      vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new DOMException('Deadline expired', 'TimeoutError')));
      testState.container!.fetch.mockImplementation(async (request: Request) => {
        request.signal.throwIfAborted();
        return Response.json({ status: 'healthy', syncStatus: 'success' });
      });
      const response = await app.request(`/container/health${sessionQuery}&inventory=defer`);
      expect(response.status).toBe(500);
      expect(await response.json()).toMatchObject({ success: false });
    });

    it('returns 500 when health check fails', async () => {
      const app = createStatusApp();
      testState.container!.fetch.mockResolvedValue(
        new Response('Service Unavailable', { status: 503 })
      );

      const res = await app.request(`/container/health${sessionQuery}`);

      expect(res.status).toBe(500);
      const body = await res.json() as { success: boolean; error: string };
      expect(body.success).toBe(false);
      expect(body.error).toContain('503');
    });

    it('returns 500 with error message when fetch throws', async () => {
      const app = createStatusApp();
      testState.container!.fetch.mockRejectedValue(new Error('Network error'));

      const res = await app.request(`/container/health${sessionQuery}`);

      expect(res.status).toBe(500);
      const body = await res.json() as { success: boolean; error: string };
      expect(body.success).toBe(false);
      expect(body.error).toContain('Network error');
    });

    it('returns 500 when missing sessionId', async () => {
      const app = createStatusApp();

      const res = await app.request('/container/health');

      expect(res.status).toBe(500);
    });
  });

  // =========================================================================
  // GET /container/startup-status
  // =========================================================================
  describe('GET /container/startup-status', () => {
    it('returns starting stage when container state is stopped', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'stopped' });

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        stage: 'starting', progress: 10, message: 'Container is starting...',
        details: { containerStatus: 'stopped' },
      });
    });

    it.each(['failed', 'timeout'] as const)('REQ-SESSION-015: unverified managed policy reports %s without Ready', async startupPolicyError => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      testState.container!.fetch.mockResolvedValue(new Response(JSON.stringify({
        syncStatus: 'success', prewarmReady: false, startupPolicyError,
      })));
      const response = await app.request(`/container/startup-status${sessionQuery}`);
      expect(await response.json()).toMatchObject({ stage: 'error', progress: 0,
        error: startupPolicyError === 'failed' ? 'Managed file policy could not be verified.' : 'Managed file policy verification timed out.' });
    });

    it('does not publish Ready after the running workspace starts its graceful save', async () => {
      const key = 'session:test-bucket:abcdef1234567890abcdef12';
      const running = { id: 'abcdef1234567890abcdef12', name: 'Session', status: 'running', lifecycleGeneration: 1 };
      mockKV._set(key, running);
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      testState.container!.fetch.mockImplementation(async (request: Request) => {
        if (request.url.endsWith('/sessions')) return new Response('[]');
        mockKV._set(key, { ...running, shutdown: { intent: 'stop-fixture', phase: 'saving', delete: false } });
        return Response.json({ syncStatus: 'success', prewarmReady: true });
      });
      const response = await app.request(`/container/startup-status${sessionQuery}`);
      expect(await response.json()).not.toMatchObject({ stage: 'ready' });
    });

    it.each(['restoring', 'issues'] as const)('REQ-GITHUB-320: Ready carries a nonblocking repository restore state and repository names (%s)', async repositoryRestore => {
      mockKV._set('session:test-bucket:abcdef1234567890abcdef12', {
        id: 'abcdef1234567890abcdef12', name: 'Session', status: 'running', lifecycleGeneration: 1,
        responseRevision: 12, clone: { repo: 'octocat/primary', ref: 'main' }, clones: [{ repo: 'octocat/primary' }],
      });
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      testState.container!.fetch.mockImplementation(async (request: Request) => new Response(JSON.stringify(
        request.url.endsWith('/sessions') ? [] : { syncStatus: 'success', prewarmReady: true, repositoryRestore,
          repositoryRestoreRepos: ['octocat/primary', 'octocat/second'] },
      )));
      const response = await app.request(`/container/startup-status${sessionQuery}`);
      expect(await response.json()).toMatchObject({ stage: 'ready', generation: 1, revision: 12, details: { repositoryRestore,
        repositoryRestoreRepos: ['octocat/primary', 'octocat/second'] } });
    });

    it('REQ-SESSION-017 AC3: reports a D1-confirmed stop even if the SDK still reports running', async () => {
      mockKV._set('session:test-bucket:abcdef1234567890abcdef12', {
        id: 'abcdef1234567890abcdef12', name: 'Session', status: 'stopped', lifecycleGeneration: 7,
      });
      const response = await createStatusApp().request(`/container/startup-status${sessionQuery}`);
      expect(await response.json()).toMatchObject({ stage: 'stopped', generation: 7, confirmedStopped: true });
    });

    it('returns stopped stage when getState throws', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockRejectedValue(new Error('Not found'));

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { stage: string; progress: number };
      expect(body.stage).toBe('stopped');
      expect(body.progress).toBe(0);
    });

    it('returns starting stage when health server is not ready', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      // Health server returns non-ok
      testState.container!.fetch.mockResolvedValue(
        new Response('', { status: 503 })
      );

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { stage: string; progress: number; details: { healthServerOk: boolean } };
      expect(body.stage).toBe('starting');
      expect(body.progress).toBe(20);
      expect(body.details.healthServerOk).toBe(false);
    });

    it('keeps startup retryable when the health fetch rejects during boot', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      testState.container!.fetch.mockRejectedValue(new Error('container connection reset'));

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { stage: string; progress: number; error?: string; details: { healthServerOk: boolean } };
      expect(body).toMatchObject({ stage: 'starting', progress: 20, details: { healthServerOk: false } });
      expect(body.error).toBeUndefined();
    });

    it('returns syncing stage when sync is pending during startup', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      // During startup: health server responds but sessions endpoint is not ready yet
      let callCount = 0;
      testState.container!.fetch.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) {
          // Health check - sync pending
          return new Response(JSON.stringify({
            status: 'ok',
            syncStatus: 'pending',
            terminalPid: 1234,
          }), { status: 200 });
        }
        // Sessions endpoint not ready during startup
        return new Response('', { status: 503 });
      });

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { stage: string; progress: number; details: { syncStatus: string } };
      expect(body.stage).toBe('syncing');
      expect(body.progress).toBe(30);
      expect(body.details.syncStatus).toBe('pending');
    });

    it('returns syncing stage at 45% when actively syncing during startup', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      // During startup: health server responds but sessions endpoint is not ready yet
      let callCount = 0;
      testState.container!.fetch.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) {
          // Health check - actively syncing
          return new Response(JSON.stringify({
            status: 'ok',
            syncStatus: 'syncing',
            cpu: '25%',
            mem: '512MB',
          }), { status: 200 });
        }
        // Sessions endpoint not ready during startup
        return new Response('', { status: 503 });
      });

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { stage: string; progress: number; details: { cpu: string; mem: string } };
      expect(body.stage).toBe('syncing');
      expect(body.progress).toBe(45);
      expect(body.details.cpu).toBe('25%');
      expect(body.details.mem).toBe('512MB');
    });

    it('returns error stage when sync failed during startup', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      // During startup: health server responds but sessions endpoint is not ready yet
      let callCount = 0;
      testState.container!.fetch.mockImplementation(async () => {
        callCount++;
        if (callCount === 1) {
          // Health check - sync failed
          return new Response(JSON.stringify({
            status: 'ok',
            syncStatus: 'failed',
            syncError: 'R2 bucket not accessible',
          }), { status: 200 });
        }
        // Sessions endpoint not ready during startup
        return new Response('', { status: 503 });
      });

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { stage: string; progress: number; error: string };
      expect(body.stage).toBe('error');
      expect(body.progress).toBe(0);
      expect(body.error).toBe('R2 bucket not accessible');
    });

    it('reports restore progress until the Host opens terminal admission, even if the session list already responds', async () => {
      const app = createStatusApp();
      let health = { syncStatus: 'syncing', terminalServiceReady: false, prewarmReady: false };
      testState.container!.fetch.mockImplementation(async (request: Request) =>
        Response.json(request.url.endsWith('/sessions') ? [] : health));
      const probe = async () => (await app.request(`/container/startup-status${sessionQuery}`)).json();
      expect(await probe()).toMatchObject({ stage: 'syncing', details: { terminalServerOk: false } });
      health = { ...health, syncStatus: 'success' };
      expect(await probe()).toMatchObject({ stage: 'verifying', details: { terminalServerOk: false } });
      health = { ...health, terminalServiceReady: true };
      expect(await probe()).toMatchObject({ stage: 'mounting', details: { terminalServerOk: true } });
      health = { ...health, prewarmReady: true };
      expect(await probe()).toMatchObject({ stage: 'ready', details: { terminalServerOk: true } });
    });

    it('REQ-SESSION-015 AC7: Code startup waits for current native readiness after terminal admission', async () => {
      const id = 'abcdef1234567890abcdef12';
      const key = `session:test-bucket:${id}`;
      const session = { id, name: 'Pi', status: 'running', lifecycleGeneration: 7,
        workspace: 'terminal', terminalMode: 'classic', agentType: 'pi', effectivePiSurface: 'terminal' };
      mockKV._set(key, session);
      const app = createStatusApp();
      let nativeTerminalStartup = { generation: 7, status: 'pending' };
      testState.container!.fetch.mockImplementation(async () => Response.json({
        syncStatus: 'success', initFlagObserved: true, terminalServiceReady: true, prewarmReady: true, nativeTerminalStartup,
      }));
      const probe = async () => (await app.request(`/container/startup-status${sessionQuery}`)).json();
      expect(await probe()).toMatchObject({ stage: 'mounting', details: { terminalServerOk: true } });
      nativeTerminalStartup = { generation: 7, status: 'question' };
      expect(await probe()).toMatchObject({ stage: 'mounting', details: { terminalStartupQuestion: true } });
      nativeTerminalStartup = { generation: 6, status: 'ready' };
      expect(await probe()).toMatchObject({ stage: 'mounting' });
      nativeTerminalStartup = { generation: 7, status: 'failed' };
      expect(await probe()).toMatchObject({ stage: 'error', error: 'Pi did not become ready. Stop the session before starting it again.' });
      nativeTerminalStartup = { generation: 7, status: 'ready' };
      expect(await probe()).toMatchObject({ stage: 'ready', generation: 7 });
      nativeTerminalStartup = { generation: 7, status: 'pending' };
      mockKV._set(key, { ...session, effectivePiSurface: 'chat' });
      expect(await probe()).toMatchObject({ stage: 'ready', generation: 7 });
    });

    it('releases Vibe startup to the Chat attachment after restore without waiting for Terminal output', async () => {
      const id = 'abcdef1234567890abcdef12';
      const key = `session:test-bucket:${id}`;
      const app = createStatusApp();
      const session = { id, name: 'Pi', status: 'running', lifecycleGeneration: 1,
        workspace: 'terminal', terminalMode: 'classic', agentType: 'pi', piSurface: 'chat' };
      mockKV._set(key, session);
      let health = { syncStatus: 'success', initFlagObserved: false, terminalServiceReady: true, prewarmReady: false };
      testState.container!.fetch.mockImplementation(async () => Response.json(health));
      const probe = async () => (await app.request(`/container/startup-status${sessionQuery}`)).json();
      expect(await probe()).toMatchObject({ stage: 'mounting' });
      health = { ...health, initFlagObserved: true, terminalServiceReady: false };
      expect(await probe()).toMatchObject({ stage: 'verifying' });
      health = { ...health, terminalServiceReady: true };
      expect(await probe()).toMatchObject({ stage: 'ready', generation: 1 });
      mockKV._set(key, { ...session, effectivePiSurface: 'terminal' });
      expect(await probe()).toMatchObject({ stage: 'mounting' });
      health = { ...health, prewarmReady: true };
      expect(await probe()).toMatchObject({ stage: 'ready', generation: 1, details: { effectivePiSurface: 'terminal' } });
    });

    it.each(['chat', 'vscode'].flatMap(surface => ['pending', 'syncing', 'failed'].map(saveStatus => [surface, saveStatus] as const)))
    ('keeps %s startup nonfatal after verified restore with a %s save', async (surface, saveStatus) => {
      const id = 'abcdef1234567890abcdef12';
      const app = createStatusApp();
      mockKV._set(`session:test-bucket:${id}`, { id, name: 'Pi', status: 'running', lifecycleGeneration: 1,
        workspace: surface === 'vscode' ? 'vscode' : 'terminal', terminalMode: 'classic', agentType: 'pi', piSurface: 'chat' });
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      let health = { syncStatus: 'failed', syncError: 'Required restore failed', requiredRestoreVerified: false,
        initFlagObserved: false, terminalServiceReady: false, prewarmReady: false, editorReady: false };
      testState.container!.fetch.mockImplementation(async () => Response.json(health));
      const probe = async () => (await app.request(`/container/startup-status${sessionQuery}`)).json();
      expect(await probe()).toMatchObject({ stage: 'error' });
      const syncError = saveStatus === 'failed' ? 'Save incomplete' : '';
      const details = { syncStatus: saveStatus, ...(syncError ? { syncError } : {}) };
      health = { ...health, syncStatus: saveStatus, syncError, requiredRestoreVerified: true, initFlagObserved: true };
      expect(await probe()).toMatchObject({ stage: surface === 'chat' ? 'verifying' : 'mounting', details });
      health = { ...health, terminalServiceReady: true, editorReady: true };
      expect(await probe()).toMatchObject({ stage: 'ready', details });
    });

    it('REQ-SESSION-017 AC4: Terminal retains a failed save while prewarming', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      const syncError = 'Save incomplete';
      const health = { syncStatus: 'failed', syncError, requiredRestoreVerified: true,
        initFlagObserved: true, terminalServiceReady: true, prewarmReady: false };
      testState.container!.fetch.mockImplementation(async () => Response.json(health));
      const probe = async () => (await app.request(`/container/startup-status${sessionQuery}`)).json();
      const details = { syncStatus: 'failed', syncError, terminalServerOk: true };
      expect(await probe()).toMatchObject({ stage: 'mounting', details });
      health.prewarmReady = true;
      expect(await probe()).toMatchObject({ stage: 'ready', details });
    });

    it('REQ-SESSION-017 AC4: current Host blocks failed restore and preserves later sync failure in Ready', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      const syncError = 'R2 bucket not accessible';
      let health = { syncStatus: 'failed', syncError, terminalServiceReady: false, prewarmReady: false };
      testState.container!.fetch.mockImplementation(async () => Response.json(health));
      const probe = async () => {
        const response = await app.request(`/container/startup-status${sessionQuery}`);
        expect(response.status).toBe(200);
        return response.json();
      };
      expect(await probe()).toMatchObject({ stage: 'error', error: syncError, details: { syncStatus: 'failed', syncError } });
      health = { syncStatus: 'success', syncError: '', terminalServiceReady: true, prewarmReady: true };
      expect(await probe()).toMatchObject({ stage: 'ready', details: { syncStatus: 'success' } });
      health = { ...health, syncStatus: 'failed', syncError };
      expect(await probe()).toMatchObject({ stage: 'ready', details: { syncStatus: 'failed', syncError, terminalServerOk: true } });
    });

    it.each(['success', 'failed'])('shows a restore warning independently of %s sync', async syncStatus => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      const restoreWarning = 'Workspace restored with 1 unavailable file.';
      const syncError = syncStatus === 'failed' ? 'Save failed' : null;
      testState.container!.fetch.mockImplementation(async (request: Request) => Response.json(
        request.url.endsWith('/sessions') ? [] : { syncStatus, syncError, prewarmReady: true, restoreWarning },
      ));
      const ready = await app.request(`/container/startup-status${sessionQuery}`);
      const result = await ready.json();
      expect(result).toMatchObject({ stage: 'ready', details: { syncStatus, restoreWarning, terminalServerOk: true } });
      if (syncError === null) expect(result).not.toHaveProperty('details.syncError');
      else expect(result).toHaveProperty('details.syncError', syncError);
    });

    it('returns ready stage when on-demand sync is in progress (terminal server already up)', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      // On-demand sync: both health and sessions endpoints respond OK
      testState.container!.fetch.mockResolvedValue(
        new Response(JSON.stringify({
          status: 'ok',
          syncStatus: 'syncing',
          cpu: '25%',
          mem: '512MB',
        }), { status: 200 })
      );

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { stage: string; progress: number; message: string };
      expect(body.stage).toBe('ready');
      expect(body.progress).toBe(100);
      expect(body.message).toBe('Container ready (sync in progress)');
    });

    it('returns ready stage when all checks pass (sync success)', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      // All fetch calls succeed: health check, terminal health, sessions
      testState.container!.fetch.mockResolvedValue(
        new Response(JSON.stringify({
          status: 'ok',
          syncStatus: 'success',
          terminalPid: 5678,
          cpu: '10%',
          mem: '128MB',
          hdd: '500MB',
        }), { status: 200 })
      );

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as {
        stage: string;
        progress: number;
        message: string;
        details: { terminalServerOk: boolean; cpu: string };
      };
      expect(body.stage).toBe('ready');
      expect(body.progress).toBe(100);
      expect(body.message).toBe('Container ready (R2 sync complete)');
      expect(body.details.terminalServerOk).toBe(true);
      expect(body.details.cpu).toBe('10%');
    });

    it('returns ready stage with skipped message when sync skipped', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      testState.container!.fetch.mockResolvedValue(
        new Response(JSON.stringify({
          status: 'ok',
          syncStatus: 'skipped',
          terminalPid: 5678,
        }), { status: 200 })
      );

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { stage: string; message: string };
      expect(body.stage).toBe('ready');
      expect(body.message).toBe('Container ready (sync skipped: R2 credentials not configured)');
    });

    it('returns mounting stage when terminal server is up but PTY is still pre-warming', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      // Health + sessions both respond OK, but the health payload reports
      // prewarmReady: false → terminal is up, PTY still warming → mounting.
      testState.container!.fetch.mockResolvedValue(
        new Response(JSON.stringify({
          status: 'ok',
          syncStatus: 'success',
          prewarmReady: false,
          terminalPid: 5678,
        }), { status: 200 })
      );

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as {
        stage: string;
        progress: number;
        message: string;
        details: { terminalServerOk: boolean };
      };
      expect(body.stage).toBe('mounting');
      expect(body.progress).toBe(90);
      expect(body.message).toBe('Preparing terminal...');
      expect(body.details.terminalServerOk).toBe(true);
    });

    it('REQ-IDE-050 AC1: keeps a VS Code session mounting until editor readiness', async () => {
      const app = createStatusApp();
      mockKV._set('session:test-bucket:abcdef1234567890abcdef12', {
        id: 'abcdef1234567890abcdef12', name: 'Editor', userId: 'test-bucket',
        workspace: 'vscode', status: 'running', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      });
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      testState.container!.fetch.mockResolvedValue(new Response(JSON.stringify({
        status: 'healthy', syncStatus: 'success', editorReady: false,
      }), { status: 200 }));

      const res = await app.request(`/container/startup-status${sessionQuery}`);
      const body = await res.json() as { stage: string; message: string; details: { editorReady: boolean; terminalServerOk: boolean } };

      expect(body).toMatchObject({
        stage: 'mounting', message: 'Preparing VS Code...',
        details: { editorReady: false, terminalServerOk: false },
      });
      expect(testState.container!.fetch).toHaveBeenCalledTimes(1);
    });

    it('REQ-IDE-050 AC1: reports VS Code ready and mirrors readiness into session metadata', async () => {
      const app = createStatusApp();
      mockKV._set('session:test-bucket:abcdef1234567890abcdef12', {
        id: 'abcdef1234567890abcdef12', name: 'Editor', userId: 'test-bucket',
        workspace: 'vscode', status: 'running', editorReady: false,
        createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      });
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      testState.container!.fetch.mockResolvedValue(new Response(JSON.stringify({
        status: 'healthy', syncStatus: 'success', editorReady: true,
      }), { status: 200 }));

      const res = await app.request(`/container/startup-status${sessionQuery}`);
      const body = await res.json() as { stage: string; details: { editorReady: boolean; terminalServerOk: boolean } };
      const stored = await mockKV.get('session:test-bucket:abcdef1234567890abcdef12', 'json') as { editorReady?: boolean };

      expect(body).toMatchObject({ stage: 'ready', details: { editorReady: true, terminalServerOk: false } });
      expect(stored.editorReady).toBe(true);
    });

    it('REQ-IDE-050 AC1: preserves concurrent session fields when persisting readiness', async () => {
      const app = createStatusApp();
      const key = 'session:test-bucket:abcdef1234567890abcdef12';
      const session = {
        id: 'abcdef1234567890abcdef12', name: 'Editor', userId: 'test-bucket',
        workspace: 'vscode' as const, status: 'running', editorReady: false,
        createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      };
      mockKV._set(key, session);
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      testState.container!.fetch.mockImplementation(async () => {
        mockKV._set(key, { ...session, name: 'Renamed concurrently', metrics: { cpu: '42%' } });
        return new Response(JSON.stringify({
          status: 'healthy', syncStatus: 'success', editorReady: true,
        }), { status: 200 });
      });

      await app.request(`/container/startup-status${sessionQuery}`);
      const stored = await mockKV.get(key, 'json') as { name: string; editorReady?: boolean; metrics?: { cpu?: string } };

      expect(stored).toMatchObject({ name: 'Renamed concurrently', editorReady: true, metrics: { cpu: '42%' } });
    });

    it('REQ-SESSION-018 AC4: readiness from an old run does not mark its replacement ready', async () => {
      const app = createStatusApp();
      const key = 'session:test-bucket:abcdef1234567890abcdef12';
      const workspace = { id: 'abcdef1234567890abcdef12', workspace: 'vscode', editorReady: false };
      mockKV._set(key, { ...workspace, status: 'running', lifecycleGeneration: 7 });
      testState.container!.fetch.mockImplementation(async () => {
        mockKV._set(key, { ...workspace, status: 'starting', lifecycleGeneration: 8 });
        return Response.json({ syncStatus: 'success', editorReady: true });
      });
      const response = await app.request(`/container/startup-status${sessionQuery}`);
      expect(await response.json()).toMatchObject({ stage: 'starting' });
      expect(await mockKV.get(key, 'json')).toMatchObject({ lifecycleGeneration: 8, editorReady: false });
    });

    it('REQ-IDE-050 AC1: does not recreate a session deleted while readiness resolves', async () => {
      const app = createStatusApp();
      const key = 'session:test-bucket:abcdef1234567890abcdef12';
      mockKV._set(key, {
        id: 'abcdef1234567890abcdef12', name: 'Editor', userId: 'test-bucket',
        workspace: 'vscode', status: 'running', editorReady: false,
        createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      });
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      testState.container!.fetch.mockImplementation(async () => {
        await mockKV.delete(key);
        return new Response(JSON.stringify({
          status: 'healthy', syncStatus: 'success', editorReady: true,
        }), { status: 200 });
      });

      const response = await app.request(`/container/startup-status${sessionQuery}`);

      expect((await response.json() as { stage: string }).stage).not.toBe('ready');
      expect(await mockKV.get(key, 'json')).toBeNull();
    });

    it('REQ-IDE-049 AC2: surfaces bounded editor warm-up failure with retry guidance', async () => {
      const app = createStatusApp();
      mockKV._set('session:test-bucket:abcdef1234567890abcdef12', {
        id: 'abcdef1234567890abcdef12', name: 'Editor', userId: 'test-bucket',
        workspace: 'vscode', status: 'running', createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      });
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      testState.container!.fetch.mockResolvedValue(new Response(JSON.stringify({
        status: 'healthy', syncStatus: 'success', editorReady: false, editorReadyTimedOut: true,
      }), { status: 200 }));

      const res = await app.request(`/container/startup-status${sessionQuery}`);
      const body = await res.json() as { stage: string; message: string };
      const stored = await mockKV.get('session:test-bucket:abcdef1234567890abcdef12', 'json') as { editorReadyError?: boolean };

      expect(body.stage).toBe('error');
      expect(body.message).toContain('Retry');
      expect(stored.editorReadyError).toBe(true);
    });

    it('REQ-IDE-049 AC3: a successful retry clears the persisted readiness error', async () => {
      const app = createStatusApp();
      mockKV._set('session:test-bucket:abcdef1234567890abcdef12', {
        id: 'abcdef1234567890abcdef12', name: 'Editor', userId: 'test-bucket',
        workspace: 'vscode', status: 'running', editorReady: false,
        createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
      });
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      testState.container!.fetch
        .mockResolvedValueOnce(new Response(JSON.stringify({
          status: 'healthy', syncStatus: 'success', editorReady: false, editorReadyTimedOut: true,
        }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({
          status: 'healthy', syncStatus: 'success', editorReady: true, editorReadyTimedOut: false,
        }), { status: 200 }));

      await app.request(`/container/startup-status${sessionQuery}`);
      const failed = await mockKV.get('session:test-bucket:abcdef1234567890abcdef12', 'json') as { editorReady?: boolean; editorReadyError?: boolean };
      expect(failed).toMatchObject({ editorReady: false, editorReadyError: true });

      const retry = await app.request(`/container/startup-status${sessionQuery}`);
      const stored = await mockKV.get('session:test-bucket:abcdef1234567890abcdef12', 'json') as { editorReady?: boolean; editorReadyError?: boolean };
      expect((await retry.json() as { stage: string }).stage).toBe('ready');
      expect(stored.editorReady).toBe(true);
      expect(stored.editorReadyError).toBe(false);
    });

    it('skips mounting stage when health server is ok after sync (single port architecture)', async () => {
      // After A6 fix: the redundant second health fetch was removed.
      // Since the terminal server IS the health server (port 8080), if the
      // health check passes (sync complete), the terminal server is also ok.
      // This means the mounting stage is bypassed and we go straight to sessions check.
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });

      let callCount = 0;
      testState.container!.fetch.mockImplementation(async (_req: Request) => {
        callCount++;
        if (callCount === 1) {
          // Health check (sync status) - sync complete
          return new Response(JSON.stringify({
            status: 'ok',
            syncStatus: 'success',
            terminalPid: 1234,
          }), { status: 200 });
        }
        // Sessions endpoint fails
        return new Response('', { status: 503 });
      });

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { stage: string; progress: number };
      // Goes straight to verifying (sessions check), not mounting
      expect(body.stage).toBe('verifying');
      expect(body.progress).toBe(85);
    });

    it('keeps terminal verification retryable when the sessions fetch rejects', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });
      testState.container!.fetch
        .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'ok', syncStatus: 'success' }), { status: 200 }))
        .mockRejectedValueOnce(new Error('container connection reset'));

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { stage: string; progress: number; error?: string; details: { terminalServerOk: boolean } };
      expect(body).toMatchObject({ stage: 'verifying', progress: 85, details: { terminalServerOk: false } });
      expect(body.error).toBeUndefined();
    });

    it('returns verifying stage when sessions endpoint is not ready', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockResolvedValue({ status: 'running' });

      let callCount = 0;
      testState.container!.fetch.mockImplementation(async (_req: Request) => {
        callCount++;
        if (callCount <= 1) {
          // Health check succeeds (single fetch - redundant second fetch removed)
          return new Response(JSON.stringify({
            status: 'ok',
            syncStatus: 'success',
            terminalPid: 1234,
          }), { status: 200 });
        }
        // Sessions endpoint fails
        return new Response('', { status: 503 });
      });

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { stage: string; progress: number };
      expect(body.stage).toBe('verifying');
      expect(body.progress).toBe(85);
    });

    it('REQ-SESSION-017: startup status omits the authenticated email', async () => {
      const app = createStatusApp();
      testState.container!.getState.mockRejectedValue(new Error('Not found'));

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { details: Record<string, unknown> };
      expect(body.details).not.toHaveProperty('email');
      expect(JSON.stringify(body)).not.toContain('test@example.com');
    });

    it('includes container and bucketName in details', async () => {
      const app = createStatusApp('my-bucket');
      testState.container!.getState.mockRejectedValue(new Error('Not found'));

      const res = await app.request(`/container/startup-status${sessionQuery}`);

      expect(res.status).toBe(200);
      const body = await res.json() as { details: { bucketName: string; container: string } };
      expect(body.details.bucketName).toBe('my-bucket');
      expect(body.details.container).toContain('container-');
    });

    it('returns error stage on unexpected exception', async () => {
      const app = createStatusApp();
      // Make getContainerContext throw by not providing a sessionId
      const res = await app.request('/container/startup-status');

      expect(res.status).toBe(200);
      const body = await res.json() as { stage: string; error: string };
      expect(body.stage).toBe('error');
      expect(body.error).toBeDefined();
    });
  });
});
